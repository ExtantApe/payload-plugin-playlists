import { createLocalReq, type CollectionBeforeOperationHook, type Config, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scopedByGuard } from '../src/access.js'
import { as, person, startPayload, stopHarness, videoId, type Person } from './harness.js'

// The query mark a curator's or editor's query carries once the guard has kept it to their own sites. It covers only
// paths stored on the plugin's own records, and the one relationship the guard keeps to those sites as well (a video's
// creator). Fields a host adds, relationships included, are covered only when they're stored on the record. No host
// hook, field rule or callback is handed the marked request. Made-up creators and people.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let curatorA: Person, staffA: Person, admin: Person, curatorB: Person, staffB: Person

const HIDDEN = 'Made-up hidden show'
const OPEN = 'Made-up open show'
const NONE = 'Made-up show nobody has'

/** Each time host code ran: where, and whether the request it was handed carried an open mark. */
const seen: { where: string; open: boolean }[] = []
const note = (where: string, req: PayloadRequest | undefined) => {
  if (req) seen.push({ where, open: scopedByGuard(req) })
}

const outcome = (work: Promise<unknown>) =>
  work.then(
    (r) => ({ ok: true, total: (r as Doc).totalDocs ?? null }),
    (e: { status?: number; message?: string }) => ({ ok: false, status: e.status ?? null, message: e.message ?? '' }),
  )

/** The same question asked about a value that's there and one that isn't: both must be refused, alike. */
async function refusedAlike(run: (value: string) => Promise<unknown>, label: string) {
  const a = await outcome(run(HIDDEN))
  const b = await outcome(run(NONE))
  expect(a.ok, label).toBe(false)
  expect(a, label).toEqual(b)
}

/** A host hook on creators that runs a query of its own with the request it's given, once per outer query. */
const hostHook =
  (where: string): CollectionBeforeOperationHook =>
  async ({ args, operation, req }) => {
    note(`${where} hook req`, req)
    note(`${where} hook args.req`, (args as { req?: PayloadRequest }).req)
    const ctx = req.context as { askNotes?: string; asked?: boolean }
    if ((operation === 'read' || operation === 'count') && ctx.askNotes && !ctx.asked) {
      ctx.asked = true
      const answer = await outcome(req.payload.count({ collection: 'notes' as never, where: { 'creator.shows.name': { equals: ctx.askNotes } }, overrideAccess: false, req }))
      ;(req.context as { answer?: unknown }).answer = answer
    }
    return args
  }

/** A host field rule on creators that runs a query of its own with the request it's given, once per outer query. */
const hostFieldRule =
  (where: string) =>
  async ({ req, doc }: { req: PayloadRequest; doc?: unknown }) => {
    note(where, req)
    const ctx = req.context as { askNotesInRule?: string; askedInRule?: boolean }
    if (!doc && ctx.askNotesInRule && !ctx.askedInRule) {
      ctx.askedInRule = true
      const answer = await outcome(req.payload.count({ collection: 'notes' as never, where: { 'creator.shows.name': { equals: ctx.askNotesInRule } }, overrideAccess: false, req }))
      ;(req.context as { answer?: unknown }).answer = answer
    }
    return true
  }

/** A plugin listed after Playlists that adds its own hook and field to creators. */
const laterPlugin = (config: Config): Config => ({
  ...config,
  blocks: [...(config.blocks ?? []), { slug: 'hostCard', fields: [{ name: 'cardTag', type: 'text', access: { read: hostFieldRule('shared block field rule') } }] }],
  collections: (config.collections ?? []).map((c) => (c.slug === 'creators' ? { ...c, fields: [...c.fields, { name: 'laterTag', type: 'text', access: { read: hostFieldRule('later plugin field rule') } }, { name: 'cards', type: 'blocks', blocks: [], blockReferences: ['hostCard'] }], hooks: { ...c.hooks, beforeOperation: [...(c.hooks?.beforeOperation ?? []), hostHook('later plugin')] } } : c)),
})

