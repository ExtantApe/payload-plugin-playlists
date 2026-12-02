import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { reviewQueueCount, reviewVideo, sendReviewDigest, showMatches, titleMatches, waitingWhere, waitingWhereFor, type PlaylistsNotice } from '../src/index.js'
import { countWaiting } from '../src/curation.js'
import { reviewQueue } from '../src/server/staff.js'
import { optionsOf } from '../src/sync.js'
import { withLive } from './liveHelpers.js'
import { reqOf, withOpts } from './liveQueueHelpers.js'
import { person, startPayload, stopHarness, videoId, type Person } from './harness.js'

// The Waiting queue, its count and digest, and title lifting, for recordings that wait under a live kind or a shown
// kind. Videos and markers are written directly; nothing is synced. Made-up creators on made-up sites.

type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
let curator: Person
const notices: PlaylistsNotice[] = []
let n = 0
let clock = 0
const LIVE = { kinds: ['stream'], scope: 'shows' as const }
const MARK = { kinds: ['episode', 'stream'], scope: 'shows', shows: [] as string[] }

beforeAll(async () => {
  const h = await startPayload((o) => ({ ...withLive(LIVE, { suggestedKinds: ['stream', 'vlog'] })(o), enabled: () => true, notify: async (x) => void notices.push(x), curation: { urgentAt: 2 } }))
  payload = h.payload
  curator = await person(payload, 'A', 'curator')
})
afterAll(() => stopHarness(payload))
beforeEach(async () => {
  notices.length = 0
  await payload.delete({ collection: 'videos', where: { tenant: { exists: true } }, overrideAccess: true })
  await payload.delete({ collection: 'creators', where: { tenant: { exists: true } }, overrideAccess: true })
})

const NONE = Symbol('no marker')
/** A creator whose sync marker is `live` (`NONE` for none at all). */
async function creator(live: unknown = MARK, data: Doc = {}, site = 'A') {
  const doc = await payload.create({ collection: 'creators', data: { tenant: site, name: `Made-up ${++n}`, videosDefault: 'picked', channels: [{ handle: `@q${n}` }], ...data } as never })
  if (live !== NONE) await setMarker(String(doc.id), live)
  return String(doc.id)
}
async function video(c: string, key: string, data: Doc = {}, site = 'A') {
  return String(
    (
      await payload.create({
        collection: 'videos',
        data: { tenant: site, creator: c, youtubeId: videoId(`${++n}${key}`), title: `Made-up ${key} ${n}`, passedRules: false, source: 'api', kind: 'episode', hiddenReason: 'Suggested: episode', ...data } as never,
        overrideAccess: true,
      })
    ).id,
  )
}
async function setMarker(c: string, live: unknown) {
  await payload.update({ collection: 'creators', id: c, data: { syncState: live === undefined ? {} : { live } } as never, overrideAccess: true, depth: 0 })
}
const listed = async (sites: string | string[] | null = 'A') => (await payload.find({ collection: 'videos', where: await waitingWhereFor(payload, sites), overrideAccess: true, pagination: false, depth: 0 })).docs.map((d) => String(d.id)).sort()
const oldList = async (sites: string | string[] | null = 'A') => (await payload.find({ collection: 'videos', where: waitingWhere(sites, optionsOf(payload)), overrideAccess: true, pagination: false, depth: 0 })).docs.map((d) => String(d.id)).sort()
const doc = async (id: string) => (await payload.findByID({ collection: 'videos', id, overrideAccess: true, depth: 0 })) as unknown as Doc
const asCurator = () => reqOf(payload, curator)
const digest = (mode: 'daily' | 'urgent') => sendReviewDigest(payload, { mode, sites: ['A'], now: new Date(Date.UTC(2027, 0, 1 + ++clock, 12)) })

