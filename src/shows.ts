import type { PayloadRequest, Where } from 'payload'

import { showCover } from './ids.js'
import { hostReq } from './mark.js'
import { playlistIdOf } from './rules.js'
import type { ResolvedOptions } from './types.js'

/**
 * Podcasts and shows inside a creator's channels. The sync finds the playlists YouTube marks as podcasts, and a person
 * can add any playlist as a podcast or a show. Each one is displayed in one of three ways:
 *
 * - `keep`: its episodes stay under the creator, like any other video.
 * - `own`: it gets an entry of its own in the list, with its own logo and its creator's name, and the creator's page
 *   leaves its episodes out.
 * - `hide`: its episodes aren't public.
 *
 * The most specific setting wins: a video's own choice (Always show or Always hide), then the show's setting, then its
 * creator's setting, then the site's (`shows.siteDisplay`), then `own`. Videos outside every show aren't affected.
 */
export type ShowsDisplay = 'keep' | 'own' | 'hide'
export const SHOWS_DISPLAYS: readonly ShowsDisplay[] = ['keep', 'own', 'hide']
export const DEFAULT_SHOWS_DISPLAY: ShowsDisplay = 'own'

type Upload = { url?: unknown; mimeType?: unknown } | string | number | null
export type ShowRow = {
  allowLive?: boolean | null
  id?: string
  playlist?: string | null
  name?: string | null
  kind?: string | null
  display?: string | null
  logo?: string | null
  detected?: boolean | null
  /** A person's own logo. Read with depth, it's the media record; otherwise its ID. */
  logoUpload?: Upload
  /** The cover the sync stored, read the same way. */
  coverUpload?: Upload
  feed?: string | null
  coverFrom?: string | null
  comingSoon?: boolean | null
}
/** The creator fields this reads. */
export type CreatorShows = {
  id?: string | number
  shows?: ShowRow[] | null
  showsDisplay?: string | null
  /** A playlist rule with an "own filter" name, from before podcasts and shows had their own list. */
  channels?: { playlists?: { playlist?: string | null; showName?: string | null }[] | null }[] | null
}
/** `logo` is the picture to draw: a person's own logo, else the cover the sync stored, else YouTube's cover link. */
export type Show = { slug: string; name: string; playlist: string; kind: 'podcast' | 'show'; display: ShowsDisplay; logo: string | null; comingSoon: boolean }

export const isShowsDisplay = (v: unknown): v is ShowsDisplay => typeof v === 'string' && (SHOWS_DISPLAYS as readonly string[]).includes(v)

/**
 * A stored image's address, from the media record a read with depth gives: a path on this site or an https link, and
 * only when the record says it's an image. Anything else is null.
 */
export function uploadImage(v: unknown): string | null {
  if (!v || typeof v !== 'object') return null
  const { url, mimeType } = v as { url?: unknown; mimeType?: unknown }
  if (typeof url !== 'string' || typeof mimeType !== 'string' || !mimeType.startsWith('image/')) return null
  if (/^\/(?![/\\])[^\s]*$/.test(url)) return url
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : null
  } catch {
    return null
  }
}

const showSlug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80)

/** How one podcast or show is displayed: its own setting, else its creator's, else the site's, else `own`. */
export function displayOf(show: Pick<ShowRow, 'display'>, creator: Pick<CreatorShows, 'showsDisplay'>, site?: ShowsDisplay | null): ShowsDisplay {
  if (isShowsDisplay(show.display)) return show.display
  if (isShowsDisplay(creator.showsDisplay)) return creator.showsDisplay
  return isShowsDisplay(site) ? site : DEFAULT_SHOWS_DISPLAY
}

/** A creator's podcasts and shows, with how each is displayed. A playlist listed twice counts once, the first time. */
export function showsOf(creator: CreatorShows | null | undefined, site?: ShowsDisplay | null): Show[] {
  const out: Show[] = []
  if (!creator) return out
  const add = (entry: ShowRow, fallback?: ShowsDisplay) => {
    const playlist = typeof entry.playlist === 'string' ? playlistIdOf(entry.playlist) : ''
    if (!playlist || out.some((s) => s.playlist === playlist)) return
    const name = (typeof entry.name === 'string' && entry.name.trim()) || playlist
    const display = fallback && !isShowsDisplay(entry.display) && !isShowsDisplay(creator.showsDisplay) ? fallback : displayOf(entry, creator, site)
    // Two shows with the same name get their own slugs: the later one in the list gets -2, -3 and so on.
    const base = showSlug(name) || playlist.toLowerCase()
    let slug = base
    for (let n = 2; out.some((s) => s.slug === slug); n++) slug = `${base}-${n}`
    out.push({
      slug,
      name,
      playlist,
      kind: entry.kind === 'show' ? 'show' : 'podcast',
      display,
      logo: uploadImage(entry.logoUpload) ?? uploadImage(entry.coverUpload) ?? showCover(entry.logo),
      comingSoon: entry.comingSoon === true,
    })
  }
  for (const s of Array.isArray(creator.shows) ? creator.shows : []) if (s && typeof s === 'object') add(s)
  // The old "own filter" on a playlist rule keeps its own entry, as it had before.
  for (const ch of Array.isArray(creator.channels) ? creator.channels : [])
    for (const p of Array.isArray(ch?.playlists) ? ch.playlists : []) if (typeof p?.showName === 'string' && p.showName.trim() && p.playlist) add({ playlist: p.playlist, name: p.showName, kind: 'show' }, 'own')
  return out
}

