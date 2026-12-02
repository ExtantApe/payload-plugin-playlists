import { createLocalReq, type CollectionBeforeOperationHook, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { actionSites, isAdmin } from '../src/access.js'
import { INTERNAL_RULE_LOG_FIELDS } from '../src/collections.js'
import { scopedByGuard, withMark } from '../src/mark.js'
import type { ResolvedOptions } from '../src/types.js'
const curateSites = (o: ResolvedOptions, r: PayloadRequest) => actionSites(o, r, 'videos.read')
const editSites = (o: ResolvedOptions, r: PayloadRequest) => actionSites(o, r, 'videos.create')
import { as, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// Who may read, filter, sort, count and list the values of the rule log, on the log itself, through its creator and
// video, from a host collection's relationship to it, and through a join a site adds to creators. A line has no site
// field of its own: it is on its creator's site. Made-up people, creators, videos and lines on made-up sites A and B.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const LOG = 'playlists-rule-log' as never
const PATTERN_A = 'Made-up pattern on A'
const PATTERN_B = 'Made-up pattern on B'
const NONE = 'Made-up pattern nobody used'

let h: Harness
let payload: Payload
let curatorA: Person, staffA: Person, member: Person, curatorB: Person, staffB: Person, admin: Person
const tokens: Record<string, string> = {}
let creatorA = '', creatorB = '', lineA = '', lineB = '', noteA = ''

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

const total = async (work: Promise<unknown>) => ((await work) as { totalDocs: number }).totalDocs

beforeAll(async () => {
  h = await startPayload(
    (o) => ({
      ...o,
      overrides: { creators: (c) => ({ ...c, fields: [...c.fields, { name: 'ruleLines', type: 'join', collection: LOG, on: 'creator' }] }) },
    }),
    { collections: [{ slug: 'notes', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'line', type: 'relationship', relationTo: LOG }] }] },
  )
  payload = h.payload
  curatorA = await person(payload, 'A', 'curator')
  staffA = await person(payload, 'A', 'staff')
  member = await person(payload, 'A')
  curatorB = await person(payload, 'B', 'curator')
  staffB = await person(payload, 'B', 'staff')
  admin = await person(payload, 'A', 'admin')
  for (const p of [curatorA, staffA, member, curatorB, staffB, admin]) tokens[p.id] = await tokenOf(payload, p)
  const make = async (site: string) => {
    const creator = String((await payload.create({ collection: 'creators', data: { tenant: site, name: `Made-up creator on ${site}`, listed: true, videosDefault: 'rules', channels: [{ handle: `@made-up-${site}` }] } as never })).id)
    const video = String((await payload.create({ collection: 'videos', data: { tenant: site, creator, youtubeId: videoId(`log${site}`), title: `Made-up video on ${site}`, hiddenReason: 'Made-up reason', passedRules: true, source: 'api', kind: 'care' } as never })).id)
    return { creator, video }
  }
  const a = await make('A')
  const b = await make('B')
  creatorA = a.creator
  creatorB = b.creator
  lineA = String((await payload.create({ collection: LOG, data: { video: a.video, creator: a.creator, pattern: PATTERN_A, by: 'curator', user: curatorA.id } as never })).id)
  lineB = String((await payload.create({ collection: LOG, data: { video: b.video, creator: b.creator, pattern: PATTERN_B, by: 'curator', user: curatorB.id } as never })).id)
  noteA = String((await payload.create({ collection: 'notes' as never, data: { title: 'Made-up note', line: lineA } as never })).id)
  await payload.create({ collection: 'notes' as never, data: { title: 'Made-up note', line: lineB } as never })
})
afterAll(() => stopHarness(payload))