describe('the queue for recordings under a shown kind', () => {
  it('test 3b: what the old queue leaves out stays out of the host list, the count and the digest', async () => {
    const c = await creator()
    const ok = await video(c, 'ok')
    const live = await video(c, 'live', { kind: 'stream', hiddenReason: 'Suggested: stream' })
    await video(c, 'chosen', { choice: 'hide' })
    await video(c, 'gone', { unavailable: true })
    await video(c, 'nokind', { kind: null })
    await video(c, 'mismatch', { kind: 'stream', hiddenReason: 'Suggested: episode' })
    await video(c, 'rule', { kind: 'episode', hiddenReason: 'Rule: live stream' })
    const shown = await video(c, 'shown', { passedRules: true, hiddenReason: null })
    await payload.update({ collection: 'videos', id: shown, data: { choice: 'show' } as never, overrideAccess: true, depth: 0 })
    await video(c, 'show2', { hiddenReason: 'Suggested: episode', choice: 'show' })
    const unlisted = await creator(MARK, { listed: false })
    await video(unlisted, 'u')
    const quiet = await creator(MARK, { doNotFeature: true })
    await video(quiet, 'q')
    const other = await creator(MARK, {}, 'B')
    await video(other, 'o', {}, 'B')
    expect(await listed('A')).toEqual([ok, live].sort())
    expect(await countWaiting(payload, 'A')).toBe(2)
    expect((await digest('daily'))[0]).toMatchObject({ waiting: 2, sent: 'daily' })
    expect(await listed(['A', 'B'])).toHaveLength(3)
    expect(await listed(null)).toHaveLength(3)
    expect((await listed('B')).length).toBe(1)
  })

  it('test 3b: one creator’s marker never brings in another creator’s Suggested: episode; a bad marker adds nothing', async () => {
    const a = await creator()
    const b = await creator(NONE)
    const bad = await creator({ kinds: 'episode' })
    const worse = await creator({ kinds: [3] })
    const mine = await video(a, 'a')
    await video(b, 'b')
    await video(bad, 'bad')
    await video(worse, 'worse')
    expect(await listed()).toEqual([mine])
    expect(await countWaiting(payload, 'A')).toBe(1)
  })

  it('test 3b: with live off and no marker, the query is 0.9.0’s, and an ordinary leftover stays out', async () => {
    await withOpts(payload, { live: null }, async () => {
      const c = await creator(NONE)
      await video(c, 'left', { kind: 'vlog', hiddenReason: 'Suggested: vlog' })
      await video(c, 'left2', { kind: 'build', hiddenReason: 'Suggested: build' })
      await video(c, 'left3', { kind: 'episode', hiddenReason: 'Suggested: episode' })
      const o = optionsOf(payload)
      expect(await waitingWhereFor(payload, 'A')).toEqual(waitingWhere('A', o))
      expect(await listed()).toHaveLength(1)
    })
  })

  it('test 3b and 16a: the host’s list and the count agree; the old call leaves out the shown kind', async () => {
    const c = await creator()
    const shownKind = await video(c, 'ep')
    const live = await video(c, 'st', { kind: 'stream', hiddenReason: 'Suggested: stream' })
    expect(await listed()).toEqual([shownKind, live].sort())
    expect((await listed()).length).toBe(await countWaiting(payload, 'A'))
    expect(await oldList()).toEqual([live])
    expect(await reviewQueueCount(payload, { req: asCurator() })).toBe(2)
    const q = (await reviewQueue(asCurator(), { queue: 'waiting' })) as unknown as { total: number; rows: { id: string }[]; counts: Record<string, number> }
    expect(q.total).toBe(2)
    expect(q.rows.map((r) => r.id).sort()).toEqual([shownKind, live].sort())
    expect(q.counts.waiting).toBe(2)
  })

  it('test 16a: the digest counts it, daily and urgent, and one yes on it shows it', async () => {
    const c = await creator()
    const a = await video(c, 'a')
    await video(c, 'b')
    await video(c, 'c')
    expect((await digest('daily'))[0]).toMatchObject({ waiting: 3, sent: 'daily' })
    expect((await digest('urgent'))[0]).toMatchObject({ waiting: 3, sent: 'urgent' })
    expect(notices.map((x) => (x as { waiting: number }).waiting)).toEqual([3, 3])
    expect((await reviewVideo(payload, { req: asCurator(), id: a, choice: 'show' })).shown).toBe(true)
    expect(await countWaiting(payload, 'A')).toBe(2)
  })

  it('test 16b: with live off, the marker keeps it in the queue, count and digest until the next sync pulls it', async () => {
    const c = await creator()
    const a = await video(c, 'a')
    await withOpts(payload, { live: null }, async () => {
      expect(await listed()).toEqual([a])
      expect(await countWaiting(payload, 'A')).toBe(1)
      expect((await digest('daily'))[0]).toMatchObject({ waiting: 1, sent: 'daily' })
      // The pull takes it out and the marker goes.
      await payload.update({ collection: 'videos', id: a, data: { hiddenReason: 'Rule: live stream', kind: null } as never, overrideAccess: true, depth: 0 })
      await setMarker(c, undefined)
      expect(await listed()).toEqual([])
      expect(await countWaiting(payload, 'A')).toBe(0)
      expect((await digest('daily'))[0]).toMatchObject({ waiting: 0, sent: null })
    })
  })

  it('test 10: saving a live kind on a Rule: live stream video leaves it hidden, locked and out of Waiting', async () => {
    const c = await creator()
    const a = await video(c, 'a', { kind: null, hiddenReason: 'Rule: live stream' })
    const before = await doc(a)
    await payload.update({ collection: 'videos', id: a, data: { kind: 'stream' } as never, overrideAccess: false, user: curator as never, context: { site: 'A' } }).catch(() => undefined)
    const after = await doc(a)
    expect(after).toMatchObject({ hiddenReason: 'Rule: live stream', shown: false })
    expect(after.choice ?? null).toBeNull()
    expect(await listed()).toEqual([])
    expect(after.locked).toBe(true)
    expect(before.locked ?? false).toBe(false)
  })
})

