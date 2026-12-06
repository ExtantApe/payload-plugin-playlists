import { commitTransaction, createLocalReq, initTransaction, killTransaction, type CollectionBeforeChangeHook, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { TITLE_RULE_SAVE } from '../src/collections.js'
import { AlreadyDecided } from '../src/errors.js'
import { HELD_BY_TOTAL_MS } from '../src/titleRules.js'
import { checkOptions, cleanPattern, isWriteConflict, logRuleUse, patternProblem, reviewVideo, ruleForTitle, saveTitleRule, showMatches, syncCreator, titleMatcher, titleMatches, type ClassifyHook } from '../src/index.js'
import { HELD_FOR_SHOWS } from '../src/shows.js'
import { fakeYoutube } from './fakeYoutube.js'
import { as, channelId, person, scope, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// Title patterns and title rules: the pattern limits, the preview, showing matches, saving rules, and the sync applying
// them. Made-up people, creators and videos on made-up sites A and B.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let curator: Person, curator2: Person, staff: Person, member: Person, curatorB: Person, admin: Person
const tokens: Record<string, string> = {}
const yt = fakeYoutube()
const classify: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, /vlog/i.test(v.title) ? { kind: 'vlog' } : /off topic/i.test(v.title) ? { kind: 'care', relevant: false } : { kind: 'care' }]))
const reqOf = (p: Person) => ({ user: p, payload, context: {} }) as unknown as PayloadRequest
let n = 0

