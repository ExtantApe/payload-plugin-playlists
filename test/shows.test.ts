import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { checkOptions, displayOf, makeSafeGet, showOfVideo, showsOf, syncCreator, YOUTUBE_IMAGE_HOSTS, type ClassifyHook, type PlaylistsOptions } from '../src/index.js'
import { getCreator, getVideo, listCreators, listVideos, MESSAGES } from '../src/server/index.js'
import { fakeHttps, PNG, type FakeHttps } from './fakeHttps.js'
import { fakeYoutube, type FakeYoutube } from './fakeYoutube.js'
import { as, channelId, person, startPayload, stopHarness, videoId, type Harness, type Person } from './harness.js'
import { networkCalls } from './setup.js'
import { HELD_FOR_SHOWS, SHOW_PAGES } from '../src/sync.js'

// Podcasts and shows: how each is displayed, what the public lists hold, who may change a show, how the sync finds
// podcasts, and how covers are stored. Made-up creators, playlists, feeds and images; the network is a fake.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let rest: Harness['rest']
let yt: FakeYoutube
let net: FakeHttps
const state: { enabled: unknown; display: unknown } = { enabled: true, display: undefined }
let curator: Person, staff: Person, curatorB: Person, admin: Person
const ids: Record<string, string> = {}

const classify: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, { kind: 'care' }]))
const reqOf = (p: Person | null, site: string) => createLocalReq({ user: (p ?? undefined) as never, context: { site } }, payload)
const visitor = (site = 'A') => reqOf(null, site)
const titles = (r: unknown) => ((r as Doc).videos as Doc[]).map((v) => v.title).sort()
const creatorDoc = async (id: string) => (await payload.findByID({ collection: 'creators', id, depth: 0, overrideAccess: true })) as unknown as Doc
const media = async (site: string, name = 'made-up') =>
  String((await payload.create({ collection: 'media', data: { tenant: site, alt: name } as never, file: { data: PNG, mimetype: 'image/png', name: `${name}.png`, size: PNG.length }, overrideAccess: true })).id)
const update = (id: string, data: Doc, p: Person | null, site = 'A') => payload.update({ collection: 'creators', id, data: data as never, depth: 0, ...as(p, site) }) as unknown as Promise<Doc>

let n = 0
const creator = async (name: string, data: Doc = {}, site = 'A') =>
  String((await payload.create({ collection: 'creators', data: { tenant: site, name, videosDefault: 'rules', channels: [{ handle: `@made-up-${++n}` }], ...data } as never })).id)
const video = async (title: string, creatorId: string, data: Doc = {}, site = 'A') =>
  String(
    (
      await payload.create({
        collection: 'videos',
        data: { tenant: site, creator: creatorId, youtubeId: videoId(`s${++n}`), title, description: '', publishedAt: `2026-10-${String(10 + (n % 18)).padStart(2, '0')}T00:00:00.000Z`, duration: 600, kind: 'care', passedRules: true, source: 'api', embeddable: true, ...data } as never,
      })
    ).id,
  )

