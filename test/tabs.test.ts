import { createLocalReq, type Config, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { checkOptions, reviewQueueCount, reviewVideo, suggestedReason, syncCreator, tabsOf, tabWhere, type ClassifyHook } from '../src/index.js'
import { listVideos, reviewQueue } from '../src/server/index.js'
import { fakeYoutube } from './fakeYoutube.js'
import { channelId, KINDS, person, startPayload, stopHarness, videoId, type Person } from './harness.js'

// The grid's tabs: the Featured first tab, kinds with a tab of their own, and kinds the sync only suggests. Made-up
// sites A and B, made-up people, creators, videos and kinds.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const ALL_KINDS = [...KINDS, { label: 'Diary', value: 'diary' }]
const TABS = { kinds: ALL_KINDS, shownKinds: ['care', 'species-profile', 'build'], featuredKinds: ['care'], ownTabKinds: ['build'], suggestedKinds: ['diary'] }
const TAXA = { collections: [{ slug: 'taxa', fields: [{ name: 'name', type: 'text' as const }] }] }
const topics = { relationTo: 'taxa', field: 'species', stateField: 'speciesState', namesField: 'speciesNames', modeField: 'speciesMode', titlesField: 'speciesTitles', playlistRule: 'species', resolve: () => null }

let n = 0
const reqOf = (payload: Payload, p: Person | null, site?: string) => createLocalReq({ user: (p ?? undefined) as never, context: site ? { site } : {} }, payload)
const titles = (r: unknown) => ((r as Doc).videos as Doc[]).map((v) => v.title.replace('Made-up ', '')).sort()
const counts = (r: unknown) => Object.fromEntries(((r as Doc).tabs as Doc[]).map((t) => [t.kind ?? 'first', t.count]))
const mkCreator = async (payload: Payload, name: string, data: Doc = {}) => String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${name}`, videosDefault: 'rules', channels: [{ handle: `@${name}` }], ...data } as never })).id)
const mkVideo = async (payload: Payload, title: string, creator: string, data: Doc = {}) =>
  String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator, youtubeId: videoId(`t${++n}`), title: `Made-up ${title}`, kind: 'care', passedRules: true, source: 'api', publishedAt: new Date(Date.UTC(2026, 5, n)).toISOString(), ...data } as never })).id)

/** Every kind of video the tabs have to place, on site A, with one on site B. */
async function seed(payload: Payload, withTopics = false) {
  const ids: Record<string, string> = {}
  if (withTopics) ids.t1 = String((await payload.create({ collection: 'taxa', data: { name: 'Madeupus one' } as never })).id)
  const topic = (state: string) => (withTopics ? { species: [ids.t1], speciesState: state } : {})
  const c = await mkCreator(payload, 'alpha')
  await mkVideo(payload, 'care one', c, topic('auto'))
  await mkVideo(payload, 'care two', c)
  await mkVideo(payload, 'profile', c, { kind: 'species-profile' })
  await mkVideo(payload, 'build', c, { kind: 'build', ...topic('approved') })
  await mkVideo(payload, 'vlog chosen', c, { kind: 'vlog', passedRules: false, choice: 'show' })
  await mkVideo(payload, 'untyped chosen', c, { kind: null, passedRules: false, choice: 'show' })
  ids.diaryYes = await mkVideo(payload, 'diary yes', c, { kind: 'diary', passedRules: false, hiddenReason: suggestedReason('diary'), choice: 'show' })
  ids.diaryWaiting = await mkVideo(payload, 'diary waiting', c, { kind: 'diary', passedRules: false, hiddenReason: suggestedReason('diary') })
  await mkVideo(payload, 'care hidden', c, { choice: 'hide' })
  await mkVideo(payload, 'build hidden', c, { kind: 'build', choice: 'hide' })
  const picked = await mkCreator(payload, 'picked', { videosDefault: 'picked' })
  await mkVideo(payload, 'care waiting', picked)
  const b = await mkCreator(payload, 'beta', { tenant: 'B' })
  await mkVideo(payload, 'beta care', b, { tenant: 'B' })
  await mkVideo(payload, 'beta build', b, { tenant: 'B', kind: 'build' })
  return ids
}

describe('with Featured, an own-tab kind and a suggested kind', () => {
  let payload: Payload
  let ids: Record<string, string>
  let member: Person, curator: Person, staff: Person, admin: Person, staffB: Person
  const list = async (input: Doc = {}, site = 'A', p: Person | null = null) => listVideos(await reqOf(payload, p, site), input)

  beforeAll(async () => {
    payload = (await startPayload((o) => ({ ...o, ...TABS, topics }), TAXA)).payload
    member = await person(payload, 'A')
    curator = await person(payload, 'A', 'curator')
    staff = await person(payload, 'A', 'staff')
    admin = await person(payload, 'A', 'admin')
    staffB = await person(payload, 'B', 'staff')
    ids = await seed(payload, true)
  })
  afterAll(() => stopHarness(payload))

  it('the first tab is Featured: only its kinds, and nothing a curator chose from outside them', async () => {
    const r = (await list()) as Doc
    expect(titles(r)).toEqual(['care one', 'care two'])
    expect(r).toMatchObject({ featured: true, kind: null, total: 2 })
  })

  it('the tabs, in order, each with the count a visitor would see on it', async () => {
    const r = (await list()) as Doc
    expect(r.tabs).toEqual([
      { kind: null, label: null, count: 2 },
      { kind: 'care', label: 'Care', count: 2 },
      { kind: 'species-profile', label: 'Species profile', count: 1 },
      { kind: 'build', label: 'Build', count: 1 },
      { kind: 'diary', label: 'Diary', count: 1 },
    ])
    // `kinds` keeps its old meaning: the shown kinds.
    expect(r.kinds.map((k: Doc) => k.value)).toEqual(['care', 'species-profile', 'build'])
    // The counts match what each tab lists, whichever tab is open.
    for (const tab of r.tabs as Doc[]) {
      const on = (await list({ kind: tab.kind })) as Doc
      expect(on.total, String(tab.kind)).toBe(tab.count)
      expect(on.tabs).toEqual(r.tabs)
    }
  })

  it('an own-tab kind shows in its own tab and in no other', async () => {
    const seen: Record<string, string[]> = {}
    for (const kind of [null, 'care', 'species-profile', 'build', 'diary', 'vlog']) seen[String(kind)] = titles(await list({ kind }))
    expect(seen).toEqual({ null: ['care one', 'care two'], care: ['care one', 'care two'], 'species-profile': ['profile'], build: ['build'], diary: ['diary yes'], vlog: ['vlog chosen'] })
    for (const [tab, got] of Object.entries(seen)) {
      if (tab !== 'build') expect(got, tab).not.toContain('build')
      if (tab !== 'diary') expect(got, tab).not.toContain('diary yes')
    }
  })

  it('a suggested kind stays hidden until a curator’s yes, then shows only in its own tab', async () => {
    expect(titles(await list({ kind: 'diary' }))).toEqual(['diary yes'])
    expect(JSON.stringify(await list())).not.toContain('diary waiting')
    await reviewVideo(payload, { req: await reqOf(payload, curator, 'A'), id: ids.diaryWaiting!, choice: 'show' })
    expect(titles(await list({ kind: 'diary' }))).toEqual(['diary waiting', 'diary yes'])
    expect(titles(await list())).toEqual(['care one', 'care two'])
    expect(counts(await list())).toMatchObject({ first: 2, diary: 2 })
    // Hidden again by an editor, it leaves the tab.
    await payload.update({ collection: 'videos', id: ids.diaryWaiting!, data: { choice: 'hide' } as never })
    expect(titles(await list({ kind: 'diary' }))).toEqual(['diary yes'])
  })

  it('hidden and waiting videos are in no tab and no count, and each site has its own', async () => {
    const all = JSON.stringify([await list(), await list({ kind: 'care' }), await list({ kind: 'build' })])
    for (const t of ['care hidden', 'build hidden', 'care waiting', 'beta']) expect(all).not.toContain(t)
    const b = (await list({}, 'B')) as Doc
    expect(titles(b)).toEqual(['beta care'])
    expect(counts(b)).toEqual({ first: 1, care: 1, 'species-profile': 0, build: 1, diary: 0 })
    expect(titles(await list({ kind: 'build' }, 'B'))).toEqual(['beta build'])
    // No site: nothing, and every count is zero.
    const none = (await listVideos(await reqOf(payload, null))) as Doc
    expect(none.videos).toEqual([])
    expect(Object.values(counts(none))).toEqual([0, 0, 0, 0, 0])
  })

  it('is the same for a member, a curator, an editor, an admin and another site’s staff as for a visitor', async () => {
    for (const input of [{}, { kind: 'build' }, { kind: 'diary' }]) {
      const seen = await list(input)
      for (const p of [member, curator, staff, admin, staffB]) expect(await list(input, 'A', p)).toEqual(seen)
    }
  })

  it('a topic’s list keeps every kind on its first tab, with counts for that topic', async () => {
    const r = (await list({ topic: ids.t1 })) as Doc
    expect(titles(r)).toEqual(['build', 'care one'])
    expect(counts(r)).toEqual({ first: 2, care: 1, 'species-profile': 0, build: 1, diary: 0 })
    expect(titles(await list({ topic: ids.t1, kind: 'build' }))).toEqual(['build'])
  })

  it('a kind that isn’t one of the site’s kinds is still refused', async () => {
    for (const kind of ['nonsense', { in: ['build'] }, ['build']]) expect(await list({ kind })).toMatchObject({ error: { code: 'badInput' } })
  })
})

describe('with only an own-tab kind', () => {
  let payload: Payload
  beforeAll(async () => {
    payload = (await startPayload((o) => ({ ...o, kinds: ALL_KINDS, ownTabKinds: ['build'] }))).payload
    await seed(payload)
  })
  afterAll(() => stopHarness(payload))

  it('the first tab is every video a visitor may see except that kind, untyped ones included', async () => {
    const r = (await listVideos(await reqOf(payload, null, 'A'))) as Doc
    expect(titles(r)).toEqual(['care one', 'care two', 'diary yes', 'profile', 'untyped chosen', 'vlog chosen'])
    expect(r.featured).toBe(false)
    expect(counts(r)).toEqual({ first: 6, care: 2, 'species-profile': 1, build: 1 })
    expect(titles(await listVideos(await reqOf(payload, null, 'A'), { kind: 'build' }))).toEqual(['build'])
  })
})

describe('with none of the three set', () => {
  let payload: Payload
  beforeAll(async () => {
    payload = (await startPayload((o) => ({ ...o, kinds: ALL_KINDS }))).payload
    await seed(payload)
  })
  afterAll(() => stopHarness(payload))

  it('the first tab is every video a visitor may see, as before, and a diary video waits for nobody', async () => {
    const r = (await listVideos(await reqOf(payload, null, 'A'))) as Doc
    expect(titles(r)).toEqual(['build', 'care one', 'care two', 'diary yes', 'profile', 'untyped chosen', 'vlog chosen'])
    expect(r.featured).toBe(false)
    expect(counts(r)).toEqual({ first: 7, care: 2, 'species-profile': 1, build: 1 })
    const curator = await person(payload, 'A', 'curator')
    // Only the picked creator's video waits: the marked diary video isn't of a suggested kind here.
    expect(await reviewQueueCount(payload, { req: await reqOf(payload, curator, 'A') })).toBe(1)
  })
})

describe('a suggested kind, through the sync and the review queue', () => {
  const KEY = 'made-up-api-key-123456'
  const yt = fakeYoutube()
  const classify: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, { kind: /diary/i.test(v.title) ? 'diary' : /vlog/i.test(v.title) ? 'vlog' : 'care' }]))
  let payload: Payload
  let curator: Person, curatorB: Person
  const stored = async (creator: string) => new Map(((await payload.find({ collection: 'videos', where: { creator: { equals: creator } }, pagination: false, depth: 0 })).docs as unknown as Doc[]).map((d) => [d.title, d]))
  const queue = async (p: Person, site = 'A') => (((await reviewQueue(await reqOf(payload, p, site))) as Doc).rows as Doc[]).map((r) => r.title).sort()

  beforeAll(async () => {
    payload = (await startPayload((o) => ({ ...o, ...TABS, enabled: () => true, classify, youtube: { apiKey: () => KEY, fetch: (...a) => yt.fetch(...a), sleep: async () => undefined, dailyUnitCap: 500 } }))).payload
    curator = await person(payload, 'A', 'curator')
    curatorB = await person(payload, 'B', 'curator')
  })
  afterAll(() => stopHarness(payload))

  it('the sync hides it and marks it, under a rules creator and a picked one, and it waits in the queue', async () => {
    const [chRules, chPicked] = [channelId('tabrules'), channelId('tabpicked')]
    yt.addChannel(chRules, '@tabrules')
    yt.addChannel(chPicked, '@tabpicked')
    for (const [ch, tag] of [[chRules, 'r'], [chPicked, 'p']] as const) {
      yt.upload(ch, { id: videoId(`${tag}diary`), title: `Made-up ${tag} diary day` })
      yt.upload(ch, { id: videoId(`${tag}care`), title: `Made-up ${tag} care guide` })
      yt.upload(ch, { id: videoId(`${tag}vlog`), title: `Made-up ${tag} vlog` })
      yt.upload(ch, { id: videoId(`${tag}live`), title: `Made-up ${tag} diary stream`, live: true })
    }
    const rules = await mkCreator(payload, 'tabrules')
    const picked = await mkCreator(payload, 'tabpicked', { videosDefault: 'picked' })
    await syncCreator(payload, rules)
    await syncCreator(payload, picked)
    const r = await stored(rules)
    expect(r.get('Made-up r diary day')).toMatchObject({ kind: 'diary', shown: false, passedRules: false, hiddenReason: 'Suggested: diary' })
    expect(r.get('Made-up r care guide')).toMatchObject({ kind: 'care', shown: true, hiddenReason: null })
    expect(r.get('Made-up r vlog')).toMatchObject({ kind: 'vlog', shown: false, hiddenReason: 'Type: vlog' })
    // A rule still hides first: a live stream never reaches the classifier or the queue.
    expect(r.get('Made-up r diary stream')).toMatchObject({ shown: false, hiddenReason: 'Rule: live stream' })
    expect((await stored(picked)).get('Made-up p diary day')).toMatchObject({ kind: 'diary', shown: false, hiddenReason: 'Suggested: diary' })

    expect(await queue(curator)).toEqual(['Made-up p care guide', 'Made-up p diary day', 'Made-up r diary day'])
    expect(await reviewQueueCount(payload, { req: await reqOf(payload, curator, 'A') })).toBe(3)
    // Another site's curator sees none of it.
    expect(await queue(curatorB, 'B')).toEqual([])
    expect(await reviewQueueCount(payload, { req: await reqOf(payload, curatorB, 'B') })).toBe(0)

    // Nothing of it is public yet.
    const grid = (await listVideos(await reqOf(payload, null, 'A'))) as Doc
    expect(titles(grid)).toEqual(['r care guide'])
    expect(counts(grid)).toMatchObject({ first: 1, diary: 0 })
    expect(((await listVideos(await reqOf(payload, null, 'A'), { kind: 'diary' })) as Doc).videos).toEqual([])

    // A curator's yes shows it in its own tab only, and takes it out of the queue. A no takes it out too.
    await reviewVideo(payload, { req: await reqOf(payload, curator, 'A'), id: String(r.get('Made-up r diary day')!.id), choice: 'show' })
    await reviewVideo(payload, { req: await reqOf(payload, curator, 'A'), id: String((await stored(picked)).get('Made-up p diary day')!.id), choice: 'hide' })
    expect(titles(await listVideos(await reqOf(payload, null, 'A'), { kind: 'diary' }))).toEqual(['r diary day'])
    expect(titles(await listVideos(await reqOf(payload, null, 'A')))).toEqual(['r care guide'])
    expect(await queue(curator)).toEqual(['Made-up p care guide'])

    // Another sync leaves the curator's answers alone.
    await syncCreator(payload, rules)
    expect((await stored(rules)).get('Made-up r diary day')).toMatchObject({ shown: true, choice: 'show' })
    expect(titles(await listVideos(await reqOf(payload, null, 'A'), { kind: 'diary' }))).toEqual(['r diary day'])
  })

  it('a video a curator moved to another kind stops waiting as a suggestion', async () => {
    const c = await mkCreator(payload, 'tabmoved')
    const id = await mkVideo(payload, 'moved', c, { kind: 'diary', passedRules: false, hiddenReason: suggestedReason('diary') })
    expect(await queue(curator)).toContain('Made-up moved')
    await payload.update({ collection: 'videos', id, data: { kind: 'vlog' } as never })
    expect(await queue(curator)).not.toContain('Made-up moved')
  })
})

describe('the three options', () => {
  const config = { collections: [] } as unknown as Config
  const base = () => ({ scope: { sitesFor: () => [], isAdmin: () => false }, enabled: () => false, kinds: ALL_KINDS, shownKinds: ['care', 'species-profile', 'build'] })

  it('left out, nothing changes: no Featured, no own tabs, nothing suggested', () => {
    const o = checkOptions(base(), config)
    expect(o).toMatchObject({ featuredKinds: [], ownTabKinds: [], suggestedKinds: [] })
    expect(tabWhere(o)).toEqual({})
    expect(tabsOf(o).map((k) => k.value)).toEqual(['care', 'species-profile', 'build'])
  })

  it('a suggested kind gets a tab of its own, and the tabs follow the order of `kinds`', () => {
    const o = checkOptions({ ...base(), ...TABS, ownTabKinds: ['vlog', 'build', 'vlog'] }, config)
    expect(o).toMatchObject({ featuredKinds: ['care'], ownTabKinds: ['vlog', 'build', 'diary'], suggestedKinds: ['diary'] })
    expect(tabsOf(o).map((k) => k.value)).toEqual(['care', 'species-profile', 'build', 'vlog', 'diary'])
    expect(tabWhere(o)).toEqual({ kind: { in: ['care'] } })
    expect(tabWhere(o, null)).toEqual({ kind: { in: ['care'] } })
    expect(tabWhere(o, 'build')).toEqual({ kind: { equals: 'build' } })
    expect(tabWhere(checkOptions({ ...base(), ownTabKinds: ['build'] }, config))).toEqual({ or: [{ kind: { not_in: ['build'] } }, { kind: { exists: false } }] })
  })

  it('a value outside `kinds`, or one that isn’t a list, stops startup', () => {
    for (const name of ['featuredKinds', 'ownTabKinds', 'suggestedKinds']) {
      for (const bad of [['nonsense'], ['care', 'nonsense'], 'care', { care: true }, [7], [null]]) expect(() => checkOptions({ ...base(), [name]: bad } as never, config), `${name} ${JSON.stringify(bad)}`).toThrow(new RegExp(name))
    }
  })

  it('a suggested kind that’s also shown, or a Featured kind with a tab of its own, stops startup', () => {
    expect(() => checkOptions({ ...base(), suggestedKinds: ['care'] }, config)).toThrow(/suggestedKinds/)
    expect(() => checkOptions({ ...base(), featuredKinds: ['care', 'build'], ownTabKinds: ['build'] }, config)).toThrow(/featuredKinds/)
    expect(() => checkOptions({ ...base(), featuredKinds: ['diary'], suggestedKinds: ['diary'] }, config)).toThrow(/featuredKinds/)
    // A shown kind may have a tab of its own, and Featured may name a kind that isn't shown by the rules.
    expect(() => checkOptions({ ...base(), ownTabKinds: ['build'], featuredKinds: ['care', 'vlog'] }, config)).not.toThrow()
  })
})