describe('title lifting', () => {
  const pattern = 'Made-up'
  const lift = (c: string, ids: string[]) => showMatches(payload, { req: asCurator(), creator: c, pattern, ids })
  const preview = async (c: string) => (await titleMatches(payload, { req: asCurator(), creator: c, pattern })).matches.map((m) => m.id).sort()
  const REFUSED = 'A live recording needs a yes one at a time.'

  it('test 3: a waiting live-kind video is refused in the preview and the write; an ordinary suggested kind still lifts', async () => {
    const c = await creator()
    const live = await video(c, 'live', { kind: 'stream', hiddenReason: 'Suggested: stream' })
    const ord = await video(c, 'ord', { kind: 'vlog', hiddenReason: 'Suggested: vlog' })
    expect(await preview(c)).toEqual([ord])
    const r = await lift(c, [live, ord])
    expect(r.shown).toBe(1)
    expect(r.refused).toEqual([{ id: live, reason: REFUSED }])
    expect(await doc(live)).toMatchObject({ hiddenReason: 'Suggested: stream', shown: false })
    expect((await doc(live)).choice ?? null).toBeNull()
    expect((await doc(ord)).shown).toBe(true)
  })

  it('test 3: a marker naming the kind refuses it after the kind is dropped from live.kinds, and after live is turned off, before any sync', async () => {
    const c = await creator({ kinds: ['stream'], scope: 'shows', shows: [] })
    const a = await video(c, 'a', { kind: 'stream', hiddenReason: 'Suggested: stream' })
    for (const patch of [{ live: { kinds: ['vlog'], scope: 'shows' as const }, suggestedKinds: ['stream', 'vlog'] }, { live: null }]) {
      await withOpts(payload, patch, async () => {
        expect(await preview(c)).toEqual([])
        expect((await lift(c, [a])).refused).toEqual([{ id: a, reason: REFUSED }])
        expect(await doc(a)).toMatchObject({ shown: false })
      })
    }
  })

  it('test 3: a marker added between the preview and the write is honored by the write; after the sync removes it, an ordinary one lifts', async () => {
    await withOpts(payload, { live: null }, async () => {
      const c = await creator(NONE)
      const a = await video(c, 'a', { kind: 'stream', hiddenReason: 'Suggested: stream' })
      expect(await preview(c)).toEqual([a])
      await setMarker(c, { kinds: ['stream'], scope: 'shows', shows: [] })
      expect((await lift(c, [a])).refused).toEqual([{ id: a, reason: REFUSED }])
      await setMarker(c, undefined)
      expect(await preview(c)).toEqual([a])
      expect((await lift(c, [a])).shown).toBe(1)
    })
  })

  it('test 3: a malformed marker refuses every Suggested video of that creator', async () => {
    for (const bad of ['garbage', { kinds: 'stream' }, { kinds: ['stream', 3] }, [], 7]) {
      const c = await creator(bad)
      const ord = await video(c, 'ord', { kind: 'vlog', hiddenReason: 'Suggested: vlog' })
      expect(await preview(c), JSON.stringify(bad)).toEqual([])
      expect((await lift(c, [ord])).refused, JSON.stringify(bad)).toEqual([{ id: ord, reason: REFUSED }])
    }
  })

  it('test 3a: a shown-kind recording is refused, also after the kind leaves shownKinds; an old suggested leftover lifts as in 0.9.0', async () => {
    const c = await creator()
    const ep = await video(c, 'ep')
    expect(await preview(c)).toEqual([])
    expect((await lift(c, [ep])).refused).toEqual([{ id: ep, reason: REFUSED }])
    await withOpts(payload, { shownKinds: ['care', 'species-profile', 'build'] }, async () => {
      expect(await preview(c)).toEqual([])
      expect((await lift(c, [ep])).refused).toEqual([{ id: ep, reason: REFUSED }])
    })
    expect(await doc(ep)).toMatchObject({ hiddenReason: 'Suggested: episode', shown: false })
    // A leftover of a kind the host dropped from suggestedKinds, named by no list and no marker.
    const left = await video(c, 'left', { kind: 'vlog', hiddenReason: 'Suggested: vlog' })
    await withOpts(payload, { suggestedKinds: ['stream'] }, async () => {
      expect(await preview(c)).toEqual([left])
      expect((await lift(c, [left])).shown).toBe(1)
    })
  })

  it('test 14: with live off and no marker, a suggested kind lifts by title as in 0.9.0', async () => {
    await withOpts(payload, { live: null }, async () => {
      const c = await creator(NONE)
      const a = await video(c, 'a', { kind: 'stream', hiddenReason: 'Suggested: stream' })
      expect(await preview(c)).toEqual([a])
      expect((await lift(c, [a])).shown).toBe(1)
    })
  })
})
