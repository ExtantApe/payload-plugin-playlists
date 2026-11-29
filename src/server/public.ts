import type { PayloadRequest, Where } from 'payload'

import { idOf } from '../access.js'
import { topicNames } from '../collections.js'
import { isVideoId, youtubeImage } from '../ids.js'
import { showOfVideo, showsOf, showWhere, siteDisplayOf, type CreatorShows, type Show, type ShowsDisplay } from '../shows.js'
import type { Option, ResolvedOptions } from '../types.js'
import { PageError, serve, whole, type Result } from './result.js'

/**
 * Server functions for the public pages. Each is a plain async function `(req, input)` that answers plain JSON or
 * `{ error: { code, message } }`. Mount them in your own thin routes.
 *
 * Every read here is made as a signed-out visitor of the request's site, whoever is looking: the request's person is
 * left out, and the collections' own read access decides what comes back (shown videos of listed creators, public
 * fields only). So a public page shows a curator exactly what it shows everyone else, and nothing here can read around
 * the access rules. The only filters are the ones named in each input, checked before they're used.
 */

/** A podcast or show with an entry of its own. `comingSoon`: listed with no video showing yet, because a person marked it. */
export type ShowCard = { slug: string; name: string; kind: 'podcast' | 'show'; logo: string | null; comingSoon: boolean }
export type CreatorCard = {
  id: string
  name: string
  slug: string
  bio: string | null
  avatar: string | null
  website: string | null
  channels: { handle: string; title: string | null; channelId: string | null }[]
  /** Its podcasts and shows that have an entry of their own: those with a video showing, and those marked coming soon. */
  shows: ShowCard[]
}
export type VideoCard = {
  id: string
  youtubeId: string
  title: string
  publishedAt: string | null
  /** Seconds. */
  duration: number | null
  thumbnail: string | null
  kind: string | null
  /** The kind in words, from the site's `kinds`. */
  kindLabel: string | null
  /** From YouTube; `false` means the page links out instead of embedding. */
  embeddable: boolean | null
  creator: { id: string; name: string; slug: string } | null
  /** The podcast or show this is an episode of, for its badge. `own`: it has an entry of its own. */
  show: { slug: string; name: string; logo: string | null; own: boolean } | null
}
export type VideoList = { videos: VideoCard[]; page: number; pages: number; total: number }
export type CreatorListData = { creators: CreatorCard[] }
export type VideosData = VideoList & { kinds: Option[]; kind: string | null; topic: string | null }
/** `show`: the entry asked for, when the page is one podcast's or show's. */
export type CreatorPageData = VideoList & { creator: CreatorCard; show: ShowCard | null }
export type VideoPageData = { video: VideoCard & { description: string; topics: string[] } }

export const PAGE_SIZE = 24
const MAX_PAGE_SIZE = 48

/** The same request without its person: the visitor every public page is read as. */
export function visitorOf(req: PayloadRequest): PayloadRequest {
  return { ...req, headers: req.headers, url: req.url, user: null } as PayloadRequest
}

