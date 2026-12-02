import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { makeSafeGet, syncCreator, syncDue, YOUTUBE_IMAGE_HOSTS, type ClassifyHook, type PlaylistsOptions } from '../src/index.js'
import { fakeHttps, PNG, type FakeHttps } from './fakeHttps.js'
import { fakeYoutube, type FakeYoutube } from './fakeYoutube.js'
import { as, channelId, person, startPayload, stopHarness, videoId, type Person } from './harness.js'

// Cases a host that syncs a Watch-style list with this plugin will lean on, written down after comparing the plugin's
// suite with a host's own sync tests. Each one is about what the plugin does for any host. Made-up channels, videos,
// playlists and covers only; the network and YouTube are fakes.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let yt: FakeYoutube
let net: FakeHttps
let curator: Person
const state: { enabled: unknown; key: string | null; sleeps: number[] } = { enabled: true, key: 'made-up-api-key-123456', sleeps: [] }

const classify: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, { kind: 'care' }]))
const day = (d: number) => new Date(Date.UTC(2026, 10, 1 + d, 12))
let n = 0
const creator = async (data: Doc = {}) =>
  String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${++n}`, videosDefault: 'rules', channels: [{ handle: `@made-up-${n}` }], ...data } as never })).id)
const creatorDoc = async (id: string) => (await payload.findByID({ collection: 'creators', id, depth: 0, overrideAccess: true })) as unknown as Doc
const videosOf = async (id: string) =>
  (await payload.find({ collection: 'videos', where: { creator: { equals: id } }, pagination: false, depth: 0, overrideAccess: true })).docs as unknown as Doc[]
const byYt = (docs: Doc[]) => new Map(docs.map((d) => [d.youtubeId, d]))
const clearUsage = () => payload.delete({ collection: 'playlists-usage', where: { id: { exists: true } }, overrideAccess: true })

beforeAll(async () => {
  yt = fakeYoutube()
  net = fakeHttps()
  const h = await startPayload(
    (o): PlaylistsOptions => ({
      ...o,
      enabled: () => state.enabled as boolean,
      classify,
      youtube: { apiKey: () => state.key, fetch: (...a) => yt.fetch(...a), sleep: async (ms) => void state.sleeps.push(ms), dailyUnitCap: 5000 },
      shows: { media: { collection: 'media' }, coverHosts: [...YOUTUBE_IMAGE_HOSTS], get: makeSafeGet(net.deps) },
    }),
    {
      collections: [
        {
          slug: 'media',
          upload: { disableLocalStorage: true },
          access: { read: () => true },
          fields: [
            { name: 'alt', type: 'text' },
            { name: 'tenant', type: 'text' },
          ],
        },
      ],
    },
  )
  payload = h.payload
  curator = await person(payload, 'A', 'curator')
})
afterAll(() => stopHarness(payload))
beforeEach(async () => {
  state.enabled = true
  state.key = 'made-up-api-key-123456'
  state.sleeps.length = 0
  yt.reset()
  yt.failNext.length = 0
  net.reset()
  await clearUsage()
})

describe('what the sync reads from the channel and its playlists', () => {
  it('fills a creator’s avatar and bio from the channel once, and never over what a person typed', async () => {
    const ch = channelId('details')
    yt.addChannel(ch, '@details', 'Made-up Details')
    yt.upload(ch, { id: videoId('dt1'), title: 'Made-up care' })
    const blank = await creator({ channels: [{ handle: '@details' }] })
    await syncCreator(payload, blank)
    expect(await creatorDoc(blank)).toMatchObject({ avatar: `https://yt3.ggpht.com/${ch}`, bio: 'About Made-up Details' })

    const typed = await creator({ bio: 'Made-up own bio', avatar: 'https://yt3.ggpht.com/made-up-own', channels: [{ handle: '@details' }] })
    await syncCreator(payload, typed)
    expect(await creatorDoc(typed)).toMatchObject({ avatar: 'https://yt3.ggpht.com/made-up-own', bio: 'Made-up own bio' })
  })

  it('stores a rule playlist as its ID, with its title read from YouTube', async () => {
    const ch = channelId('ruletitle')
    yt.addChannel(ch, '@ruletitle')
    yt.upload(ch, { id: videoId('rt1'), title: 'Made-up care' })
    yt.playlist('PLtitled', 'Made-up titled list', [videoId('rt1')])
    const id = await creator({ channels: [{ handle: '@ruletitle', playlists: [{ playlist: 'https://www.youtube.com/playlist?list=PLtitled', rule: 'exclude' }] }] })
    await syncCreator(payload, id)
    const row = ((await creatorDoc(id)).channels as Doc[])[0]!.playlists[0]
    expect(row).toMatchObject({ playlist: 'PLtitled', title: 'Made-up titled list', rule: 'exclude' })
  })

  it('names a show row with no name from the channel’s playlist list, and keeps a name a person typed', async () => {
    const ch = channelId('names')
    yt.addChannel(ch, '@names')
    yt.playlist('PLnamed00001', 'From YouTube', [], { channel: ch })
    yt.playlist('PLblank00001', 'Blank Gets This', [], { channel: ch })
    const id = await creator({ channels: [{ handle: '@names', channelId: ch }], shows: [{ playlist: 'PLnamed00001', name: 'Our name' }, { playlist: 'PLblank00001' }] })
    await syncCreator(payload, id, { now: day(0) })
    expect(((await creatorDoc(id)).shows as Doc[]).map((s) => s.name)).toEqual(['Our name', 'Blank Gets This'])
  })

  it('keeps a cover from a host other than YouTube’s out of a found show, and drops one written by hand', async () => {
    const ch = channelId('tracker')
    yt.addChannel(ch, '@tracker')
    yt.playlist('PLtrack', 'Made-up tracked pod', [], { channel: ch, podcast: true, cover: 'https://tracker.example.test/p.gif' })
    const id = await creator({ channels: [{ handle: '@tracker', channelId: ch }] })
    await syncCreator(payload, id, { now: day(0) })
    const rows = (await creatorDoc(id)).shows as Doc[]
    expect(rows).toHaveLength(1)
    expect(rows[0]!.logo ?? null).toBeNull()
    expect(rows[0]!.coverUpload ?? null).toBeNull()
    expect(net.requests).toEqual([])
    // Written by hand it isn't kept either: the field drops a link that isn't on YouTube's image hosts.
    await payload.update({ collection: 'creators', id, data: { shows: [{ playlist: 'PLtrack', logo: 'https://tracker.example.test/p.gif' }] } as never, overrideAccess: true })
    expect(((await creatorDoc(id)).shows as Doc[])[0]!.logo ?? null).toBeNull()
  })

  it('fetches a stored cover again when its media record is gone', async () => {
    const ch = channelId('covergone')
    const cover = 'https://yt3.googleusercontent.com/made-up-gone-cover'
    yt.addChannel(ch, '@covergone')
    yt.playlist('PLgone0001', 'Made-up gone cover', [], { channel: ch, podcast: true, cover })
    net.answer(cover, { type: 'image/png', body: PNG })
    const id = await creator({ channels: [{ handle: '@covergone', channelId: ch }] })
    await syncCreator(payload, id, { now: day(0), full: true })
    const first = ((await creatorDoc(id)).shows as Doc[])[0]!.coverUpload
    expect(first).toBeTruthy()
    await payload.delete({ collection: 'media', id: String(first), overrideAccess: true })
    net.reset()
    net.answer(cover, { type: 'image/png', body: PNG })
    await syncCreator(payload, id, { now: day(1), full: true })
    const second = ((await creatorDoc(id)).shows as Doc[])[0]!.coverUpload
    expect(second).toBeTruthy()
    expect(String(second)).not.toBe(String(first))
    expect(net.requests.map((r) => r.url).filter((u) => !u.endsWith('/robots.txt'))).toEqual([cover])
  })
})