beforeAll(async () => {
  const h = await startPayload(
    (o) => ({
      ...o,
      scope: {
        ...o.scope,
        ofRequest: (req) => (note('ofRequest', req), o.scope.ofRequest?.(req) ?? null),
        sitesFor: (req, role) => (note('sitesFor', req), o.scope.sitesFor(req, role)),
        isAdmin: (req) => (note('isAdmin', req), o.scope.isAdmin(req)),
      },
      shows: { ...o.shows, siteDisplay: (req) => (note('siteDisplay', req), undefined) },
      overrides: {
        creators: (c) => ({
          ...c,
          fields: [
            ...c.fields,
            { name: 'related', type: 'relationship', relationTo: 'creators' },
            { name: 'extra', type: 'group', fields: [{ name: 'hostTag', type: 'text', access: { read: hostFieldRule('override field rule') } }] },
          ],
          hooks: { ...c.hooks, beforeOperation: [...(c.hooks?.beforeOperation ?? []), hostHook('override')] },
          access: { ...c.access, read: (args) => (note('override access', args.req), true) },
        }),
      },
    }),
    {
      collections: [{ slug: 'notes', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'creator', type: 'relationship', relationTo: 'creators' }] }],
      plugins: [laterPlugin],
    },
  )
  payload = h.payload
  curatorA = await person(payload, 'A', 'curator')
  staffA = await person(payload, 'A', 'staff')
  admin = await person(payload, 'A', 'admin')
  curatorB = await person(payload, 'B', 'curator')
  staffB = await person(payload, 'B', 'staff')
  const make = async (data: Doc) =>
    String((await payload.create({ collection: 'creators', data: { listed: true, videosDefault: 'rules', ...data } as never })).id)
  const hiddenA = await make({ tenant: 'A', name: 'Made-up Hotel', channels: [{ handle: '@made-up-hotel' }], shows: [{ playlist: 'PLmadeupHotelHidden', name: HIDDEN, kind: 'show', display: 'hide' }] })
  const openA = await make({ tenant: 'A', name: 'Made-up India', channels: [{ handle: '@made-up-india' }], shows: [{ playlist: 'PLmadeupIndiaOpen', name: OPEN, kind: 'show', display: 'own' }], related: hiddenA })
  await make({ tenant: 'B', name: 'Made-up Juliet', channels: [{ handle: '@made-up-juliet' }], shows: [{ playlist: 'PLmadeupJulietOpen', name: 'Made-up other show', kind: 'show', display: 'own' }], related: hiddenA })
  await payload.create({ collection: 'notes' as never, data: { title: 'Made-up note', creator: hiddenA } as never })
  await payload.create({
    collection: 'videos',
    data: { tenant: 'A', creator: openA, youtubeId: videoId('vmark'), title: 'Made-up video', description: '', publishedAt: '2026-10-12T00:00:00.000Z', duration: 600, kind: 'care', passedRules: true, source: 'api', embeddable: true, playlists: [] } as never,
  })
})

afterAll(async () => {
  await stopHarness(payload)
})

describe('a path through a relationship a host added', () => {
  for (const [label, who] of [
    ['a site-B curator on site A', () => curatorB],
    ['a site-B staff member on site A', () => staffB],
    ['a site-A curator', () => curatorA],
    ['a site-A staff member', () => staffA],
  ] as const) {
    it(`is refused alike for ${label}, in a filter and with a sort on a non-public field`, async () => {
      await refusedAlike((v) => payload.count({ collection: 'creators', where: { and: [{ 'shows.name': { exists: true } }, { 'related.shows.name': { equals: v } }] }, ...as(who(), 'A') }), 'filter')
      await refusedAlike((v) => payload.find({ collection: 'creators', depth: 0, sort: '-shows.name', where: { 'related.shows.name': { equals: v } }, ...as(who(), 'A') }), 'sort')
      await refusedAlike((v) => payload.count({ collection: 'creators', where: { and: [{ 'shows.name': { exists: true } }, { related__shows__name: { equals: v } }] } as never, ...as(who(), 'A') }), 'double-underscore spelling')
      await refusedAlike((v) => payload.count({ collection: 'creators', where: { and: [{ 'shows.name': { exists: true } }, { 'related.name': { equals: v } }] }, ...as(who(), 'A') }), 'a public field behind it')
    })
  }
  it('still answers for an admin', async () => {
    expect((await payload.count({ collection: 'creators', where: { 'related.shows.name': { equals: HIDDEN } }, ...as(admin, 'A') })).totalDocs).toBe(2)
  })
})

