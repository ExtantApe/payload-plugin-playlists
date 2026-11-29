import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { as, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// A curator who doesn't edit a site keeps a record's age and its place in the list as they are, on creators and on
// videos, over REST, the Local API and Payload's reorder endpoint. Made-up site A, people, creators and videos.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let curator: Person, staff: Person
const tokens: Record<string, string> = {}
const OLD = '2001-02-03T04:05:06.000Z'

const stored = async (slug: 'creators' | 'videos', id: string): Promise<Doc> => (await (payload.db as any).collections[slug].findById(id).lean()) as Doc // eslint-disable-line @typescript-eslint/no-explicit-any
const patch = (slug: string, id: string, p: Person, body: Doc) => h.rest(`/${slug}/${id}`, { method: 'PATCH', token: tokens[p.id], body })
const iso = (v: unknown) => new Date(v as string).toISOString()
let n = 0
const mkCreator = async () => String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up Guard ${++n}`, videosDefault: 'rules', channels: [{ handle: `@guard${n}` }] } as never })).id)
const mkVideo = async (creator: string) => String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator, youtubeId: videoId(`g${++n}`), title: `Made-up guard video ${n}`, kind: 'care', passedRules: true, source: 'api' } as never })).id)

beforeAll(async () => {
  h = await startPayload()
  payload = h.payload
  curator = await person(payload, 'A', 'curator')
  staff = await person(payload, 'A', 'staff')
  for (const p of [curator, staff]) tokens[p.id] = await tokenOf(payload, p)
})
afterAll(() => stopHarness(payload))

describe('a curator keeps a creator’s age and place', () => {
  it('createdAt: refused over REST and the Local API, and the stored value stays', async () => {
    const id = await mkCreator()
    const before = await stored('creators', id)
    expect((await patch('creators', id, curator, { createdAt: OLD })).status).toBe(403)
    await expect(payload.update({ collection: 'creators', id, data: { createdAt: OLD } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    expect(iso((await stored('creators', id)).createdAt)).toBe(iso(before.createdAt))
  })

  it('_order: refused over REST and the Local API, and the stored value stays', async () => {
    const id = await mkCreator()
    const before = await stored('creators', id)
    expect(before._order).toBeTruthy()
    expect((await patch('creators', id, curator, { _order: 'a0' })).status).toBe(403)
    await expect(payload.update({ collection: 'creators', id, data: { _order: 'a0' } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    expect((await stored('creators', id))._order).toBe(before._order)
  })

  it('POST /api/reorder by a curator is refused and nothing moves; a site editor still reorders', async () => {
    const [first, second] = [await mkCreator(), await mkCreator()]
    const [a, b] = [await stored('creators', first), await stored('creators', second)]
    const body = { collectionSlug: 'creators', docsToMove: [second], newKeyWillBe: 'less', orderableFieldName: '_order', target: { id: first, key: a._order } }
    const refused = await h.rest('/reorder', { method: 'POST', token: tokens[curator.id], body })
    expect(refused.status).toBe(403)
    expect((await stored('creators', second))._order).toBe(b._order)
    const moved = await h.rest('/reorder', { method: 'POST', token: tokens[staff.id], body })
    expect(moved.status).toBe(200)
    expect(String((await stored('creators', second))._order) < String(a._order)).toBe(true)
  })

  it('the stored createdAt and _order sent back unchanged, as the admin does, still save', async () => {
    const id = await mkCreator()
    const read = (await h.rest(`/creators/${id}?depth=0`, { token: tokens[curator.id] })).body as Doc
    expect(read.createdAt && read._order).toBeTruthy()
    expect((await patch('creators', id, curator, read)).status).toBe(200)
  })
})

describe('a curator keeps a video’s age and place', () => {
  it('createdAt: refused over REST and the Local API, and the stored value stays', async () => {
    const id = await mkVideo(await mkCreator())
    const before = await stored('videos', id)
    expect((await patch('videos', id, curator, { createdAt: OLD })).status).toBe(403)
    await expect(payload.update({ collection: 'videos', id, data: { createdAt: OLD } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    expect(iso((await stored('videos', id)).createdAt)).toBe(iso(before.createdAt))
  })

  it('_order: refused over REST and the Local API, and nothing is stored', async () => {
    const id = await mkVideo(await mkCreator())
    const before = await stored('videos', id)
    expect((await patch('videos', id, curator, { _order: 'a0' })).status).toBe(403)
    await expect(payload.update({ collection: 'videos', id, data: { _order: 'a0' } as never, ...as(curator) })).rejects.toMatchObject({ status: 403 })
    expect((await stored('videos', id))._order).toBe(before._order)
  })

  it('a review change beside the stored createdAt still saves', async () => {
    const id = await mkVideo(await mkCreator())
    const read = (await h.rest(`/videos/${id}?depth=0`, { token: tokens[curator.id] })).body as Doc
    expect((await patch('videos', id, curator, { createdAt: read.createdAt, kind: 'build' })).status).toBe(200)
    expect((await stored('videos', id)).kind).toBe('build')
  })
})