describe('a creator’s history and the runs after it', () => {
  it('reads a long history in slices under a small budget, never stores a video twice, and keeps going on the next run', async () => {
    const ch = channelId('slices')
    yt.addChannel(ch, '@slices')
    for (let i = 1; i <= 9; i++) yt.upload(ch, { id: videoId(`sl${i}`), title: `Made-up care ${i}` })
    const id = await creator({ channels: [{ handle: '@slices' }] })
    const first = await syncCreator(payload, id, { now: day(0), budget: 4 })
    expect(first.added).toBe(4)
    const second = await syncCreator(payload, id, { now: day(1), budget: 50 })
    const stored = await videosOf(id)
    expect(stored).toHaveLength(9)
    expect(new Set(stored.map((v) => v.youtubeId)).size).toBe(9)
    expect(first.added + second.added).toBe(9)
    const again = await syncCreator(payload, id, { now: day(2), budget: 50 })
    expect(again.added).toBe(0)
    expect(await videosOf(id)).toHaveLength(9)
  })

  it('finds an old video that became public later only on a full read', async () => {
    const ch = channelId('oldpublic')
    yt.addChannel(ch, '@oldpublic')
    yt.upload(ch, { id: videoId('old1'), title: 'Made-up old care', gone: true })
    for (let i = 1; i <= 20; i++) yt.upload(ch, { id: videoId(`np${i}`), title: `Made-up care ${i}` })
    const id = await creator({ channels: [{ handle: '@oldpublic' }] })
    await syncCreator(payload, id, { now: day(0) })
    expect(await videosOf(id)).toHaveLength(20)
    yt.video(videoId('old1'))!.gone = false
    await syncCreator(payload, id, { now: day(1) })
    expect(byYt(await videosOf(id)).has(videoId('old1'))).toBe(false)
    await syncCreator(payload, id, { now: day(2), full: true })
    expect(byYt(await videosOf(id)).get(videoId('old1'))).toMatchObject({ title: 'Made-up old care', shown: true })
  })

  it('goes ahead past a lock older than the lock time, frees it, and records when the re-check and full read happened', async () => {
    const ch = channelId('stalelock')
    yt.addChannel(ch, '@stalelock')
    yt.upload(ch, { id: videoId('stl1'), title: 'Made-up care' })
    const id = await creator({ channels: [{ handle: '@stalelock' }] })
    const model = (payload.db as unknown as { collections: Record<string, { updateOne: (f: object, u: object) => Promise<unknown> }> }).collections.creators!
    const now = day(0)
    await model.updateOne({ _id: id }, { $set: { syncingSince: new Date(now.getTime() - 60_000) } })
    expect((await syncCreator(payload, id, { now })).skipped).toBe('busy')
    await model.updateOne({ _id: id }, { $set: { syncingSince: new Date(now.getTime() - 20 * 60_000) } })
    const r = await syncCreator(payload, id, { now, full: true })
    expect(r.skipped).toBeUndefined()
    const doc = await creatorDoc(id)
    expect(doc.syncingSince ?? null).toBeNull()
    expect(new Date(doc.lastRecheckAt).toISOString()).toBe(now.toISOString())
    expect(new Date(doc.lastFullSyncAt).toISOString()).toBe(now.toISOString())
  })

  it('a curator’s Always hide takes a video off the list and locks it, and the next sync leaves it', async () => {
    const ch = channelId('alwayshide')
    yt.addChannel(ch, '@alwayshide')
    yt.upload(ch, { id: videoId('ah1'), title: 'Made-up care' })
    const id = await creator({ channels: [{ handle: '@alwayshide' }] })
    await syncCreator(payload, id, { now: day(0) })
    const [v] = await videosOf(id)
    expect(v).toMatchObject({ shown: true })
    const hidden = (await payload.update({ collection: 'videos', id: v!.id, data: { choice: 'hide' } as never, ...as(curator) })) as unknown as Doc
    expect([hidden.shown, hidden.choice, hidden.locked]).toEqual([false, 'hide', true])
    await syncCreator(payload, id, { now: day(1), full: true })
    expect((await videosOf(id))[0]).toMatchObject({ shown: false, choice: 'hide', locked: true })
  })
})