beforeAll(async () => {
  yt = fakeYoutube()
  net = fakeHttps()
  const h = await startPayload(
    (o): PlaylistsOptions => ({
      ...o,
      enabled: () => state.enabled as boolean,
      classify,
      youtube: { apiKey: () => 'made-up-api-key-123456', fetch: (...a) => yt.fetch(...a), sleep: async () => {}, dailyUnitCap: 1000 },
      shows: {
        siteDisplay: () => {
          if (state.display === 'throw') throw new Error('made-up failure')
          return state.display as never
        },
        media: { collection: 'media' },
        coverHosts: [...YOUTUBE_IMAGE_HOSTS, 'covers.example.test', 'feeds.example.test', 'inside.example.test'],
        get: makeSafeGet(net.deps),
      },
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
  rest = h.rest
  curator = await person(payload, 'A', 'curator')
  staff = await person(payload, 'A', 'staff')
  curatorB = await person(payload, 'B', 'curator')
  admin = await person(payload, 'A', 'admin')

  ids.gamma = await creator('Made-up Gamma', {
    shows: [
      { playlist: 'PLkeep', name: 'Made-up kept show', kind: 'show', display: 'keep' },
      { playlist: 'PLown', name: 'Made-up own podcast', kind: 'podcast', display: 'own' },
      { playlist: 'PLhide', name: 'Made-up hidden show', kind: 'show', display: 'hide' },
      { playlist: 'PLsoon', name: 'Made-up soon', kind: 'podcast', display: 'own', comingSoon: true },
      { playlist: 'PLinherit', name: 'Made-up follows the site', kind: 'podcast', display: 'inherit' },
    ],
  })
  ids.plain = await video('Made-up plain', ids.gamma)
  ids.kept = await video('Made-up kept episode', ids.gamma, { playlists: ['PLkeep'] })
  ids.own = await video('Made-up own episode', ids.gamma, { playlists: ['PLown'] })
  ids.hidden = await video('Made-up hidden episode', ids.gamma, { playlists: ['PLhide'] })
  ids.chosen = await video('Made-up chosen episode', ids.gamma, { playlists: ['PLhide'], choice: 'show' })
  ids.inherit = await video('Made-up inherited episode', ids.gamma, { playlists: ['PLinherit'] })
  // In the coming-soon show, but never public: one failed the rules, one a curator hid.
  ids.soonFailed = await video('Made-up soon failed', ids.gamma, { playlists: ['PLsoon'], passedRules: false })
  ids.soonHidden = await video('Made-up soon hidden', ids.gamma, { playlists: ['PLsoon'], choice: 'hide' })
  // Site B: the same playlist IDs, set to keep.
  ids.delta = await creator('Made-up Delta', { shows: [{ playlist: 'PLhide', name: 'Made-up B show', display: 'keep' }] }, 'B')
  ids.deltaVideo = await video('Made-up B episode', ids.delta, { playlists: ['PLhide'] }, 'B')
})
afterAll(() => stopHarness(payload))
beforeEach(() => {
  state.enabled = true
  state.display = undefined
  net.reset()
})

describe('which setting wins', () => {
  it('the show’s own setting, then its creator’s, then the site’s, then own', () => {
    expect(displayOf({ display: 'keep' }, { showsDisplay: 'hide' }, 'hide')).toBe('keep')
    expect(displayOf({ display: 'inherit' }, { showsDisplay: 'hide' }, 'keep')).toBe('hide')
    expect(displayOf({ display: 'inherit' }, { showsDisplay: 'inherit' }, 'keep')).toBe('keep')
    expect(displayOf({}, {}, null)).toBe('own')
    expect(displayOf({ display: 'made-up' }, { showsDisplay: 7 as never }, 'nope' as never)).toBe('own')
  })

  it('an old playlist rule with an own-filter name reads as an entry of its own, unless the creator says otherwise', () => {
    const old = { channels: [{ playlists: [{ playlist: 'https://www.youtube.com/playlist?list=PLold', showName: 'Made-up old filter' }] }] }
    expect(showsOf(old, 'hide')).toEqual([{ slug: 'made-up-old-filter', name: 'Made-up old filter', playlist: 'PLold', kind: 'show', display: 'own', logo: null, comingSoon: false }])
    expect(showsOf({ ...old, showsDisplay: 'hide' })[0]!.display).toBe('hide')
    // A playlist listed twice counts once, the first time.
    expect(showsOf({ ...old, shows: [{ playlist: 'PLold', name: 'Made-up row', display: 'keep' }] }).map((s) => [s.name, s.display])).toEqual([['Made-up row', 'keep']])
    // Shows with the same name each get their own slug.
    const twins = { shows: [{ playlist: 'PLtwin1', name: 'Made-up twin' }, { playlist: 'PLtwin2', name: 'Made-up twin' }, { playlist: 'PLtwin3', name: 'Made-up twin' }, { playlist: 'PLtwin4', name: 'Made-up twin 2' }] }
    expect(showsOf(twins).map((s) => s.slug)).toEqual(['made-up-twin', 'made-up-twin-2', 'made-up-twin-3', 'made-up-twin-2-2'])
  })

  it('the badge names the show a video is in, and a hidden show gives no badge', () => {
    const c = { shows: [{ playlist: 'PLa', name: 'Made-up A', display: 'keep' }, { playlist: 'PLb', name: 'Made-up B', display: 'hide' }] }
    expect(showOfVideo(['PLa'], c)?.name).toBe('Made-up A')
    expect(showOfVideo(['PLb'], c)).toBeNull()
    expect(showOfVideo([], c)).toBeNull()
    expect(showOfVideo(['PLa'], null)).toBeNull()
  })
})

describe('the public lists', () => {
  it('a hidden show’s episodes reach no public list, unless a curator chose to show one, and stay in review', async () => {
    const all = await listVideos(await visitor())
    expect(titles(all)).toEqual(['Made-up chosen episode', 'Made-up inherited episode', 'Made-up kept episode', 'Made-up own episode', 'Made-up plain'])
    const direct = await payload.find({ collection: 'videos', where: { creator: { equals: ids.gamma } }, pagination: false, ...as(null, 'A') })
    expect(direct.docs.map((d) => (d as Doc).title)).not.toContain('Made-up hidden episode')
    expect(await getVideo(await visitor(), { youtubeId: ((await payload.findByID({ collection: 'videos', id: ids.hidden!, overrideAccess: true })) as Doc).youtubeId })).toEqual({ error: { code: 'notFound', message: MESSAGES.notFound } })
    for (const p of [curator, staff, admin]) {
      const seen = await payload.find({ collection: 'videos', where: { creator: { equals: ids.gamma } }, pagination: false, ...as(p, 'A') })
      expect(seen.docs.map((d) => (d as Doc).title), p.role).toContain('Made-up hidden episode')
    }
  })

  it('the lists are the same for a signed-out visitor whoever is signed in', async () => {
    const seen = await listVideos(await visitor())
    for (const p of [curator, staff, admin, curatorB]) expect(await listVideos(await reqOf(p, 'A'))).toEqual(seen)
    const list = await listCreators(await visitor())
    for (const p of [curator, staff, admin]) expect(await listCreators(await reqOf(p, 'A'))).toEqual(list)
  })

  it('each video carries its show’s badge, linked only when the show has an entry of its own', async () => {
    const r = (await listVideos(await visitor())) as Doc
    const of = (t: string) => (r.videos as Doc[]).find((v) => v.title === t)!.show
    expect(of('Made-up kept episode')).toEqual({ slug: 'made-up-kept-show', name: 'Made-up kept show', logo: null, own: false })
    expect(of('Made-up own episode')).toEqual({ slug: 'made-up-own-podcast', name: 'Made-up own podcast', logo: null, own: true })
    expect(of('Made-up chosen episode')).toBeNull()
    expect(of('Made-up plain')).toBeNull()
  })

  it('entries of their own: one with a video showing, and one marked coming soon that hidden videos never fill', async () => {
    const list = (await listCreators(await visitor())) as Doc
    const gamma = (list.creators as Doc[]).find((c) => c.name === 'Made-up Gamma')!
    expect(gamma.shows).toEqual([
      { slug: 'made-up-own-podcast', name: 'Made-up own podcast', kind: 'podcast', logo: null, comingSoon: false },
      { slug: 'made-up-soon', name: 'Made-up soon', kind: 'podcast', logo: null, comingSoon: true },
      { slug: 'made-up-follows-the-site', name: 'Made-up follows the site', kind: 'podcast', logo: null, comingSoon: false },
    ])
    const page = (await getCreator(await visitor(), { slug: 'made-up-gamma' })) as Doc
    expect(titles(page)).toEqual(['Made-up chosen episode', 'Made-up kept episode', 'Made-up plain'])
    expect(page.show).toBeNull()
    const entry = (await getCreator(await visitor(), { slug: 'made-up-gamma', show: 'made-up-own-podcast' })) as Doc
    expect(titles(entry)).toEqual(['Made-up own episode'])
    expect(entry.show).toMatchObject({ name: 'Made-up own podcast', comingSoon: false })
    const soon = (await getCreator(await visitor(), { slug: 'made-up-gamma', show: 'made-up-soon' })) as Doc
    expect(soon.videos).toEqual([])
    expect(soon.show.comingSoon).toBe(true)
    const missing = { error: { code: 'notFound', message: MESSAGES.notFound } }
    for (const show of ['made-up-hidden-show', 'made-up-kept-show', 'no-such-show', 5, { like: 'made' }, 'x'.repeat(121)]) expect(await getCreator(await visitor(), { slug: 'made-up-gamma', show }), String(show)).toEqual(missing)
    // Another site's visitor never sees this creator or its entries.
    expect(await getCreator(await visitor('B'), { slug: 'made-up-gamma', show: 'made-up-own-podcast' })).toEqual(missing)
  })

  it('the coming-soon mark drops by itself once a video shows', async () => {
    const id = await video('Made-up soon arrived', ids.gamma!, { playlists: ['PLsoon'] })
    try {
      const gamma = ((await listCreators(await visitor())) as Doc).creators.find((c: Doc) => c.name === 'Made-up Gamma')
      expect(gamma.shows.find((s: Doc) => s.slug === 'made-up-soon')).toMatchObject({ comingSoon: false })
      expect(((await creatorDoc(ids.gamma!)).shows as Doc[]).find((s) => s.playlist === 'PLsoon')!.comingSoon).toBe(true)
    } finally {
      await payload.delete({ collection: 'videos', id, overrideAccess: true })
    }
  })

  it('the site’s own setting is followed by shows that inherit it, and a setting that throws hides them', async () => {
    for (const [display, shown] of [
      ['keep', true],
      ['hide', false],
      ['throw', false],
      ['made-up', true],
    ] as const) {
      state.display = display
      expect(titles(await listVideos(await visitor())).includes('Made-up inherited episode'), display).toBe(shown)
    }
    state.display = 'hide'
    // Shows with their own setting don't follow the site.
    expect(titles(await listVideos(await visitor()))).toContain('Made-up own episode')
  })

  it('separate sites stay separate: the same playlist hidden on one site is kept on another', async () => {
    expect(titles(await listVideos(await visitor('B')))).toEqual(['Made-up B episode'])
    expect(titles(await listVideos(await visitor('A')))).not.toContain('Made-up B episode')
  })
})

describe('who may change a show', () => {
  it('an editor adds a show by its link and sets its display and logo; a curator only ticks coming soon on a row that’s there', async () => {
    const id = await creator('Made-up Epsilon', { shows: [] })
    const logo = await media('A', 'editor-logo')
    const added = { playlist: 'https://www.youtube.com/playlist?list=PLadded', name: 'Made-up added', display: 'own', logoUpload: logo, feed: 'https://feeds.example.test/added.xml' }
    await expect(update(id, { shows: [added] }, curator)).rejects.toThrow(/not allowed/)
    const r = await update(id, { shows: [added], showsDisplay: 'keep' }, staff)
    expect(r.shows[0]).toMatchObject({ playlist: 'PLadded', name: 'Made-up added', comingSoon: false, logoUpload: logo, feed: 'https://feeds.example.test/added.xml' })
    expect(r.showsDisplay).toBe('keep')
    const rows = (await creatorDoc(id)).shows as Doc[]
    await expect(update(id, { showsDisplay: 'own' }, curator)).rejects.toThrow(/not allowed/)
    await expect(update(id, { shows: rows.map((x) => ({ ...x, display: 'hide' })) }, curator)).rejects.toThrow(/not allowed/)
    await expect(update(id, { shows: [] }, curator)).rejects.toThrow(/not allowed/)
    const ticked = await update(id, { shows: rows.map((x) => ({ ...x, comingSoon: true })) }, curator)
    expect(ticked.shows[0]).toMatchObject({ playlist: 'PLadded', display: 'own', comingSoon: true })
    await expect(update(id, { name: 'Made-up renamed' }, curator)).rejects.toThrow(/not allowed/)
    await expect(update(id, { listed: false }, curator)).rejects.toThrow(/not allowed/)
    // Only the id and the save time are left out of the comparison: a creation date or a place in the order is refused.
    await expect(update(id, { createdAt: '2020-01-01T00:00:00.000Z' }, curator)).rejects.toThrow(/not allowed/)
    await expect(update(id, { _order: 'a0' }, curator)).rejects.toThrow(/not allowed/)
    const same = await creatorDoc(id)
    await update(id, { createdAt: same.createdAt, _order: same._order, comingSoon: true }, curator)
  })

  it('only an editor sets the stored cover, and nobody but the sync sets what it found', async () => {
    const id = await creator('Made-up Zeta', { shows: [{ playlist: 'PLzeta', name: 'Made-up zeta' }] })
    const cover = await media('A', 'zeta-cover')
    const row = () => creatorDoc(id).then((c) => (c.shows as Doc[])[0]!)
    const rowId = (await row()).id
    await expect(update(id, { shows: [{ id: rowId, playlist: 'PLzeta', name: 'Made-up zeta', coverUpload: cover }] }, curator)).rejects.toThrow(/not allowed/)
    const none = (r: Doc) => [r.coverUpload ?? null, r.detected ?? false, r.coverFrom ?? null]
    expect(none(await row())).toEqual([null, false, null])
    await update(id, { shows: [{ id: rowId, playlist: 'PLzeta', name: 'Made-up zeta', coverUpload: cover, detected: true, coverFrom: 'https://feeds.example.test/forged.xml' }] }, staff)
    expect(none(await row())).toEqual([cover, false, null])
    // A row pointed at a different playlist starts over.
    await update(id, { shows: [{ id: rowId, playlist: 'PLelse', name: 'Made-up zeta', coverUpload: cover }] }, staff)
    expect(await row()).toMatchObject({ playlist: 'PLelse' })
    expect((await row()).coverUpload ?? null).toBeNull()
  })

  it('a logo or cover must be an image of the creator’s own site', async () => {
    const id = await creator('Made-up Eta', { shows: [{ playlist: 'PLeta' }] })
    const other = await media('B', 'site-b-image')
    for (const f of ['logoUpload', 'coverUpload']) await expect(update(id, { shows: [{ playlist: 'PLeta', [f]: other }] }, staff), f).rejects.toThrow(/own site/)
    await expect(update(id, { shows: [{ playlist: 'PLeta', logoUpload: other }] }, admin)).rejects.toThrow(/own site/)
  })

  it('a curator of another site, a signed-out visitor and a person with no role can’t change a show', async () => {
    const before = await creatorDoc(ids.gamma!)
    const member = await person(payload, 'A')
    for (const [p, site] of [
      [curatorB, 'B'],
      [curatorB, 'A'],
      [null, 'A'],
      [member, 'A'],
    ] as const)
      await expect(update(ids.gamma!, { shows: [], showsDisplay: 'hide' }, p, site)).rejects.toThrow()
    const after = await creatorDoc(ids.gamma!)
    expect(after.shows).toEqual(before.shows)
    expect(after.showsDisplay ?? null).toBe(before.showsDisplay ?? null)
  })

  it('the public never reads a show’s feed, where its cover came from, or the sync’s notes, and can’t filter on them', async () => {
    const id = await creator('Made-up Theta', { shows: [{ playlist: 'PLtheta', feed: 'https://feeds.example.test/theta.xml', coverFrom: 'https://feeds.example.test/theta.xml' }], syncState: { removedShows: ['PLgone'] } })
    const seen = (await payload.findByID({ collection: 'creators', id, depth: 0, ...as(null, 'A') })) as unknown as Doc
    expect(seen.syncState).toBeUndefined()
    expect(Object.keys(seen.shows[0])).not.toContain('feed')
    expect(Object.keys(seen.shows[0])).not.toContain('coverFrom')
    for (const where of [{ 'shows.feed': { exists: true } }, { 'shows.coverFrom': { exists: true } }, { syncState: { exists: true } }] as Where[]) await expect(payload.find({ collection: 'creators', where, ...as(null, 'A') })).rejects.toThrow(/not allowed/)
    const staffSees = (await payload.findByID({ collection: 'creators', id, depth: 0, ...as(staff, 'A') })) as unknown as Doc
    expect(staffSees.shows[0].feed).toBe('https://feeds.example.test/theta.xml')
  })
})

describe('the sync finds podcasts and stores covers', () => {
  const CH = channelId('podcaster')
  const COVER = 'https://yt3.googleusercontent.com/made-up-pod-cover'
  const day = (d: number) => new Date(Date.UTC(2026, 10, 1 + d, 12))
  /** What the sync read, robots.txt left out. */
  const fetched = () => net.requests.map((r) => r.url).filter((u) => !u.endsWith('/robots.txt'))
  const channelReads = () => yt.calls.filter((c) => c.kind === 'playlists' && c.url.includes('channelId=')).length
  let id: string
  const rows = async () => ((await creatorDoc(id)).shows ?? []) as Doc[]
  const rowOf = async (playlist: string) => (await rows()).find((r) => r.playlist === playlist)

  beforeAll(async () => {
    yt.addChannel(CH, '@podcaster')
    yt.upload(CH, { id: videoId('ep1'), title: 'Made-up episode one' })
    yt.upload(CH, { id: videoId('other1'), title: 'Made-up other video' })
    yt.playlist('PLpod', 'Made-up pod', [videoId('ep1')], { channel: CH, podcast: true, cover: COVER })
    yt.playlist('PLplain', 'Made-up plain list', [videoId('other1')], { channel: CH, podcast: false })
    yt.playlist('PLthumb', 'Made-up thumb pod', [], { channel: CH, podcast: true, cover: 'https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg' })
    net.answer(COVER, { type: 'image/png', body: PNG })
    id = await creator('Made-up Podcaster', { channels: [{ handle: '@podcaster', channelId: CH }] })
  })

  it('nothing is read without enabled', async () => {
    state.enabled = false
    expect((await syncCreator(payload, id, { now: day(0) })).skipped).toBe('disabled')
    expect(net.requests).toHaveLength(0)
    expect(await rows()).toEqual([])
  })

  it('a podcast playlist becomes a found row with its cover stored once on the creator’s site, and an episode’s thumbnail is never a cover', async () => {
    yt.reset()
    await syncCreator(payload, id, { now: day(0) })
    expect(channelReads()).toBe(1)
    const pod = await rowOf('PLpod')
    expect(pod).toMatchObject({ name: 'Made-up pod', kind: 'podcast', display: 'inherit', logo: COVER, detected: true, coverFrom: null })
    expect(await rowOf('PLplain')).toBeUndefined()
    const thumb = await rowOf('PLthumb')
    expect(thumb).toMatchObject({ detected: true, logo: null })
    expect(thumb!.coverUpload ?? null).toBeNull()
    const stored = (await payload.findByID({ collection: 'media', id: pod!.coverUpload, overrideAccess: true })) as unknown as Doc
    expect(stored).toMatchObject({ tenant: 'A', alt: 'Made-up pod cover', mimeType: 'image/png' })
    expect(fetched()).toEqual([COVER])
    // The episode carries its podcast, so the public lists can badge or file it.
    const ep = (await payload.find({ collection: 'videos', where: { youtubeId: { equals: videoId('ep1') } }, overrideAccess: true })).docs[0] as unknown as Doc
    expect(ep.playlists).toContain('PLpod')
    expect(networkCalls).toEqual([])
  })

  it('the same day, nothing is looked for or fetched again', async () => {
    yt.reset()
    await syncCreator(payload, id, { now: day(0), full: false })
    await syncCreator(payload, id, { now: new Date(day(0).getTime() + 3_600_000) })
    expect(channelReads()).toBe(0)
    expect(net.requests).toHaveLength(0)
  })

  it('a person’s row keeps what the person set, and a found row a person removed stays removed', async () => {
    const kept = (await rows()).filter((r) => r.playlist !== 'PLpod')
    await update(id, { shows: [...kept, { playlist: 'https://www.youtube.com/playlist?list=PLplain', name: 'Made-up chosen name', kind: 'show', display: 'keep' }] }, staff)
    expect((await creatorDoc(id)).syncState.removedShows).toEqual(['PLpod'])
    yt.reset()
    await syncCreator(payload, id, { now: day(1), full: true })
    expect(channelReads()).toBe(1)
    expect(await rowOf('PLpod')).toBeUndefined()
    const mine = await rowOf('PLplain')
    expect(mine).toMatchObject({ name: 'Made-up chosen name', kind: 'show', display: 'keep' })
    expect(mine!.detected ?? false).toBe(false)
  })

  it('a show’s feed artwork takes the place of YouTube’s cover, and a feed that fails leaves the stored cover alone', async () => {
    const feed = 'https://feeds.example.test/made-up.xml'
    net.answer(feed, { type: 'application/rss+xml', body: '<rss><channel><itunes:image href="https://covers.example.test/made-up.png"/><item><itunes:image href="https://covers.example.test/episode.png"/></item></channel></rss>' })
    net.answer('https://covers.example.test/made-up.png', { type: 'image/png', body: PNG })
    const withFeed = async (url: string) => update(id, { shows: (await rows()).map((r) => (r.playlist === 'PLplain' ? { ...r, feed: url } : r)) }, staff)
    await withFeed(feed)
    await syncCreator(payload, id, { now: day(2), full: true })
    const row = await rowOf('PLplain')
    expect(row).toMatchObject({ coverFrom: feed })
    expect(row!.coverUpload).toBeTruthy()
    expect(fetched()).toEqual([feed, 'https://covers.example.test/made-up.png'])

    // A feed that redirects, one on a private address and an http one are each refused, and the cover stays.
    let d = 3
    for (const bad of ['https://feeds.example.test/moved.xml', 'https://inside.example.test/feed.xml']) {
      net.answer('https://feeds.example.test/moved.xml', { status: 302, headers: { location: feed } })
      net.name('inside.example.test', ['10.0.0.9'])
      net.answer('https://inside.example.test/feed.xml', { type: 'application/rss+xml', body: '<rss><channel><itunes:image href="https://covers.example.test/made-up.png"/></channel></rss>' })
      await withFeed(bad)
      net.reset()
      const r = await syncCreator(payload, id, { now: day(d++), full: true })
      expect(await rowOf('PLplain'), bad).toMatchObject({ coverUpload: row!.coverUpload, coverFrom: feed })
      expect(r.note, bad).toMatch(/feed gave no cover/)
      expect(fetched()).not.toContain('https://covers.example.test/made-up.png')
    }
    await expect(withFeed('http://feeds.example.test/made-up.xml')).rejects.toThrow(/Show feed/)
  })

  it('a person’s own logo wins: its cover is never fetched', async () => {
    yt.playlist('PLmine', 'Made-up mine', [], { channel: CH, podcast: true, cover: 'https://yt3.googleusercontent.com/made-up-mine' })
    net.answer('https://yt3.googleusercontent.com/made-up-mine', { type: 'image/png', body: PNG })
    const logo = await media('A', 'own-logo')
    await update(id, { shows: [...(await rows()), { playlist: 'PLmine', name: 'Made-up mine', logoUpload: logo }] }, staff)
    net.reset()
    await syncCreator(payload, id, { now: day(10), full: true })
    expect(await rowOf('PLmine')).toMatchObject({ logoUpload: logo })
    expect(fetched()).not.toContain('https://yt3.googleusercontent.com/made-up-mine')
  })

  it('a cover that isn’t an image, is too big or sits on a private address is not stored', async () => {
    const cases: [string, () => void][] = [
      ['https://yt3.googleusercontent.com/made-up-svg', () => net.answer('https://yt3.googleusercontent.com/made-up-svg', { type: 'image/png', body: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })],
      ['https://yt3.googleusercontent.com/made-up-big', () => net.answer('https://yt3.googleusercontent.com/made-up-big', { type: 'image/png', body: Buffer.alloc(2 * 1024 * 1024 + 1, 1) })],
      ['https://i9.ytimg.com/made-up-private', () => net.name('i9.ytimg.com', ['192.168.0.9'])],
    ]
    let d = 20
    for (const [url, arrange] of cases) {
      arrange()
      const pid = `PLbad${d}`
      yt.playlist(pid, `Made-up bad ${d}`, [], { channel: CH, podcast: true, cover: url })
      await syncCreator(payload, id, { now: day(d++), full: true })
      const row = await rowOf(pid)
      expect(row, url).toMatchObject({ detected: true, logo: url })
      expect(row!.coverUpload ?? null, url).toBeNull()
    }
  })
  it('a cover host whose robots.txt refuses, or can’t be read, gives no cover that run', async () => {
    const robots = 'https://yt3.googleusercontent.com/robots.txt'
    let d = 30
    for (const [label, answer] of [
      ['disallowed', { type: 'text/plain', body: 'User-agent: *\nDisallow: /made-up-robots' }],
      ['server error', { status: 503 }],
    ] as const) {
      const pid = `PLrobots${d}`
      const url = `https://yt3.googleusercontent.com/made-up-robots-${d}`
      net.answer(url, { type: 'image/png', body: PNG })
      net.answer(robots, answer)
      yt.playlist(pid, `Made-up robots ${d}`, [], { channel: CH, podcast: true, cover: url })
      net.reset()
      await syncCreator(payload, id, { now: day(d++), full: true })
      expect((await rowOf(pid))!.coverUpload ?? null, label).toBeNull()
      expect(fetched(), label).not.toContain(url)
      expect(net.requests.filter((r) => r.url === robots), label).toHaveLength(1)
    }
    net.drop(robots)
  })
})

describe('a hidden show’s row', () => {
  const playlistsOf = (doc: unknown) => (((doc as Doc).shows ?? []) as Doc[]).map((r) => r.playlist).sort()
  const everyRow = ['PLhide', 'PLinherit', 'PLkeep', 'PLown', 'PLsoon']

  it('is left out for a visitor over the Local API and REST, even with a select, and kept for the site’s staff and server code', async () => {
    const visible = ['PLinherit', 'PLkeep', 'PLown', 'PLsoon']
    expect(playlistsOf(await payload.findByID({ collection: 'creators', id: ids.gamma!, depth: 0, ...as(null, 'A') }))).toEqual(visible)
    expect(playlistsOf(await payload.findByID({ collection: 'creators', id: ids.gamma!, depth: 0, select: { shows: { playlist: true } } as never, ...as(null, 'A') }))).toEqual(visible)
    const list = await payload.find({ collection: 'creators', where: { id: { equals: ids.gamma } }, depth: 0, ...as(null, 'A') })
    expect(playlistsOf(list.docs[0])).toEqual(visible)
    const one = await rest(`/creators/${ids.gamma}?depth=0`, { site: 'A' })
    expect(one.status).toBe(200)
    expect(playlistsOf(one.body)).toEqual(visible)
    const many = await rest(`/creators?depth=0&where[id][equals]=${ids.gamma}`, { site: 'A' })
    expect(playlistsOf(many.body.docs[0])).toEqual(visible)
    for (const p of [curator, staff, admin]) expect(playlistsOf(await payload.findByID({ collection: 'creators', id: ids.gamma!, depth: 0, ...as(p, 'A') }))).toEqual(everyRow)
    expect(playlistsOf(await creatorDoc(ids.gamma!))).toEqual(everyRow)
  })

  it('follows the site’s setting, and a curator of another site is a visitor here', async () => {
    state.display = 'hide'
    expect(playlistsOf(await payload.findByID({ collection: 'creators', id: ids.gamma!, depth: 0, ...as(null, 'A') }))).toEqual(['PLkeep', 'PLown', 'PLsoon'])
    state.display = undefined
    expect(playlistsOf(await payload.findByID({ collection: 'creators', id: ids.gamma!, depth: 0, ...as(curatorB, 'A') }))).not.toContain('PLhide')
  })
})

describe('a hidden show’s list that wasn’t read in full', () => {
  const CH2 = channelId('secretive')
  const day = (d: number) => new Date(Date.UTC(2026, 11, 1 + d, 12))
  const stored = async (yid: string) => (await payload.find({ collection: 'videos', where: { youtubeId: { equals: yid } }, overrideAccess: true, depth: 0 })).docs[0] as unknown as Doc
  const seen = async () => titles(await listVideos(await visitor()))
  let id: string

  beforeAll(async () => {
    yt.addChannel(CH2, '@secretive')
    id = await creator('Made-up Secretive', { channels: [{ handle: '@secretive', channelId: CH2 }], shows: [{ playlist: 'PLsecret', name: 'Made-up secret show', display: 'hide' }, { playlist: 'PLopen', name: 'Made-up open show', display: 'keep' }] })
    yt.playlist('PLopen', 'Made-up open show', [])
    await syncCreator(payload, id, { now: day(0), full: true })
  })

  it('a read that fails holds a new video back until the list is read, then it shows or joins the hidden show', async () => {
    yt.upload(CH2, { id: videoId('sec1'), title: 'Made-up secret episode' })
    yt.upload(CH2, { id: videoId('pub1'), title: 'Made-up open video' })
    yt.playlist('PLsecret', 'Made-up secret show', [videoId('sec1')])
    yt.brokenPlaylists.add('PLsecret')
    const r = await syncCreator(payload, id, { now: day(1) })
    expect(r.note).toMatch(/couldn’t be read/)
    for (const v of ['sec1', 'pub1']) expect(await stored(videoId(v)), v).toMatchObject({ passedRules: false, hiddenReason: HELD_FOR_SHOWS })
    expect(await seen()).not.toContain('Made-up secret episode')
    expect(await seen()).not.toContain('Made-up open video')

    // Still unreadable: still held. Once it reads in full, each video takes its place.
    await syncCreator(payload, id, { now: day(2) })
    expect(await stored(videoId('sec1'))).toMatchObject({ hiddenReason: HELD_FOR_SHOWS })
    yt.brokenPlaylists.delete('PLsecret')
    await syncCreator(payload, id, { now: day(3) })
    expect(await stored(videoId('sec1'))).toMatchObject({ passedRules: true, hiddenReason: null, playlists: ['PLsecret'] })
    expect(await stored(videoId('pub1'))).toMatchObject({ passedRules: true, hiddenReason: null })
    expect(await seen()).toContain('Made-up open video')
    expect(await seen()).not.toContain('Made-up secret episode')
  })

  it('a list past the page limit holds back a new video it didn’t reach', async () => {
    const many = Array.from({ length: SHOW_PAGES * 50 }, (_, i) => `made-up-${i}`)
    yt.upload(CH2, { id: videoId('sec2'), title: 'Made-up late episode' })
    yt.playlist('PLsecret', 'Made-up secret show', [videoId('sec1'), ...many, videoId('sec2')])
    const r = await syncCreator(payload, id, { now: day(4) })
    expect(r.note).toMatch(/more than 1000 videos/)
    expect(await stored(videoId('sec2'))).toMatchObject({ passedRules: false, hiddenReason: HELD_FOR_SHOWS })
    expect(await seen()).not.toContain('Made-up late episode')
    // A video the partial read did reach keeps its show.
    expect((await stored(videoId('sec1'))).playlists).toEqual(['PLsecret'])
  })

  it('a show that isn’t hidden holds nothing back when its list fails', async () => {
    yt.upload(CH2, { id: videoId('pub2'), title: 'Made-up second open video' })
    yt.playlist('PLsecret', 'Made-up secret show', [videoId('sec1')])
    yt.brokenPlaylists.add('PLopen')
    await syncCreator(payload, id, { now: day(5) })
    yt.brokenPlaylists.delete('PLopen')
    expect(await stored(videoId('pub2'))).toMatchObject({ passedRules: true, hiddenReason: null })
    expect(await seen()).toContain('Made-up second open video')
  })
})

describe('covers only for shows the public can see', () => {
  const day = (d: number) => new Date(Date.UTC(2026, 11, 10 + d, 12))
  const mediaOf = async (mid: unknown) => (mid ? await payload.findByID({ collection: 'media', id: String(mid), overrideAccess: true, disableErrors: true }) : null)
  const altCount = async (alt: string) => (await payload.count({ collection: 'media', where: { alt: { equals: alt } }, overrideAccess: true })).totalDocs
  let k = 0
  /** A creator with one podcast YouTube marks, with a cover; synced once. */
  const podcaster = async (data: Doc = {}) => {
    const ch = channelId(`covers${++k}`)
    const pid = `PLcov${k}`
    const cover = `https://yt3.googleusercontent.com/made-up-cov-${k}`
    yt.addChannel(ch, `@covers${k}`)
    yt.playlist(pid, `Made-up covered ${k}`, [], { channel: ch, podcast: true, cover })
    net.answer(cover, { type: 'image/png', body: PNG })
    const id = await creator(`Made-up Covered ${k}`, { channels: [{ handle: `@covers${k}`, channelId: ch }], ...data })
    await syncCreator(payload, id, { now: day(0), full: true })
    const row = async () => ((await creatorDoc(id)).shows as Doc[]).find((r) => r.playlist === pid)!
    return { id, pid, row, alt: `Made-up covered ${k} cover` }
  }

  it('a hidden show and an unlisted creator get no stored cover', async () => {
    const a = await podcaster({ showsDisplay: 'hide' })
    expect((await a.row()).coverUpload ?? null).toBeNull()
    expect(await altCount(a.alt)).toBe(0)
    const b = await podcaster({ listed: false })
    expect((await b.row()).coverUpload ?? null).toBeNull()
    expect(await altCount(b.alt)).toBe(0)
    state.display = 'hide'
    const c = await podcaster()
    expect(await altCount(c.alt)).toBe(0)
  })

  it('hiding a show, unlisting its creator or asking not to be featured deletes the stored cover', async () => {
    for (const change of ['display', 'listed', 'doNotFeature'] as const) {
      const p = await podcaster()
      const stored = (await p.row()).coverUpload
      expect(await mediaOf(stored), change).toBeTruthy()
      const data = change === 'display' ? { shows: ((await creatorDoc(p.id)).shows as Doc[]).map((r) => ({ ...r, display: 'hide' })) } : { [change]: change === 'listed' ? false : true }
      await update(p.id, data, staff)
      expect((await p.row()).coverUpload ?? null, change).toBeNull()
      expect(await mediaOf(stored), change).toBeNull()
      expect(await altCount(p.alt), change).toBe(0)
    }
  })

  it('the sync deletes a stored cover once the site hides shows', async () => {
    const p = await podcaster()
    const stored = (await p.row()).coverUpload
    expect(await mediaOf(stored)).toBeTruthy()
    state.display = 'hide'
    await syncCreator(payload, p.id, { now: day(1) })
    expect((await p.row()).coverUpload ?? null).toBeNull()
    expect(await mediaOf(stored)).toBeNull()
  })

  it('a replaced cover is deleted, a removed row’s cover too, and a cover a person uploaded stays', async () => {
    const p = await podcaster()
    const first = (await p.row()).coverUpload
    const feed = `https://feeds.example.test/replaced-${k}.xml`
    net.answer(feed, { type: 'application/rss+xml', body: `<rss><channel><itunes:image href="https://covers.example.test/replaced-${k}.png"/></channel></rss>` })
    net.answer(`https://covers.example.test/replaced-${k}.png`, { type: 'image/png', body: PNG })
    await update(p.id, { shows: ((await creatorDoc(p.id)).shows as Doc[]).map((r) => ({ ...r, feed })) }, staff)
    await syncCreator(payload, p.id, { now: day(2), full: true })
    const second = (await p.row()).coverUpload
    expect(second).toBeTruthy()
    expect(second).not.toEqual(first)
    expect(await mediaOf(first)).toBeNull()
    // A person's own cover on a hidden show is theirs: it stays.
    const own = await media('A', `own-cover-${k}`)
    await update(p.id, { shows: ((await creatorDoc(p.id)).shows as Doc[]).map((r) => ({ ...r, coverUpload: own, display: 'hide' })) }, staff)
    expect(await mediaOf(second)).toBeNull()
    expect(await mediaOf(own)).toBeTruthy()
    expect((await p.row()).coverUpload).toEqual(own)
    // Removing a row deletes the sync's cover with it.
    const q = await podcaster()
    const third = (await q.row()).coverUpload
    await update(q.id, { shows: [] }, staff)
    expect(await mediaOf(third)).toBeNull()
  })
})

describe('bad options refuse startup', () => {
  const config = { collections: [{ slug: 'users', auth: true, fields: [] }, { slug: 'files', upload: true, fields: [] }, { slug: 'notes', fields: [] }] } as never
  const base = (shows: unknown): PlaylistsOptions => ({ scope: { field: 'tenant', ofRequest: () => 'A', sitesFor: () => [], isAdmin: () => false }, enabled: () => true, shows: shows as never })
  it('each wrong value names the option', () => {
    expect(() => checkOptions(base('yes'), config)).toThrow(/`shows` must be an object/)
    expect(() => checkOptions(base({ siteDisplay: 'own' }), config)).toThrow(/shows.siteDisplay/)
    expect(() => checkOptions(base({ get: {} }), config)).toThrow(/shows.get/)
    for (const coverHosts of [[], ['Images.Example.test'], ['https://covers.example.test'], [5], 'covers.example.test']) expect(() => checkOptions(base({ coverHosts }), config), String(coverHosts)).toThrow(/coverHosts/)
    expect(() => checkOptions(base({ media: {} }), config)).toThrow(/needs `collection`/)
    expect(() => checkOptions(base({ media: { collection: 'missing' } }), config)).toThrow(/isn’t a collection here/)
    expect(() => checkOptions(base({ media: { collection: 'notes' } }), config)).toThrow(/isn’t an upload collection/)
    expect(() => checkOptions(base({ media: { collection: 'files', siteField: '' } }), config)).toThrow(/siteField/)
    expect(() => checkOptions(base({ media: { collection: 'files', data: 'x' } }), config)).toThrow(/media.data/)
  })
  it('good values pass, and the site field defaults to the scope’s', () => {
    const o = checkOptions(base({ media: { collection: 'files' }, coverHosts: ['covers.example.test', '*'] }), config)
    expect(o.showsMedia).toMatchObject({ collection: 'files', siteField: 'tenant' })
    expect(o.coverHosts).toEqual(['covers.example.test', '*'])
    expect(checkOptions(base(undefined), config).showsMedia).toBeNull()
  })
})