describe('a host hook on creators that runs its own query', () => {
  for (const [label, who] of [
    ['a site-B curator on site A', () => curatorB],
    ['a site-A curator', () => curatorA],
  ] as const) {
    it(`gets the same refusal for a hidden value and a missing one, for ${label}`, async () => {
      const answers: unknown[] = []
      for (const v of [HIDDEN, NONE]) {
        const req = await createLocalReq({ user: who() as never, context: { site: 'A', askNotes: v } }, payload)
        await payload.count({ collection: 'creators', where: { 'shows.name': { exists: true } }, overrideAccess: false, req })
        answers.push((req.context as { answer?: unknown }).answer)
      }
      expect((answers[0] as { ok: boolean }).ok).toBe(false)
      expect(answers[0]).toEqual(answers[1])
    })
  }
})

describe('a host field rule on creators that runs its own query', () => {
  for (const [label, path] of [
    ['added by override, in a group', 'extra.hostTag'],
    ['added by a later plugin', 'laterTag'],
  ] as const)
    it(`gets the same refusal for a hidden value and a missing one, ${label}`, async () => {
      const answers: unknown[] = []
      for (const v of [HIDDEN, NONE]) {
        const req = await createLocalReq({ user: curatorA as never, context: { site: 'A', askNotesInRule: v } }, payload)
        await payload.count({ collection: 'creators', where: { and: [{ 'shows.name': { exists: true } }, { [path]: { exists: false } }] }, overrideAccess: false, req })
        answers.push((req.context as { answer?: unknown }).answer)
      }
      expect((answers[0] as { ok: boolean }).ok).toBe(false)
      expect(answers[0]).toEqual(answers[1])
    })
})

describe('host code', () => {
  it('is never handed a request with an open mark', async () => {
    seen.length = 0
    await payload.count({ collection: 'creators', where: { 'shows.name': { equals: OPEN } }, ...as(curatorA, 'A') })
    await payload.find({ collection: 'creators', depth: 1, sort: '-shows.name', ...as(staffA, 'A') })
    await payload.count({ collection: 'videos', where: { 'creator.shows.name': { equals: OPEN } }, ...as(curatorA, 'A') })
    const req = await createLocalReq({ user: curatorA as never, context: { site: 'A', askNotes: OPEN } }, payload)
    await payload.count({ collection: 'creators', where: { 'shows.name': { exists: true } }, overrideAccess: false, req })
    await payload.count({ collection: 'creators', where: { 'shows.name': { exists: true }, 'extra.hostTag': { exists: false }, laterTag: { exists: false } }, ...as(curatorA, 'A') })
    const places = new Set(seen.map((s) => s.where))
    for (const where of ['ofRequest', 'sitesFor', 'isAdmin', 'siteDisplay', 'override access', 'override hook req', 'override hook args.req', 'later plugin hook req', 'later plugin hook args.req', 'override field rule', 'later plugin field rule', 'shared block field rule']) expect(places, where).toContain(where)
    expect(seen.filter((s) => s.open)).toEqual([])
  })
})

describe('what still answers', () => {
  it('a curator’s or staff member’s filter on a non-public field of their own site’s records', async () => {
    expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: OPEN } }, ...as(curatorA, 'A') })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(staffA, 'A') })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(staffB, 'A') })).totalDocs).toBe(0)
  })
  it('a curator’s filter on a video’s creator’s non-public field, kept to their own site’s creators', async () => {
    expect((await payload.count({ collection: 'videos', where: { 'creator.shows.name': { equals: OPEN } }, ...as(curatorA, 'A') })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'videos', where: { creator__shows__name: { equals: OPEN } } as never, ...as(curatorA, 'A') })).totalDocs).toBe(1)
    expect((await payload.count({ collection: 'videos', where: { 'creator.shows.name': { equals: OPEN } }, ...as(curatorB, 'A') })).totalDocs).toBe(0)
  })
  it('a visitor reads public records and is refused a filter on a non-public field', async () => {
    expect((await payload.count({ collection: 'creators', ...as(null, 'A') })).totalDocs).toBeGreaterThan(0)
    await expect(payload.count({ collection: 'creators', where: { 'shows.name': { equals: HIDDEN } }, ...as(null, 'A') })).rejects.toThrow()
  })
})
