import { createLocalReq, initTransaction, killTransaction, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { reviewVideo, syncCreator, type ClassifyHook, type ClassifyInput } from '../src/index.js'
import { HELD_FOR_SHOWS, SHOW_PAGES, optionsOf } from '../src/sync.js'
import { liveStateOf } from '../src/youtube.js'
import { fakeYoutube, type FakeVideo } from './fakeYoutube.js'
import { withLive } from './liveHelpers.js'
import { as, channelId, person, startPayload, stopHarness, videoId, type Harness, type Person } from './harness.js'
import { reqOf } from './liveQueueHelpers.js'

// The Live kind through the sync: which recordings may wait for a curator, what stays hidden, the marker, and the
// stored allowLive. Made-up channels, shows and recordings; YouTube is a fake and nothing leaves the machine.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const day = (d: number) => new Date(Date.UTC(2026, 11, 1 + d, 12))
const yt = fakeYoutube()
const inputs: ClassifyInput[] = []
const state: { fail: boolean; down: boolean; hook: null | (() => Promise<unknown>) } = { fail: false, down: false, hook: null }
let h: Harness
let payload: Payload
let staff: Person
let curator: Person
let n = 0

const classify: ClassifyHook = async (videos) => {
  inputs.push(...videos.map((v) => ({ ...v })))
  if (state.fail) throw new Error('Made-up classifier failure')
  const out = new Map()
  for (const v of videos) {
    if (/norel/.test(v.title)) out.set(v.key, { kind: 'stream', relevant: false })
    else if (/strtrue/.test(v.title)) out.set(v.key, { kind: 'stream', relevant: 'true' })
    else if (/numone/.test(v.title)) out.set(v.key, { kind: 'stream', relevant: 1 })
    else if (/noflag/.test(v.title)) out.set(v.key, { kind: 'episode' })
    else if (/careans/.test(v.title)) out.set(v.key, { kind: 'care', relevant: true })
    else if (/nonsense/.test(v.title)) out.set(v.key, { kind: 'nonsense', relevant: true })
    else if (/noanswer/.test(v.title)) continue
    else if (/episode/.test(v.title)) out.set(v.key, { kind: 'episode', relevant: true })
    else if (/stream/.test(v.title)) out.set(v.key, { kind: 'stream', relevant: true })
    else out.set(v.key, { kind: 'care', relevant: true })
  }
  return out
}

/** Runs `fn` with the live option (and shown kinds) changed in place, then puts them back. */
async function withOpts<T>(patch: { live?: { kinds: string[]; scope: 'shows' | 'all' } | null; shownKinds?: string[] }, fn: () => Promise<T>): Promise<T> {
  const o = optionsOf(payload)
  const before = { liveOpt: o.liveOpt, shownKinds: o.shownKinds }
  if ('live' in patch) o.liveOpt = patch.live ?? null
  if (patch.shownKinds) o.shownKinds = patch.shownKinds
  try {
    return await fn()
  } finally {
    o.liveOpt = before.liveOpt
    o.shownKinds = before.shownKinds
  }
}

type World = { id: string; ch: string; pl: string; ids: string[]; handle: string }
type Make = { allow?: boolean; show?: boolean; display?: 'hide' | 'keep'; data?: Doc }
/** A creator with one channel and, unless `show` is false, one show (a podcast playlist) that allows live when `allow`. */
async function world(m: Make = {}): Promise<World> {
  const k = ++n
  const ch = channelId(`live${k}`)
  const handle = `@live${k}`
  const pl = `PLlive${k}`
  const ids: string[] = []
  yt.addChannel(ch, handle)
  yt.playlist(pl, 'Made-up show', ids, { channel: ch, podcast: true })
  const shows = m.show === false ? [] : [{ playlist: pl, name: 'Made-up show', ...(m.allow === false ? { allowLive: false } : m.allow === undefined || m.allow ? { allowLive: true } : {}), ...(m.display ? { display: m.display } : {}) }]
  const doc = await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up live ${k}`, videosDefault: 'rules', channels: [{ handle, channelId: ch }], shows, ...m.data } as never })
  return { id: String(doc.id), ch, pl, ids, handle }
}
/** A finished recording (the default), uploaded to the channel and, unless `show` is false, listed in the show. */
function up(w: World, key: string, title: string, more: Partial<FakeVideo> = {}, show = true): string {
  const id = videoId(`${w.pl.slice(6)}${key}`)
  yt.upload(w.ch, { id, title, finished: true, ...more })
  if (show) w.ids.push(id)
  return id
}
const stored = async (yid: string) => (await payload.find({ collection: 'videos', where: { youtubeId: { equals: yid } }, overrideAccess: true, depth: 0 })).docs[0] as unknown as Doc
const creatorDoc = async (id: string) => (await payload.findByID({ collection: 'creators', id, depth: 0, overrideAccess: true })) as unknown as Doc
const marker = async (id: string) => (await creatorDoc(id)).syncState?.live
const tick = (id: string, allow: boolean, p: Person = staff) =>
  creatorDoc(id).then((c) => payload.update({ collection: 'creators', id, data: { shows: (c.shows as Doc[]).map((r) => ({ ...r, allowLive: allow })) } as never, depth: 0, ...as(p, 'A') }))
const waiting = async (w: World) => (await payload.find({ collection: 'videos', where: { and: [{ creator: { equals: w.id } }, { hiddenReason: { like: 'Suggested: ' } }] }, overrideAccess: true, pagination: false, depth: 0 })).docs.map((d) => String((d as Doc).youtubeId)).sort()
const publicTitles = async (w: World) => (await payload.find({ collection: 'videos', where: { creator: { equals: w.id } }, pagination: false, depth: 0, ...as(null, 'A') })).docs.map((d) => String((d as Doc).title)).sort()
const sync = (w: World, d: number, more: Record<string, unknown> = {}) => syncCreator(payload, w.id, { now: day(d), ...more })
const created: string[] = []

beforeAll(async () => {
  h = await startPayload((o) => ({
    ...withLive({ kinds: ['stream'], scope: 'shows' })(o),
    enabled: () => true,
    classify,
    youtube: {
      apiKey: () => 'made-up-api-key-123456',
      fetch: async (...a) => {
        const hook = state.hook
        state.hook = null
        if (hook) await hook()
        if (state.down) throw new Error('Made-up network failure')
        return yt.fetch(...a)
      },
      sleep: async () => {},
    },
  }))
  payload = h.payload
  staff = await person(payload, 'A', 'staff')
  curator = await person(payload, 'A', 'curator')
  created.push(staff.id, curator.id)
})
afterAll(() => stopHarness(payload))
beforeEach(() => {
  yt.reset()
  yt.failNext.length = 0
  yt.brokenPlaylists.clear()
  inputs.length = 0
  state.fail = false
  state.down = false
  state.hook = null
})

describe('the working path', () => {
  it('a finished recording of an allowed show waits for a yes, the classifier is told, and nothing shows by itself', async () => {
    const w = await world()
    const s = up(w, 'a', 'Made-up stream recap')
    const e = up(w, 'b', 'Made-up episode recap')
    const x = up(w, 'c', 'Made-up norel stream')
    const o = up(w, 'd', 'Made-up garden walk', { finished: false })
    await sync(w, 0, { full: true })
    expect(await stored(s)).toMatchObject({ hiddenReason: 'Suggested: stream', kind: 'stream', passedRules: false })
    expect(await stored(e)).toMatchObject({ hiddenReason: 'Suggested: episode', kind: 'episode', passedRules: false, shown: false })
    expect((await stored(e)).ruleShown).not.toBe(true)
    expect(await stored(x)).toMatchObject({ hiddenReason: 'Rule: live stream', kind: null, passedRules: false })
    expect(await stored(o)).toMatchObject({ hiddenReason: null, passedRules: true })
    // Test 18: `live: true` goes only with the finished recordings.
    const sent = new Map(inputs.map((i) => [i.title, i]))
    for (const t of ['Made-up stream recap', 'Made-up episode recap', 'Made-up norel stream']) expect(sent.get(t)?.live, t).toBe(true)
    expect('live' in sent.get('Made-up garden walk')!).toBe(false)
    // Test 4a: not public over the Local API or REST.
    expect(await publicTitles(w)).toEqual(['Made-up garden walk'])
    const rest = await h.rest(`/videos?limit=100&depth=0&where[creator][equals]=${w.id}`, { site: 'A' })
    expect((rest.body.docs as Doc[]).map((d) => d.title)).toEqual(['Made-up garden walk'])
    // Test 16: a curator's yes on that one video shows it, and only it.
    expect((await reviewVideo(payload, { req: reqOf(payload, curator), id: String(((await stored(e)) as Doc).id), choice: 'show' })).shown).toBe(true)
    expect(await publicTitles(w)).toEqual(['Made-up episode recap', 'Made-up garden walk'])
    expect(await stored(s)).toMatchObject({ hiddenReason: 'Suggested: stream', shown: false })
    expect(await marker(w.id)).toEqual({ kinds: ['build', 'care', 'episode', 'species-profile', 'stream'], scope: 'shows', shows: [w.pl] })
  })

  it('under scope all, a recording on the synced channel waits, with or without a show', async () => {
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, async () => {
      const w = await world({ show: false })
      const a = up(w, 'a', 'Made-up episode recap', {}, false)
      const b = up(w, 'b', 'Made-up stream recap', {}, false)
      await sync(w, 0, { full: true })
      expect(await stored(a)).toMatchObject({ hiddenReason: 'Suggested: episode', kind: 'episode', passedRules: false })
      expect(await stored(b)).toMatchObject({ hiddenReason: 'Suggested: stream', kind: 'stream' })
      expect(await publicTitles(w)).not.toContain('Made-up episode recap')
    })
  })
})

describe('what stays hidden', () => {
  it('test 5 and 6: upcoming, in progress, every unknown shape, a title rule and a shown answer never show', async () => {
    const w = await world({ data: { videosDefault: 'picked', titleRules: [{ pattern: 'recap', enabled: true }] } })
    const rows: [string, string, Partial<FakeVideo>][] = [
      ['up', 'Made-up upcoming recap', { finished: false, liveContent: 'upcoming', liveDetails: null }],
      ['on', 'Made-up on air recap', { finished: false, live: true }],
      ['noend', 'Made-up noend recap', { liveDetails: { actualStartTime: '2026-11-01T00:00:00Z' } }],
      ['back', 'Made-up back recap', { liveDetails: { actualStartTime: '2026-11-01T01:00:00Z', actualEndTime: '2026-11-01T00:00:00Z' } }],
      ['fut', 'Made-up future recap', { liveDetails: { actualStartTime: '2026-11-01T00:00:00Z', actualEndTime: '2027-11-01T00:00:00Z' } }],
      ['junk', 'Made-up junk recap', { liveDetails: { actualStartTime: 'soon', actualEndTime: 'later' } }],
      ['zero', 'Made-up zero recap', { seconds: 0 }],
      ['weird', 'Made-up weird recap', { liveContent: 'weird' }],
      ['nocontent', 'Made-up nocontent recap', { liveContent: null }],
      ['shown', 'Made-up careans recap', {}],
      ['nodet', 'Made-up nodetail recap', { liveContent: 'live', live: true, liveDetails: null }],
    ]
    const ids = rows.map(([k, t, m]) => up(w, k, t, m))
    await sync(w, 0, { full: true })
    for (const [i, [k]] of rows.entries()) {
      const d = await stored(ids[i]!)
      expect(d.passedRules, k).toBe(false)
      expect(d.shown, k).toBe(false)
      expect(d.ruleShown, k).not.toBe(true)
      expect(d.hiddenReason, k).toBe(k === 'up' || k === 'on' || k === 'nodet' ? 'Rule: live stream (not finished)' : k === 'shown' ? 'Suggested: care' : 'Rule: live stream')
      if (k === 'shown') expect(d.kind).toBe('care')
    }
    expect(await publicTitles(w)).toEqual([])
  })

  it('test 5: only an exact none counts as finished; a missing liveBroadcastContent is unknown', () => {
    const done = { actualStartTime: '2026-11-01T00:00:00Z', actualEndTime: '2026-11-01T01:00:00Z' }
    const now = Date.parse('2026-12-01T00:00:00Z')
    expect(liveStateOf('none', done, 600, now)).toBe('finished')
    expect(liveStateOf(undefined, done, 600, now)).toBe('unknown')
    expect(liveStateOf(undefined, undefined, 600, now)).toBe('unknown')
    expect(liveStateOf('none', undefined, 600, now)).toBe('none')
  })

  it('test 4: relevant must be exactly true and the kind a live or shown kind; anything else is the rule', async () => {
    const w = await world()
    const rows = ['Made-up strtrue recap', 'Made-up numone recap', 'Made-up noflag recap', 'Made-up nonsense recap', 'Made-up noanswer recap', 'Made-up norel recap']
    const ids = rows.map((t, i) => up(w, `r${i}`, t))
    await sync(w, 0, { full: true })
    for (const [i, t] of rows.entries()) expect(await stored(ids[i]!), t).toMatchObject({ hiddenReason: 'Rule: live stream', kind: null, passedRules: false })
  })

  it('test 9: a classifier that fails leaves the recording under the rule', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up stream recap')
    state.fail = true
    await sync(w, 0, { full: true })
    const d = await stored(a)
    expect(d).toMatchObject({ hiddenReason: 'Rule: live stream', passedRules: false })
    expect(await waiting(w)).toEqual([])
  })

  it('test 7: scope shows needs a ticked show; a video in no show, or in an unticked show, stays hidden', async () => {
    const w = await world()
    const other = `PLother${n}`
    yt.playlist(other, 'Made-up other show', [], { channel: w.ch, podcast: true })
    const c = await creatorDoc(w.id)
    await payload.update({ collection: 'creators', id: w.id, data: { shows: [...c.shows, { playlist: other, name: 'Made-up other show' }] } as never, overrideAccess: true, depth: 0 })
    const a = up(w, 'a', 'Made-up episode ticked')
    const b = up(w, 'b', 'Made-up episode alone', {}, false)
    const x = videoId(`ot${n}`)
    yt.upload(w.ch, { id: x, title: 'Made-up episode unticked', finished: true })
    yt.playlist(other, 'Made-up other show', [x], { channel: w.ch, podcast: true })
    await sync(w, 0, { full: true })
    expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    expect((await stored(b)).hiddenReason).toBe('Rule: live stream')
    expect((await stored(x)).hiddenReason).toBe('Rule: live stream')
  })

  it('test 7: scope all needs the synced channel as the video reports it', async () => {
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, async () => {
      const w = await world({ show: false })
      const ok = up(w, 'ok', 'Made-up episode same', {}, false)
      const missing = up(w, 'mi', 'Made-up episode missing', { channelId: null }, false)
      const empty = up(w, 'em', 'Made-up episode empty', { channelId: '' }, false)
      const wrong = up(w, 'wr', 'Made-up episode wrong', { channelId: channelId('another') }, false)
      await sync(w, 0, { full: true })
      expect((await stored(ok)).hiddenReason).toBe('Suggested: episode')
      for (const v of [missing, empty, wrong]) expect(await stored(v), v).toMatchObject({ hiddenReason: 'Rule: live stream', passedRules: false })
    })
  })

  it('test 7: scope all gives a row with only a handle no allowance on the run that finds its ID; the next run can', async () => {
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, async () => {
      const w = await world({ show: false, data: { channels: [{ handle: '@nostoredid' }] } })
      yt.addChannel(w.ch, '@nostoredid')
      const a = up(w, 'a', 'Made-up episode handle', {}, false)
      const r = await sync(w, 0, { full: true })
      expect(await stored(a)).toMatchObject({ hiddenReason: 'Rule: live stream', passedRules: false })
      expect(r.review).toBe(0)
      expect(((await creatorDoc(w.id)).channels as Doc[])[0]!.channelId).toBe(w.ch)
      // The stored ID counts from the next run that judges it again, which a changed channel rule makes happen.
      const c = await creatorDoc(w.id)
      await payload.update({ collection: 'creators', id: w.id, data: { channels: (c.channels as Doc[]).map((x) => ({ ...x, minMinutes: 1 })) } as never, overrideAccess: true, depth: 0, context: {} })
      await sync(w, 1)
      expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    })
  })

  it('test 8: a show whose list fails, or is cut short, gives no allowance, even when the stored playlists name it', async () => {
    const w = await world({ data: { titleRules: [{ pattern: 'zzz', enabled: true }] } })
    const a = up(w, 'a', 'Made-up episode first')
    state.fail = true
    await sync(w, 0, { full: true })
    state.fail = false
    expect((await stored(a)).playlists).toEqual([w.pl])
    // A new rule changes the key, so the next run judges it again, now with the list unreadable.
    const c = await creatorDoc(w.id)
    await payload.update({ collection: 'creators', id: w.id, data: { titleRules: [{ pattern: 'yyy', enabled: true }] } as never, overrideAccess: true, depth: 0, context: {} })
    void c
    yt.brokenPlaylists.add(w.pl)
    await sync(w, 1)
    expect(await stored(a)).toMatchObject({ hiddenReason: 'Rule: live stream', passedRules: false })
    expect(await waiting(w)).toEqual([])
    // Cut short at the read limit: the target is past the last page read.
    yt.brokenPlaylists.clear()
    const late = up(w, 'late', 'Made-up episode late', {}, false)
    w.ids.push(...Array.from({ length: SHOW_PAGES * 50 }, (_, i) => `made-up-${i}`), late)
    await sync(w, 2)
    expect(await stored(late)).toMatchObject({ passedRules: false })
    expect((await stored(late)).hiddenReason).not.toMatch(/^Suggested/)
    // Cut short with the target inside the pages that were read: an incomplete list still gives no allowance.
    const early = up(w, 'early', 'Made-up episode early', {}, false)
    w.ids.unshift(early)
    await sync(w, 3)
    expect(await stored(early)).toMatchObject({ passedRules: false })
    expect((await stored(early)).hiddenReason).not.toMatch(/^Suggested/)
  })

  it('test 8: only a show row ticked exactly true is in the marker', async () => {
    const w = await world({ allow: false })
    await sync(w, 0, { full: true })
    expect((await marker(w.id)).shows).toEqual([])
    const n0 = await world({ show: true })
    await payload.update({ collection: 'creators', id: n0.id, data: { shows: [{ playlist: n0.pl, name: 'Made-up show' }] } as never, overrideAccess: true, depth: 0, context: {} })
    await sync(n0, 0, { full: true })
    expect((await marker(n0.id)).shows).toEqual([])
  })

  it('test 9a: under scope all, a recording held for shows is never put in Waiting; a later read can', async () => {
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, async () => {
      const w = await world({ allow: false, display: 'hide' })
      await sync(w, 0, { full: true })
      const a = up(w, 'a', 'Made-up episode held')
      yt.brokenPlaylists.add(w.pl)
      await sync(w, 1)
      expect(await stored(a)).toMatchObject({ hiddenReason: HELD_FOR_SHOWS, passedRules: false })
      expect((await stored(a)).kind ?? null).toBeNull()
      expect(await waiting(w)).toEqual([])
      yt.brokenPlaylists.clear()
      await sync(w, 2)
      expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    })
  })
})

describe('the rule key, the marker and the pull', () => {
  it('test 11: ticking, unticking, the scope and the live kinds each change the key', async () => {
    const w = await world({ allow: false })
    const a = up(w, 'a', 'Made-up garden walk', { finished: false })
    const keys: string[] = []
    const run = async (d: number) => {
      await sync(w, d)
      keys.push(String((await stored(a)).ruleKey))
    }
    await run(0)
    await tick(w.id, true)
    await run(1)
    await tick(w.id, false)
    await run(2)
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, () => run(3))
    await withOpts({ live: { kinds: ['stream', 'vlog'], scope: 'shows' } }, () => run(4))
    for (let i = 1; i < keys.length; i++) expect(keys[i], `step ${i}`).not.toBe(keys[i - 1])
  })

  it('test 12: unticking takes the show’s waiting recordings out in the same save; chosen and locked stay', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode one')
    const b = up(w, 'b', 'Made-up episode two')
    const c = up(w, 'c', 'Made-up episode three')
    await sync(w, 0, { full: true })
    expect(await waiting(w)).toEqual([a, b, c].sort())
    await reviewVideo(payload, { req: reqOf(payload, curator), id: String((await stored(b)).id), choice: 'show' })
    await payload.update({ collection: 'videos', id: String((await stored(c)).id), data: { locked: true } as never, overrideAccess: true, depth: 0 })
    await tick(w.id, false)
    expect(await stored(a)).toMatchObject({ hiddenReason: 'Rule: live stream', kind: null, ruleKey: null })
    expect(await stored(b)).toMatchObject({ hiddenReason: 'Suggested: episode', choice: 'show' })
    expect(await stored(c)).toMatchObject({ hiddenReason: 'Suggested: episode', locked: true })
  })

  it('test 12: the updates join the save’s transaction, so a save that fails after the hook leaves the videos unchanged', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode one')
    await sync(w, 0, { full: true })
    const req = await createLocalReq({ user: staff as never, context: { site: 'A' } }, payload)
    expect(await initTransaction(req)).toBe(true)
    try {
      const c = await creatorDoc(w.id)
      await payload.update({ collection: 'creators', id: w.id, data: { shows: (c.shows as Doc[]).map((r) => ({ ...r, allowLive: false })) } as never, depth: 0, overrideAccess: false, user: staff as never, req })
      const inside = (await payload.find({ collection: 'videos', where: { youtubeId: { equals: a } }, depth: 0, overrideAccess: true, req })).docs[0] as unknown as Doc
      expect(inside.hiddenReason).toBe('Rule: live stream')
    } finally {
      await killTransaction(req)
    }
    expect(await stored(a)).toMatchObject({ hiddenReason: 'Suggested: episode', kind: 'episode' })
    expect(((await creatorDoc(w.id)).shows as Doc[])[0]!.allowLive).toBe(true)
  })

  it('test 12: removing a show row leaves its recordings waiting until the next sync pulls them, with no reads first', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode one')
    await sync(w, 0, { full: true })
    await payload.update({ collection: 'creators', id: w.id, data: { shows: [] } as never, overrideAccess: true, depth: 0 })
    expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    yt.reset()
    await sync(w, 1, { budget: 0 })
    expect(await stored(a)).toMatchObject({ hiddenReason: 'Rule: live stream', kind: null })
    expect(yt.api().filter((c) => c.kind === 'videos')).toEqual([])
  })

  it('test 13: a scope change pulls waiting recordings first; a small budget re-judges only some per run', async () => {
    const w = await world()
    const ids = ['a', 'b', 'c'].map((k) => up(w, k, `Made-up episode ${k}`))
    await sync(w, 0, { full: true })
    expect(await waiting(w)).toHaveLength(3)
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, async () => {
      await sync(w, 1, { budget: 0 })
      for (const id of ids) expect(await stored(id), id).toMatchObject({ hiddenReason: 'Rule: live stream', kind: null })
      await sync(w, 2, { budget: 1 })
      expect(await waiting(w)).toHaveLength(1)
      await sync(w, 3, { budget: 1 })
      expect(await waiting(w)).toHaveLength(2)
      await sync(w, 4)
      expect(await waiting(w)).toHaveLength(3)
    })
  })

  it('test 13: turning live off pulls them and removes the marker', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode one')
    await sync(w, 0, { full: true })
    expect(await marker(w.id)).toBeTruthy()
    await withOpts({ live: null }, () => sync(w, 1))
    expect((await stored(a)).hiddenReason).toBe('Rule: live stream')
    expect(await marker(w.id)).toBeUndefined()
  })

  it('test 13: a changed live kind list pulls what waited under the old kinds', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up stream one')
    await sync(w, 0, { full: true })
    expect((await stored(a)).hiddenReason).toBe('Suggested: stream')
    await withOpts({ live: { kinds: ['stream', 'vlog'], scope: 'shows' } }, () => sync(w, 1, { budget: 0 }))
    expect((await stored(a)).hiddenReason).toBe('Rule: live stream')
  })

  it('test 13c: a misshapen marker is never cleared without a pull, live off or on, and no budget is needed to pull', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode one')
    await sync(w, 0, { full: true })
    expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    const base = { ...((await creatorDoc(w.id)).syncState as Doc) }
    const set = (live: unknown) => payload.update({ collection: 'creators', id: w.id, data: { syncState: { ...base, live } } as never, overrideAccess: true, depth: 0 })
    for (const bad of [0, '', false, 'garbage', ['x']]) {
      await set(bad)
      await withOpts({ live: null }, () => sync(w, 1, { budget: 0 }))
      expect(await marker(w.id), String(bad)).toEqual(bad)
      expect((await stored(a)).hiddenReason).toBe('Suggested: episode')
    }
    // Live on with the shape wrong (no shows list): everything is pulled first, then the right marker is written.
    await set({ kinds: ['stream'], scope: 'shows' })
    await sync(w, 2, { budget: 0 })
    expect((await stored(a)).hiddenReason).toBe('Rule: live stream')
    expect(await marker(w.id)).toEqual({ kinds: ['build', 'care', 'episode', 'species-profile', 'stream'], scope: 'shows', shows: [w.pl] })
  })

  it('test 13d: a marker with readable kinds but no shows or scope still pulls what waited under an old kind that is no longer asked for', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up stream one')
    await sync(w, 0, { full: true })
    expect((await stored(a)).hiddenReason).toBe('Suggested: stream')
    const base = { ...((await creatorDoc(w.id)).syncState as Doc) }
    await payload.update({ collection: 'creators', id: w.id, data: { syncState: { ...base, live: { kinds: ['stream'] } } } as never, overrideAccess: true, depth: 0 })
    await withOpts({ live: { kinds: ['vlog'], scope: 'shows' } }, () => sync(w, 1, { budget: 0 }))
    expect((await stored(a)).hiddenReason).toBe('Rule: live stream')
  })

  it('test 13a: a pull that throws keeps the old marker and the next run finishes; a later failure writes the new one', async () => {
    const w = await world()
    const ids = ['a', 'b', 'c'].map((k) => up(w, k, `Made-up episode ${k}`))
    await sync(w, 0, { full: true })
    const before = await marker(w.id)
    const real = payload.update.bind(payload)
    let pulls = 0
    ;(payload as unknown as { update: unknown }).update = async (args: Doc) => {
      if (args.collection === 'videos' && args.data?.hiddenReason === 'Rule: live stream' && args.data?.kind === null && ++pulls === 2) throw new Error('Made-up update failure')
      return real(args as never)
    }
    try {
      await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, () => sync(w, 1, { budget: 0 }).catch(() => undefined))
    } finally {
      ;(payload as unknown as { update: unknown }).update = real
    }
    expect(await marker(w.id)).toEqual(before)
    expect((await waiting(w)).length).toBeGreaterThan(0)
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, () => sync(w, 2, { budget: 0 }))
    expect(await waiting(w)).toEqual([])
    expect((await marker(w.id)).scope).toBe('all')
    void ids
  })

  it('test 13a: when the pull finishes and the run then fails, the new marker is written', async () => {
    const w = await world()
    up(w, 'a', 'Made-up episode a')
    await sync(w, 0, { full: true })
    state.down = true
    await withOpts({ live: { kinds: ['stream'], scope: 'all' } }, () => sync(w, 1).catch(() => undefined))
    state.down = false
    expect((await marker(w.id)).scope).toBe('all')
    expect(await waiting(w)).toEqual([])
  })

  it('test 13a: with live off and the pull failing, the old marker stays', async () => {
    const w = await world()
    up(w, 'a', 'Made-up episode a')
    await sync(w, 0, { full: true })
    const before = await marker(w.id)
    const real = payload.update.bind(payload)
    ;(payload as unknown as { update: unknown }).update = async (args: Doc) => {
      if (args.collection === 'videos' && args.data?.hiddenReason === 'Rule: live stream') throw new Error('Made-up update failure')
      return real(args as never)
    }
    try {
      await withOpts({ live: null }, () => sync(w, 1).catch(() => undefined))
    } finally {
      ;(payload as unknown as { update: unknown }).update = real
    }
    expect(await marker(w.id)).toEqual(before)
  })

  it('test 13b: an untick or a tick made while a run is going stays; a row the sync adds has no allowLive', async () => {
    const w = await world()
    up(w, 'a', 'Made-up episode a')
    const added = `PLadded${n}`
    const bid = videoId(`ad${n}`)
    yt.upload(w.ch, { id: bid, title: 'Made-up garden walk', finished: false })
    yt.playlist(added, 'Made-up added podcast', [bid], { channel: w.ch, podcast: true })
    state.hook = () => tick(w.id, false)
    await sync(w, 0, { full: true })
    let c = await creatorDoc(w.id)
    const row = (pl: string) => (c.shows as Doc[]).find((r) => r.playlist === pl)
    expect(row(w.pl)?.allowLive).not.toBe(true)
    expect((c.shows as Doc[]).find((r) => r.playlist === added)?.allowLive ?? null).toBeNull()
    // The recording it put in Waiting belongs to a show that is now off: the next run takes it out.
    await sync(w, 1, { budget: 0 })
    expect(await waiting(w)).toEqual([])
    // The other way: a tick during a run stays.
    state.hook = () => tick(w.id, true)
    await sync(w, 2, { full: true })
    c = await creatorDoc(w.id)
    expect(row(w.pl)?.allowLive).toBe(true)
  })

  it('test 13b: an untick committed just before the last update still stays off, with no caller transaction', async () => {
    const w = await world()
    up(w, 'a', 'Made-up episode a')
    const real = payload.update.bind(payload)
    let once = true
    ;(payload as unknown as { update: unknown }).update = async (args: Doc) => {
      if (once && args.collection === 'creators' && args.data?.syncState) {
        once = false
        await tick(w.id, false)
      }
      return real(args as never)
    }
    try {
      await sync(w, 0, { full: true })
    } finally {
      ;(payload as unknown as { update: unknown }).update = real
    }
    expect(once).toBe(false)
    expect(((await creatorDoc(w.id)).shows as Doc[])[0]!.allowLive).not.toBe(true)
  })

  it('test 15: a stream stored while live is asked for again and judged as finished once it ends; with live off it is not', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up stream going', { finished: false, live: true })
    await sync(w, 0, { full: true })
    expect((await stored(a)).hiddenReason).toBe('Rule: live stream (not finished)')
    Object.assign(yt.video(a)!, { live: false, finished: true })
    await sync(w, 1)
    expect(await stored(a)).toMatchObject({ hiddenReason: 'Suggested: stream', kind: 'stream' })
    // Live off: the stored reason is the old one and the stream is never asked for again.
    await withOpts({ live: null }, async () => {
      const v = await world()
      const b = up(v, 'b', 'Made-up stream going', { finished: false, live: true })
      await sync(v, 2, { full: true })
      expect((await stored(b)).hiddenReason).toBe('Rule: live stream')
      Object.assign(yt.video(b)!, { live: false, finished: true })
      yt.reset()
      await sync(v, 3)
      expect(yt.api().filter((c) => c.kind === 'videos')).toEqual([])
      expect((await stored(b)).hiddenReason).toBe('Rule: live stream')
    })
  })

  it('test 17: locked and chosen records are untouched when live is turned off and on', async () => {
    const w = await world()
    const a = up(w, 'a', 'Made-up episode a')
    const b = up(w, 'b', 'Made-up episode b')
    await sync(w, 0, { full: true })
    await reviewVideo(payload, { req: reqOf(payload, curator), id: String((await stored(a)).id), choice: 'show' })
    await payload.update({ collection: 'videos', id: String((await stored(b)).id), data: { locked: true } as never, overrideAccess: true, depth: 0 })
    const snap = async () => [await stored(a), await stored(b)].map((d) => ({ r: d.hiddenReason, k: d.kind, c: d.choice, l: d.locked, key: d.ruleKey }))
    const before = await snap()
    await withOpts({ live: null }, () => sync(w, 1, { full: true }))
    expect(await snap()).toEqual(before)
    await sync(w, 2, { full: true })
    expect(await snap()).toEqual(before)
  })
})

describe('a site that never had live', () => {
  it('test 14: no marker, the same syncState keys, the old not-finished reason is never written', async () => {
    await withOpts({ live: null }, async () => {
      const w = await world()
      const a = up(w, 'a', 'Made-up stream going', { finished: false, live: true })
      const b = up(w, 'b', 'Made-up garden walk', { finished: false })
      await sync(w, 0, { full: true })
      expect((await stored(a)).hiddenReason).toBe('Rule: live stream')
      expect((await stored(b)).passedRules).toBe(true)
      const s = (await creatorDoc(w.id)).syncState as Doc
      expect('live' in s).toBe(false)
      expect(Object.keys(s).sort()).toMatchInlineSnapshot(`
        [
          "showsAt",
          "showsRead",
        ]
      `)
      expect(String((await stored(b)).ruleKey)).toMatchInlineSnapshot(`"cfa21a2461c5644e"`)
    })
  })
})