type Doc = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)
const httpLink = (v: unknown): string | null => {
  try {
    const u = new URL(String(v ?? ''))
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

function creatorCard(c: Doc, shows: ShowCard[]): CreatorCard {
  return {
    id: String(c.id),
    name: String(c.name ?? ''),
    slug: String(c.slug ?? ''),
    bio: str(c.bio),
    avatar: youtubeImage(str(c.avatar)),
    website: httpLink(c.website),
    channels: (Array.isArray(c.channels) ? (c.channels as Doc[]) : []).map((ch) => ({ handle: String(ch.handle ?? ''), title: str(ch.title), channelId: str(ch.channelId) })),
    shows,
  }
}

function videoCard(o: ResolvedOptions, v: Doc, display: ShowsDisplay): VideoCard {
  const c = v.creator && typeof v.creator === 'object' ? (v.creator as Doc) : null
  const kind = str(v.kind)
  const show = showOfVideo(v.playlists as unknown[] | null, c as CreatorShows | null, display)
  return {
    id: String(v.id),
    youtubeId: String(v.youtubeId ?? ''),
    title: String(v.title ?? ''),
    publishedAt: str(v.publishedAt),
    duration: typeof v.duration === 'number' && v.duration > 0 ? v.duration : null,
    thumbnail: youtubeImage(str(v.thumbnail)),
    kind,
    kindLabel: kind ? (o.kinds.find((k) => k.value === kind)?.label ?? null) : null,
    embeddable: typeof v.embeddable === 'boolean' ? v.embeddable : null,
    creator: c && c.name ? { id: String(c.id), name: String(c.name), slug: String(c.slug ?? '') } : null,
    show: show ? { slug: show.slug, name: show.name, logo: show.logo, own: show.display === 'own' } : null,
  }
}

/**
 * A read the access rules refuse outright (no site for this request, so nothing is public) is an empty answer, not a
 * failure: the page shows its empty state or "not found".
 */
async function orNothing<T extends { docs: unknown[] }>(read: Promise<T>): Promise<T | { docs: never[]; page: 1; totalPages: 1; totalDocs: 0 }> {
  try {
    return await read
  } catch (error) {
    if ((error as { status?: unknown } | null)?.status === 403) return { docs: [], page: 1, totalPages: 1, totalDocs: 0 }
    throw error
  }
}

const CREATOR_SELECT = { name: true, slug: true, bio: true, avatar: true, website: true, channels: true, shows: true, showsDisplay: true }
/** What a video's creator is read with: its name and link, and its shows for the video's badge. */
const CREATOR_IN_VIDEO = { name: true, slug: true, channels: true, shows: true, showsDisplay: true }
/** A show's stored logo and cover are read as the media record's address and type, nothing else. */
const mediaPopulate = (o: ResolvedOptions) => (o.showsMedia ? { [o.showsMedia.collection]: { url: true, mimeType: true } } : {})
/** One level more when shows keep their pictures in the media collection, so a creator's shows come with them. */
const depthFor = (o: ResolvedOptions, base: number) => (o.showsMedia ? base + 1 : base)

const showCard = (s: Show, has: boolean): ShowCard => ({ slug: s.slug, name: s.name, kind: s.kind, logo: s.logo, comingSoon: !has && s.comingSoon })

/**
 * A creator's podcasts and shows with an entry of their own, each with whether a video of it is showing. Counted as
 * the visitor, so a hidden or waiting video never counts.
 */
async function ownEntries(o: ResolvedOptions, visitor: PayloadRequest, creator: Doc, display: ShowsDisplay): Promise<{ show: Show; has: boolean }[]> {
  const own = showsOf(creator as CreatorShows, display).filter((s) => s.display === 'own')
  return Promise.all(
    own.map(async (show) => {
      try {
        const { totalDocs } = await visitor.payload.count({ collection: o.collections.videos, where: { and: [{ creator: { equals: idOf(creator.id) } }, ...showWhere([], show)] }, overrideAccess: false, req: visitor })
        return { show, has: totalDocs > 0 }
      } catch (error) {
        if ((error as { status?: unknown } | null)?.status === 403) return { show, has: false }
        throw error
      }
    }),
  )
}
/** The entries a list shows: one with a video showing, or one a person marked coming soon. */
const listed = (entries: { show: Show; has: boolean }[]): ShowCard[] => entries.filter((e) => e.has || e.show.comingSoon).map((e) => showCard(e.show, e.has))
const videoSelect = (o: ResolvedOptions, full = false) => ({
  title: true,
  youtubeId: true,
  creator: true,
  publishedAt: true,
  duration: true,
  thumbnail: true,
  kind: true,
  embeddable: true,
  playlists: true,
  ...(full ? { description: true, ...(o.topics ? { [topicNames(o).field]: true } : {}) } : {}),
})

async function videosWhere(o: ResolvedOptions, visitor: PayloadRequest, where: Where[], input: { page?: unknown; perPage?: unknown }, display: ShowsDisplay): Promise<VideoList> {
  const page = whole(input.page, 1, 100_000)
  const r = await orNothing(visitor.payload.find({
    collection: o.collections.videos,
    where: where.length ? { and: where } : {},
    sort: '-publishedAt',
    page,
    limit: whole(input.perPage, PAGE_SIZE, MAX_PAGE_SIZE),
    depth: depthFor(o, 1),
    overrideAccess: false,
    req: visitor,
    select: videoSelect(o) as never,
    populate: { [o.collections.creators]: CREATOR_IN_VIDEO, ...mediaPopulate(o) } as never,
  }))
  return { videos: (r.docs as unknown as Doc[]).map((v) => videoCard(o, v, display)), page: r.page ?? page, pages: r.totalPages, total: r.totalDocs }
}

/** The site's listed creators, in the curators' order, each with its podcasts and shows that have an entry of their own. */
export function listCreators(req: PayloadRequest): Promise<Result<CreatorListData>> {
  return serve(req, async (o) => {
    const visitor = visitorOf(req)
    const display = await siteDisplayOf(o, visitor)
    const { docs } = await orNothing(visitor.payload.find({ collection: o.collections.creators, sort: '_order', pagination: false, depth: depthFor(o, 0), overrideAccess: false, req: visitor, select: CREATOR_SELECT as never, populate: mediaPopulate(o) as never }))
    return { creators: await Promise.all((docs as unknown as Doc[]).map(async (c) => creatorCard(c, listed(await ownEntries(o, visitor, c, display))))) }
  })
}

/** The video grid: the site's shown videos, newest first, with the kind and topic filters when asked for. */
export function listVideos(req: PayloadRequest, input: { page?: unknown; perPage?: unknown; kind?: unknown; topic?: unknown } = {}): Promise<Result<VideosData>> {
  return serve(req, async (o) => {
    const where: Where[] = []
    const kind = typeof input.kind === 'string' && o.kinds.some((k) => k.value === input.kind) ? input.kind : null
    if (input.kind !== undefined && input.kind !== null && input.kind !== '' && !kind) throw new PageError('badInput')
    if (kind) where.push({ kind: { equals: kind } })
    let topic: string | null = null
    if (input.topic !== undefined && input.topic !== null && input.topic !== '') {
      if (!o.topics || !(typeof input.topic === 'string' || typeof input.topic === 'number') || !/^[\w-]{1,64}$/.test(String(input.topic))) throw new PageError('badInput')
      const t = topicNames(o)
      topic = String(input.topic)
      // Topic pages show only what's on them automatically or by a curator's yes.
      where.push({ [t.field]: { in: [topic] } }, { [t.state]: { in: ['auto', 'approved'] } })
    }
    const visitor = visitorOf(req)
    const list = await videosWhere(o, visitor, where, input, await siteDisplayOf(o, visitor))
    return { ...list, kinds: o.kinds.filter((k) => o.shownKinds.includes(k.value)), kind, topic }
  })
}

/**
 * One creator, by slug, with their videos. An unlisted creator and one that doesn't exist get the same answer. The
 * episodes of a podcast or show with an entry of its own are left out here; `show` (its slug) asks for that entry's
 * page instead. An entry that isn't listed, a hidden one included, gets the same answer as one that doesn't exist.
 */
export function getCreator(req: PayloadRequest, input: { slug?: unknown; show?: unknown; page?: unknown; perPage?: unknown }): Promise<Result<CreatorPageData>> {
  return serve(req, async (o) => {
    if (typeof input?.slug !== 'string' || !input.slug || input.slug.length > 120) throw new PageError('notFound')
    const visitor = visitorOf(req)
    const { docs } = await orNothing(visitor.payload.find({ pagination: false, collection: o.collections.creators, where: { slug: { equals: input.slug } }, limit: 1, depth: depthFor(o, 0), overrideAccess: false, req: visitor, select: CREATOR_SELECT as never, populate: mediaPopulate(o) as never }))
    const creator = docs[0] as unknown as Doc | undefined
    if (!creator) throw new PageError('notFound')
    const display = await siteDisplayOf(o, visitor)
    const entries = await ownEntries(o, visitor, creator, display)
    let chosen: { show: Show; has: boolean } | null = null
    if (input.show !== undefined && input.show !== null && input.show !== '') {
      chosen = (typeof input.show === 'string' && input.show.length <= 120 && entries.find((e) => e.show.slug === input.show && (e.has || e.show.comingSoon))) || null
      if (!chosen) throw new PageError('notFound')
    }
    const list = await videosWhere(o, visitor, [{ creator: { equals: idOf(creator.id) } }, ...showWhere(entries.map((e) => e.show), chosen?.show ?? null)], input, display)
    return { ...list, creator: creatorCard(creator, listed(entries)), show: chosen ? showCard(chosen.show, chosen.has) : null }
  })
}

/** One video, by its YouTube ID, for the page with the player. A hidden video and one that doesn't exist get the same answer. */
export function getVideo(req: PayloadRequest, input: { youtubeId?: unknown }): Promise<Result<VideoPageData>> {
  return serve(req, async (o) => {
    if (!isVideoId(input?.youtubeId)) throw new PageError('notFound')
    const visitor = visitorOf(req)
    const { docs } = await orNothing(visitor.payload.find({
      pagination: false,
      collection: o.collections.videos,
      where: { youtubeId: { equals: input.youtubeId } },
      limit: 1,
      depth: depthFor(o, 1),
      overrideAccess: false,
      req: visitor,
      select: videoSelect(o, true) as never,
      populate: { [o.collections.creators]: CREATOR_IN_VIDEO, ...mediaPopulate(o), ...(o.topics ? { [o.topics.relationTo]: {} } : {}) } as never,
    }))
    const v = docs[0] as unknown as Doc | undefined
    if (!v) throw new PageError('notFound')
    const topics = o.topics && Array.isArray(v[topicNames(o).field]) ? (v[topicNames(o).field] as unknown[]).map((x) => idOf(x)).filter((x): x is string => x !== null) : []
    return { video: { ...videoCard(o, v, await siteDisplayOf(o, visitor)), description: String(v.description ?? ''), topics } }
  })
}
