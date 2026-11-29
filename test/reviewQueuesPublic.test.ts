import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { reviewQueue } from '../src/server/index.js'
import { KINDS, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// The review screen against what the public can really see: New lists only videos a signed-out visitor can read, and
// saving a suggested kind leaves the video hidden and waiting for any curator's yes, with no choice recorded for the
// person. Made-up people, sites, creators, shows and videos; nothing reaches the network.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let curator: Person, curator2: Person, curatorB: Person, admin: Person
const tokens: Record<string, string> = {}
const ids: Record<string, string> = {}

const HIDDEN_SHOW = 'PLmadeUpHiddenShow'
const OWN_SHOW = 'PLmadeUpOwnShow'
const INHERIT_SHOW = 'PLmadeUpInheritShow'

const reqOf = (p: Person) => createLocalReq({ user: p as never }, payload)
const listOf = async (p: Person, queue: string, extra: Record<string, unknown> = {}) => (await reviewQueue(await reqOf(p), { queue, ...extra })) as Doc
const idsOf = (r: Doc): string[] => r.rows.map((x: Doc) => x.id).sort()
const patch = (id: string, p: Person, body: unknown) => h.rest(`/videos/${id}`, { method: 'PATCH', token: tokens[p.id], body })
const video = (id: string) => payload.findByID({ collection: 'videos', id, overrideAccess: true, depth: 0 }) as unknown as Promise<Doc>
/** Every video id a signed-out visitor of `site` can read. */
const publicIds = async (site: string): Promise<string[]> => {
  const res = await h.rest('/videos?limit=500&depth=0', { site })
  expect(res.status).toBe(200)
  return res.body.docs.map((d: Doc) => String(d.id)).sort()
}
const isPublic = async (id: string, site = 'A') => (await h.rest(`/videos/${id}`, { site })).status === 200
let seq = 0
async function make(site: 'A' | 'B', creator: string, data: Record<string, unknown> = {}) {
  const key = `p${++seq}`
  return String((await payload.create({ collection: 'videos', data: { tenant: site, creator, youtubeId: videoId(key), title: `Made-up ${key}`, source: 'api', passedRules: true, kind: 'care', ...data } as never })).id)
}

beforeAll(async () => {
  h = await startPayload((o) => ({ ...o, kinds: [...KINDS, { label: 'Unboxing', value: 'unboxing' }], suggestedKinds: ['unboxing'] }))
  payload = h.payload
  curator = await person(payload, 'A', 'curator')
  curator2 = await person(payload, 'A', 'curator')
  curatorB = await person(payload, 'B', 'curator')
  admin = await person(payload, 'A', 'admin')
  for (const p of [curator, curator2, curatorB, admin]) tokens[p.id] = await tokenOf(payload, p)
  const creator = async (site: string, name: string, extra: Record<string, unknown> = {}) =>
    String((await payload.create({ collection: 'creators', data: { tenant: site, name, videosDefault: 'rules', channels: [{ handle: `@${name.replace(/\W/g, '').toLowerCase()}` }], ...extra } as never })).id)
  ids.listed = await creator('A', 'Made-up listed', {
    shows: [
      { playlist: HIDDEN_SHOW, name: 'Made-up hidden show', kind: 'show', display: 'hide' },
      { playlist: OWN_SHOW, name: 'Made-up own show', kind: 'show', display: 'own' },
    ],
  })
  ids.unlisted = await creator('A', 'Made-up unlisted', { listed: false })
  ids.leftOut = await creator('A', 'Made-up left out', { doNotFeature: true })
  ids.creatorB = await creator('B', 'Made-up B', { shows: [{ playlist: INHERIT_SHOW, name: 'Made-up show B', kind: 'show' }] })
  ids.plain = await make('A', ids.listed)
  ids.ownEpisode = await make('A', ids.listed, { playlists: [OWN_SHOW] })
  ids.hiddenEpisode = await make('A', ids.listed, { playlists: [HIDDEN_SHOW] })
  ids.unlistedVideo = await make('A', ids.unlisted)
  ids.leftOutVideo = await make('A', ids.leftOut)
  ids.plainB = await make('B', ids.creatorB)
  ids.episodeB = await make('B', ids.creatorB, { playlists: [INHERIT_SHOW] })
})
afterAll(() => stopHarness(payload))

describe('New lists only what the public can see', () => {
  it('leaves out a hidden show’s episodes, an unlisted creator’s videos and a left-out creator’s videos', async () => {
    const shown = await publicIds('A')
    const fresh = await listOf(curator, 'new')
    expect(idsOf(fresh)).toEqual([ids.plain, ids.ownEpisode].sort())
    for (const id of idsOf(fresh)) expect(shown).toContain(id)
    for (const id of [ids.hiddenEpisode, ids.unlistedVideo, ids.leftOutVideo]) {
      expect(shown).not.toContain(id)
      expect(idsOf(fresh)).not.toContain(id)
    }
    // The tab count is the list's.
    expect(fresh.counts.new).toBe(fresh.total)
    expect(fresh.total).toBe(2)
  })

  it('follows the public as it changes: listing the creator puts its video on New, and unlisting takes it off',async () => {
    await payload.update({ collection: 'creators', id: ids.unlisted!, data: { listed: true } as never })
    expect(await isPublic(ids.unlistedVideo!)).toBe(true)
    expect(idsOf(await listOf(curator, 'new'))).toContain(ids.unlistedVideo)
    await payload.update({ collection: 'creators', id: ids.unlisted!, data: { listed: false } as never })
    expect(await isPublic(ids.unlistedVideo!)).toBe(false)
    expect(idsOf(await listOf(curator, 'new'))).not.toContain(ids.unlistedVideo)
  })

  it('each site’s curator sees only their own site’s public videos; an admin’s New never lists one the public can’t see', async () => {
    const shownB = await publicIds('B')
    expect(shownB).toEqual([ids.plainB, ids.episodeB].sort())
    expect(idsOf(await listOf(curatorB, 'new'))).toEqual([ids.plainB, ids.episodeB].sort())
    const all = [...(await publicIds('A')), ...shownB]
    const adminNew = await listOf(admin, 'new')
    for (const id of idsOf(adminNew)) expect(all).toContain(id)
    expect(idsOf(adminNew)).toContain(ids.plain)
    expect(idsOf(adminNew)).not.toContain(ids.hiddenEpisode)
    expect(adminNew.counts.new).toBe(adminNew.total)
  })
})

describe('saving a suggested kind', () => {
  it('leaves a public video hidden and waiting, with no choice and no claim, for any curator to decide', async () => {
    const id = await make('A', ids.listed!)
    expect(await isPublic(id)).toBe(true)
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    const v = await video(id)
    expect(v).toMatchObject({ kind: 'unboxing', shown: false, passedRules: false, hiddenReason: 'Suggested: unboxing', locked: true })
    expect(v.choice ?? null).toBeNull()
    expect(v.claim ?? null).toBeNull()
    expect(await isPublic(id)).toBe(false)
    expect((await h.rest(`/videos?where[id][equals]=${id}`, { site: 'A' })).body.docs).toEqual([])
    for (const p of [curator, curator2]) {
      expect(idsOf(await listOf(p, 'waiting'))).toContain(id)
      expect(idsOf(await listOf(p, 'reviewed'))).not.toContain(id)
      expect(idsOf(await listOf(p, 'new'))).not.toContain(id)
    }
    // A second curator decides it from Waiting: their yes, and only theirs, makes it public.
    const res = await h.rest(`/videos/${id}/review`, { method: 'POST', token: tokens[curator2.id], body: { choice: 'show' } })
    expect(res.status).toBe(200)
    expect(await video(id)).toMatchObject({ choice: 'show', shown: true })
    expect(await isPublic(id)).toBe(true)
  })

  it('moves a video from Hidden by kind to Waiting, still hidden', async () => {
    const id = await make('A', ids.listed!, { passedRules: false, kind: 'vlog', hiddenReason: 'Type: vlog' })
    expect(idsOf(await listOf(curator, 'hidden'))).toContain(id)
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    expect(await video(id)).toMatchObject({ shown: false, hiddenReason: 'Suggested: unboxing' })
    expect(idsOf(await listOf(curator2, 'waiting'))).toContain(id)
    expect(idsOf(await listOf(curator, 'hidden'))).not.toContain(id)
    expect(await isPublic(id)).toBe(false)
  })

  it('keeps a person’s earlier choice: an Always show stays public, an Always hide stays hidden', async () => {
    const shown = await make('A', ids.listed!, { choice: 'show' })
    expect((await patch(shown, curator, { kind: 'unboxing' })).status).toBe(200)
    expect(await video(shown)).toMatchObject({ kind: 'unboxing', choice: 'show', shown: true })
    const hidden = await make('A', ids.listed!, { choice: 'hide' })
    expect((await patch(hidden, curator, { kind: 'unboxing' })).status).toBe(200)
    expect(await video(hidden)).toMatchObject({ kind: 'unboxing', choice: 'hide', shown: false })
    expect(await isPublic(hidden)).toBe(false)
    // A choice sent in the same write is the one kept.
    const both = await make('A', ids.listed!)
    expect((await patch(both, curator, { kind: 'unboxing', choice: 'hide' })).status).toBe(200)
    expect(await video(both)).toMatchObject({ choice: 'hide', shown: false })
  })

  it('a rule’s reason stays, and the video stays hidden with no choice', async () => {
    const id = await make('A', ids.listed!, { passedRules: false, hiddenReason: 'Rule: Short' })
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    const v = await video(id)
    expect(v).toMatchObject({ shown: false, hiddenReason: 'Rule: Short' })
    expect(v.choice ?? null).toBeNull()
  })

  it('gives back the curator’s own claim from an earlier kind, and refuses while another curator holds it', async () => {
    const id = await make('A', ids.listed!)
    expect((await patch(id, curator, { kind: 'build' })).status).toBe(200)
    expect(String((await video(id)).claim).startsWith(`${curator.id}:`)).toBe(true)
    // Another curator holds the claim: their kind change is refused, and nothing changes.
    expect((await patch(id, curator2, { kind: 'unboxing' })).status).toBe(409)
    expect(await video(id)).toMatchObject({ kind: 'build', shown: true })
    // The holder's own suggested kind lets the claim go, so anyone can decide.
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    const v = await video(id)
    expect(v).toMatchObject({ shown: false, hiddenReason: 'Suggested: unboxing' })
    expect(v.claim ?? null).toBeNull()
    expect(idsOf(await listOf(curator2, 'waiting'))).toContain(id)
    expect((await patch(id, curator2, { choice: 'hide' })).status).toBe(200)
    expect(await video(id)).toMatchObject({ choice: 'hide', shown: false })
  })

  it('a video decided by another curator can’t be given a kind by this one', async () => {
    const id = await make('A', ids.listed!)
    expect((await patch(id, curator2, { choice: 'show' })).status).toBe(200)
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(409)
    expect(await video(id)).toMatchObject({ kind: 'care', choice: 'show', shown: true })
  })

  it('stays hidden going from a suggested kind to a shown kind and back; a hidden kind is an Always hide, which a suggested kind then keeps', async () => {
    const id = await make('A', ids.listed!)
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    expect((await patch(id, curator, { kind: 'build' })).status).toBe(200)
    let v = await video(id)
    expect(v).toMatchObject({ kind: 'build', shown: false })
    expect(v.choice ?? null).toBeNull()
    expect(await isPublic(id)).toBe(false)
    expect(idsOf(await listOf(curator2, 'waiting'))).not.toContain(id)
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    v = await video(id)
    expect(v).toMatchObject({ kind: 'unboxing', shown: false, hiddenReason: 'Suggested: unboxing' })
    expect(v.claim ?? null).toBeNull()
    expect(idsOf(await listOf(curator2, 'waiting'))).toContain(id)
    // A kind the site doesn't show is main's Always hide, by this curator.
    expect((await patch(id, curator, { kind: 'vlog' })).status).toBe(200)
    expect(await video(id)).toMatchObject({ kind: 'vlog', choice: 'hide', shown: false })
    expect((await patch(id, curator, { kind: 'unboxing' })).status).toBe(200)
    expect(await video(id)).toMatchObject({ kind: 'unboxing', choice: 'hide', shown: false })
    expect(await isPublic(id)).toBe(false)
  })

  it('a bulk update ends the same way for every video', async () => {
    const a = await make('A', ids.listed!)
    const b = await make('A', ids.listed!, { passedRules: false, kind: 'vlog', hiddenReason: 'Type: vlog' })
    const res = await h.rest(`/videos?where[id][in]=${a},${b}`, { method: 'PATCH', token: tokens[curator.id], body: { kind: 'unboxing' } })
    expect(res.status).toBe(200)
    for (const id of [a, b]) {
      const v = await video(id)
      expect(v).toMatchObject({ kind: 'unboxing', shown: false, hiddenReason: 'Suggested: unboxing' })
      expect(v.choice ?? null).toBeNull()
      expect(v.claim ?? null).toBeNull()
      expect(await isPublic(id)).toBe(false)
      expect(idsOf(await listOf(curator2, 'waiting'))).toContain(id)
    }
  })
})
