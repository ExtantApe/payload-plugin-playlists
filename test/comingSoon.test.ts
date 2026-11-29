import { createLocalReq, type CollectionConfig, type Config, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { CREATOR_CURATOR_FIELDS, CREATOR_CURATOR_ROW_FIELDS } from '../src/index.js'
import { checkOptions } from '../src/plugin.js'
import { getCreator, listCreators } from '../src/server/index.js'
import { as, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// Empty creators and the Coming soon mark: who shows in the creator list, when the mark shows and drops, and who may
// set it. Made-up sites A and B, made-up people, creators and videos.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let member: Person, curator: Person, staff: Person, admin: Person, curatorB: Person, staffB: Person
const tokens: Record<string, string> = {}
const ids: Record<string, string> = {}

const stored = async (id: string): Promise<Doc> => (await (payload.db as any).collections.creators.findById(id).lean()) as Doc // eslint-disable-line @typescript-eslint/no-explicit-any
const patch = (id: string, p: Person | null, body: Doc, site?: string) => h.rest(`/creators/${id}`, { method: 'PATCH', token: p ? tokens[p.id] : undefined, site, body })
const reqOf = (p: Person | null, site?: string, on: Payload = payload) => createLocalReq({ user: (p ?? undefined) as never, context: site ? { site } : {} }, on)
const listed = async (site = 'A', p: Person | null = null, on: Payload = payload): Promise<Record<string, boolean>> =>
  Object.fromEntries((((await listCreators(await reqOf(p, site, on))) as Doc).creators as Doc[]).map((c) => [c.name.replace('Made-up ', ''), c.comingSoon]))
let n = 0
const mkCreator = async (key: string, data: Doc = {}, on: Payload = payload) => {
  ids[key] = String((await on.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${key}`, videosDefault: 'rules', channels: [{ handle: `@${key}` }], ...data } as never })).id)
  return ids[key]!
}
const mkVideo = async (key: string, creator: string, data: Doc = {}, on: Payload = payload) => {
  ids[key] = String((await on.create({ collection: 'videos', data: { tenant: 'A', creator: ids[creator], youtubeId: videoId(`c${++n}`), title: `Made-up ${key}`, kind: 'care', passedRules: true, source: 'api', ...data } as never })).id)
  return ids[key]!
}

beforeAll(async () => {
  h = await startPayload((o) => ({
    ...o,
    // An override that tries to open creator updates to everyone: the plugin's rule must survive it.
    overrides: { creators: (c: CollectionConfig) => ({ ...c, access: { ...c.access, update: () => true } }) },
  }))
  payload = h.payload
  member = await person(payload, 'A')
  curator = await person(payload, 'A', 'curator')
  staff = await person(payload, 'A', 'staff')
  admin = await person(payload, 'A', 'admin')
  curatorB = await person(payload, 'B', 'curator')
  staffB = await person(payload, 'B', 'staff')
  for (const p of [member, curator, staff, admin, curatorB, staffB]) tokens[p.id] = await tokenOf(payload, p)
  await mkCreator('full')
  await mkVideo('fullVideo', 'full')
  await mkCreator('fullMarked', { comingSoon: true })
  await mkVideo('fullMarkedVideo', 'fullMarked')
  await mkCreator('empty')
  await mkCreator('soon', { comingSoon: true })
  // Videos a visitor can't see: none of them counts.
  await mkCreator('hidden', { comingSoon: true })
  await mkVideo('hiddenChoice', 'hidden', { choice: 'hide' })
  await mkVideo('hiddenFeedOnly', 'hidden', { source: 'rss' })
  await mkVideo('hiddenRules', 'hidden', { passedRules: false })
  await mkVideo('hiddenGone', 'hidden', { unavailable: true })
  await mkCreator('hiddenPlain')
  await mkVideo('hiddenPlainVideo', 'hiddenPlain', { choice: 'hide' })
  await mkCreator('picked', { videosDefault: 'picked', comingSoon: true })
  await mkVideo('pickedPending', 'picked')
  await mkCreator('unlisted', { listed: false, comingSoon: true })
  await mkVideo('unlistedVideo', 'unlisted')
  await mkCreator('askedOut', { doNotFeature: true, comingSoon: true })
  // Site B: an empty marked creator, a full one, and one whose only video sits on site A by mistake.
  await mkCreator('siteBSoon', { tenant: 'B', comingSoon: true })
  await mkCreator('siteBFull', { tenant: 'B' })
  await mkVideo('siteBVideo', 'siteBFull', { tenant: 'B' })
  await mkCreator('siteBEmpty', { tenant: 'B' })
})
afterAll(() => stopHarness(payload))

describe('the creator list', () => {
  it('leaves out a creator with no video showing, and lists a marked one with the mark', async () => {
    const a = await listed('A')
    expect(Object.keys(a).sort()).toEqual(['full', 'fullMarked', 'hidden', 'picked', 'soon'])
    expect(a).toMatchObject({ full: false, fullMarked: false, soon: true, hidden: true, picked: true })
  })

  it('hidden videos, ones waiting for a curator’s yes, and an unlisted or asked-out creator’s never count', async () => {
    const a = await listed('A')
    // Four videos a visitor can't see leave `hidden` empty; one waiting video leaves `picked` empty.
    expect(a.hidden).toBe(true)
    expect(a.picked).toBe(true)
    expect(a).not.toHaveProperty('hiddenPlain')
    expect(a).not.toHaveProperty('unlisted')
    expect(a).not.toHaveProperty('askedOut')
    expect(a).not.toHaveProperty('empty')
  })

  it('counts per site: each site lists its own, and another site’s videos don’t fill a creator', async () => {
    expect(await listed('B')).toEqual({ siteBSoon: true, siteBFull: false })
    expect(Object.keys(await listed('A'))).not.toContain('siteBFull')
    // No site, nothing public.
    expect(((await listCreators(await reqOf(null))) as Doc).creators).toEqual([])
    // A video stored on site A under a site B creator shows on neither site, so it fills nobody.
    const stray = await mkCreator('siteBStray', { tenant: 'B', comingSoon: true })
    await (payload.db as any).collections.videos.create({ tenant: 'A', creator: stray, youtubeId: videoId('stray'), title: 'Made-up stray', kind: 'care', passedRules: true, shown: true, curation: 'rules', source: 'api' }) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect((await listed('B')).siteBStray).toBe(true)
    expect(Object.keys(await listed('A'))).not.toContain('siteBStray')
  })

  it('is the same for a member, a curator, an editor, an admin and another site’s staff as for a visitor', async () => {
    const seen = await listCreators(await reqOf(null, 'A'))
    for (const p of [member, curator, staff, admin, staffB]) expect(await listCreators(await reqOf(p, 'A'))).toEqual(seen)
  })

  it('public answers hide the mark once a video shows, the stored value stays, and the mark comes back when the video is hidden again', async () => {
    await mkCreator('drops', { comingSoon: true })
    expect((await listed()).drops).toBe(true)
    const video = await mkVideo('dropsVideo', 'drops', { choice: 'hide' })
    expect((await listed()).drops).toBe(true)
    await payload.update({ collection: 'videos', id: video, data: { choice: 'show' } as never })
    expect((await listed()).drops).toBe(false)
    expect((await stored(ids.drops!)).comingSoon).toBe(true)
    await payload.update({ collection: 'videos', id: video, data: { choice: 'hide' } as never })
    expect((await listed()).drops).toBe(true)
    // Unmarked and empty again: off the list.
    await payload.update({ collection: 'creators', id: ids.drops!, data: { comingSoon: false } as never })
    expect(await listed()).not.toHaveProperty('drops')
  })

  it('a picked creator’s video counts once a curator says yes', async () => {
    await mkCreator('pickedLater', { videosDefault: 'picked' })
    const video = await mkVideo('pickedLaterVideo', 'pickedLater')
    expect(await listed()).not.toHaveProperty('pickedLater')
    expect((await h.rest(`/videos/${video}`, { method: 'PATCH', token: tokens[curator.id], body: { choice: 'show' } })).status).toBe(200)
    expect((await listed()).pickedLater).toBe(false)
  })
})

describe('a creator’s own page', () => {
  it('still answers for an empty creator, marked or not, with the mark only on the marked one', async () => {
    const soon = (await getCreator(await reqOf(null, 'A'), { slug: 'made-up-soon' })) as Doc
    expect(soon).toMatchObject({ creator: { name: 'Made-up soon', comingSoon: true }, videos: [], total: 0 })
    const empty = (await getCreator(await reqOf(null, 'A'), { slug: 'made-up-empty' })) as Doc
    expect(empty).toMatchObject({ creator: { name: 'Made-up empty', comingSoon: false }, videos: [], total: 0 })
    const full = (await getCreator(await reqOf(null, 'A'), { slug: 'made-up-fullmarked' })) as Doc
    expect(full).toMatchObject({ creator: { comingSoon: false }, total: 1 })
    // A page past the end has no videos on it, and the creator still isn't empty.
    expect(((await getCreator(await reqOf(null, 'A'), { slug: 'made-up-fullmarked', page: 9 })) as Doc).creator.comingSoon).toBe(false)
    expect(((await getCreator(await reqOf(null, 'A'), { slug: 'made-up-hidden' })) as Doc).creator.comingSoon).toBe(true)
    // Unlisted stays not found, marked or not.
    expect(await getCreator(await reqOf(null, 'A'), { slug: 'made-up-unlisted' })).toMatchObject({ error: { code: 'notFound' } })
    expect(await getCreator(await reqOf(null, 'A'), { slug: 'made-up-sitebsoon' })).toMatchObject({ error: { code: 'notFound' } })
  })
})

describe('who sets the mark', () => {
  it('the site’s curators, editors and admins, over REST and the Local API', async () => {
    const id = await mkCreator('set')
    let want = true
    for (const p of [curator, staff, admin]) {
      const r = await patch(id, p, { comingSoon: want })
      expect(r.status).toBe(200)
      expect((await stored(id)).comingSoon).toBe(want)
      want = !want
    }
    await payload.update({ collection: 'creators', id, data: { comingSoon: true } as never, ...as(curator) })
    expect((await stored(id)).comingSoon).toBe(true)
    expect(CREATOR_CURATOR_FIELDS).toEqual(['shortName', 'comingSoon'])
    expect(CREATOR_CURATOR_ROW_FIELDS).toEqual({ shows: ['comingSoon'] })
  })

  it('a curator or editor of another site, a member and a signed-out visitor are refused, and nothing changes', async () => {
    const id = await mkCreator('refuse', { shows: [{ playlist: 'PLrefuse', name: 'Made-up show' }] })
    const row = (await stored(id)).shows[0]
    for (const p of [curatorB, staffB, member, null]) {
      for (const site of ['A', 'B', undefined]) {
        const r = await patch(id, p, { comingSoon: true }, site)
        expect([401, 403, 404], `${p?.role ?? p?.site ?? 'visitor'} on ${site}`).toContain(r.status)
        const s = await patch(id, p, { shows: [{ id: String(row.id), playlist: 'PLrefuse', name: 'Made-up show', comingSoon: true }] }, site)
        expect([401, 403, 404]).toContain(s.status)
      }
      await expect(payload.update({ collection: 'creators', id, data: { comingSoon: true } as never, ...as(p) })).rejects.toBeTruthy()
    }
    const after = await stored(id)
    expect(after.comingSoon).toBe(false)
    expect(after.shows[0].comingSoon ?? false).toBe(false)
  })

  it('a curator changes nothing else on a creator', async () => {
    const id = await mkCreator('narrow', { bio: 'Made-up bio' })
    const before = await stored(id)
    for (const body of [{ name: 'Made-up renamed' }, { bio: 'Changed' }, { listed: false }, { videosDefault: 'picked' }, { doNotFeature: true }, { website: 'https://example.test/x' }, { tenant: 'B' }, { channels: [{ handle: '@other' }] }, { comingSoon: true, bio: 'Changed' }, { showsDisplay: 'hide' }]) {
      const r = await patch(id, curator, body)
      expect(r.status, JSON.stringify(body)).toBe(403)
    }
    await expect(payload.update({ collection: 'creators', id, data: { bio: 'Changed' } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    // A row changed under the id it keeps is still a change.
    const channel = (await stored(id)).channels[0]
    expect((await patch(id, curator, { channels: [{ id: String(channel.id), handle: '@other' }] })).status).toBe(403)
    expect((await patch(id, curator, { channels: [{ id: String(channel.id), handle: '@narrow', excludeKeywords: 'made-up' }] })).status).toBe(403)
    const after = await stored(id)
    for (const k of ['name', 'bio', 'listed', 'videosDefault', 'doNotFeature', 'website', 'tenant', 'comingSoon', 'showsDisplay']) expect(after[k], k).toEqual(before[k])
    expect(after.channels[0].handle).toBe('@narrow')
    // A curator still can't create or delete a creator.
    expect((await h.rest('/creators', { method: 'POST', token: tokens[curator.id], body: { tenant: 'A', name: 'Made-up by curator', channels: [{ handle: '@bycurator' }] } })).status).toBe(403)
    expect((await h.rest(`/creators/${id}`, { method: 'DELETE', token: tokens[curator.id] })).status).toBe(403)
    expect(await stored(id)).toBeTruthy()
    // Sending back what's stored along with the mark is no change, so it passes.
    expect((await patch(id, curator, { comingSoon: true, bio: 'Made-up bio', name: 'Made-up narrow' })).status).toBe(200)
  })

  it('the sync’s own fields stay closed to a curator', async () => {
    const id = await mkCreator('syncOwned')
    await patch(id, curator, { comingSoon: true, syncNote: 'Made-up forged note', lastSyncedAt: '2026-01-01T00:00:00.000Z' })
    const after = await stored(id)
    expect(after.syncNote ?? null).toBeNull()
    expect(after.lastSyncedAt ?? null).toBeNull()
  })
})

describe('the mark on a podcast or show', () => {
  it('a curator ticks it on a row that’s there, and changes nothing else in the list', async () => {
    const id = await mkCreator('shows', { shows: [{ playlist: 'PLone', name: 'Made-up one', kind: 'show' }, { playlist: 'PLtwo', name: 'Made-up two' }] })
    const rows = ((await stored(id)).shows as Doc[]).map((r) => ({ id: String(r.id), playlist: r.playlist, name: r.name, kind: r.kind, display: r.display }))
    const ok = await patch(id, curator, { shows: [{ ...rows[0], comingSoon: true }, rows[1]] })
    expect(ok.status).toBe(200)
    expect(((await stored(id)).shows as Doc[]).map((r) => r.comingSoon ?? false)).toEqual([true, false])
    const refused: Doc[] = [
      { shows: [{ ...rows[0], name: 'Made-up renamed', comingSoon: true }, rows[1]] },
      { shows: [{ ...rows[0], playlist: 'PLother' }, rows[1]] },
      { shows: [{ ...rows[0], display: 'hide' }, rows[1]] },
      { shows: [rows[0]] },
      { shows: [] },
      { shows: [rows[1], rows[0]] },
      { shows: [rows[0], rows[1], { playlist: 'PLnew', name: 'Made-up new', comingSoon: true }] },
      { shows: [{ ...rows[0], id: undefined, comingSoon: true }, rows[1]] },
    ]
    for (const body of refused) expect((await patch(id, curator, body)).status, JSON.stringify(body)).toBe(403)
    const after = (await stored(id)).shows as Doc[]
    expect(after.map((r) => [r.playlist, r.name, r.comingSoon ?? false])).toEqual([['PLone', 'Made-up one', true], ['PLtwo', 'Made-up two', false]])
    // An editor still changes the whole list.
    expect((await patch(id, staff, { shows: [{ ...rows[0], name: 'Made-up renamed' }] })).status).toBe(200)
    expect(((await stored(id)).shows as Doc[]).map((r) => r.name)).toEqual(['Made-up renamed'])
  })
})

describe('what the public reads', () => {
  it('a signed-out visitor reads both marks over REST on their own site only, and can filter on them', async () => {
    const id = await mkCreator('public', { comingSoon: true, shows: [{ playlist: 'PLpub', name: 'Made-up public show', comingSoon: true }] })
    const r = await h.rest(`/creators/${id}`, { site: 'A' })
    expect(r.status).toBe(200)
    expect(r.body.comingSoon).toBe(true)
    expect(r.body.shows[0].comingSoon).toBe(true)
    expect([403, 404]).toContain((await h.rest(`/creators/${id}`, { site: 'B' })).status)
    expect([403, 404]).toContain((await h.rest(`/creators/${id}`)).status)
    const found = await h.rest('/creators?where[comingSoon][equals]=true&limit=100', { site: 'A' })
    expect(found.status).toBe(200)
    const names = (found.body.docs as Doc[]).map((c) => c.name)
    expect(names).toContain('Made-up public')
    // The filter reaches nothing a visitor can't already read.
    expect(names).not.toContain('Made-up unlisted')
    expect(names).not.toContain('Made-up askedOut')
    expect(names).not.toContain('Made-up siteBSoon')
  })
})

describe('listing.hideEmpty', () => {
  const config = { collections: [] } as unknown as Config
  const base = () => ({ scope: { sitesFor: () => [], isAdmin: () => false }, enabled: () => false })

  it('is on unless set to false, and anything but true or false stops startup', () => {
    expect(checkOptions(base(), config).hideEmpty).toBe(true)
    expect(checkOptions({ ...base(), listing: {} }, config).hideEmpty).toBe(true)
    expect(checkOptions({ ...base(), listing: { hideEmpty: true } }, config).hideEmpty).toBe(true)
    expect(checkOptions({ ...base(), listing: { hideEmpty: false } }, config).hideEmpty).toBe(false)
    for (const hideEmpty of ['false', 0, 1, null, 'no', {}]) expect(() => checkOptions({ ...base(), listing: { hideEmpty } } as never, config), JSON.stringify(hideEmpty)).toThrow(/listing\.hideEmpty/)
    for (const listing of [null, false, 'off', 3]) expect(() => checkOptions({ ...base(), listing } as never, config), JSON.stringify(listing)).toThrow(/listing/)
  })

  it('set to false, every listed creator is listed, and the mark still shows only on a marked, empty one', async () => {
    const k = await startPayload((o) => ({ ...o, listing: { hideEmpty: false } }))
    try {
      await mkCreator('kFull', {}, k.payload)
      await mkVideo('kFullVideo', 'kFull', {}, k.payload)
      await mkCreator('kEmpty', {}, k.payload)
      await mkCreator('kSoon', { comingSoon: true }, k.payload)
      await mkCreator('kMarkedFull', { comingSoon: true }, k.payload)
      await mkVideo('kMarkedFullVideo', 'kMarkedFull', {}, k.payload)
      await mkCreator('kUnlisted', { listed: false }, k.payload)
      await mkCreator('kOtherSite', { tenant: 'B' }, k.payload)
      expect(await listed('A', null, k.payload)).toEqual({ kFull: false, kEmpty: false, kSoon: true, kMarkedFull: false })
    } finally {
      await stopHarness(k.payload)
    }
  })
})
