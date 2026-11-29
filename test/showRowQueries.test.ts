import { configToSchema } from '@payloadcms/graphql'
import { createRequire } from 'node:module'
import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { pathsOf, sortPaths, touchesInternal } from '../src/access.js'
import { listCreators, getCreator } from '../src/server/index.js'
import { as, person, startPayload, stopHarness, videoId, type Harness, type Person } from './harness.js'

// The copy of graphql that builds Payload's schema (Node loads it as CommonJS; an import here would load a second one).
const { graphql } = createRequire(import.meta.url)('graphql') as typeof import('graphql')

// Filters, sorts and distinct reads on a creator's podcasts and shows are for the people who may read a hidden show:
// an admin and the creator's own site's curators and editors. Everyone else gets the same answer whatever value they
// ask about. Made-up creators, shows and people.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let rest: Harness['rest']
let curator: Person, staff: Person, admin: Person, member: Person, curatorB: Person
let creatorId = ''

const HIDDEN = 'Made-up secret show'
const NONE = 'Made-up show nobody has'
const HIDDEN_LIST = 'PLmadeUpSecret'
const NO_LIST = 'PLmadeUpNobody'

/** What a query answered, in a form two answers can be compared by: a count, or the refusal's status and message. */
const outcome = (work: Promise<unknown>) =>
  work.then(
    (r) => ({ ok: true, total: (r as Doc).totalDocs ?? (r as Doc).values?.length ?? null }),
    (e: { status?: number; message?: string }) => ({ ok: false, status: e.status ?? null, message: e.message ?? '' }),
  )

/** The paths that name a show's name, each a way Payload reads one. */
const namePaths = ['shows.name', 'Shows.Name', 'SHOWS.name', 'shows__name', ' shows.name']
/** A Where for one path and value, plain and inside nested `and`/`or` in any case. */
const wheres = (path: string, value: string): Where[] => [
  { [path]: { equals: value } },
  { [path]: { like: value } },
  { and: [{ or: [{ [path]: { equals: value } }] }] },
  { AND: [{ OR: [{ [path]: { equals: value } }] }] } as unknown as Where,
  { Or: [{ name: { exists: true } }, { And: [{ [path]: { in: [value] } }] }] } as unknown as Where,
]

async function gql(p: Person | null, source: string) {
  const { schema } = configToSchema(payload.config)
  const req = await createLocalReq({ user: p ? (p as never) : undefined, context: { site: 'A' } }, payload)
  return graphql({ schema, source, contextValue: { req, headers: new Headers() } })
}
const gqlOutcome = async (p: Person | null, source: string) => {
  const r = await gql(p, source)
  return r.errors?.length ? { ok: false, message: r.errors.map((e) => e.message).join('|') } : { ok: true, data: r.data }
}

beforeAll(async () => {
  const h = await startPayload((o) => o, {
    collections: [
      // A host's own collection that points at creators: its queries reach show rows through the relationship.
      { slug: 'notes', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'creator', type: 'relationship', relationTo: 'creators' }] },
    ],
  })
  payload = h.payload
  rest = h.rest
  curator = await person(payload, 'A', 'curator')
  staff = await person(payload, 'A', 'staff')
  admin = await person(payload, 'A', 'admin')
  member = await person(payload, 'A')
  curatorB = await person(payload, 'B', 'curator')
  creatorId = String(
    (
      await payload.create({
        collection: 'creators',
        data: {
          tenant: 'A',
          name: 'Made-up Iota',
          listed: true,
          videosDefault: 'rules',
          channels: [{ handle: '@made-up-iota' }],
          shows: [
            { playlist: HIDDEN_LIST, name: HIDDEN, kind: 'show', display: 'hide' },
            { playlist: 'PLmadeUpOpen', name: 'Made-up open show', kind: 'podcast', display: 'own' },
          ],
        } as never,
      })
    ).id,
  )
  await payload.create({ collection: 'videos', data: { tenant: 'A', creator: creatorId, youtubeId: videoId('iota1'), title: 'Made-up open episode', description: '', publishedAt: '2026-10-12T00:00:00.000Z', duration: 600, kind: 'care', passedRules: true, source: 'api', embeddable: true, playlists: ['PLmadeUpOpen'] } as never })
  await payload.create({ collection: 'notes', data: { title: 'Made-up note', creator: creatorId } as never })
})
afterAll(() => stopHarness(payload))

