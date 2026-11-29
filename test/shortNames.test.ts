import { createLocalReq, type CollectionConfig, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { creatorDisplayName, creatorFullName, CREATOR_CURATOR_FIELDS, CREATOR_CURATOR_ROW_FIELDS, DAYS, SHORT_NAME_MAX } from '../src/index.js'
import { getCreator, getVideo, listCreators, listVideos } from '../src/server/index.js'
import { as, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// A creator's short name: who may set it, what the field takes, and what the public reads. Made-up sites A and B,
// made-up people, creators and videos.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let member: Person, curator: Person, staff: Person, admin: Person, curatorB: Person, staffB: Person
const tokens: Record<string, string> = {}
const ids: Record<string, string> = {}

const stored = async (id: string): Promise<Doc> => (await (payload.db as any).collections.creators.findById(id).lean()) as Doc // eslint-disable-line @typescript-eslint/no-explicit-any
const patch = (id: string, p: Person | null, body: Doc, site?: string) => h.rest(`/creators/${id}`, { method: 'PATCH', token: p ? tokens[p.id] : undefined, site, body })
const reqOf = (p: Person | null, site?: string) => createLocalReq({ user: (p ?? undefined) as never, context: site ? { site } : {} }, payload)
let n = 0
const mkCreator = async (key: string, data: Doc = {}) => {
  ids[key] = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${key}`, videosDefault: 'rules', channels: [{ handle: `@${key}` }], ...data } as never })).id)
  return ids[key]!
}
const mkVideo = async (key: string, creator: string, data: Doc = {}) => {
  ids[key] = String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: ids[creator], youtubeId: videoId(`s${++n}`), title: `Made-up ${key}`, kind: 'care', passedRules: true, source: 'api', ...data } as never })).id)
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
  await mkCreator('long', { name: 'The Made-up Society of Long Names', shortName: 'MSLN', bio: 'Made-up bio' })
  await mkCreator('plain')
  await mkCreator('unlisted', { listed: false, shortName: 'UNL' })
  await mkCreator('siteB', { tenant: 'B', shortName: 'BETA' })
  await mkVideo('longVideo', 'long')
  await mkVideo('plainVideo', 'plain')
  await mkVideo('siteBVideo', 'siteB', { tenant: 'B' })
})
afterAll(() => stopHarness(payload))

describe('the two name helpers', () => {
  it('the short name when there is one, else the full name; the full name only when a different short one shows', () => {
    expect(creatorDisplayName({ name: 'Made-up Alpha', shortName: 'MUA' })).toBe('MUA')
    expect(creatorFullName({ name: 'Made-up Alpha', shortName: 'MUA' })).toBe('Made-up Alpha')
    for (const shortName of [undefined, null, '', '   ', 7 as never]) {
      expect(creatorDisplayName({ name: 'Made-up Alpha', shortName })).toBe('Made-up Alpha')
      expect(creatorFullName({ name: 'Made-up Alpha', shortName })).toBeNull()
    }
    expect(creatorDisplayName({ name: ' Made-up Alpha ', shortName: ' MUA ' })).toBe('MUA')
    expect(creatorFullName({ name: 'Made-up Alpha', shortName: ' Made-up Alpha ' })).toBeNull()
    expect(creatorDisplayName(null)).toBe('')
    expect(creatorFullName(undefined)).toBeNull()
    expect(creatorDisplayName({ shortName: 'MUA' })).toBe('MUA')
    expect(creatorFullName({ shortName: 'MUA' })).toBeNull()
  })
})

describe('what the field takes', () => {
  it(`${SHORT_NAME_MAX} characters pass and one more is refused, over REST and the Local API, and nothing is saved`, async () => {
    const id = await mkCreator('length')
    const ok = 'x'.repeat(SHORT_NAME_MAX)
    expect((await patch(id, staff, { shortName: ok })).status).toBe(200)
    expect((await stored(id)).shortName).toBe(ok)
    const r = await patch(id, staff, { shortName: `${ok}y` })
    expect(r.status).toBe(400)
    await expect(payload.update({ collection: 'creators', id, data: { shortName: `${ok}y` } as never, ...as(admin) })).rejects.toMatchObject({ status: 400 })
    // Server code with no person gets the same answer.
    await expect(payload.update({ collection: 'creators', id, data: { shortName: `${ok}y` } as never })).rejects.toMatchObject({ status: 400 })
    await expect(payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up too long', shortName: `${ok}y`, channels: [{ handle: '@toolong' }] } as never })).rejects.toMatchObject({ status: 400 })
    expect((await stored(id)).shortName).toBe(ok)
  })

  it('spaces at the ends are dropped before the length is checked, and a blank one is stored as none', async () => {
    const id = await mkCreator('trim')
    expect((await patch(id, staff, { shortName: `  ${'x'.repeat(SHORT_NAME_MAX)}   ` })).status).toBe(200)
    expect((await stored(id)).shortName).toBe('x'.repeat(SHORT_NAME_MAX))
    expect((await patch(id, staff, { shortName: '  MUT ' })).body.doc.shortName).toBe('MUT')
    for (const blank of ['', '    ', null]) {
      expect((await patch(id, staff, { shortName: blank })).status, JSON.stringify(blank)).toBe(200)
      expect((await stored(id)).shortName ?? null).toBeNull()
    }
  })

  it('a value that isn’t text is refused', async () => {
    const id = await mkCreator('shape')
    for (const bad of [{ $ne: 'x' }, ['a', 'b'], { a: 'b' }]) expect((await patch(id, staff, { shortName: bad })).status, JSON.stringify(bad)).toBe(400)
    expect((await stored(id)).shortName ?? null).toBeNull()
  })
})

describe('who sets it', () => {
  it('the site’s curators, editors and admins, over REST and the Local API', async () => {
    const id = await mkCreator('set')
    for (const [p, value] of [[curator, 'CUR'], [staff, 'STF'], [admin, 'ADM']] as const) {
      const r = await patch(id, p, { shortName: value })
      expect(r.status).toBe(200)
      expect(r.body.doc.shortName).toBe(value)
      expect((await stored(id)).shortName).toBe(value)
    }
    await payload.update({ collection: 'creators', id, data: { shortName: 'LOC' } as never, ...as(curator) })
    expect((await stored(id)).shortName).toBe('LOC')
    expect(CREATOR_CURATOR_FIELDS).toEqual(['shortName', 'comingSoon'])
    expect(CREATOR_CURATOR_ROW_FIELDS).toEqual({ shows: ['comingSoon'] })
  })

  it('a curator sends the whole record back with a new short name, as the admin does, and it saves', async () => {
    const id = await mkCreator('whole', { bio: 'Made-up bio', website: 'https://example.test/whole', syncDays: [DAYS[1]], syncHour: 7, shows: [{ playlist: 'PLwhole', name: 'Made-up show' }] })
    const read = (await h.rest(`/creators/${id}?depth=0`, { token: tokens[curator.id] })).body as Doc
    expect(read.syncHour).toBe(7)
    const r = await patch(id, curator, { ...read, shortName: 'WHL' })
    expect(r.status).toBe(200)
    expect(await stored(id)).toMatchObject({ shortName: 'WHL', bio: 'Made-up bio', website: 'https://example.test/whole', syncHour: 7 })
  })

  it('a curator changes nothing else on a creator: each other field is refused, alone or beside a short name', async () => {
    const id = await mkCreator('narrow', { shortName: 'NRW', bio: 'Made-up bio' })
    const before = await stored(id)
    const others: Doc[] = [{ name: 'Made-up renamed' }, { slug: 'made-up-moved' }, { listed: false }, { bio: 'Made-up other bio' }, { website: 'https://example.test/other' }, { videosDefault: 'picked' }, { doNotFeature: true }, { doNotFeatureNote: 'Made-up note' }, { showsDisplay: 'hide' }, { shows: [{ playlist: 'PLother' }] }, { channels: [{ handle: '@other' }] }, { syncHour: 3 }, { syncDays: [DAYS[2]] }, { tenant: 'B' }]
    for (const other of others) {
      expect((await patch(id, curator, other)).status, JSON.stringify(other)).toBe(403)
      expect((await patch(id, curator, { shortName: 'NEW', ...other })).status, JSON.stringify(other)).toBe(403)
      await expect(payload.update({ collection: 'creators', id, data: { shortName: 'NEW', ...other } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    }
    const after = await stored(id)
    expect(after.shortName).toBe('NRW')
    expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null })
  })

  it('a curator can’t change a list’s row under the id it keeps', async () => {
    const id = await mkCreator('rows', { shows: [{ playlist: 'PLrows', name: 'Made-up show' }] })
    const before = await stored(id)
    const [channel, show] = [String(before.channels[0].id), String(before.shows[0].id)]
    const changes: Doc[] = [
      { channels: [{ id: channel, handle: '@other' }] },
      { channels: [{ id: channel, handle: '@rows', excludeKeywords: 'made-up' }] },
      { shows: [{ id: show, playlist: 'PLrows', name: 'Made-up renamed' }] },
      { shows: [{ id: show, playlist: 'PLelsewhere', name: 'Made-up show' }] },
    ]
    for (const change of changes) {
      expect((await patch(id, curator, { shortName: 'ROW', ...change })).status, JSON.stringify(change)).toBe(403)
      await expect(payload.update({ collection: 'creators', id, data: change as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    }
    const after = await stored(id)
    expect({ ...after, updatedAt: null }).toEqual({ ...before, updatedAt: null })
    // An editor still changes them.
    expect((await patch(id, staff, { shows: [{ id: show, playlist: 'PLrows', name: 'Made-up renamed' }] })).status).toBe(200)
  })

  it('a curator still can’t add or delete a creator', async () => {
    expect((await h.rest('/creators', { method: 'POST', token: tokens[curator.id], body: { tenant: 'A', name: 'Made-up by a curator', shortName: 'CUR', channels: [{ handle: '@bycurator' }] } })).status).toBe(403)
    expect((await h.rest(`/creators/${ids.plain}`, { method: 'DELETE', token: tokens[curator.id] })).status).toBe(403)
    expect(await stored(ids.plain!)).toBeTruthy()
  })

  it('another site’s curator and editor, a member and a signed-out visitor are refused, and nothing changes', async () => {
    const refusals: [string, Person | null, string | undefined][] = [['another site’s curator', curatorB, undefined], ['another site’s editor', staffB, undefined], ['a member', member, undefined], ['a visitor', null, 'A'], ['a visitor with no site', null, undefined]]
    for (const [who, p, site] of refusals) {
      const r = await patch(ids.long!, p, { shortName: 'TAKEN' }, site)
      expect(r.status, who).toBeOneOf([401, 403, 404])
      expect(JSON.stringify(r.body), who).not.toContain('MSLN')
      await expect(payload.update({ collection: 'creators', id: ids.long!, data: { shortName: 'TAKEN' } as never, ...as(p, site) }), who).rejects.toMatchObject({ status: expect.toBeOneOf([401, 403, 404]) })
    }
    // A bulk update by another site's curator reaches none of this site's creators.
    const bulk = await h.rest('/creators?where[id][exists]=true', { method: 'PATCH', token: tokens[curatorB.id], body: { shortName: 'TAKEN' } })
    expect(bulk.status).toBeOneOf([200, 403])
    expect((await stored(ids.long!)).shortName).toBe('MSLN')
    expect((await stored(ids.plain!)).shortName ?? null).toBeNull()
  })

  it('an override that opens creator updates to everyone changes none of this', async () => {
    expect((await patch(ids.plain!, member, { shortName: 'OPEN' })).status).toBe(403)
    expect((await patch(ids.plain!, null, { shortName: 'OPEN' }, 'A')).status).toBeOneOf([401, 403])
    expect((await stored(ids.plain!)).shortName ?? null).toBeNull()
  })
})

describe('what the public reads', () => {
  it('a signed-out visitor and a member read it and filter on it, on their own site only', async () => {
    for (const who of [{ site: 'A' }, { token: tokens[member.id], site: 'A' }]) {
      expect((await h.rest(`/creators/${ids.long}?depth=0`, who)).body.shortName).toBe('MSLN')
      const found = await h.rest('/creators?where[shortName][equals]=MSLN&depth=0', who)
      expect(found.status).toBe(200)
      expect((found.body.docs as Doc[]).map((d) => d.name)).toEqual(['The Made-up Society of Long Names'])
      // An unlisted creator's and another site's don't answer to their short names.
      for (const hidden of ['UNL', 'BETA']) expect((await h.rest(`/creators?where[shortName][equals]=${hidden}&depth=0`, who)).body.docs).toEqual([])
      expect((await h.rest(`/creators/${ids.unlisted}?depth=0`, who)).status).toBe(404)
      expect((await h.rest(`/creators/${ids.siteB}?depth=0`, who)).status).toBe(404)
    }
    expect((await h.rest(`/creators/${ids.long}?depth=0`)).status).toBeOneOf([403, 404])
    const local = (await payload.findByID({ collection: 'creators', id: ids.long!, depth: 0, ...as(null, 'A') })) as Doc
    expect(local.shortName).toBe('MSLN')
  })

  it('the server functions carry it on every creator they answer with, the same for staff as for a visitor', async () => {
    const list = (await listCreators(await reqOf(null, 'A'))) as Doc
    expect(Object.fromEntries(list.creators.map((c: Doc) => [c.name, c.shortName]))).toMatchObject({ 'The Made-up Society of Long Names': 'MSLN', 'Made-up plain': null })
    expect(JSON.stringify(list)).not.toContain('UNL')
    expect(JSON.stringify(list)).not.toContain('BETA')
    const grid = (await listVideos(await reqOf(null, 'A'))) as Doc
    const by = Object.fromEntries(grid.videos.map((v: Doc) => [v.title, v.creator]))
    expect(by['Made-up longVideo']).toEqual({ id: ids.long, name: 'The Made-up Society of Long Names', shortName: 'MSLN', slug: 'the-made-up-society-of-long-names' })
    expect(by['Made-up plainVideo']).toMatchObject({ name: 'Made-up plain', shortName: null })
    expect(by['Made-up siteBVideo']).toBeUndefined()
    const page = (await getCreator(await reqOf(null, 'A'), { slug: 'the-made-up-society-of-long-names' })) as Doc
    expect(page.creator).toMatchObject({ name: 'The Made-up Society of Long Names', shortName: 'MSLN' })
    expect(page.videos[0].creator.shortName).toBe('MSLN')
    const one = (await getVideo(await reqOf(null, 'A'), { youtubeId: page.videos[0].youtubeId })) as Doc
    expect(one.video.creator).toMatchObject({ name: 'The Made-up Society of Long Names', shortName: 'MSLN' })
    for (const p of [member, curator, staff, admin, staffB]) {
      expect(await listCreators(await reqOf(p, 'A'))).toEqual(list)
      expect(await listVideos(await reqOf(p, 'A'))).toEqual(grid)
    }
    expect(((await listCreators(await reqOf(null))) as Doc).creators).toEqual([])
    expect(((await listCreators(await reqOf(null, 'B'))) as Doc).creators.map((c: Doc) => c.shortName)).toEqual(['BETA'])
  })

  it('a stored short name that got past the field some other way is trimmed and cut before it reaches a page', async () => {
    const id = await mkCreator('raw')
    // Marked Coming soon so the creator, who has no videos, stays on the list.
    await (payload.db as any).collections.creators.updateOne({ _id: id }, { $set: { shortName: `  ${'y'.repeat(SHORT_NAME_MAX + 20)}`, comingSoon: true } }) // eslint-disable-line @typescript-eslint/no-explicit-any
    const card = ((await listCreators(await reqOf(null, 'A'))) as Doc).creators.find((c: Doc) => c.id === id)
    expect(card.shortName).toBe('y'.repeat(SHORT_NAME_MAX))
    await (payload.db as any).collections.creators.collection.updateOne({ _id: (await stored(id))._id }, { $set: { shortName: { made: 'up' } } }) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(((await listCreators(await reqOf(null, 'A'))) as Doc).creators.find((c: Doc) => c.id === id).shortName).toBeNull()
  })
})
