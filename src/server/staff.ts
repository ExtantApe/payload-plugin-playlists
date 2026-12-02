import type { PayloadRequest, Where } from 'payload'

import { idOf, publicVideoOnSite, siteOf } from '../access.js'
import { topicNames } from '../collections.js'
import { liveListsFor, queueSitesOf, sitesWithCreators, waitingWhere } from '../curation.js'
import { youtubeImage } from '../ids.js'
import { hostReq } from '../mark.js'
import { hiddenPlaylists } from '../shows.js'
import { PageError, serve, whole, type Result } from './result.js'
import type { ResolvedOptions, SiteId } from '../types.js'

/** A video waiting for a curator's yes, as the review queue shows it. */
export type QueueRow = {
  id: string
  youtubeId: string
  title: string
  creator: string
  publishedAt: string | null
  duration: number | null
  thumbnail: string | null
  description: string
  kind: string | null
  /** Why it waits, in the sync's words. */
  reason: string | null
  embeddable: boolean | null
  /** A person's choice, `show` or `hide`, or null. */
  choice: string | null
  /** With topics: the video's topic state. */
  topicState: string | null
}
/** The review screen's tabs. Videos of a suggested kind wait in `waiting`. */
export type QueueName = 'waiting' | 'topics' | 'new' | 'hidden' | 'reviewed'
export const QUEUES: QueueName[] = ['waiting', 'topics', 'new', 'hidden', 'reviewed']
export type ReviewQueueData = {
  queue: QueueName
  rows: QueueRow[]
  total: number
  page: number
  pages: number
  /** How many are in each queue for this person, with the same filters. `topics` is left out without topics. */
  counts: Partial<Record<QueueName, number>>
  /** The creators this person may review, for the filter. */
  creators: { id: string; name: string }[]
}

const notDecided: Where = { or: [{ choice: { exists: false } }, { choice: { equals: null } }] }
const notLocked: Where = { locked: { not_equals: true } }
const notGone: Where = { unavailable: { not_equals: true } }

/** Matches no video. */
const NOTHING: Where = { and: [{ shown: { equals: true } }, { shown: { not_equals: true } }] }

/**
 * Every video the public can read on these sites (every site for `null`), as the read rule for videos says it
 * (`publicVideoOnSite`), for the New queue. A site's hidden podcasts and shows are read with the site's own setting
 * only for the request's own site (or without scope); for any other site, whose setting can't be asked for, every
 * episode that might be hidden is left out. A read that fails throws, so the queue isn't drawn.
 */
export async function publicNowWhere(o: ResolvedOptions, req: PayloadRequest, sites: SiteId[] | null): Promise<Where> {
  if (!o.scope.field) return publicVideoOnSite(o, null, await hiddenPlaylists(o, hostReq(req), null))
  const list = (sites ?? (await sitesWithCreators(req.payload, o))).filter((s): s is SiteId => s !== null)
  const own = await siteOf(o, req)
  const parts: Where[] = []
  for (const site of list) {
    const ownSite = own !== null && String(own) === String(site)
    parts.push(publicVideoOnSite(o, site, await hiddenPlaylists(o, hostReq(req), site, ownSite ? undefined : 'hide')))
  }
  if (!parts.length) return NOTHING
  return parts.length === 1 ? parts[0]! : { or: parts }
}

/**
 * What each queue holds. Every queue is also kept to the person's sites, and read with their own access.
 *
 * - `waiting`: what waits for a curator's yes (`waitingWhere`): picked videos, feed-only ones and videos of a
 *   suggested kind, none of them public.
 * - `topics`: videos whose topic state is `review`, not decided by a person.
 * - `new`: videos the public can see by the rules (`publicNow`, from `publicNowWhere`), checked by the API, not yet
 *   looked at by a person (no choice, not locked). Without `publicNow` there's no New queue (null), so it can never
 *   list a video the public can't see.
 * - `hidden`: hidden because of their kind (or not being about the site's subject), checked by the API, not decided,
 *   not locked; channel rules, suggested kinds and picked videos waiting for a yes are left out.
 * - `reviewed`: decided by a person.
 */
export function queueWhere(o: ResolvedOptions, queue: QueueName, sites: SiteId[] | null, publicNow?: Where, lists?: { creator: string; kinds: string[] }[]): Where | null {
  const site: Where[] = o.scope.field && sites !== null ? [{ [o.scope.field]: { in: sites } }] : []
  switch (queue) {
    case 'waiting':
      return waitingWhere(sites, o, lists)
    case 'topics':
      return o.topics ? { and: [{ [topicNames(o).state]: { equals: 'review' } }, notDecided, notGone, ...site] } : null
    case 'new':
      return publicNow ? { and: [publicNow, notDecided, notLocked, notGone, { source: { equals: 'api' } }, ...site] } : null
    case 'hidden':
      return {
        and: [
          { shown: { not_equals: true } },
          notDecided,
          notLocked,
          notGone,
          { source: { equals: 'api' } },
          { passedRules: { not_equals: true } },
          { kind: { exists: true } },
          { kind: { not_equals: null } },
          { or: [{ hiddenReason: { like: 'Type:' } }, { hiddenReason: { like: 'Not about' } }] },
          ...site,
        ],
      }
    case 'reviewed':
      return { and: [{ choice: { in: ['show', 'hide'] } }, ...site] }
  }
}