describe('the rule log’s fields', () => {
  it('every field but the ID carries the log’s read rule', () => {
    const fields = (payload.collections[LOG] as unknown as { config: { flattenedFields: { name: string; access?: { read?: unknown } }[] } }).config.flattenedFields
    for (const f of fields.filter((x) => x.name !== 'id')) {
      expect(INTERNAL_RULE_LOG_FIELDS, f.name).toContain(f.name)
      expect(typeof f.access?.read, f.name).toBe('function')
    }
  })

  it('a line’s fields are read only by its creator’s site’s curators and editors, and admins', async () => {
    const line = (await payload.findByID({ collection: LOG, id: lineA, overrideAccess: true, depth: 0 })) as unknown as Doc
    const fields = (payload.collections[LOG] as unknown as { config: { flattenedFields: { name: string; access?: { read?: (a: unknown) => unknown } }[] } }).config.flattenedFields
    const rule = fields.find((f) => f.name === 'pattern')!.access!.read!
    const ask = async (p: Person | null, doc: Doc) => rule({ req: { user: p, payload, context: {} } as unknown as PayloadRequest, doc })
    expect(await ask(curatorA, line)).toBe(true)
    expect(await ask(staffA, line)).toBe(true)
    expect(await ask(admin, line)).toBe(true)
    for (const p of [curatorB, staffB, member, null]) expect(await ask(p, line), p?.role ?? 'signed out').toBe(false)
    // A read that selected only some fields is judged on the line as stored.
    expect(await ask(curatorA, { id: lineA, pattern: PATTERN_A })).toBe(true)
    expect(await ask(curatorB, { id: lineA, pattern: PATTERN_A })).toBe(false)
    // A line whose creator can't be read is for an admin only.
    expect(await ask(curatorA, { id: 'made-up-id', pattern: PATTERN_A })).toBe(false)
    expect(await ask(admin, { id: 'made-up-id', pattern: PATTERN_A })).toBe(true)
  })

  it('a curator’s read with only some fields selected still gets their own lines’ values', async () => {
    const { docs } = await payload.find({ collection: LOG, select: { pattern: true } as never, depth: 0, ...as(curatorA, 'A') })
    expect((docs as unknown as Doc[]).map((d) => d.pattern)).toEqual([PATTERN_A])
  })
})

describe('staff queries on the rule log', () => {
  const queries = (p: Person, site: string) => ({
    'a filter on the pattern': (v: string) => payload.count({ collection: LOG, where: { pattern: { equals: v } }, ...as(p, site) }),
    'a filter on who showed it': () => payload.count({ collection: LOG, where: { user: { exists: true } }, ...as(p, site) }),
    'a filter on the creator’s name': () => payload.count({ collection: LOG, where: { 'creator.name': { like: 'Made-up creator' } }, ...as(p, site) }),
    'a filter on the video’s non-public field': () => payload.count({ collection: LOG, where: { 'video.hiddenReason': { equals: 'Made-up reason' } }, ...as(p, site) }),
    'a sort by date': () => payload.find({ collection: LOG, sort: '-createdAt', depth: 0, ...as(p, site) }),
  })

  it('are kept to the person’s own sites, for a second site’s curator and editor too', async () => {
    for (const [p, own] of [[curatorA, PATTERN_A], [staffA, PATTERN_A], [curatorB, PATTERN_B], [staffB, PATTERN_B]] as const) {
      const other = own === PATTERN_A ? PATTERN_B : PATTERN_A
      for (const site of ['A', 'B']) {
        for (const [label, run] of Object.entries(queries(p, site))) expect(await total(run(own)), `${p.role} ${p.site} on ${site}: ${label}`).toBe(1)
        expect(await total(queries(p, site)['a filter on the pattern'](other))).toBe(0)
        const distinct = (await payload.findDistinct({ collection: LOG, field: 'pattern' as never, ...as(p, site) })) as unknown as { values: Doc[] }
        expect(distinct.values.map((v) => v.pattern)).toEqual([own])
      }
    }
  })

  it('are refused for a member and a visitor, alike for a value that’s there and one that isn’t', async () => {
    for (const p of [member, null]) {
      const ctx = as(p, 'A')
      await refusedAlike((v) => payload.count({ collection: LOG, where: { pattern: { equals: v } }, ...ctx }), PATTERN_A, 'count')
      await refusedAlike((v) => payload.find({ collection: LOG, where: { 'creator.name': { equals: v } }, ...ctx }), 'Made-up creator on A', 'find through the creator')
      expect((await outcome(payload.find({ collection: LOG, ...ctx }))).ok).toBe(false)
      expect((await outcome(payload.findDistinct({ collection: LOG, field: 'pattern' as never, ...ctx }))).ok).toBe(false)
    }
    for (const token of [tokens[member.id], undefined]) {
      expect((await h.rest(`/${String(LOG)}/count?where[pattern][equals]=${encodeURIComponent(PATTERN_A)}`, { token, site: 'A' })).status).toBe(403)
    }
  })

  it('answer an admin on every site', async () => {
    expect(await total(payload.count({ collection: LOG, where: { pattern: { in: [PATTERN_A, PATTERN_B] } }, ...as(admin, 'A') }))).toBe(2)
  })
})

