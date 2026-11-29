import { configToSchema } from '@payloadcms/graphql'
import { createRequire } from 'node:module'
import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { hasNestedQuery } from '../src/access.js'
import { as, person, startPayload, stopHarness, videoId, type Harness, type Person } from './harness.js'

// Queries that reach a creator's hidden show rows, its old own-filter names or its internal fields from a host's own
// collections, and the old own-filter name on a playlist rule. A curator or editor may use these only on the plugin's
// own collections, kept to their own sites; from a host collection only an admin may. Made-up creators and people.

const { graphql } = createRequire(import.meta.url)('graphql') as typeof import('graphql')

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let rest: Harness['rest']
let curatorA: Person, staffA: Person, admin: Person, curatorB: Person, staffB: Person
let hiddenId = '', legacyHiddenId = '', legacyOpenId = ''

const HIDDEN = 'Made-up secret show'
const NONE = 'Made-up show nobody has'
const NOTE = 'Made-up sync note'
const LEGACY_HIDDEN = 'Made-up old hidden filter'
const LEGACY_OPEN = 'Made-up old open filter'

const outcome = (work: Promise<unknown>) =>
  work.then(
    (r) => ({ ok: true, total: (r as Doc).totalDocs ?? null }),
    (e: { status?: number; message?: string }) => ({ ok: false, status: e.status ?? null, message: e.message ?? '' }),
  )

/** The same question asked about a value that's there and one that isn't: both must be refused, alike. */
async function refusedAlike(run: (value: string) => Promise<unknown>, there: string, label: string) {
  const a = await outcome(run(there))
  const b = await outcome(run(NONE))
  expect(a.ok, label).toBe(false)
  expect(a, label).toEqual(b)
}

beforeAll(async () => {
  const h = await startPayload((o) => o, {
    collections: [
      { slug: 'notes', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'creator', type: 'relationship', relationTo: 'creators' }] },
      { slug: 'lists', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'creators', type: 'relationship', relationTo: 'creators', hasMany: true }] },
    ],
  })
  payload = h.payload
  rest = h.rest
  curatorA = await person(payload, 'A', 'curator')
  staffA = await person(payload, 'A', 'staff')
  admin = await person(payload, 'A', 'admin')
  curatorB = await person(payload, 'B', 'curator')
  staffB = await person(payload, 'B', 'staff')
  const make = async (data: Doc) => String((await payload.create({ collection: 'creators', data: { tenant: 'A', listed: true, videosDefault: 'rules', ...data } as never })).id)
  hiddenId = await make({
    name: 'Made-up Kappa',
    channels: [{ handle: '@made-up-kappa' }],
    syncNote: NOTE,
    shows: [
      { playlist: 'PLmadeUpKappaSecret', name: HIDDEN, kind: 'show', display: 'hide' },
      { playlist: 'PLmadeUpKappaOpen', name: 'Made-up Kappa open show', kind: 'podcast', display: 'own' },
    ],
  })
  // Old own-filter names: one creator hides its shows, so its old entry is hidden; the other's old entry is its own.
  legacyHiddenId = await make({ name: 'Made-up Lambda', showsDisplay: 'hide', channels: [{ handle: '@made-up-lambda', playlists: [{ playlist: 'PLmadeUpLambdaOld', rule: 'exclude', showName: LEGACY_HIDDEN }] }] })
  legacyOpenId = await make({ name: 'Made-up Mu', channels: [{ handle: '@made-up-mu', playlists: [{ playlist: 'PLmadeUpMuOld', rule: 'exclude', showName: LEGACY_OPEN }] }] })
  for (const id of [hiddenId, legacyHiddenId, legacyOpenId]) {
    await payload.create({ collection: 'notes', data: { title: 'Made-up note', creator: id } as never })
    await payload.create({ collection: 'videos', data: { tenant: 'A', creator: id, youtubeId: videoId(`v${id.slice(-8)}`), title: 'Made-up episode', description: '', publishedAt: '2026-10-12T00:00:00.000Z', duration: 600, kind: 'care', passedRules: true, source: 'api', embeddable: true, playlists: [] } as never })
  }
  await payload.create({ collection: 'lists', data: { title: 'Made-up list', creators: [hiddenId, legacyHiddenId, legacyOpenId] } as never })
})
afterAll(() => stopHarness(payload))