describe('who may query show rows, over the Local API', () => {
  it('a visitor and a person with no role get the same answer for a hidden show’s name as for one that doesn’t exist', async () => {
    for (const p of [null, member])
      for (const path of namePaths)
        for (const [i, w] of wheres(path, HIDDEN).entries()) {
          const none = wheres(path, NONE)[i]!
          for (const run of [
            (where: Where) => payload.count({ collection: 'creators', where, ...as(p, 'A') }),
            (where: Where) => payload.find({ collection: 'creators', where, depth: 0, ...as(p, 'A') }),
          ]) {
            const hidden = await outcome(run(w))
            expect(hidden.ok, `${path} ${JSON.stringify(w)}`).toBe(false)
            expect(hidden).toEqual(await outcome(run(none)))
          }
        }
  })

  it('the same holds for the playlist, the display and every other field in a row, fields added later included', async () => {
    const pairs: [string, unknown, unknown][] = [
      ['shows.playlist', HIDDEN_LIST, NO_LIST],
      ['shows.display', 'hide', 'made-up-display'],
      ['shows.kind', 'show', 'made-up-kind'],
      ['shows', null, null],
    ]
    for (const [path, a, b] of pairs) {
      const q = (v: unknown): Where => (v === null ? { [path]: { exists: true } } : { [path]: { equals: v } })
      const hidden = await outcome(payload.count({ collection: 'creators', where: q(a), ...as(null, 'A') }))
      expect(hidden.ok, path).toBe(false)
      expect(hidden).toEqual(await outcome(payload.count({ collection: 'creators', where: q(b), ...as(null, 'A') })))
    }
    // Every field the rows have now, read from the config, so a field added later is covered without a new test.
    const shows = payload.collections.creators!.config.flattenedFields.find((f) => f.name === 'shows') as { flattenedFields: { name: string }[] }
    const rowFields = shows.flattenedFields.map((f) => f.name)
    expect(rowFields.length).toBeGreaterThan(5)
    for (const f of rowFields) {
      const r = await outcome(payload.count({ collection: 'creators', where: { [`shows.${f}`]: { exists: true } }, ...as(null, 'A') }))
      expect(r.ok, f).toBe(false)
      const s = await outcome(payload.find({ collection: 'creators', sort: `shows.${f}`, depth: 0, ...as(null, 'A') }))
      expect(s.ok, f).toBe(false)
    }
  })

  it('a visitor can’t sort or read distinct values on a show field, in any spelling of the sort', async () => {
    for (const sort of ['shows.name', '-shows.name', '+shows.name', 'name,shows.name', 'name, -Shows.Name', 'shows__name'] as (string | string[])[]) {
      const r = await outcome(payload.find({ collection: 'creators', sort: sort as string, depth: 0, ...as(null, 'A') }))
      expect(r.ok, String(sort)).toBe(false)
    }
    const listed = await outcome(payload.find({ collection: 'creators', sort: ['name', '-shows.name'] as never, depth: 0, ...as(null, 'A') }))
    expect(listed.ok).toBe(false)
    for (const field of ['shows.name', 'shows.playlist', 'Shows.Display']) {
      const r = await outcome(payload.findDistinct({ collection: 'creators', field: field as never, ...as(null, 'A') }))
      expect(r.ok, field).toBe(false)
    }
  })

  it('a query from videos or from a host’s own collection through a relationship to creators gets the same answer', async () => {
    for (const collection of ['videos', 'notes'] as const)
      for (const path of ['creator.shows.name', 'creator__shows__name', 'Creator.Shows.Name']) {
        const hidden = await outcome(payload.count({ collection: collection as never, where: { [path]: { equals: HIDDEN } }, ...as(null, 'A') }))
        const none = await outcome(payload.count({ collection: collection as never, where: { [path]: { equals: NONE } }, ...as(null, 'A') }))
        expect(hidden.ok, `${collection} ${path}`).toBe(false)
        expect(hidden).toEqual(none)
      }
    for (const collection of ['videos', 'notes'] as const) {
      const r = await outcome(payload.find({ collection: collection as never, sort: 'creator.shows.name', depth: 0, ...as(null, 'A') }))
      expect(r.ok, collection).toBe(false)
    }
  })

  it('the site’s curators and editors and an admin still filter and sort on show rows, kept to their own sites', async () => {
    for (const p of [curator, staff, admin]) {
      expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(p, 'A') })).totalDocs).toBe(1)
      expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: NONE } }, ...as(p, 'A') })).totalDocs).toBe(0)
      expect((await payload.count({ collection: 'videos', where: { 'creator.shows.playlist': { equals: HIDDEN_LIST } }, ...as(p, 'A') })).totalDocs).toBe(1)
      expect((await payload.find({ collection: 'creators', sort: '-shows.name', depth: 0, ...as(p, 'A') })).totalDocs).toBe(1)
    }
    // Another site's curator may query, but only their own site's creators.
    expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(curatorB, 'B') })).totalDocs).toBe(0)
  })

  it('the public pages still list the creator and its open show', async () => {
    const visitor = createLocalReq({ context: { site: 'A' } }, payload)
    const list = (await listCreators(await visitor)) as Doc
    expect(list.creators.map((c: Doc) => c.name)).toContain('Made-up Iota')
    const page = (await getCreator(await createLocalReq({ context: { site: 'A' } }, payload), { slug: list.creators.find((c: Doc) => c.name === 'Made-up Iota').slug })) as Doc
    expect(page.creator.shows.map((s: Doc) => s.name)).toEqual(['Made-up open show'])
  })
})