describe('a host collection’s query through a relationship to the rule log', () => {
  const hostCounts = (p: Person | null, site: string) => ({
    'the pattern': (v: string) => payload.count({ collection: 'notes' as never, where: { 'line.pattern': { equals: v } }, ...as(p, site) }),
    'who showed it': (v: string) => payload.count({ collection: 'notes' as never, where: { 'line.user': { equals: v === NONE ? 'made-up-person' : curatorA.id } }, ...as(p, site) }),
    'the creator': (v: string) => payload.count({ collection: 'notes' as never, where: { 'line.creator': { equals: v === NONE ? creatorB : creatorA } }, ...as(p, site) }),
    'a sort on the pattern': (v: string) => payload.find({ collection: 'notes' as never, where: { title: { equals: v === NONE ? 'none' : 'Made-up note' } }, sort: 'line.pattern', ...as(p, site) }),
  })

  it('is refused for every curator and editor, the line’s own site’s included, and for a member and a visitor', async () => {
    for (const p of [curatorA, staffA, curatorB, staffB, member, null])
      for (const [label, run] of Object.entries(hostCounts(p, p?.site ?? 'A'))) await refusedAlike(run, PATTERN_A, `${p?.role ?? 'visitor'} ${p?.site ?? ''}: ${label}`)
  })

  it('still answers an admin', async () => {
    const c = hostCounts(admin, 'A')
    expect(await total(c['the pattern'](PATTERN_A))).toBe(1)
    expect(await total(c['the pattern'](NONE))).toBe(0)
  })

  it('a host record’s line is filled in only for its own site’s staff and admins', async () => {
    const lineOf = async (p: Person | null) => ((await payload.findByID({ collection: 'notes' as never, id: noteA, depth: 1, ...as(p, p?.site ?? 'A') })) as unknown as Doc).line
    expect((await lineOf(curatorA)).pattern).toBe(PATTERN_A)
    expect((await lineOf(admin)).pattern).toBe(PATTERN_A)
    for (const p of [curatorB, staffB, member, null]) {
      const line = await lineOf(p)
      expect(typeof line === 'object' && line !== null ? line.pattern : undefined, p?.role ?? 'visitor').toBeUndefined()
    }
  })
})

describe('a join a site adds from creators to the rule log', () => {
  const linesOf = async (p: Person | null, joins?: unknown) => {
    const { docs } = await payload.find({ collection: 'creators', where: { id: { in: [creatorA, creatorB] } }, depth: 0, ...(joins ? { joins: joins as never } : {}), ...as(p, p?.site ?? 'A') })
    return (docs as unknown as Doc[]).flatMap((d) => ((d.ruleLines?.docs ?? []) as unknown[]).map((x) => String(typeof x === 'object' && x ? (x as Doc).id : x)))
  }

  it('lists only the reader’s own sites’ lines, and none for a member or a visitor', async () => {
    expect(await linesOf(curatorA)).toEqual([lineA])
    expect(await linesOf(curatorB)).toEqual([lineB])
    expect((await linesOf(admin)).sort()).toEqual([lineA, lineB].sort())
    expect(await linesOf(member)).toEqual([])
    expect(await linesOf(null)).toEqual([])
  })

  it('refuses a join filter on a line’s fields for anyone but an admin', async () => {
    const joins = (v: string) => ({ ruleLines: { where: { pattern: { equals: v } } } })
    for (const p of [curatorA, curatorB]) await refusedAlike((v) => linesOf(p, joins(v)), PATTERN_A, `${p.role} ${p.site}`)
    // A member or a visitor can't read the log at all, so the join answers them with no lines, alike either way.
    for (const p of [member, null]) {
      const a = await outcome(linesOf(p, joins(PATTERN_A)))
      expect(a, p?.role ?? 'visitor').toEqual(await outcome(linesOf(p, joins(NONE))))
      if (a.ok) expect(await linesOf(p, joins(PATTERN_A))).toEqual([])
    }
    expect(await linesOf(admin, joins(PATTERN_A))).toEqual([lineA])
  })
})

