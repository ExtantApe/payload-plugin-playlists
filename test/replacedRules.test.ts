import { createLocalReq, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { scopedByGuard } from '../src/access.js'
import { person, startPayload, stopHarness, type Person } from './harness.js'

// A field rule that a host swaps in after Playlists' startup, or a field it adds then, is handed the same closed mark
// as one set up at build time. Made-up creators and people.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let curatorA: Person
const HIDDEN = 'Made-up hidden show'
const NONE = 'Made-up show nobody has'
const seen: boolean[] = []
/** What each probing rule's own query answered, in order. */
const answers: unknown[] = []

type Rule = (args: { req: PayloadRequest; doc?: unknown }) => Promise<boolean>
/** A host rule that notes the mark and asks about another site's creator with the request it was handed. */
const probing: Rule = async ({ req, doc }) => {
  seen.push(scopedByGuard(req))
  const ctx = req.context as { ask?: string; asked?: boolean; answer?: unknown }
  if (!doc && ctx.ask && !ctx.asked) {
    ctx.asked = true
    ctx.answer = await payload.count({ collection: 'notes' as never, where: { 'creator.shows.name': { equals: ctx.ask } }, overrideAccess: false, req }).then(
      (r) => ({ ok: true, total: r.totalDocs }),
      (e: { status?: number }) => ({ ok: false, status: e.status ?? null }),
    )
    answers.push(ctx.answer)
  }
  return true
}

type Config = { fields: Doc[]; flattenedFields: Doc[] }
const creatorsConfig = () => (payload.collections as unknown as Record<string, { config: Config }>).creators!.config

beforeAll(async () => {
  const h = await startPayload((o) => o, {
    collections: [{ slug: 'notes', access: { read: () => true }, fields: [{ name: 'title', type: 'text' }, { name: 'creator', type: 'relationship', relationTo: 'creators' }] }],
    plugins: [(config) => ({ ...config, collections: (config.collections ?? []).map((c) => (c.slug === 'creators' ? { ...c, fields: [...c.fields, { name: 'laterTag', type: 'text', access: { read: (async () => true) as Rule } }] } : c)) })],
  })
  payload = h.payload
  curatorA = await person(payload, 'A', 'curator')
  const other = await payload.create({ collection: 'creators', data: { tenant: 'B', name: 'Made-up Juliet', videosDefault: 'rules', channels: [{ handle: '@made-up-juliet' }], shows: [{ playlist: 'PLmadeupJulietHidden', name: HIDDEN, kind: 'show', display: 'hide' }] } as never })
  await payload.create({ collection: 'notes' as never, data: { title: 'Made-up note', creator: other.id } as never })
})
afterAll(() => stopHarness(payload))

/** The same question about a value that's there and one that isn't, asked from inside the rule: both must be refused alike. */
async function asked(path: string) {
  answers.length = 0
  for (const v of [HIDDEN, NONE]) {
    const req = await createLocalReq({ user: curatorA as never, context: { site: 'A', ask: v } }, payload)
    await payload.count({ collection: 'creators', where: { and: [{ 'shows.name': { exists: true } }, { [path]: { exists: false } }] }, overrideAccess: false, req })
  }
  return [...answers]
}

/** The same, asked by a query on another collection that reaches creators through its `creator` field. */
async function askedVia(collection: string, path: string) {
  answers.length = 0
  for (const v of [HIDDEN, NONE]) {
    const req = await createLocalReq({ user: curatorA as never, context: { site: 'A', ask: v } }, payload)
    await payload.count({ collection: collection as never, where: { and: [{ 'creator.shows.name': { exists: true } }, { [path]: { exists: false } }] }, overrideAccess: false, req })
  }
  return [...answers]
}

describe('a field rule put in place after startup', () => {
  it('a rule swapped in on a field is handed a closed mark, and its query about another site’s creator is refused alike', async () => {
    const field = creatorsConfig().flattenedFields.find((f) => f.name === 'laterTag')!
    field.access = { ...field.access, read: probing }
    seen.length = 0
    const [a, b] = await asked('laterTag')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter(Boolean)).toEqual([])
    expect((a as { ok: boolean }).ok).toBe(false)
    expect(a).toEqual(b)
  })

  it('a field added to the config at runtime is handed a closed mark, and its query is refused alike', async () => {
    const config = creatorsConfig()
    const added = { name: 'runtimeTag', type: 'text', access: { read: probing } }
    config.fields.push(added)
    config.flattenedFields.push(added)
    seen.length = 0
    const [a, b] = await asked('runtimeTag')
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.filter(Boolean)).toEqual([])
    expect((a as { ok: boolean }).ok).toBe(false)
    expect(a).toEqual(b)
  })

  // The mark of a query on videos or on the rule log is also what the creator's field rules are asked with, for a
  // path through `creator`. A rule replaced on creators is closed there too.
  for (const [collection, label] of [['videos', 'videos'], ['playlists-rule-log', 'the rule log']] as const) {
    it(`a rule swapped in on creators is handed a closed mark by a query on ${label} through its creator`, async () => {
      const field = creatorsConfig().flattenedFields.find((f) => f.name === 'laterTag')!
      field.access = { ...field.access, read: probing }
      seen.length = 0
      const [a, b] = await askedVia(collection, 'creator.laterTag')
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.filter(Boolean)).toEqual([])
      expect((a as { ok: boolean }).ok).toBe(false)
      expect((a as { status: number }).status).toBe(400)
      expect(a).toEqual(b)
    })

    it(`a field added to creators at runtime is handed a closed mark by a query on ${label} through its creator`, async () => {
      const config = creatorsConfig()
      const added = { name: `crossTag${collection === 'videos' ? 'V' : 'L'}`, type: 'text', access: { read: probing } }
      config.fields.push(added)
      config.flattenedFields.push(added)
      seen.length = 0
      const [a, b] = await askedVia(collection, `creator.${added.name}`)
      expect(seen.length).toBeGreaterThan(0)
      expect(seen.filter(Boolean)).toEqual([])
      expect((a as { ok: boolean }).ok).toBe(false)
      expect(a).toEqual(b)
    })
  }

  it('a curator’s filter on their own site’s internal field still answers', async () => {
    await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up India', videosDefault: 'rules', channels: [{ handle: '@made-up-india' }], shows: [{ playlist: 'PLmadeupIndia', name: 'Made-up open show', kind: 'show', display: 'own' }] } as never })
    const r = await payload.count({ collection: 'creators', where: { 'shows.name': { equals: 'Made-up open show' } }, overrideAccess: false, user: curatorA as never, context: { site: 'A' } })
    expect(r.totalDocs).toBe(1)
  })
})
