import { createLocalReq, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { QUEUES, queueWhere, reviewQueue } from '../src/server/index.js'
import type { ResolvedOptions } from '../src/types.js'
import { person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// The review screen's queues: what each holds, who sees which, the counts and filters, and the inline edits from the
// New, Hidden by kind, Reviewed and Topic pages tabs. Made-up people, sites, creators and videos; nothing reaches the
// network.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let member: Person, curator: Person, curator2: Person, curatorB: Person, admin: Person
const tokens: Record<string, string> = {}
const ids: Record<string, string> = {}

const reqOf = (p: Person | null, site?: string) => createLocalReq({ user: (p ?? undefined) as never, context: site ? { site } : {} }, payload)
const patch = (id: string, p: Person, body: unknown) => h.rest(`/videos/${id}`, { method: 'PATCH', token: tokens[p.id], body })
const video = (id: string) => payload.findByID({ collection: 'videos', id, overrideAccess: true, depth: 0 }) as unknown as Promise<Doc>
const listOf = async (p: Person, queue: string, extra: Record<string, unknown> = {}) => (await reviewQueue(await reqOf(p), { queue, ...extra })) as Doc
const idsOf = (r: Doc) => r.rows.map((x: Doc) => x.id).sort()
let seq = 0
async function make(site: 'A' | 'B', creator: string, data: Record<string, unknown>) {
  const key = `q${++seq}`
  return String((await payload.create({ collection: 'videos', data: { tenant: site, creator, youtubeId: videoId(key), title: `Made-up ${key}`, source: 'api', ...data } as never })).id)
}

beforeAll(async () => {
  h = await startPayload(
    (o) => ({ ...o, topics: { relationTo: 'taxa', field: 'species', stateField: 'speciesState', namesField: 'speciesNames', modeField: 'speciesMode', titlesField: 'speciesTitles', playlistRule: 'species', resolve: () => null } }) as never,
    { collections: [{ slug: 'taxa', fields: [{ name: 'name', type: 'text' as const }] }] },
  )
  payload = h.payload
  member = await person(payload, 'A')
  curator = await person(payload, 'A', 'curator')
  curator2 = await person(payload, 'A', 'curator')
  curatorB = await person(payload, 'B', 'curator')
  admin = await person(payload, 'A', 'admin')
  for (const p of [member, curator, curator2, curatorB, admin]) tokens[p.id] = await tokenOf(payload, p)
  const creator = async (site: string, name: string, videosDefault: string) => String((await payload.create({ collection: 'creators', data: { tenant: site, name, videosDefault, channels: [{ handle: `@${name.replace(/\W/g, '').toLowerCase()}` }] } as never })).id)
  ids.rulesA = await creator('A', 'Made-up rules A', 'rules')
  ids.otherA = await creator('A', 'Made-up other A', 'rules')
  ids.pickedA = await creator('A', 'Made-up picked A', 'picked')
  ids.rulesB = await creator('B', 'Made-up rules B', 'rules')
  // Site A
  ids.new1 = await make('A', ids.rulesA, { passedRules: true, kind: 'care' })
  ids.new2 = await make('A', ids.otherA, { passedRules: true, kind: 'build' })
  ids.hidKind = await make('A', ids.rulesA, { passedRules: false, kind: 'vlog', hiddenReason: 'Type: vlog' })
  ids.hidSubject = await make('A', ids.otherA, { passedRules: false, kind: 'care', hiddenReason: 'Not about the site’s subject' })
  ids.hidChannel = await make('A', ids.rulesA, { passedRules: false, kind: 'vlog', hiddenReason: 'A channel rule hides it' })
  ids.waitA = await make('A', ids.pickedA, { passedRules: true, kind: 'care', hiddenReason: 'Made-up reason' })
  ids.doneA = await make('A', ids.rulesA, { passedRules: true, kind: 'care', choice: 'hide' })
  ids.topicA = await make('A', ids.rulesA, { passedRules: false, kind: 'vlog', speciesState: 'review' })
  ids.goneA = await make('A', ids.rulesA, { passedRules: true, kind: 'care', unavailable: true })
  ids.feedA = await make('A', ids.rulesA, { passedRules: true, kind: 'care', source: 'rss' })
  // Site B
  ids.newB = await make('B', ids.rulesB, { passedRules: true, kind: 'care' })
  ids.hidB = await make('B', ids.rulesB, { passedRules: false, kind: 'vlog', hiddenReason: 'Type: vlog' })
})
afterAll(() => stopHarness(payload))

describe('the review queues', () => {
  it('refuses a signed-out visitor and a member on every queue', async () => {
    for (const queue of QUEUES) {
      expect(await reviewQueue({ payload, context: { site: 'A' } } as unknown as PayloadRequest, { queue })).toMatchObject({ error: { code: 'signIn' } })
      expect(await reviewQueue(await reqOf(member, 'A'), { queue })).toMatchObject({ error: { code: 'notStaff' } })
    }
  })

  it('each queue holds what its tab says, on the curator’s own site only', async () => {
    expect(idsOf(await listOf(curator, 'new'))).toEqual([ids.new1, ids.new2].sort())
    expect(idsOf(await listOf(curator, 'hidden'))).toEqual([ids.hidKind, ids.hidSubject].sort())
    // Waiting holds the picked creator's video and the feed-only one.
    expect(idsOf(await listOf(curator, 'waiting'))).toEqual([ids.waitA, ids.feedA].sort())
    expect(idsOf(await listOf(curator, 'reviewed'))).toEqual([ids.doneA])
    expect(idsOf(await listOf(curator, 'topics'))).toEqual([ids.topicA])
    // Another site's curator sees only their own.
    expect(idsOf(await listOf(curatorB, 'new'))).toEqual([ids.newB])
    expect(idsOf(await listOf(curatorB, 'hidden'))).toEqual([ids.hidB])
    expect((await listOf(curatorB, 'reviewed')).total).toBe(0)
    // Asking for a site that isn't theirs is refused.
    expect(await reviewQueue(await reqOf(curatorB), { queue: 'new', site: 'A' })).toMatchObject({ error: { code: 'notStaff' } })
    // An admin sees every site.
    expect(idsOf(await listOf(admin, 'new'))).toEqual([ids.new1, ids.new2, ids.newB].sort())
  })

  it('a queue name it doesn’t know is the waiting queue', async () => {
    expect(await listOf(curator, 'everything')).toMatchObject({ queue: 'waiting', total: 2 })
  })

  it('the counts match each queue’s list, with the same filters', async () => {
    for (const extra of [{}, { creator: ids.rulesA }, { kind: 'care' }]) {
      const first = await listOf(curator, 'waiting', extra)
      for (const q of QUEUES) expect(first.counts[q]).toBe((await listOf(curator, q, extra)).total)
    }
  })

  it('filters by creator and by kind; another site’s creator finds nothing, and a kind it doesn’t know is ignored', async () => {
    expect(idsOf(await listOf(curator, 'new', { creator: ids.otherA }))).toEqual([ids.new2])
    expect(idsOf(await listOf(curator, 'hidden', { kind: 'vlog' }))).toEqual([ids.hidKind])
    expect((await listOf(curator, 'new', { creator: ids.rulesB })).total).toBe(0)
    expect((await listOf(curator, 'new', { kind: 'made-up-kind' })).total).toBe(2)
    expect((await listOf(curator, 'new', { creator: { $ne: null } })).total).toBe(2)
    const names = (await listOf(curator, 'new')).creators.map((c: Doc) => c.name)
    expect(names).toEqual(['Made-up other A', 'Made-up picked A', 'Made-up rules A'])
  })

  it('without topics there is no Topic pages queue', async () => {
    const o = (payload.config.custom as { playlists: ResolvedOptions }).playlists
    expect(queueWhere({ ...o, topics: null } as never, 'topics', ['A'])).toBeNull()
    expect(queueWhere(o, 'topics', ['A'])).not.toBeNull()
  })

  it('an inline hide from New takes the claim, locks the video and moves it to Reviewed; a second curator can’t undo it', async () => {
    expect((await patch(ids.new1!, curatorB, { choice: 'hide' })).status).toBeOneOf([403, 404])
    expect(await video(ids.new1!)).toMatchObject({ shown: true })
    expect((await patch(ids.new1!, curator, { choice: 'hide' })).status).toBe(200)
    const v = await video(ids.new1!)
    expect(v).toMatchObject({ choice: 'hide', shown: false, locked: true })
    expect(String(v.claim).startsWith(`${curator.id}:`)).toBe(true)
    expect(idsOf(await listOf(curator, 'new'))).toEqual([ids.new2])
    expect(idsOf(await listOf(curator, 'reviewed'))).toContain(ids.new1)
    expect((await patch(ids.new1!, curator2, { choice: 'show' })).status).toBe(409)
    expect(await video(ids.new1!)).toMatchObject({ choice: 'hide', shown: false })
  })

  it('an inline show from Hidden by kind shows it; a saved kind locks it and leaves it hidden', async () => {
    expect((await patch(ids.hidKind!, curator, { choice: 'show' })).status).toBe(200)
    expect(await video(ids.hidKind!)).toMatchObject({ choice: 'show', shown: true, locked: true })
    expect((await patch(ids.hidSubject!, curatorB, { kind: 'build' })).status).toBeOneOf([403, 404])
    expect((await patch(ids.hidSubject!, curator, { kind: 'build' })).status).toBe(200)
    expect(await video(ids.hidSubject!)).toMatchObject({ kind: 'build', shown: false, locked: true })
    expect((await listOf(curator, 'hidden')).total).toBe(0)
  })

  it('Topic pages: a curator’s yes puts the video on topic pages and takes it off the queue; another site’s curator can’t', async () => {
    expect((await patch(ids.topicA!, curatorB, { speciesState: 'approved' })).status).toBeOneOf([403, 404])
    expect(await video(ids.topicA!)).toMatchObject({ speciesState: 'review' })
    expect((await patch(ids.topicA!, curator, { speciesState: 'approved' })).status).toBe(200)
    expect(await video(ids.topicA!)).toMatchObject({ speciesState: 'approved', locked: true })
    expect((await listOf(curator, 'topics')).total).toBe(0)
  })

  it('a kind the site doesn’t show hides a public video, as an Always hide by that curator, listed under Reviewed', async () => {
    const id = await make('A', ids.rulesA!, { passedRules: true, kind: 'care' })
    expect(idsOf(await listOf(curator, 'new'))).toContain(id)
    expect((await h.rest(`/videos/${id}`, { site: 'A' })).status).toBe(200)
    expect((await patch(id, curator, { kind: 'vlog' })).status).toBe(200)
    const v = await video(id)
    expect(v).toMatchObject({ kind: 'vlog', shown: false, choice: 'hide', passedRules: false, hiddenReason: 'Type: vlog', locked: true })
    expect(String(v.claim).startsWith(`${curator.id}:`)).toBe(true)
    // Not public any more: the signed-out visitor's read and list leave it out.
    expect((await h.rest(`/videos/${id}`, { site: 'A' })).status).toBe(404)
    expect((await h.rest(`/videos?where[id][equals]=${id}`, { site: 'A' })).body.docs).toEqual([])
    // Off New, and on Reviewed with the decision marked; filtering Reviewed by the kind finds it.
    expect(idsOf(await listOf(curator, 'new'))).not.toContain(id)
    expect((await listOf(curator, 'reviewed', { kind: 'vlog' })).rows.find((r: Doc) => r.id === id)).toMatchObject({ choice: 'hide', kind: 'vlog' })
    // Another curator can't undo it.
    expect((await patch(id, curator2, { choice: 'show' })).status).toBe(409)
    expect(await video(id)).toMatchObject({ shown: false, choice: 'hide' })
  })

  it('a hidden kind keeps a rule’s reason, and a choice to always show still wins', async () => {
    const ruled = await make('A', ids.rulesA!, { passedRules: false, kind: 'care', hiddenReason: 'Rule: Short' })
    expect((await patch(ruled, curator, { kind: 'vlog' })).status).toBe(200)
    expect(await video(ruled)).toMatchObject({ kind: 'vlog', shown: false, choice: 'hide', hiddenReason: 'Rule: Short' })
    const shown = await make('A', ids.rulesA!, { passedRules: true, kind: 'care', choice: 'show' })
    expect((await patch(shown, curator, { kind: 'vlog' })).status).toBe(200)
    expect(await video(shown)).toMatchObject({ kind: 'vlog', shown: true, choice: 'show', passedRules: false })
    // A choice sent in the same write is the one kept.
    const both = await make('A', ids.rulesA!, { passedRules: true, kind: 'care' })
    expect((await patch(both, curator, { kind: 'vlog', choice: 'show' })).status).toBe(200)
    expect(await video(both)).toMatchObject({ kind: 'vlog', shown: true, choice: 'show' })
  })

  it('saving a kind takes the claim, so another curator can’t then change the video', async () => {
    const id = await make('A', ids.rulesA!, { passedRules: true, kind: 'care' })
    expect((await patch(id, curator, { kind: 'build' })).status).toBe(200)
    const v = await video(id)
    expect(v).toMatchObject({ kind: 'build', shown: true, locked: true })
    expect(v.choice ?? null).toBeNull()
    expect(String(v.claim).startsWith(`${curator.id}:`)).toBe(true)
    expect((await patch(id, curator2, { choice: 'hide' })).status).toBe(409)
    expect((await patch(id, curator2, { kind: 'care' })).status).toBe(409)
    expect(await video(id)).toMatchObject({ kind: 'build', shown: true })
    // The same kind sent back is no change, and an editor's role still passes: the admin here.
    expect((await patch(id, curator2, { kind: 'build' })).status).toBe(200)
    expect((await patch(id, admin, { kind: 'care' })).status).toBe(200)
    // The first curator holds the claim and may change it again.
    expect((await patch(id, curator, { kind: 'build' })).status).toBe(200)
  })

  it('a kind or a choice that isn’t text is refused with a 400, and nothing changes', async () => {
    const id = await make('A', ids.rulesA!, { passedRules: true, kind: 'care' })
    for (const body of [{ kind: { $ne: null } }, { kind: ['care'] }, { kind: 5 }, { choice: { $ne: null } }, { speciesState: { $exists: true } }]) {
      const res = await patch(id, curator, body)
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.body)).not.toContain('$')
    }
    const local = payload.update({ collection: 'videos', id, data: { kind: { $ne: null } } as never, overrideAccess: true })
    await expect(local).rejects.toMatchObject({ status: 400 })
    const v = await video(id)
    expect(v).toMatchObject({ kind: 'care', shown: true })
    expect(v.locked ?? false).toBe(false)
  })

  it('a row carries the person’s choice and the topic state', async () => {
    const row = (await listOf(curator, 'reviewed')).rows.find((r: Doc) => r.id === ids.new1)
    expect(row).toMatchObject({ choice: 'hide', creator: 'Made-up rules A' })
    expect(Object.keys(row)).toContain('topicState')
  })
})