describe('a hook a host adds after the query guard on the rule log', () => {
  it('refuses a curator’s filter, still lists their own lines, and leaves an admin alone', async () => {
    const config = (payload.collections[LOG] as unknown as { config: { hooks: { beforeOperation: CollectionBeforeOperationHook[] } } }).config
    const added: CollectionBeforeOperationHook = ({ args }) => args
    config.hooks.beforeOperation.push(added)
    try {
      expect((await outcome(payload.count({ collection: LOG, where: { pattern: { equals: PATTERN_A } }, ...as(curatorA, 'A') }))).ok).toBe(false)
      const { docs } = await payload.find({ collection: LOG, depth: 0, ...as(curatorA, 'A') })
      expect((docs as unknown as Doc[]).map((d) => [String(d.id), d.pattern])).toEqual([[lineA, PATTERN_A]])
      expect(await total(payload.count({ collection: LOG, where: { pattern: { equals: PATTERN_A } }, ...as(admin, 'A') }))).toBe(1)
    } finally {
      config.hooks.beforeOperation = config.hooks.beforeOperation.filter((x) => x !== added)
    }
    expect(await total(payload.count({ collection: LOG, where: { pattern: { equals: PATTERN_A } }, ...as(curatorA, 'A') }))).toBe(1)
  })
})