/** The podcast or show a video is an episode of, for its badge. A hidden one gives none. */
export function showOfVideo(playlists: readonly unknown[] | null | undefined, creator: CreatorShows | null | undefined, site?: ShowsDisplay | null): Show | null {
  if (!creator || !Array.isArray(playlists) || !playlists.length) return null
  const ids = new Set(playlists.filter((p): p is string => typeof p === 'string').map((p) => playlistIdOf(p)))
  return showsOf(creator, site).find((s) => s.display !== 'hide' && ids.has(s.playlist)) ?? null
}

/** A video a curator chose to show: it's public even when its podcast or show is hidden. */
const CHOSEN: Where = { choice: { equals: 'show' } }

/** Why a new video waits: a hidden podcast's or show's list wasn't read in full, so it might be one of its episodes. */
export const HELD_FOR_SHOWS = 'Waiting for a full read of a hidden podcast’s or show’s playlist'

/** Leaves out the episodes of hidden podcasts and shows, except a video a curator set to Always show. */
export const hiddenShowsWhere = (hidden: string[]): Where[] => (hidden.length ? [{ or: [{ playlists: { not_in: hidden } }, CHOSEN] }] : [])

/**
 * What one list asks of the videos, on top of what's public:
 * - an entry of its own: only that playlist's episodes;
 * - a creator's page: its videos without the episodes that have an entry of their own.
 */
export function showWhere(shows: Show[], show: Show | null): Where[] {
  if (show) return [{ playlists: { in: [show.playlist] } }]
  const own = shows.filter((s) => s.display === 'own').map((s) => s.playlist)
  return own.length ? [{ playlists: { not_in: own } }] : []
}

/**
 * The site's own setting for podcasts and shows, from `shows.siteDisplay`. Nothing, or anything but one of the three
 * values, means the plugin's default. A check that throws hides them, so a broken setting can't publish a show.
 */
export async function siteDisplayOf(o: ResolvedOptions, req: PayloadRequest): Promise<ShowsDisplay> {
  const fn = o.shows?.siteDisplay
  if (typeof fn !== 'function') return DEFAULT_SHOWS_DISPLAY
  try {
    const v = await fn(hostReq(req))
    return isShowsDisplay(v) ? v : DEFAULT_SHOWS_DISPLAY
  } catch {
    return 'hide'
  }
}

/**
 * The playlists of one site's hidden podcasts and shows. The read rule for videos leaves their episodes out. The site's
 * own setting comes from the request (`shows.siteDisplay`), unless `display` is given: the review screen passes `hide`
 * for a site other than the request's, whose setting it can't ask for, so it leaves out every episode that might be
 * hidden.
 */
export async function hiddenPlaylists(o: ResolvedOptions, req: PayloadRequest, site: string | number | null, display?: ShowsDisplay): Promise<string[]> {
  display ??= await siteDisplayOf(o, req)
  const field = o.scope.field
  // With the site hiding by default every creator with a show matters; otherwise only those with a "hide" somewhere.
  const which: Where = display === 'hide' ? { or: [{ 'shows.playlist': { exists: true } }, { 'channels.playlists.showName': { exists: true } }] } : { or: [{ showsDisplay: { equals: 'hide' } }, { 'shows.display': { equals: 'hide' } }] }
  const { docs } = await req.payload.find({
    collection: o.collections.creators,
    where: field ? { and: [{ [field]: { equals: site } }, which] } : which,
    depth: 0,
    pagination: false,
    overrideAccess: true,
    select: { shows: true, showsDisplay: true, channels: true } as never,
    req,
  })
  return [...new Set((docs as unknown as CreatorShows[]).flatMap((c) => showsOf(c, display).filter((s) => s.display === 'hide').map((s) => s.playlist)))]
}

// ---------------------------------------------------------------- a show's feed

/** A show's page in Apple's podcast directory, such as https://podcasts.apple.com/us/podcast/some-show/id1234567890. */
const DIRECTORY = /^https:\/\/(?:podcasts|itunes)\.apple\.com\/(?:[a-z]{2}\/)?podcast\/(?:[^/?#]+\/)?id(\d{5,15})(?:[/?#]|$)/i

/** The directory's show ID in a link, else null. */
export const directoryId = (link: unknown): string | null => (typeof link === 'string' ? (DIRECTORY.exec(link.trim())?.[1] ?? null) : null)

/** True for a feed link the sync can read: an https address with no user name or password. */
export function isFeedLink(link: unknown): boolean {
  if (typeof link !== 'string') return false
  try {
    const url = new URL(link.trim())
    return url.protocol === 'https:' && !url.username && !url.password && Boolean(url.hostname)
  } catch {
    return false
  }
}

export const validateFeed = (value: unknown): true | string => (value === null || value === undefined || value === '' || isFeedLink(value) ? true : 'Paste the show’s RSS feed (https) or its Apple Podcasts page.')