describe('a host collection’s query through a relationship to creators', () => {
  const hostCounts = (p: Person | null, site: string) => ({
    'a relationship filter on a show’s name': (v: string) => payload.count({ collection: 'notes' as never, where: { 'creator.shows.name': { equals: v } }, ...as(p, site) }),
    'a has-many contains filter on a show’s name': (v: string) => payload.count({ collection: 'lists' as never, where: { creators: { contains: { 'shows.name': { equals: v } } } }, ...as(p, site) }),
    'a relationship filter on an internal field': (v: string) => payload.count({ collection: 'notes' as never, where: { 'creator.syncNote': { equals: v } }, ...as(p, site) }),
    'a has-many contains filter on an internal field': (v: string) => payload.count({ collection: 'lists' as never, where: { creators: { contains: { syncNote: { equals: v } } } }, ...as(p, site) }),
    'a relationship filter on an old own-filter name': (v: string) => payload.count({ collection: 'notes' as never, where: { 'creator.channels.playlists.showName': { equals: v } }, ...as(p, site) }),
  })
  const valueFor = (label: string) => (label.includes('internal') ? NOTE : label.includes('old') ? LEGACY_HIDDEN : HIDDEN)

  it('is refused for another site’s curators and editors, alike for a value that’s there and one that isn’t', async () => {
    for (const p of [curatorB, staffB])
      for (const site of ['A', 'B'])
        for (const [label, run] of Object.entries(hostCounts(p, site))) await refusedAlike(run, valueFor(label), `${p.role} on ${site}: ${label}`)
  })

  it('is refused for the creator’s own site’s curators and editors too: only an admin may', async () => {
    for (const p of [curatorA, staffA]) for (const [label, run] of Object.entries(hostCounts(p, 'A'))) await refusedAlike(run, valueFor(label), `${p.role}: ${label}`)
  })

  it('still answers an admin', async () => {
    for (const [label, run] of Object.entries(hostCounts(admin, 'A'))) {
      expect((await run(valueFor(label))).totalDocs, label).toBe(1)
      expect((await run(NONE)).totalDocs, label).toBe(0)
    }
  })

  it('is refused over REST and GraphQL for another site’s curator', async () => {
    const { token } = await payload.login({ collection: 'users', data: { email: curatorB.email, password: curatorB.password } })
    const a = await rest(`/notes/count?where[creator.shows.name][equals]=${encodeURIComponent(HIDDEN)}`, { site: 'A', token: token! })
    const b = await rest(`/notes/count?where[creator.shows.name][equals]=${encodeURIComponent(NONE)}`, { site: 'A', token: token! })
    expect(a.status).toBeGreaterThanOrEqual(400)
    expect({ status: a.status, body: a.body }).toEqual({ status: b.status, body: b.body })
    const { schema } = configToSchema(payload.config)
    const ask = async (v: string) => {
      const req = await createLocalReq({ user: curatorB as never, context: { site: 'A' } }, payload)
      const r = await graphql({ schema, source: `{ Notes(where: { creator__shows__name: { equals: "${v}" } }) { totalDocs } }`, contextValue: { req, headers: new Headers() } })
      return r.errors?.length ? { ok: false, message: r.errors.map((e) => e.message).join('|') } : { ok: true, data: r.data }
    }
    const g = await ask(HIDDEN)
    expect(g.ok).toBe(false)
    expect(g).toEqual(await ask(NONE))
  })

  it('a staff query on the plugin’s own collection doesn’t open the way for a host query on the same request, before, after or alongside it', async () => {
    const req = await createLocalReq({ user: curatorB as never, context: { site: 'A' } }, payload)
    const own = () => payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, overrideAccess: false, req })
    const host = (v: string) => payload.count({ collection: 'notes' as never, where: { 'creator.shows.name': { equals: v } }, overrideAccess: false, req })
    expect((await own()).totalDocs).toBe(0) // kept to site B, which has no such creator
    await refusedAlike(host, HIDDEN, 'after')
    const [, alongside] = await Promise.all([own(), outcome(host(HIDDEN))])
    expect(alongside.ok).toBe(false)
    expect((await own()).totalDocs).toBe(0)
  })

  it('the plugin’s own collections still answer their own site’s staff, kept to their sites', async () => {
    for (const p of [curatorA, staffA]) {
      expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(p, 'A') })).totalDocs).toBe(1)
      expect((await payload.count({ collection: 'videos', where: { 'creator.shows.name': { equals: HIDDEN } }, ...as(p, 'A') })).totalDocs).toBe(1)
      expect((await payload.count({ collection: 'creators', where: { syncNote: { equals: NOTE } }, ...as(p, 'A') })).totalDocs).toBe(1)
      expect((await payload.count({ collection: 'creators', where: { 'channels.playlists.showName': { equals: LEGACY_HIDDEN } }, ...as(p, 'A') })).totalDocs).toBe(1)
    }
    expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(curatorB, 'A') })).totalDocs).toBe(0)
  })

  it('a nested query in a value or a filtered join gets no staff pass, even with an own-site filter beside it', () => {
    expect(hasNestedQuery({ and: [{ 'shows.name': { equals: 'x' } }, { creators: { contains: { 'shows.name': { equals: 'x' } } } }] })).toBe(true)
    expect(hasNestedQuery({ OR: [{ rel: { Contains: { name: { equals: 'x' } } } }] })).toBe(true)
    expect(hasNestedQuery({ and: [{ 'shows.name': { in: ['x', 'y'] } }, { name: { equals: 'z' } }, { tenant: { in: ['A'] } }] })).toBe(false)
    expect(hasNestedQuery({ where: { near: { type: 'Point', coordinates: [0, 0] } } })).toBe(false)
  })
})