describe('one request handed from one user to another', () => {
  // Host code may build one request and set another user on it (createLocalReq sets the user on the request it's
  // given). Every answer must be the new user's, and signed out must get signed-out answers.
  const options = () => (payload.config.custom as { playlists: ResolvedOptions }).playlists
  const patterns = async (req: PayloadRequest) =>
    ((await payload.find({ collection: LOG, depth: 0, overrideAccess: false, req, sort: 'pattern' })).docs as Doc[]).map((d) => d.pattern).filter((x) => x === PATTERN_A || x === PATTERN_B)
  const reqFor = async (p: Person) => createLocalReq({ user: p as never, context: { site: p.site } }, payload)
  const handTo = (req: PayloadRequest, p: Person | null) => {
    ;(req as { user: unknown }).user = p ? { ...p } : null
  }

  it('an admin’s request handed to a member: the member is refused the log', async () => {
    const req = await reqFor(admin)
    expect(await patterns(req)).toEqual([PATTERN_A, PATTERN_B])
    expect(await isAdmin(options(), req)).toBe(true)
    handTo(req, member)
    expect(await isAdmin(options(), req)).toBe(false)
    expect(await curateSites(options(), req)).toEqual([])
    expect((await outcome(payload.count({ collection: LOG, overrideAccess: false, req }))).ok).toBe(false)
    expect((await outcome(payload.find({ collection: LOG, overrideAccess: false, req }))).ok).toBe(false)
  })

  it('a site B curator’s request handed to a site A curator: only site A’s lines', async () => {
    const req = await reqFor(curatorB)
    expect(await patterns(req)).toEqual([PATTERN_B])
    expect(await curateSites(options(), req)).toEqual(['B'])
    handTo(req, curatorA)
    ;(req as { context: Record<string, unknown> }).context = { site: 'A' }
    expect(await curateSites(options(), req)).toEqual(['A'])
    expect(await patterns(req)).toEqual([PATTERN_A])
    expect(await total(payload.count({ collection: LOG, where: { pattern: { equals: PATTERN_B } }, overrideAccess: false, req }))).toBe(0)
  })

  it('a site A editor’s request handed to the same person’s copy, then to a site B editor', async () => {
    const req = await reqFor(staffA)
    expect(await editSites(options(), req)).toEqual(['A'])
    handTo(req, staffA)
    expect(await editSites(options(), req)).toEqual(['A'])
    handTo(req, staffB)
    expect(await editSites(options(), req)).toEqual(['B'])
  })

  it('a curator’s request, signed out: refused the log, and signed back in gets the curator’s answers again', async () => {
    const req = await reqFor(curatorA)
    expect(await patterns(req)).toEqual([PATTERN_A])
    handTo(req, null)
    expect(await curateSites(options(), req)).toEqual([])
    expect((await outcome(payload.count({ collection: LOG, overrideAccess: false, req }))).ok).toBe(false)
    handTo(req, curatorA)
    expect(await patterns(req)).toEqual([PATTERN_A])
  })

  /** The harness's own scope, but each answer waits a turn before it reads the request's user. */
  const slow = (): ResolvedOptions => {
    const o = options()
    const later = () => new Promise((done) => setImmediate(done))
    return {
      ...o,
      scope: {
        ...o.scope,
        sitesFor: async (r: PayloadRequest, role: never) => {
          await later()
          return o.scope.sitesFor(r, role)
        },
        isAdmin: async (r: PayloadRequest) => {
          await later()
          return o.scope.isAdmin(r)
        },
      } as ResolvedOptions['scope'],
    }
  }
  const setUser = (req: PayloadRequest, user: unknown) => {
    ;(req as { user: unknown }).user = user
  }

  it('a member’s request handed to a site B curator while its sites are still being worked out: the member’s answer stays the member’s', async () => {
    const req = await reqFor(member)
    const theMember = { ...member }
    setUser(req, theMember)
    const asked = curateSites(slow(), req)
    setUser(req, { ...curatorB })
    expect(await asked).toEqual([])
    setUser(req, theMember)
    expect(await curateSites(options(), req)).toEqual([])
    expect(await editSites(options(), req)).toEqual([])
    ;(req as { context: Record<string, unknown> }).context = { site: 'B' }
    expect((await outcome(payload.count({ collection: LOG, where: { pattern: { equals: PATTERN_B } }, overrideAccess: false, req }))).ok).toBe(false)
  })

  it('a member’s request handed to an admin while the admin check is still running: the member is not taken for an admin', async () => {
    const req = await reqFor(member)
    const theMember = { ...member }
    setUser(req, theMember)
    const asked = isAdmin(slow(), req)
    setUser(req, { ...admin })
    expect(await asked).toBe(false)
    setUser(req, theMember)
    expect(await isAdmin(options(), req)).toBe(false)
    expect((await outcome(payload.find({ collection: LOG, overrideAccess: false, req }))).ok).toBe(false)
  })

  it('an editor’s request handed to a member while its edit sites are being worked out: the editor keeps their own answer, and the member gets theirs', async () => {
    const req = await reqFor(staffA)
    const theEditor = { ...staffA }
    setUser(req, theEditor)
    const asked = editSites(slow(), req)
    const theMember = { ...member }
    setUser(req, theMember)
    expect(await asked).toEqual(['A'])
    expect(await editSites(options(), req)).toEqual([])
    setUser(req, theEditor)
    expect(await editSites(options(), req)).toEqual(['A'])
  })

  it('a query’s mark passes only for the user it was set for', async () => {
    const req = await reqFor(curatorA)
    const marked = withMark(req, true)
    expect(scopedByGuard(marked)).toBe(true)
    handTo(marked, curatorB)
    expect(scopedByGuard(marked)).toBe(false)
    handTo(marked, null)
    expect(scopedByGuard(marked)).toBe(false)
    handTo(req, curatorA)
    const again = withMark(req, true)
    expect(scopedByGuard(again)).toBe(true)
    ;(again as { user: { id: string } }).user.id = curatorB.id
    expect(scopedByGuard(again)).toBe(false)
  })
})