export const QUEUE_PAGE_SIZE = 20

/**
 * The review queues, on the sites this person curates (every site for an admin): `queue` picks one (`queueWhere`),
 * `creator` and `kind` narrow it, and `counts` says how many each queue holds with the same filters. Default `waiting`,
 * the videos waiting for a yes.
 * Signed out answers `signIn`; anyone without a curator's or editor's role answers `notStaff`. The read then uses the
 * person's own access (`overrideAccess: false`), so another site's videos can't come back even if the list of sites
 * were wrong.
 */
export function reviewQueue(req: PayloadRequest, input: { page?: unknown; site?: unknown; queue?: unknown; creator?: unknown; kind?: unknown } = {}): Promise<Result<ReviewQueueData>> {
  return serve(req, async (o) => {
    if (!req.user) throw new PageError('signIn')
    const site = typeof input.site === 'string' || typeof input.site === 'number' ? input.site : null
    const who = await queueSitesOf(o, req, site)
    if (!who) throw new PageError('notStaff')
    const queue: QueueName = QUEUES.includes(input.queue as QueueName) ? (input.queue as QueueName) : 'waiting'
    const page = whole(input.page, 1, 100_000)
    // The filters: a creator ID and a kind the plugin knows; anything else is ignored.
    const creator = typeof input.creator === 'string' && /^[\w-]{1,64}$/.test(input.creator) ? input.creator : null
    const kind = typeof input.kind === 'string' && o.kinds.some((k) => k.value === input.kind) ? input.kind : null
    const filters: Where[] = [...(creator ? [{ creator: { equals: creator } }] : []), ...(kind ? [{ kind: { equals: kind } }] : [])]
    // What the public can see now, read once for New's list and its count.
    const publicNow = await publicNowWhere(o, req, who.sites)
    const lists = await liveListsFor(req.payload, o, who.sites)
    const whereOf = (q: QueueName): Where | null => {
      const base = queueWhere(o, q, who.sites, publicNow, lists)
      return base ? { and: [base, ...filters] } : null
    }
    const where = whereOf(queue)
    if (!where) throw new PageError('notFound')
    const asPerson = { overrideAccess: false as const, user: req.user, req }
    const counts: Partial<Record<QueueName, number>> = {}
    for (const q of QUEUES) {
      const w = whereOf(q)
      if (w) counts[q] = (await req.payload.count({ collection: o.collections.videos, where: w, ...asPerson })).totalDocs
    }
    const creators = (
      await req.payload.find({ collection: o.collections.creators, where: o.scope.field && who.sites !== null ? { [o.scope.field]: { in: who.sites } } : {}, sort: 'name', pagination: false, depth: 0, select: { name: true } as never, ...asPerson })
    ).docs.map((c) => ({ id: String(idOf((c as { id: unknown }).id)), name: String((c as { name?: unknown }).name ?? '') }))
    const t = topicNames(o)
    const r = await req.payload.find({
      collection: o.collections.videos,
      where,
      sort: queue === 'reviewed' ? '-updatedAt' : '-publishedAt',
      page,
      limit: QUEUE_PAGE_SIZE,
      depth: 1,
      overrideAccess: false,
      user: req.user,
      req,
      // The site field is read too: the internal fields' read rule needs the record's site, and refuses without it.
      select: { title: true, youtubeId: true, creator: true, publishedAt: true, duration: true, thumbnail: true, description: true, kind: true, hiddenReason: true, embeddable: true, choice: true, ...(o.topics ? { [t.state]: true } : {}), ...(o.scope.field ? { [o.scope.field]: true } : {}) } as never,
      populate: { [o.collections.creators]: { name: true } } as never,
    })
    const rows = (r.docs as unknown as Record<string, unknown>[]).map(
      (v): QueueRow => ({
        id: String(idOf(v.id)),
        youtubeId: String(v.youtubeId ?? ''),
        title: String(v.title ?? ''),
        creator: v.creator && typeof v.creator === 'object' ? String((v.creator as { name?: unknown }).name ?? '') : '',
        publishedAt: typeof v.publishedAt === 'string' ? v.publishedAt : null,
        duration: typeof v.duration === 'number' && v.duration > 0 ? v.duration : null,
        thumbnail: youtubeImage(typeof v.thumbnail === 'string' ? v.thumbnail : null),
        description: String(v.description ?? '').slice(0, 2000),
        kind: typeof v.kind === 'string' ? v.kind : null,
        reason: typeof v.hiddenReason === 'string' && v.hiddenReason ? v.hiddenReason : null,
        embeddable: typeof v.embeddable === 'boolean' ? v.embeddable : null,
        choice: v.choice === 'show' || v.choice === 'hide' ? v.choice : null,
        topicState: o.topics && typeof v[t.state] === 'string' ? (v[t.state] as string) : null,
      }),
    )
    return { queue, rows, total: r.totalDocs, page: r.page ?? page, pages: r.totalPages, counts, creators }
  })
}