describe('the old own-filter name on a playlist rule', () => {
  const rule = (doc: Doc) => doc.channels?.[0]?.playlists?.[0]
  const read = async (p: Person | null, id: string, extra: Doc = {}) => (await payload.findByID({ collection: 'creators', id, depth: 0, ...as(p, 'A'), ...extra })) as Doc

  it('is blank for the public when its show is hidden, with the rule and its playlist still there', async () => {
    for (const p of [null, curatorB]) {
      const doc = await read(p, legacyHiddenId)
      expect(rule(doc).showName).toBeNull()
      expect(rule(doc).playlist).toBe('PLmadeUpLambdaOld')
      expect(rule(await read(p, legacyHiddenId, { select: { channels: true } })).showName).toBeNull()
      expect(rule(await read(p, legacyOpenId)).showName).toBe(LEGACY_OPEN)
    }
    const listed = (await payload.find({ collection: 'creators', depth: 0, pagination: false, ...as(null, 'A') })).docs as Doc[]
    expect(JSON.stringify(listed)).not.toContain(LEGACY_HIDDEN)
    expect(JSON.stringify(listed)).toContain(LEGACY_OPEN)
  })

  it('is blank over REST and GraphQL for the public', async () => {
    const r = await rest(`/creators/${legacyHiddenId}?depth=0`, { site: 'A' })
    expect(r.status).toBe(200)
    expect(JSON.stringify(r.body)).not.toContain(LEGACY_HIDDEN)
    const { schema } = configToSchema(payload.config)
    const req = await createLocalReq({ context: { site: 'A' } }, payload)
    const g = await graphql({ schema, source: '{ Creators { docs { name channels { playlists { playlist showName } } } } }', contextValue: { req, headers: new Headers() } })
    expect(g.errors).toBeUndefined()
    expect(JSON.stringify(g.data)).not.toContain(LEGACY_HIDDEN)
    expect(JSON.stringify(g.data)).toContain('PLmadeUpLambdaOld')
  })

  it('is read in full by the site’s staff and an admin', async () => {
    for (const p of [curatorA, staffA, admin]) expect(rule(await read(p, legacyHiddenId)).showName).toBe(LEGACY_HIDDEN)
  })

  it('can’t be filtered, sorted or read as distinct values by the public, here or through a relationship', async () => {
    await refusedAlike((v) => payload.count({ collection: 'creators', where: { 'channels.playlists.showName': { equals: v } }, ...as(null, 'A') }), LEGACY_HIDDEN, 'creators')
    await refusedAlike((v) => payload.count({ collection: 'creators', where: { Channels__Playlists__ShowName: { like: v } } as Where, ...as(null, 'A') }), LEGACY_HIDDEN, 'creators, GraphQL spelling')
    await refusedAlike((v) => payload.count({ collection: 'videos', where: { 'creator.channels.playlists.showName': { equals: v } }, ...as(null, 'A') }), LEGACY_HIDDEN, 'videos')
    for (const p of [null, curatorB]) {
      await refusedAlike((v) => payload.count({ collection: 'notes' as never, where: { 'creator.channels.playlists.showName': { equals: v } }, ...as(p, 'A') }), LEGACY_HIDDEN, 'notes')
    }
    expect((await outcome(payload.find({ collection: 'creators', sort: 'channels.playlists.showName', depth: 0, ...as(null, 'A') }))).ok).toBe(false)
    expect((await outcome(payload.findDistinct({ collection: 'creators', field: 'channels.playlists.showName' as never, ...as(null, 'A') }))).ok).toBe(false)
  })

  it('staff from another site filtering the plugin’s own collections stay on their own site', async () => {
    for (const v of [LEGACY_HIDDEN, NONE]) {
      expect((await payload.count({ collection: 'creators', where: { 'channels.playlists.showName': { equals: v } }, ...as(curatorB, 'A') })).totalDocs).toBe(0)
      expect((await payload.count({ collection: 'videos', where: { 'creator.channels.playlists.showName': { equals: v } }, ...as(curatorB, 'A') })).totalDocs).toBe(0)
    }
  })

  it('the rule’s playlist stays public to read and filter on', async () => {
    expect((await payload.count({ collection: 'creators', where: { 'channels.playlists.playlist': { equals: 'PLmadeUpLambdaOld' } }, ...as(null, 'A') })).totalDocs).toBe(1)
  })
})