describe('the run for every creator that is due', () => {
  const dueAt = new Date('2026-11-11T20:30:00Z')

  it('a creator whose sync fails says why, is let go of, and doesn’t stop the others', async () => {
    // Earlier cases' creators would take the failures first: set them aside.
    await payload.db.collections.creators!.updateMany({}, { $set: { doNotFeature: true } })
    const bad = channelId('syncbad')
    const good = channelId('syncgood')
    yt.addChannel(bad, '@syncbad')
    yt.addChannel(good, '@syncgood')
    yt.upload(good, { id: videoId('sg1'), title: 'Made-up care' })
    const badId = await creator({ channels: [{ handle: '@syncbad' }], lastSyncedAt: null })
    const goodId = await creator({ channels: [{ handle: '@syncgood' }], lastSyncedAt: '2026-01-01T00:00:00Z' })
    // The first creator due is the one never synced, and YouTube fails it three times (the first try and two retries).
    for (let i = 0; i < 3; i++) yt.failNext.push({ status: 500, reason: 'backendError' })
    const r = await syncDue(payload, { now: dueAt })
    expect(r.due).toBe(2)
    const b = await creatorDoc(badId)
    expect(String(b.syncNote)).toMatch(/Sync stopped/)
    expect(b.syncingSince ?? null).toBeNull()
    expect(await videosOf(goodId)).toHaveLength(1)
    expect(new Date((await creatorDoc(goodId)).lastSyncedAt).getTime()).toBeGreaterThan(new Date('2026-11-01').getTime())
  })

  // Found by comparing with a host's own hourly run: the plugin stamps `lastSyncedAt` even when the sync stopped on an
  // error, so a failed creator counts as synced for the day and isn't retried until it is due again. A host that wants
  // a retry next hour needs a separate time of the last try, which is a design change, so this stays skipped.
  it.skip('a creator whose sync failed is not counted as synced, and is tried again after the ones not tried since', async () => {
    await payload.db.collections.creators!.updateMany({}, { $set: { doNotFeature: true } })
    const bad = channelId('retrybad')
    yt.addChannel(bad, '@retrybad')
    const badId = await creator({ channels: [{ handle: '@retrybad' }], lastSyncedAt: null })
    for (let i = 0; i < 3; i++) yt.failNext.push({ status: 500, reason: 'backendError' })
    await syncDue(payload, { now: dueAt })
    expect((await creatorDoc(badId)).lastSyncedAt ?? null).toBeNull()
  })

  // Not built in the plugin yet. The Data API client has no time limit of its own (a host can pass a `fetch` that has
  // one), so a call that never answers holds the run, and the classifier gets no show name with an episode.
  it.todo('a YouTube call that never answers ends as an ordinary failure, and the other creators are still synced')
  it.todo('the classifier is told which podcast or show an episode belongs to')
})