async function creator(data: Doc = {}) {
  return String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up creator ${++n}`, videosDefault: 'picked', channels: [{ handle: `@made${n}` }], ...data } as never })).id)
}
async function video(creatorId: string, title: string, data: Doc = {}) {
  const key = `v${++n}`
  return String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: creatorId, youtubeId: videoId(key), title, passedRules: true, source: 'api', kind: 'care', hiddenReason: null, publishedAt: `2026-11-${String(10 + (n % 15)).padStart(2, '0')}T00:00:00.000Z`, ...data } as never })).id)
}
const get = async (id: string) => (await payload.findByID({ collection: 'videos', id, overrideAccess: true, depth: 0 })) as unknown as Doc
const getCreator = async (id: string) => (await payload.findByID({ collection: 'creators', id, overrideAccess: true, depth: 0 })) as unknown as Doc
const post = (path: string, body: unknown, p?: Person) => h.rest(path, { method: 'POST', body, token: p ? tokens[p.id] : undefined })

beforeAll(async () => {
  h = await startPayload((o) => ({ ...o, classify, youtube: { apiKey: () => 'made-up-key', fetch: (...a) => yt.fetch(...a), sleep: async () => {} } }))
  payload = h.payload
  curator = await person(payload, 'A', 'curator')
  curator2 = await person(payload, 'A', 'curator')
  staff = await person(payload, 'A', 'staff')
  member = await person(payload, 'A')
  curatorB = await person(payload, 'B', 'curator')
  admin = await person(payload, 'A', 'admin')
  for (const p of [curator, curator2, staff, member, curatorB, admin]) tokens[p.id] = await tokenOf(payload, p)
})
afterAll(() => stopHarness(payload))
beforeEach(() => {
  ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: true }
})

describe('patterns', () => {
  it('match anywhere, ignoring case, with * for any text, after NFKC and squeezed spaces', () => {
    expect(titleMatcher('ep. *')('Ep. 12: Setting up')).toBe(true)
    expect(titleMatcher('Ep. * part 2')('Ep. 4 Making a frame, part 2')).toBe(true)
    expect(titleMatcher('Ep. * part 2')('Part 2 of Ep. 4')).toBe(false)
    expect(titleMatcher('live  q&a')('Our LIVE Q&A night')).toBe(true)
    expect(titleMatcher('ＬＩＶＥ')('live session')).toBe(true)
    expect(titleMatcher('live')(null)).toBe(false)
    expect(cleanPattern('  Ep.   **  one ')).toBe('Ep. * one')
  })

  it('refuse * alone, more than 100 characters, more than 5 wildcards and anything that isn’t text', () => {
    for (const bad of ['*', ' * ** ', 'x'.repeat(101), 'a*b*c*d*e*f*g', '', '   ', 42, null, 'y'.repeat(5000)]) expect(patternProblem(bad)).toBeTruthy()
    for (const good of ['x'.repeat(100), 'a*b*c*d*e*f', 'Live']) expect(patternProblem(good)).toBeNull()
    expect(() => titleMatcher('*')).toThrow()
  })

  it('a long pattern on a long title stays fast', () => {
    const pattern = `${'a'.repeat(15)}*${'a'.repeat(15)}*${'a'.repeat(15)}*${'a'.repeat(15)}*${'a'.repeat(15)}*b`
    const title = 'a'.repeat(100_000)
    const start = performance.now()
    for (let i = 0; i < 20; i++) expect(titleMatcher(pattern)(title)).toBe(false)
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('need at least 3 characters besides * and spaces', () => {
    for (const bad of ['a', 'ab', 'a*b', ' a * b ', '* x *', 'é*']) expect(patternProblem(bad)).toMatch(/at least 3 characters/)
    for (const good of ['abc', 'a*b*c', 'Ep.', 'Ep. *', 'ＡＢＣ']) expect(patternProblem(good)).toBeNull()
  })

  it('a rule that is off or can’t be used is skipped; the first match wins', () => {
    const rules = [{ id: '1', pattern: 'live', enabled: false }, { id: '2', pattern: '*' }, { id: '0', pattern: 'Li' }, { id: '3', pattern: 'Live*night' }, { id: '4', pattern: 'night' }]
    expect(ruleForTitle('Live Q&A night', rules)?.id).toBe('3')
    expect(ruleForTitle('Something else', rules)).toBeNull()
  })
})

describe('the preview', () => {
  it('lists hidden matches newest first and counts the ones a channel rule holds back; never a person’s choice, an edit, a gone or a feed-only video', async () => {
    const c = await creator()
    const other = await creator()
    const open1 = await video(c, 'Live Q&A one', { publishedAt: '2026-11-01T00:00:00.000Z' })
    const open2 = await video(c, 'Live Q&A two', { publishedAt: '2026-11-05T00:00:00.000Z', kind: 'vlog', passedRules: false, hiddenReason: 'Type: vlog' })
    await video(c, 'Live Q&A short', { passedRules: false, hiddenReason: 'Rule: Short' })
    await video(c, 'Live Q&A hidden by a person', { choice: 'hide' })
    await video(c, 'Live Q&A locked', { locked: true })
    await video(c, 'Live Q&A gone', { unavailable: true })
    await video(c, 'Live Q&A feed only', { source: 'rss', passedRules: false })
    await video(c, 'Live Q&A shown', { choice: 'show' })
    await video(c, 'Something else')
    await video(other, 'Live Q&A of another creator')
    const p = await titleMatches(payload, { req: reqOf(curator), creator: c, pattern: ' live  q&a ' })
    expect(p.pattern).toBe('live q&a')
    expect(p.matches.map((m) => m.id)).toEqual([open2, open1])
    expect(p.count).toBe(2)
    expect(p.heldByChannelRule).toBe(1)
    expect(p.truncated).toBe(false)
  })

  it('refuses a signed-out visitor (401), a person with no role (403), another site’s curator and a missing creator (404), and a bad pattern (400)', async () => {
    const c = await creator()
    expect((await post(`/creators/${c}/title-matches`, { pattern: 'live' })).status).toBe(401)
    expect((await post(`/creators/${c}/title-matches`, { pattern: 'live' }, member)).status).toBe(403)
    const other = await post(`/creators/${c}/title-matches`, { pattern: 'live' }, curatorB)
    const missing = await post('/creators/000000000000000000000000/title-matches', { pattern: 'live' }, curator)
    expect(other.status).toBe(404)
    expect(missing.status).toBe(404)
    expect(other.body).toEqual(missing.body)
    const bad = await post(`/creators/${c}/title-matches`, { pattern: '*' }, curator)
    expect(bad.status).toBe(400)
    expect(bad.body.errors[0].message).toMatch(/on its own/)
    for (const p of [curator, staff, admin]) expect((await post(`/creators/${c}/title-matches`, { pattern: 'live' }, p)).status).toBe(200)
  })

  it('with titleRules.enabled false, all three routes answer 404', async () => {
    const c = await creator()
    ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: false }
    for (const route of ['title-matches', 'show-matches', 'title-rules']) expect((await post(`/creators/${c}/${route}`, { pattern: 'live', ids: ['x'] }, curator)).status).toBe(404)
  })
})

describe('showing matches', () => {
  it('shows each chosen video as the curator’s Always show, records the pattern, and the public can see it', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A three')
    const before = await payload.find({ collection: 'videos', ...as(null, 'A'), where: { id: { equals: id } } })
    expect(before.totalDocs).toBe(0)
    const r = await post(`/creators/${c}/show-matches`, { pattern: 'live q&a', ids: [id] }, curator)
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ pattern: 'live q&a', shown: 1, refused: [] })
    const v = await get(id)
    expect(v.choice).toBe('show')
    expect(v.shown).toBe(true)
    expect(v.locked).toBe(true)
    expect(v.claim).toMatch(new RegExp(`^${curator.id}:`))
    expect(v.shownByRule.pattern).toBe('live q&a')
    expect(v.shownByRule.rule ?? null).toBeNull()
    expect(v.ruleShown ?? false).toBe(false)
    const after = await payload.find({ collection: 'videos', ...as(null, 'A'), where: { id: { equals: id } } })
    expect(after.totalDocs).toBe(1)
    expect(after.docs[0]).not.toHaveProperty('shownByRule')
    expect(after.docs[0]).not.toHaveProperty('ruleShown')
  })

  it('refuses the whole request when an ID isn’t a video of this creator, and writes nothing', async () => {
    const c = await creator()
    const other = await creator()
    const mine = await video(c, 'Live Q&A mine')
    const theirs = await video(other, 'Live Q&A theirs')
    const r = await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [mine, theirs] }, curator)
    expect(r.status).toBe(400)
    expect((await get(mine)).choice ?? null).toBeNull()
    expect((await get(theirs)).choice ?? null).toBeNull()
    for (const ids of [[], 'x', [1], Array.from({ length: 501 }, (_, i) => `x${i}`)]) expect((await post(`/creators/${c}/show-matches`, { pattern: 'live', ids }, curator)).status).toBe(400)
    expect((await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [mine], rule: 'made-up-rule' }, curator)).status).toBe(400)
  })

  it('checks each video again at write time: a channel rule, a person’s choice, an edit, a gone video or a title that no longer matches is refused and left alone', async () => {
    const c = await creator()
    const ok = await video(c, 'Live Q&A fine')
    const ruled = await video(c, 'Live Q&A ruled')
    const decided = await video(c, 'Live Q&A decided')
    const edited = await video(c, 'Live Q&A edited')
    const gone = await video(c, 'Live Q&A gone later')
    const renamed = await video(c, 'Live Q&A renamed')
    // Changes after the preview, as the sync or another person would make them.
    await payload.update({ collection: 'videos', id: ruled, data: { hiddenReason: 'Rule: Short', passedRules: false } as never, overrideAccess: true })
    await reviewVideo(payload, { req: reqOf(curator2), id: decided, choice: 'hide' })
    await payload.update({ collection: 'videos', id: edited, data: { locked: true } as never, overrideAccess: true })
    await payload.update({ collection: 'videos', id: gone, data: { unavailable: true } as never, overrideAccess: true })
    await payload.update({ collection: 'videos', id: renamed, data: { title: 'Something else now' } as never, overrideAccess: true })
    const r = await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live q&a', ids: [ok, ruled, decided, edited, gone, renamed] })
    expect(r.shown).toBe(1)
    expect(Object.fromEntries(r.refused.map((x) => [x.id, x.reason]))).toEqual({
      [ruled]: 'A channel rule hides it.',
      [decided]: 'A person already decided on it.',
      [edited]: 'A person changed it, so it’s theirs to show.',
      [gone]: 'Gone from YouTube.',
      [renamed]: 'Its title no longer matches.',
    })
    expect((await get(ok)).choice).toBe('show')
    for (const id of [ruled, edited, gone, renamed]) {
      const v = await get(id)
      expect(v.choice ?? null).toBeNull()
      expect(v.shown).toBe(false)
      expect(v.shownByRule?.pattern ?? null).toBeNull()
    }
    expect((await get(decided)).choice).toBe('hide')
  })

  it('never shows an episode of a hidden podcast or show, or a video waiting to find out whether it is one; the preview leaves them out', async () => {
    const c = await creator({ shows: [{ playlist: 'PLmadeUpTitleHidden', name: 'Made-up hidden show', kind: 'show', display: 'hide' }, { playlist: 'PLmadeUpTitleOpen', name: 'Made-up open show', kind: 'podcast', display: 'own' }] })
    const episode = await video(c, 'Live Q&A hidden episode', { playlists: ['PLmadeUpTitleHidden'], kind: 'vlog', passedRules: false, hiddenReason: 'Type: vlog' })
    const held = await video(c, 'Live Q&A held', { passedRules: false, hiddenReason: HELD_FOR_SHOWS })
    const open = await video(c, 'Live Q&A open episode', { playlists: ['PLmadeUpTitleOpen'], kind: 'vlog', passedRules: false, hiddenReason: 'Type: vlog' })
    const p = await titleMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live q&a' })
    expect(p.matches.map((m) => m.id)).toEqual([open])
    const r = await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live q&a', ids: [episode, held, open] })
    expect(r.shown).toBe(1)
    expect(r.refused).toEqual([
      { id: episode, reason: 'Its podcast or show is hidden.' },
      { id: held, reason: 'It may be an episode of a hidden podcast or show.' },
    ])
    for (const id of [episode, held]) expect((await get(id)).choice ?? null).toBeNull()
    expect((await get(open)).choice).toBe('show')
    const pub = await payload.find({ collection: 'videos', ...as(null, 'A'), where: { id: { in: [episode, held, open] } } })
    expect(pub.docs.map((d) => String(d.id))).toEqual([open])
  })

  it('a curator showing and another curator hiding the same video at once: exactly one decides', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A race')
    const [shown, hidden] = await Promise.allSettled([showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live', ids: [id] }), reviewVideo(payload, { req: reqOf(curator2), id, choice: 'hide' })])
    const v = await get(id)
    const showWon = shown.status === 'fulfilled' && shown.value.shown === 1
    const hideWon = hidden.status === 'fulfilled'
    expect(showWon !== hideWon).toBe(true)
    expect(v.choice).toBe(showWon ? 'show' : 'hide')
  })

  it('records the saved rule it was asked to use', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A ruled by a saved rule')
    const { rule } = await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Live Q&A' })
    const r = await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'Live Q&A', ids: [id], rule: rule.id })
    expect(r.shown).toBe(1)
    expect((await get(id)).shownByRule.rule).toBe(rule.id)
  })

  it('answers 400 for IDs that can’t be a video’s, and 404 for a creator ID that can’t be one, with nothing written', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A well formed')
    for (const ids of [['not-an-id'], [id, 'zzzzzzzzzzzzzzzzzzzzzzzz'], ['{"$gt":""}']]) {
      const r = await post(`/creators/${c}/show-matches`, { pattern: 'live', ids }, curator)
      expect(r.status).toBe(400)
    }
    expect((await get(id)).choice ?? null).toBeNull()
    for (const route of ['title-matches', 'show-matches', 'title-rules']) expect((await post(`/creators/not-an-id/${route}`, { pattern: 'live', ids: [id] }, curator)).status).toBe(404)
  })

  it('a write that fails on one video still answers, with the videos already shown kept and the failed one listed', async () => {
    const c = await creator()
    const ok = await video(c, 'Live Q&A saved first')
    const failing = await video(c, 'Live Q&A fails')
    const realUpdate = payload.update.bind(payload)
    const spy = (args: Parameters<Payload['update']>[0]) => {
      if ((args as { id?: unknown }).id === failing) return Promise.reject(new Error('made-up database failure'))
      return realUpdate(args as never)
    }
    ;(payload as { update: unknown }).update = spy
    const logged = payload.logger.error
    payload.logger.error = (() => undefined) as never
    try {
      const r = await post(`/creators/${c}/show-matches`, { pattern: 'live q&a', ids: [ok, failing] }, curator)
      expect(r.status).toBe(200)
      expect(r.body.shown).toBe(1)
      expect(r.body.refused).toEqual([{ id: failing, reason: 'It couldn’t be saved. Try again.' }])
    } finally {
      ;(payload as { update: unknown }).update = realUpdate
      payload.logger.error = logged
    }
    expect((await get(ok)).choice).toBe('show')
    expect((await get(failing)).choice ?? null).toBeNull()
  })

  it('one curator sending the same show twice at once: each video is shown once, and never reported as held by another curator', async () => {
    const c = await creator()
    const ids = [await video(c, 'Live Q&A twice one'), await video(c, 'Live Q&A twice two'), await video(c, 'Live Q&A twice three')]
    const [a, b] = await Promise.all([post(`/creators/${c}/show-matches`, { pattern: 'live', ids }, curator), post(`/creators/${c}/show-matches`, { pattern: 'live', ids }, curator)])
    expect(a.status).toBe(200)
    expect(b.status).toBe(200)
    expect(a.body.shown + b.body.shown).toBe(3)
    for (const x of [...a.body.refused, ...b.body.refused]) expect(x.reason).toBe('Already shown.')
    for (const id of ids) expect((await get(id)).choice).toBe('show')
  })

  it('refuses the same people the preview does', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A refused')
    expect((await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [id] })).status).toBe(401)
    expect((await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [id] }, member)).status).toBe(403)
    expect((await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [id] }, curatorB)).status).toBe(404)
    expect((await get(id)).choice ?? null).toBeNull()
  })
})

describe('saving rules', () => {
  it('stamps who and when from the request, and turns an old pattern back on instead of adding it twice', async () => {
    const c = await creator()
    const first = await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: '  Live   Q&A ' })
    expect(first.added).toBe(true)
    expect(first.rule.pattern).toBe('Live Q&A')
    let stored = (await getCreator(c)).titleRules
    expect(stored).toHaveLength(1)
    expect(stored[0].addedBy).toBe(curator.id)
    expect(Date.now() - Date.parse(stored[0].addedAt)).toBeLessThan(60_000)
    const addedAt = stored[0].addedAt
    await payload.update({ collection: 'creators', id: c, data: { titleRules: [{ ...stored[0], enabled: false }] } as never, overrideAccess: true })
    const again = await saveTitleRule(payload, { req: reqOf(curator2), creator: c, pattern: 'live q&a' })
    expect(again.added).toBe(false)
    expect(again.rule.id).toBe(first.rule.id)
    stored = (await getCreator(c)).titleRules
    expect(stored).toHaveLength(1)
    expect(stored[0].enabled).toBe(true)
    expect(stored[0].addedBy).toBe(curator.id)
    expect(stored[0].addedAt).toBe(addedAt)
  })

  it('the stamp can’t be forged: a kept row keeps its stamp, a new row is stamped as new, and a repeated row ID is refused', async () => {
    const c = await creator()
    await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Live' })
    const row = (await getCreator(c)).titleRules[0]
    const forged = { addedBy: 'made-up-someone', addedAt: '2001-01-01T00:00:00.000Z' }
    const repeated = await h.rest(`/creators/${c}`, { method: 'PATCH', token: tokens[staff.id], body: { titleRules: [{ ...row }, { ...row, pattern: 'Night' }] } })
    expect(repeated.status).toBe(400)
    expect((await getCreator(c)).titleRules).toHaveLength(1)
    const r = await h.rest(`/creators/${c}`, {
      method: 'PATCH',
      token: tokens[staff.id],
      body: { titleRules: [{ ...row, ...forged }, { id: '0123456789abcdef01234567', pattern: 'Night', ...forged }, { pattern: 'Morning', ...forged }, { pattern: 'live', ...forged }] },
    })
    expect(r.status).toBe(200)
    const rows = (await getCreator(c)).titleRules as Doc[]
    expect(rows.map((x) => x.pattern)).toEqual(['Live', 'Night', 'Morning'])
    expect(rows[0]).toMatchObject({ id: row.id, addedBy: curator.id, addedAt: row.addedAt })
    for (const x of rows.slice(1)) {
      expect(x.id).not.toBe(row.id)
      expect(x.addedBy).toBe(staff.id)
      expect(x.addedAt).not.toBe(forged.addedAt)
    }
  })

  it('refuses a bad pattern, the same people as the other routes, and more than 50 rules', async () => {
    const c = await creator()
    expect((await post(`/creators/${c}/title-rules`, { pattern: 'a*b*c*d*e*f*g' }, curator)).status).toBe(400)
    expect((await post(`/creators/${c}/title-rules`, { pattern: 'live' })).status).toBe(401)
    expect((await post(`/creators/${c}/title-rules`, { pattern: 'live' }, member)).status).toBe(403)
    expect((await post(`/creators/${c}/title-rules`, { pattern: 'live' }, curatorB)).status).toBe(404)
    expect((await getCreator(c)).titleRules ?? []).toHaveLength(0)
    const full = await creator({ titleRules: Array.from({ length: 50 }, (_, i) => ({ pattern: `Made-up ${i}` })) })
    expect((await post(`/creators/${full}/title-rules`, { pattern: 'One more' }, curator)).status).toBe(400)
    expect((await post(`/creators/${full}/title-rules`, { pattern: 'made-up 3' }, curator)).status).toBe(200)
  })

  it('a curator who isn’t an editor saves a rule over REST, through the route only', async () => {
    const c = await creator()
    const r = await post(`/creators/${c}/title-rules`, { pattern: 'Workshop night' }, curator)
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ added: true, rule: { pattern: 'Workshop night', enabled: true } })
    const rows = (await getCreator(c)).titleRules as Doc[]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.addedBy).toBe(curator.id)
    // The route writes only the rules, whatever else the body carries.
    const other = await post(`/creators/${c}/title-rules`, { pattern: 'Morning walk', name: 'Renamed', listed: false, titleRules: [] }, curator)
    expect(other.status).toBe(200)
    const after = await getCreator(c)
    expect(after.name).not.toBe('Renamed')
    expect(after.titleRules.map((x: Doc) => x.pattern)).toEqual(['Workshop night', 'Morning walk'])
    expect(typeof TITLE_RULE_SAVE).toBe('symbol')
  })

  it('a curator still can’t write titleRules directly, over REST or the Local API, with or without a context named like the save', async () => {
    const c = await creator()
    await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Live' })
    const stored = (await getCreator(c)).titleRules as Doc[]
    for (const body of [{ titleRules: [{ pattern: 'Other' }] }, { titleRules: [{ ...stored[0], enabled: false }] }, { titleRules: [] }]) {
      expect((await h.rest(`/creators/${c}`, { method: 'PATCH', token: tokens[curator.id], body })).status).toBe(403)
      await expect(payload.update({ collection: 'creators', id: c, data: body as never, ...as(curator, 'A'), context: { site: 'A', playlistsTitleRuleSave: { pattern: 'Other' }, [String(TITLE_RULE_SAVE)]: { pattern: 'Other' } } })).rejects.toThrow()
    }
    const q = await h.rest(`/creators/${c}?context[playlistsTitleRuleSave][pattern]=Other`, { method: 'PATCH', token: tokens[curator.id], body: { titleRules: [{ pattern: 'Other' }] } })
    expect(q.status).toBe(403)
    expect(((await getCreator(c)).titleRules as Doc[]).map((x) => [x.pattern, x.enabled])).toEqual([['Live', true]])
  })

  it('keeps a change an editor made after the person was checked: a rule turned off stays off', async () => {
    const c = await creator()
    await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Workshop' })
    const realFind = payload.findByID.bind(payload)
    let once = true
    ;(payload as { findByID: unknown }).findByID = async (args: Parameters<Payload['findByID']>[0]) => {
      const doc = await realFind(args as never)
      if (once && args.collection === 'creators' && String(args.id) === c) {
        once = false
        // An editor turns the rule off between the route's check and its write.
        const rows = ((await realFind({ collection: 'creators', id: c, depth: 0, overrideAccess: true })) as unknown as Doc).titleRules as Doc[]
        await payload.update({ collection: 'creators', id: c, data: { titleRules: rows.map((r) => ({ ...r, enabled: false })) } as never, ...as(staff, 'A') })
      }
      return doc
    }
    try {
      const r = await saveTitleRule(payload, { req: reqOf(curator2), creator: c, pattern: 'Live Q&A' })
      expect(r.added).toBe(true)
    } finally {
      ;(payload as { findByID: unknown }).findByID = realFind
    }
    expect(once).toBe(false)
    const rows = ((await getCreator(c)).titleRules as Doc[]).map((x) => [x.pattern, x.enabled])
    expect(rows).toEqual([['Workshop', false], ['Live Q&A', true]])
  })

  it('a creator moved to another site after the person was checked answers 404, and no rule is saved', async () => {
    const c = await creator()
    const realFind = payload.findByID.bind(payload)
    let once = true
    ;(payload as { findByID: unknown }).findByID = async (args: Parameters<Payload['findByID']>[0]) => {
      const doc = await realFind(args as never)
      if (once && args.collection === 'creators' && String(args.id) === c) {
        once = false
        // An admin moves the creator to site B between the route's check and its write.
        await payload.update({ collection: 'creators', id: c, data: { tenant: 'B' } as never, ...as(admin, 'A') })
      }
      return doc
    }
    let status: number | undefined
    try {
      await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Live Q&A' })
    } catch (error) {
      status = (error as { status?: number }).status
    } finally {
      ;(payload as { findByID: unknown }).findByID = realFind
    }
    expect(once).toBe(false)
    expect(status).toBe(404)
    const stored = await getCreator(c)
    expect(stored.tenant).toBe('B')
    expect(stored.titleRules ?? []).toEqual([])
    // An admin's save isn't tied to a site.
    expect((await saveTitleRule(payload, { req: reqOf(admin), creator: c, pattern: 'Live Q&A' })).added).toBe(true)
  })

  it('show-matches for a creator moved to another site after the person was checked answers 404, and nothing is shown', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A moved')
    const realFind = payload.findByID.bind(payload)
    let once = true
    ;(payload as { findByID: unknown }).findByID = async (args: Parameters<Payload['findByID']>[0]) => {
      const doc = await realFind(args as never)
      if (once && args.collection === 'creators' && String(args.id) === c) {
        once = false
        // An admin moves the creator to site B between the route's check and the write.
        await payload.update({ collection: 'creators', id: c, data: { tenant: 'B' } as never, ...as(admin, 'A') })
      }
      return doc
    }
    let status: number | undefined
    try {
      await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'Live Q&A', ids: [id] })
    } catch (error) {
      status = (error as { status?: number }).status
    } finally {
      ;(payload as { findByID: unknown }).findByID = realFind
    }
    expect(once).toBe(false)
    expect(status).toBe(404)
    expect(await get(id)).toMatchObject({ shown: false })
    expect((await get(id)).choice ?? null).toBeNull()
    expect((await payload.count({ collection: 'playlists-rule-log' as never, where: { video: { equals: id } }, overrideAccess: true })).totalDocs).toBe(0)
  })

  it('a database write conflict that reaches the show-matches route answers 409 with plain words', async () => {
    const c = await creator()
    const realCount = payload.count.bind(payload)
    ;(payload as { count: unknown }).count = async () => {
      throw Object.assign(new Error('Write conflict during plan execution'), { code: 112 })
    }
    let r: Awaited<ReturnType<typeof post>>
    try {
      r = await post(`/creators/${c}/show-matches`, { pattern: 'live', ids: [await video(c, 'Live Q&A conflict')] }, curator)
    } finally {
      ;(payload as { count: unknown }).count = realCount
    }
    expect(r.status).toBe(409)
    expect(r.body.errors[0].message).toMatch(/same moment/)
  })

  it('refused videos wait for the other write only so long in all, not each', async () => {
    const c = await creator()
    const ids: string[] = []
    for (let i = 0; i < 20; i++) ids.push(await video(c, `Live Q&A batch ${i}`))
    const hook: CollectionBeforeChangeHook = ({ context }) => {
      if ((context as Record<string, unknown>).playlistsTitleMatch) throw new AlreadyDecided()
      return {} as never
    }
    const started = Date.now()
    const hooks = (payload.collections['videos' as never] as unknown as { config: { hooks: { beforeChange: CollectionBeforeChangeHook[] } } }).config.hooks
    hooks.beforeChange.push(hook)
    let r: Awaited<ReturnType<typeof showMatches>>
    try {
      r = await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'Live Q&A', ids })
    } finally {
      hooks.beforeChange = hooks.beforeChange.filter((x) => x !== hook)
    }
    const took = Date.now() - started
    expect(r.shown).toBe(0)
    expect(r.refused).toHaveLength(20)
    for (const x of r.refused) expect(x.reason).toBe('It changed while saving. Try again.')
    // Without the cap each video waits about 200 ms, 4 seconds in all.
    expect(took).toBeLessThan(HELD_BY_TOTAL_MS + 1500)
  })

  it('the save applies only to the creator it was made for: a write on another creator with it is checked as usual', async () => {
    const c1 = await creator()
    const c2 = await creator()
    const save = { pattern: 'Made-up series', creator: c1, admin: false, site: 'A' }
    await expect(payload.update({ collection: 'creators', id: c2, data: { titleRules: [{ pattern: 'Other' }] } as never, ...as(curator, 'A'), context: { site: 'A', [TITLE_RULE_SAVE]: save } })).rejects.toMatchObject({ status: 403 })
    expect((await getCreator(c2)).titleRules ?? []).toEqual([])
    expect((await getCreator(c1)).titleRules ?? []).toEqual([])
  })

  it('several people saving rules at once: each gets a 200 or a clean 409, never a 500, and every saved rule is kept', async () => {
    const c = await creator()
    const people = [curator, curator2, staff, admin, curator, curator2]
    const responses = await Promise.all(people.map((p, i) => post(`/creators/${c}/title-rules`, { pattern: `Made-up series ${i + 1}` }, p)))
    for (const r of responses) expect([200, 409]).toContain(r.status)
    const saved = responses.filter((r) => r.status === 200).map((r) => r.body.rule.pattern)
    expect(saved.length).toBeGreaterThan(0)
    const stored = ((await getCreator(c)).titleRules as Doc[]).map((x) => x.pattern)
    for (const pattern of saved) expect(stored).toContain(pattern)
    expect(new Set(stored).size).toBe(stored.length)
    for (const r of responses.filter((x) => x.status === 409)) expect(r.body.errors[0].message).toMatch(/same moment/)
  })

  it('tells a write conflict from other errors', () => {
    expect(isWriteConflict({ code: 112 })).toBe(true)
    expect(isWriteConflict({ errorLabelSet: new Set(['TransientTransactionError']) })).toBe(true)
    expect(isWriteConflict(new Error('WriteConflict error: this operation conflicted'))).toBe(true)
    expect(isWriteConflict(new Error('made-up failure'))).toBe(false)
    expect(isWriteConflict(null)).toBe(false)
  })

  it('a curator can’t write rules directly, and only the site’s staff read them; the public can’t filter on them', async () => {
    const c = await creator()
    await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Live' })
    expect((await h.rest(`/creators/${c}`, { method: 'PATCH', token: tokens[curator.id], body: { titleRules: [{ pattern: 'Other' }] } })).status).toBe(403)
    const read = async (p: Person | null) => (await payload.findByID({ collection: 'creators', id: c, depth: 0, ...as(p, 'A'), disableErrors: true })) as unknown as Doc
    expect((await read(curator)).titleRules).toHaveLength(1)
    expect((await read(null))?.titleRules ?? []).toHaveLength(0)
    expect((await read(curatorB))?.titleRules ?? []).toHaveLength(0)
    const filtered = await h.rest(`/creators?where[titleRules.pattern][equals]=Live`, { site: 'A' })
    expect(filtered.status).toBe(403)
  })
})

describe('the sync applies saved rules', () => {
  const CH = channelId('rules')
  let c = ''
  beforeAll(async () => {
    yt.addChannel(CH, '@titlerules')
    c = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up ruled creator', videosDefault: 'picked', channels: [{ handle: '@titlerules', channelId: CH }], titleRules: [{ pattern: 'Live Q&A' }, { pattern: 'Workshop', enabled: false }] } as never })).id)
  })
  const byYt = async (id: string) => (await payload.find({ collection: 'videos', where: { youtubeId: { equals: id } }, overrideAccess: true, depth: 0 })).docs[0] as unknown as Doc

  it('shows a new matching video that passed the rules under a picked creator, and nothing a channel rule, the classifier or a rule that’s off holds back', async () => {
    yt.upload(CH, { id: videoId('match'), title: 'Live Q&A for everyone', seconds: 900 })
    yt.upload(CH, { id: videoId('short'), title: 'Live Q&A #shorts', seconds: 40 })
    yt.upload(CH, { id: videoId('vlog'), title: 'Live Q&A vlog', seconds: 900 })
    yt.upload(CH, { id: videoId('offtopic'), title: 'Live Q&A off topic', seconds: 900 })
    yt.upload(CH, { id: videoId('off'), title: 'Workshop night', seconds: 900 })
    yt.upload(CH, { id: videoId('plain'), title: 'A plain one', seconds: 900 })
    const report = await syncCreator(payload, c, {})
    expect(report.ruleShown).toBe(1)
    const match = await byYt(videoId('match'))
    expect(match).toMatchObject({ ruleShown: true, shown: true })
    expect(match.choice ?? null).toBeNull()
    expect(match.locked).toBe(false)
    expect(match.shownByRule.pattern).toBe('Live Q&A')
    expect(match.shownByRule.rule).toBe((await getCreator(c)).titleRules[0].id)
    for (const k of ['short', 'vlog', 'offtopic', 'off', 'plain']) {
      const v = await byYt(videoId(k))
      expect(v.shown).toBe(false)
      expect(v.ruleShown ?? false).toBe(false)
    }
    const visible = (await payload.find({ collection: 'videos', ...as(null, 'A'), where: { creator: { equals: c } }, pagination: false })).docs.map((d) => (d as Doc).title)
    expect(visible).toEqual(['Live Q&A for everyone'])
  })

  it('with titleRules.enabled false, a video a title rule showed is hidden from the public, and shows again when they are back on', async () => {
    const visible = async () => (await payload.find({ collection: 'videos', ...as(null, 'A'), where: { creator: { equals: c } }, pagination: false })).docs.map((d) => (d as Doc).title)
    expect(await visible()).toContain('Live Q&A for everyone')
    ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: false }
    expect(await visible()).not.toContain('Live Q&A for everyone')
    expect((await h.rest(`/videos?where[creator][equals]=${c}`, { site: 'A' })).body.docs.map((d: Doc) => d.title)).not.toContain('Live Q&A for everyone')
    ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: true }
    expect(await visible()).toContain('Live Q&A for everyone')
  })

  it('a sync that judges a video again keeps the pattern a curator showed it with', async () => {
    const vlog = await byYt(videoId('vlog'))
    const r = await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'q&a vlog', ids: [String(vlog.id)] })
    expect(r.shown).toBe(1)
    // The site's own code unlocks it, and its rule key is out of date, so the next sync judges it again.
    await payload.update({ collection: 'videos', id: String(vlog.id), data: { locked: false, ruleKey: 'made-up-old-key' } as never, overrideAccess: true })
    const report = await syncCreator(payload, c, { full: true, recheck: true, now: new Date(Date.now() + 40 * 86_400_000) })
    expect(report.updated).toBeGreaterThan(0)
    const v = await byYt(videoId('vlog'))
    expect(v.choice).toBe('show')
    expect(v.shownByRule.pattern).toBe('q&a vlog')
    expect(v.ruleShown ?? false).toBe(false)
  })

  it('a person can’t write ruleShown or shownByRule', async () => {
    const id = String((await byYt(videoId('plain'))).id)
    const r = await h.rest(`/videos/${id}`, { method: 'PATCH', token: tokens[staff.id], body: { ruleShown: true, shownByRule: { pattern: 'forged', rule: null, at: null }, kind: 'care' } })
    expect(r.status).toBe(200)
    const v = await get(id)
    expect(v.ruleShown ?? false).toBe(false)
    expect(v.shownByRule?.pattern ?? null).toBeNull()
    expect(v.shown).toBe(false)
  })

  it('does nothing with titleRules.enabled false, or under a creator whose videos show by the rules', async () => {
    ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: false }
    yt.upload(CH, { id: videoId('disabled'), title: 'Live Q&A while off', seconds: 900 })
    await syncCreator(payload, c, {})
    expect((await byYt(videoId('disabled'))).ruleShown ?? false).toBe(false)
    ;(payload.config.custom as { playlists: { titleRules: { enabled: boolean } } }).playlists.titleRules = { enabled: true }
    const CH2 = channelId('rules2')
    yt.addChannel(CH2, '@titlerules2')
    const byRules = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up rules creator', videosDefault: 'rules', channels: [{ handle: '@titlerules2', channelId: CH2 }], titleRules: [{ pattern: 'Live' }] } as never })).id)
    yt.upload(CH2, { id: videoId('byrules'), title: 'Live one', seconds: 900 })
    await syncCreator(payload, byRules, {})
    const v = await byYt(videoId('byrules'))
    expect(v.shown).toBe(true)
    expect(v.ruleShown ?? false).toBe(false)
  })
})

describe('options', () => {
  it('a bad titleRules option refuses startup', () => {
    for (const bad of ['yes', null, [], { enabled: 'yes' }]) expect(() => checkOptions({ scope, enabled: () => true, titleRules: bad } as never, { collections: [] } as never)).toThrow(/titleRules/)
    expect(() => checkOptions({ scope, enabled: () => true, titleRules: { enabled: false } } as never, { collections: [] } as never)).not.toThrow()
  })
})

describe('the rule log', () => {
  const LOG = 'playlists-rule-log'
  const linesOf = async (video: string) => (await payload.find({ collection: LOG as never, where: { video: { equals: video } }, overrideAccess: true, depth: 0 })).docs as unknown as Doc[]

  it('gets one line for each video a person shows by pattern, and one for each the sync shows by rule', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A logged')
    await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live', ids: [id] })
    expect(await linesOf(id)).toEqual([expect.objectContaining({ creator: c, pattern: 'live', by: 'curator', user: curator.id })])
    const CH = channelId('logged')
    yt.addChannel(CH, '@logged')
    const ruled = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up logged creator', videosDefault: 'picked', channels: [{ handle: '@logged', channelId: CH }], titleRules: [{ pattern: 'Logged by rule' }] } as never })).id)
    yt.upload(CH, { id: videoId('logrule'), title: 'Logged by rule, one', seconds: 900 })
    await syncCreator(payload, ruled, {})
    const v = (await payload.find({ collection: 'videos', where: { youtubeId: { equals: videoId('logrule') } }, overrideAccess: true, depth: 0 })).docs[0] as unknown as Doc
    const rule = (await getCreator(ruled)).titleRules[0].id
    expect(await linesOf(String(v.id))).toEqual([expect.objectContaining({ creator: ruled, pattern: 'Logged by rule', rule, by: 'sync' })])
    expect((await linesOf(String(v.id)))[0]?.user ?? null).toBeNull()
  })

  /** Runs work while every new log line fails to save, as a host's own hook on the log might make it. */
  async function whileLogFails<T>(work: () => Promise<T>): Promise<T> {
    const hooks = (payload.collections[LOG as never] as unknown as { config: { hooks: { beforeChange: CollectionBeforeChangeHook[] } } }).config.hooks
    const failing: CollectionBeforeChangeHook = () => {
      throw new Error('made-up log failure')
    }
    hooks.beforeChange.push(failing)
    try {
      return await work()
    } finally {
      hooks.beforeChange = hooks.beforeChange.filter((x) => x !== failing)
    }
  }

  /** Counts server errors logged while work runs. */
  async function countingErrors<T>(work: () => Promise<T>): Promise<{ result: T; errors: number }> {
    const logged = payload.logger.error
    let errors = 0
    payload.logger.error = (() => void errors++) as never
    try {
      return { result: await work(), errors }
    } finally {
      payload.logger.error = logged
    }
  }

  const byKey = async (key: string) => ((await payload.find({ collection: 'videos', where: { youtubeId: { equals: videoId(key) } }, overrideAccess: true, depth: 0 })).docs[0] as unknown as Doc | undefined) ?? null

  it('a show whose log line can’t be written isn’t saved, and the answer lists it as not saved', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A log fails')
    const { result: r, errors } = await countingErrors(() => whileLogFails(() => post(`/creators/${c}/show-matches`, { pattern: 'live q&a', ids: [id] }, curator)))
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ pattern: 'live q&a', shown: 0, refused: [{ id, reason: 'It couldn’t be saved. Try again.' }] })
    expect(errors).toBe(1)
    expect((await get(id)).choice ?? null).toBeNull()
    expect((await get(id)).shownByRule?.pattern ?? null).toBeNull()
    expect(await linesOf(id)).toEqual([])
  })

  it('show-matches inside a caller’s transaction: a failed line leaves the caller’s transaction whole, and the shows stay with their lines when the caller rolls back', async () => {
    const c = await creator()
    const first = await video(c, 'Live Q&A in a transaction, one')
    const second = await video(c, 'Live Q&A in a transaction, two')
    const req = await createLocalReq({ user: admin as never }, payload)
    await initTransaction(req)
    const kept = String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: c, youtubeId: videoId(`tx${++n}`), title: 'Made-up video saved in the transaction', passedRules: true, source: 'api', kind: 'care' } as never, overrideAccess: true, depth: 0, req })).id)
    const { result, errors } = await countingErrors(() => whileLogFails(() => showMatches(payload, { req, creator: c, pattern: 'live q&a', ids: [first] })))
    expect(result).toEqual({ pattern: 'live q&a', shown: 0, refused: [{ id: first, reason: 'It couldn’t be saved. Try again.' }] })
    expect(errors).toBe(1)
    expect(await showMatches(payload, { req, creator: c, pattern: 'live q&a', ids: [second] })).toEqual({ pattern: 'live q&a', shown: 1, refused: [] })
    await commitTransaction(req)
    expect((await get(kept)).title).toBe('Made-up video saved in the transaction')
    expect((await get(first)).choice ?? null).toBeNull()
    expect(await linesOf(first)).toEqual([])
    expect((await get(second)).choice).toBe('show')
    expect(await linesOf(second)).toHaveLength(1)

    const third = await video(c, 'Live Q&A in a transaction, three')
    const outer = await createLocalReq({ user: admin as never }, payload)
    await initTransaction(outer)
    expect((await showMatches(payload, { req: outer, creator: c, pattern: 'live q&a', ids: [third] })).shown).toBe(1)
    await killTransaction(outer)
    // Each show is saved in its own transaction with its line, so the caller's rollback leaves both.
    expect((await get(third)).choice).toBe('show')
    expect(await linesOf(third)).toEqual([expect.objectContaining({ pattern: 'live q&a', by: 'curator' })])
  })

  it('the sync keeps no line for a show its caller’s transaction rolled back', async () => {
    const CH = channelId('logroll')
    yt.addChannel(CH, '@logroll')
    const ruled = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up rollback creator', videosDefault: 'picked', channels: [{ handle: '@logroll', channelId: CH }], titleRules: [{ pattern: 'Ruled then rolled back' }] } as never })).id)
    yt.upload(CH, { id: videoId('logroll1'), title: 'Ruled then rolled back, one', seconds: 900 })
    const before = (await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    const report = await syncCreator(payload, ruled, { req })
    expect(report.ruleShown).toBe(1)
    await killTransaction(req)
    expect(await byKey('logroll1')).toBeNull()
    expect((await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs).toBe(before)
  })

  it('the sync saves a video a rule showed only with its line: a line that can’t be written stops the run, and the next run shows it with its line', async () => {
    const CH = channelId('logstop')
    yt.addChannel(CH, '@logstop')
    const ruled = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up stopped creator', videosDefault: 'picked', channels: [{ handle: '@logstop', channelId: CH }], titleRules: [{ pattern: 'Ruled but stopped' }] } as never })).id)
    yt.upload(CH, { id: videoId('logstop1'), title: 'Ruled but stopped, one', seconds: 900 })
    const report = await whileLogFails(() => syncCreator(payload, ruled, {}))
    expect(report.note).toContain('Sync stopped')
    expect(report.note).not.toContain('couldn’t be written')
    const stopped = await byKey('logstop1')
    expect(stopped?.ruleShown ?? false).toBe(false)
    if (stopped) expect(await linesOf(String(stopped.id))).toEqual([])
    await syncCreator(payload, ruled, {})
    const v = (await byKey('logstop1'))!
    expect(v).toMatchObject({ ruleShown: true, shown: true })
    expect(await linesOf(String(v.id))).toEqual([expect.objectContaining({ pattern: 'Ruled but stopped', by: 'sync' })])
  })

  /** Runs work while a made-up hook of the host's own runs on every video write. */
  async function whileVideoHook<T>(hook: CollectionBeforeChangeHook, work: () => Promise<T>): Promise<T> {
    const hooks = (payload.collections['videos' as never] as unknown as { config: { hooks: { beforeChange: CollectionBeforeChangeHook[] } } }).config.hooks
    hooks.beforeChange.push(hook)
    try {
      return await work()
    } finally {
      hooks.beforeChange = hooks.beforeChange.filter((x) => x !== hook)
    }
  }

  /** A creator with a title rule, two matching uploads, and a caller's transaction holding a write of its own. */
  async function callerRun(key: string) {
    const CH = channelId(key)
    yt.addChannel(CH, `@${key}`)
    const ruled = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${key} creator`, videosDefault: 'picked', channels: [{ handle: `@${key}`, channelId: CH }], titleRules: [{ pattern: `Ruled ${key}` }] } as never })).id)
    yt.upload(CH, { id: videoId(`${key}1`), title: `Ruled ${key}, one`, seconds: 900 })
    yt.upload(CH, { id: videoId(`${key}2`), title: `Ruled ${key}, two`, seconds: 900 })
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    const kept = String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: await creator(), youtubeId: videoId(`k${key}`), title: 'Made-up caller write', passedRules: true, source: 'api', kind: 'care' } as never, overrideAccess: true, depth: 0, req })).id)
    const lines = (await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs
    return { ruled, req, kept, lines }
  }

  /** After a sync that lost its caller's transaction: nothing of the caller's or the run's was kept, and the run wrote nothing more. */
  async function nothingKept(run: Awaited<ReturnType<typeof callerRun>>, key: string) {
    await commitTransaction(run.req).catch(() => undefined)
    expect(await payload.findByID({ collection: 'videos', id: run.kept, overrideAccess: true, disableErrors: true })).toBeNull()
    for (const k of [`${key}1`, `${key}2`]) expect(await byKey(k), k).toBeNull()
    expect((await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs).toBe(run.lines)
    const c = await getCreator(run.ruled)
    expect(c.lastSyncedAt ?? null).toBeNull()
    expect(c.syncNote ?? null).toBeNull()
    expect(c.syncingSince ?? null).toBeNull()
  }

  it('the sync inside a caller’s transaction: a line that can’t be written throws, rolls the caller’s transaction back, and writes nothing more', async () => {
    const run = await callerRun('logtx')
    await expect(whileLogFails(() => syncCreator(payload, run.ruled, { req: run.req }))).rejects.toMatchObject({ name: 'SyncTransactionLost' })
    await nothingKept(run, 'logtx')
  })

  it('the sync inside a caller’s transaction: a line refused after the video was written throws, and the video isn’t kept', async () => {
    const run = await callerRun('logref')
    // A host's own hook that leaves out the show the line would record, so the log refuses the line.
    const strip: CollectionBeforeChangeHook = ({ data }) => (data && data.ruleShown === true ? { ...data, shownByRule: { pattern: 'made-up other pattern', rule: null } } : data)
    await expect(whileVideoHook(strip, () => syncCreator(payload, run.ruled, { req: run.req }))).rejects.toMatchObject({ name: 'SyncTransactionLost' })
    await nothingKept(run, 'logref')
  })

  it('the sync inside a caller’s transaction: any write that fails and takes the transaction with it throws, and the run writes nothing more', async () => {
    const run = await callerRun('vidfail')
    const fail: CollectionBeforeChangeHook = ({ data }) => {
      if (data && String(data.title ?? '').startsWith('Ruled vidfail')) throw new Error('made-up host failure')
      return data
    }
    await expect(whileVideoHook(fail, () => syncCreator(payload, run.ruled, { req: run.req }))).rejects.toMatchObject({ name: 'SyncTransactionLost' })
    await nothingKept(run, 'vidfail')
  })

  it('the sync in a caller’s transaction that already wrote before the run: its last write meets the run’s lock, so it throws, writes nothing more and frees the creator', async () => {
    const run = await callerRun('before')
    await expect(syncCreator(payload, run.ruled, { req: run.req })).rejects.toMatchObject({ name: 'SyncTransactionLost' })
    await nothingKept(run, 'before')
  })

  it('the sync in a caller’s transaction that stays open reports normally, and the caller’s commit keeps its writes and the run’s', async () => {
    const key = 'noloss'
    const CH = channelId(key)
    yt.addChannel(CH, `@${key}`)
    const ruled = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${key} creator`, videosDefault: 'picked', channels: [{ handle: `@${key}`, channelId: CH }], titleRules: [{ pattern: `Ruled ${key}` }] } as never })).id)
    yt.upload(CH, { id: videoId(`${key}1`), title: `Ruled ${key}, one`, seconds: 900 })
    const lines = (await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    const report = await syncCreator(payload, ruled, { req })
    const kept = String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: ruled, youtubeId: videoId(`k${key}`), title: 'Made-up caller write', passedRules: true, source: 'api', kind: 'care' } as never, overrideAccess: true, depth: 0, req })).id)
    await commitTransaction(req)
    expect(report.note ?? '').not.toMatch(/stopped/i)
    expect(report.ruleShown).toBe(1)
    expect((await byKey(`${key}1`))?.ruleShown).toBe(true)
    expect((await payload.findByID({ collection: 'videos', id: kept, overrideAccess: true })).title).toBe('Made-up caller write')
    expect((await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs).toBe(lines + 1)
    expect((await getCreator(ruled)).lastSyncedAt).toBeTruthy()
  })

  it('logRuleUse refuses a video or creator that doesn’t exist, a video of another creator, and a show the video doesn’t record', async () => {
    const c = await creator()
    const other = await creator()
    const id = await video(c, 'Live Q&A for the log check')
    await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live q&a', ids: [id] })
    const before = (await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs
    const missing = '0123456789abcdef01234567'
    const base = { video: id, creator: c, pattern: 'live q&a', rule: null, by: 'curator' as const, user: curator.id }
    for (const [label, use] of [
      ['no such video', { ...base, video: missing }],
      ['no such creator', { ...base, creator: missing }],
      ['not an ID', { ...base, video: 'made-up' }],
      ['another creator', { ...base, creator: other }],
      ['another pattern', { ...base, pattern: 'something else' }],
      ['a rule it wasn’t shown by', { ...base, rule: 'made-up-rule' }],
    ] as const) await expect(logRuleUse(payload, use as never), label).rejects.toMatchObject({ status: 400 })
    expect((await payload.count({ collection: LOG as never, overrideAccess: true })).totalDocs).toBe(before)
    await logRuleUse(payload, base)
    expect(await linesOf(id)).toHaveLength(2)
  })

  it('logRuleUse writes in its request’s transaction, so a caller’s rollback takes the line too', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A logged then rolled back')
    await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live q&a', ids: [id] })
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    await logRuleUse(payload, { video: id, creator: c, pattern: 'live q&a', rule: null, by: 'curator', user: curator.id, req })
    await killTransaction(req)
    expect(await linesOf(id)).toHaveLength(1)
  })

  it('is read only by the logged creator’s site’s curators and editors, and admins; by and user never reach anyone else', async () => {
    const a = await creator()
    const b = await creator({ tenant: 'B' })
    const va = await video(a, 'Live Q&A on A')
    const vb = String((await payload.create({ collection: 'videos', data: { tenant: 'B', creator: b, youtubeId: videoId(`b${++n}`), title: 'Live Q&A on B', passedRules: true, source: 'api', kind: 'care' } as never })).id)
    await showMatches(payload, { req: reqOf(curator), creator: a, pattern: 'live', ids: [va] })
    await showMatches(payload, { req: reqOf(curatorB), creator: b, pattern: 'live', ids: [vb] })
    const restLines = async (p: Person | null, query = '') => {
      const r = await h.rest(`/${LOG}?limit=500&depth=0${query}`, { token: p ? tokens[p.id] : undefined })
      return r.status === 200 ? (r.body.docs as Doc[]) : r.status
    }
    const mine = (await restLines(curator)) as Doc[]
    expect(mine.some((l) => l.video === va && l.by === 'curator' && l.user === curator.id)).toBe(true)
    expect(mine.some((l) => l.video === vb)).toBe(false)
    expect(((await restLines(staff)) as Doc[]).some((l) => l.video === va)).toBe(true)
    const theirs = (await restLines(curatorB)) as Doc[]
    expect(theirs.some((l) => l.video === vb && l.user === curatorB.id)).toBe(true)
    expect(theirs.some((l) => l.video === va)).toBe(false)
    expect(((await restLines(admin)) as Doc[]).filter((l) => l.video === va || l.video === vb)).toHaveLength(2)
    expect(await restLines(null)).toBe(403)
    expect(await restLines(member)).toBe(403)
    expect(await restLines(null, '&where[by][equals]=curator')).toBe(403)
    expect(await restLines(member, `&where[user][equals]=${curator.id}`)).toBe(403)
    const local = await payload.find({ collection: LOG as never, ...as(null, 'A'), depth: 0 }).catch((e: { status?: number }) => e.status)
    expect(local).toBe(403)
    expect((await payload.findByID({ collection: LOG as never, id: String(mine[0]!.id), ...as(curatorB, 'B'), disableErrors: true, depth: 0 })) ?? null).toBeNull()
  })

  it('nobody writes it through the API, an admin included', async () => {
    const c = await creator()
    const id = await video(c, 'Live Q&A unwritable')
    await showMatches(payload, { req: reqOf(curator), creator: c, pattern: 'live', ids: [id] })
    const line = (await linesOf(id))[0]!
    for (const p of [curator, staff, admin]) {
      expect((await h.rest(`/${LOG}`, { method: 'POST', token: tokens[p.id], body: { video: id, creator: c, pattern: 'forged', by: 'sync' } })).status).toBe(403)
      expect((await h.rest(`/${LOG}/${line.id}`, { method: 'PATCH', token: tokens[p.id], body: { pattern: 'forged' } })).status).toBe(403)
      expect((await h.rest(`/${LOG}/${line.id}`, { method: 'DELETE', token: tokens[p.id] })).status).toBe(403)
    }
    expect(await linesOf(id)).toEqual([expect.objectContaining({ pattern: 'live' })])
  })

  it('has a neutral default slug that a site replaces through collections', () => {
    const base = { scope, enabled: () => true } as never
    expect(checkOptions(base, { collections: [] } as never).collections.ruleLog).toBe('playlists-rule-log')
    expect(checkOptions({ ...(base as object), collections: { ruleLog: 'site-rule-log' } } as never, { collections: [] } as never).collections.ruleLog).toBe('site-rule-log')
    expect(() => checkOptions(base, { collections: [{ slug: 'playlists-rule-log', fields: [] }] } as never)).toThrow(/playlists-rule-log/)
  })
})