describe('who may query show rows, over REST and GraphQL', () => {
  it('REST find and count answer a visitor the same for a hidden show’s name as for one that doesn’t exist', async () => {
    const q = (v: string) => [
      `/creators/count?where[shows.name][like]=${encodeURIComponent(v)}`,
      `/creators?depth=0&where[or][0][shows.name][equals]=${encodeURIComponent(v)}`,
      `/creators?depth=0&where[OR][0][and][0][Shows.Name][equals]=${encodeURIComponent(v)}`,
      `/creators/count?where[shows.playlist][equals]=${encodeURIComponent(v === HIDDEN ? HIDDEN_LIST : NO_LIST)}`,
      `/videos/count?where[creator.shows.name][equals]=${encodeURIComponent(v)}`,
    ]
    const hidden = q(HIDDEN)
    const none = q(NONE)
    for (const [i, path] of hidden.entries()) {
      const a = await rest(path, { site: 'A' })
      const b = await rest(none[i]!, { site: 'A' })
      expect(a.status, path).toBeGreaterThanOrEqual(400)
      expect({ status: a.status, body: a.body }).toEqual({ status: b.status, body: b.body })
    }
    for (const sort of ['shows.name', '-shows.name', 'name,shows.name']) expect((await rest(`/creators?depth=0&sort=${encodeURIComponent(sort)}`, { site: 'A' })).status, sort).toBeGreaterThanOrEqual(400)
  })

  it('REST still answers the site’s curator', async () => {
    const { token } = await payload.login({ collection: 'users', data: { email: curator.email, password: curator.password } })
    const r = await rest(`/creators/count?where[shows.name][equals]=${encodeURIComponent(HIDDEN)}`, { site: 'A', token: token! })
    expect(r.status).toBe(200)
    expect(r.body.totalDocs).toBe(1)
  })

  it('GraphQL answers a visitor the same for a hidden show’s name as for one that doesn’t exist, and still answers staff', async () => {
    const queries = (v: string) => [
      `{ Creators(where: { shows__name: { equals: "${v}" } }) { totalDocs } }`,
      `{ Creators(where: { OR: [{ AND: [{ shows__name: { like: "${v}" } }] }] }) { totalDocs } }`,
      `{ Videos(where: { creator__shows__name: { equals: "${v}" } }) { totalDocs } }`,
    ]
    const hidden = queries(HIDDEN)
    const none = queries(NONE)
    for (const [i, source] of hidden.entries()) {
      const a = await gqlOutcome(null, source)
      expect(a.ok, source).toBe(false)
      expect(a).toEqual(await gqlOutcome(null, none[i]!))
    }
    const sorted = await gqlOutcome(null, '{ Creators(sort: "shows__name") { totalDocs } }')
    expect(sorted.ok).toBe(false)
    const forStaff = await gqlOutcome(staff, hidden[0]!)
    expect(forStaff).toEqual({ ok: true, data: { Creators: { totalDocs: 1 } } })
    const noneForStaff = await gqlOutcome(staff, none[0]!)
    expect(noneForStaff).toEqual({ ok: true, data: { Creators: { totalDocs: 0 } } })
  })
})

describe('the query guard reads paths as Payload does', () => {
  const internal = { own: ['syncNote', 'shows'], related: { creator: ['syncNote', 'shows'] } }

  it('finds paths inside and/or in any case, at any depth', () => {
    const where = { AND: [{ Or: [{ 'shows.name': { equals: 'x' } }] }, { name: { equals: 'y' } }] }
    expect(pathsOf(where).sort()).toEqual(['name', 'shows.name'])
  })

  it('splits a sort on commas, in a list or in text, with signs and spaces', () => {
    expect(sortPaths('name, -shows.name')).toEqual(['name', '-shows.name'])
    expect(sortPaths(['name,+Shows.Name', ' slug '])).toEqual(['name', '+Shows.Name', 'slug'])
    expect(sortPaths(undefined)).toEqual([])
  })

  it('a listed field covers every field inside it, in any case, with GraphQL’s double underscore and through a relationship', () => {
    for (const p of ['shows', 'shows.name', 'Shows.Name', 'shows__playlist', '-shows.display', '+shows.madeUpLater', ' shows.id ', 'creator.shows.name', 'Creator__Shows__Name', 'syncNote', 'creator.syncNote'])
      expect(touchesInternal(p, internal), p).toBe(true)
    for (const p of ['showsDisplay', 'name', 'creator.name', 'creator.showsDisplay', 'channels.handle']) expect(touchesInternal(p, internal), p).toBe(false)
  })
})