describe('title rules, through the sync', () => {
  let p2: Payload
  let yt2: FakeYoutube
  let curator2: Person
  const typed: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, { kind: /diary/i.test(v.title) ? 'diary' : 'care' }]))
  const mk = async (data: Doc) =>
    String((await p2.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${++n}`, videosDefault: 'rules', ...data } as never })).id)
  const ofCreator = async (id: string) =>
    new Map(((await p2.find({ collection: 'videos', where: { creator: { equals: id } }, pagination: false, depth: 0, overrideAccess: true })).docs as unknown as Doc[]).map((d) => [d.youtubeId, d]))
  const logOf = async (id: string) => (await p2.find({ collection: 'playlists-rule-log', where: { creator: { equals: id } }, pagination: false, depth: 0, overrideAccess: true })).docs as unknown as Doc[]

  beforeAll(async () => {
    yt2 = fakeYoutube()
    const h = await startPayload((o) => ({
      ...o,
      kinds: [...(o.kinds ?? []), { label: 'Diary', value: 'diary' }],
      suggestedKinds: ['diary'],
      classify: typed,
      youtube: { apiKey: () => state.key, fetch: (...a) => yt2.fetch(...a), sleep: async () => {} },
    }))
    p2 = h.payload
    curator2 = await person(p2, 'A', 'curator')
  })
  afterAll(() => stopHarness(p2))

  // The sync's title step shows only a video that passed the rules, and a suggested kind doesn't pass: it waits for a
  // curator's yes (covered in tabs.test.ts) even when a saved rule matches its title. A host whose own sync let a rule
  // show a suggested kind finds this different. Whether the plugin should follow it is a design question, so the case
  // stays skipped.
  it.skip('a suggested kind stays hidden at a sync unless a saved rule matches', async () => {
    const ch = channelId('suggested')
    yt2.addChannel(ch, '@suggested')
    yt2.upload(ch, { id: videoId('sg1'), title: 'Made-up diary: a plain day' })
    yt2.upload(ch, { id: videoId('sg2'), title: 'Made-up diary: Sunday with the hatchlings' })
    yt2.upload(ch, { id: videoId('sg3'), title: 'Made-up channel news' })
    const id = await mk({ videosDefault: 'picked', channels: [{ handle: '@suggested' }], titleRules: [{ pattern: 'Sunday*hatchlings', enabled: true }] })
    await syncCreator(p2, id)
    const got = await ofCreator(id)
    expect(got.get(videoId('sg1'))).toMatchObject({ shown: false, kind: 'diary', hiddenReason: 'Suggested: diary' })
    expect(got.get(videoId('sg2'))).toMatchObject({ shown: true, kind: 'diary', ruleShown: true })
    expect(got.get(videoId('sg3'))).toMatchObject({ shown: false, kind: 'care' })
  })

  it('stops showing new matches once a rule is off or deleted, and keeps what it already showed', async () => {
    const ch = channelId('ruleoff')
    yt2.addChannel(ch, '@ruleoff')
    yt2.upload(ch, { id: videoId('ro1'), title: 'Made-up care Ep. 1' })
    const id = await mk({ videosDefault: 'picked', channels: [{ handle: '@ruleoff' }], titleRules: [{ pattern: 'Ep. *', enabled: true }] })
    await syncCreator(p2, id, { now: day(0) })
    expect((await ofCreator(id)).get(videoId('ro1'))!.shown).toBe(true)
    const rule = (((await p2.findByID({ collection: 'creators', id, overrideAccess: true, depth: 0 })) as unknown as Doc).titleRules as Doc[])[0]!
    await p2.update({ collection: 'creators', id, data: { titleRules: [{ ...rule, enabled: false }] } as never, overrideAccess: true })
    yt2.upload(ch, { id: videoId('ro2'), title: 'Made-up care Ep. 2' })
    await syncCreator(p2, id, { now: day(1), full: true })
    await p2.update({ collection: 'creators', id, data: { titleRules: [] } as never, overrideAccess: true })
    yt2.upload(ch, { id: videoId('ro3'), title: 'Made-up care Ep. 3' })
    await syncCreator(p2, id, { now: day(2), full: true })
    const got = await ofCreator(id)
    expect([videoId('ro1'), videoId('ro2'), videoId('ro3')].map((k) => got.get(k)!.shown)).toEqual([true, false, false])
    expect(await logOf(id)).toHaveLength(1)
  })

  it('lets Always hide beat a rule, and a rule show a video of a creator whose videos wait for a curator', async () => {
    const ch = channelId('hidebeats')
    yt2.addChannel(ch, '@hidebeats')
    yt2.upload(ch, { id: videoId('hb1'), title: 'Made-up Tortoise Tuesday care' })
    yt2.upload(ch, { id: videoId('hb2'), title: 'Made-up plain care' })
    const id = await mk({ videosDefault: 'picked', channels: [{ handle: '@hidebeats' }], titleRules: [{ pattern: 'Tortoise Tuesday', enabled: true }] })
    await syncCreator(p2, id, { now: day(0) })
    const visible = async () =>
      ((await p2.find({ collection: 'videos', ...as(null, 'A'), where: { creator: { equals: id } }, pagination: false })).docs as unknown as Doc[]).map((d) => d.title)
    expect(await visible()).toEqual(['Made-up Tortoise Tuesday care'])
    const v = (await ofCreator(id)).get(videoId('hb1'))!
    await p2.update({ collection: 'videos', id: String(v.id), data: { choice: 'hide' } as never, ...as(curator2) })
    expect(await visible()).toEqual([])
    await syncCreator(p2, id, { now: day(1), full: true })
    expect(await visible()).toEqual([])
  })
})
