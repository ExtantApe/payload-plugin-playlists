/**
 * A small YouTube Data API v3 client: read-only, an API key passed in by the site. List calls cost 1 unit per page
 * of 50 (from the site's notes; not checked against Google's current quota table). `search.list` (100 units) is never
 * used.
 *
 * The key goes in the query string, as the API requires, so this client never logs or returns a request URL. Its
 * errors carry YouTube's message with the key cut out, never the URL.
 */

import { showCover } from './ids.js'
import type { LiveState } from './rules.js'

export type YtChannel = { id: string; title: string; description: string; avatar: string | null; uploads: string }
export type YtVideo = {
  id: string
  title: string
  description: string
  publishedAt: string
  thumbnail: string | null
  /** Seconds. */
  duration: number
  /** Live, upcoming, or a past live stream. */
  live: boolean
  /** `finished` only for a recording that ended before the sync's `now` and has a duration; see `liveStateOf`. */
  liveState: LiveState
  /** `snippet.channelId`, or null when YouTube left it out. */
  channelId: string | null
  /** Taller than wide, from the embed player's shape. */
  vertical: boolean
  /** `status.embeddable`; false means link out. */
  embeddable: boolean
  /** `status.madeForKids`, stored for the site to decide on. */
  madeForKids: boolean | null
}

/** Why a call failed: the quota is used up, a rate limit or YouTube's own error (worth a retry), no answer in time, or anything else. */
export type YtFailure = 'quota' | 'retry' | 'timeout' | 'other'

export class YouTubeError extends Error {
  constructor(
    message: string,
    readonly failure: YtFailure,
  ) {
    super(message)
    this.name = 'YouTubeError'
  }
}

const BASE = 'https://www.googleapis.com/youtube/v3'

/** ISO 8601 duration (PT1H2M3S) to seconds. */
export const seconds = (iso: string | undefined) => {
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(iso ?? '')
  return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0) : 0
}

/** Cut the key, and anything URL-shaped, out of a message. */
export function scrub(message: string, key: string): string {
  let out = String(message)
  if (key) out = out.split(key).join('[key]')
  return out.replace(/https?:\/\/\S+/g, '[url]').slice(0, 300)
}

type Thumbs = Record<string, { url: string; width?: number; height?: number } | undefined>
const thumb = (t?: Thumbs) => t?.maxres?.url ?? t?.high?.url ?? t?.medium?.url ?? t?.default?.url ?? null

/**
 * A playlist's own cover among its thumbnails. YouTube may fill some sizes with an episode's video thumbnail; those are
 * never used. Of the rest, square ones first, then the largest.
 */
export function playlistCover(thumbnails?: Thumbs): string | null {
  const own = Object.values(thumbnails ?? {}).filter((t): t is NonNullable<Thumbs[string]> => Boolean(t && showCover(t.url)))
  const square = (t: { width?: number; height?: number }) => (t.width && t.height && t.width === t.height ? 1 : 0)
  own.sort((a, b) => square(b) - square(a) || (b.width ?? 0) - (a.width ?? 0))
  return own[0]?.url ?? null
}

/**
 * A video's live state. `finished` needs `liveBroadcastContent` exactly `none`, a start and an end that both parse with
 * the end after the start and before `now`, and a duration above 0. No live details and `none` is an ordinary upload.
 * Anything else that isn't clearly upcoming or live is `unknown`.
 */
export function liveStateOf(content: string | undefined, details: unknown, duration: number, now: number): LiveState {
  const c = content
  if (c === 'upcoming' || c === 'live') return c
  if (c !== 'none') return 'unknown'
  if (details === undefined || details === null) return 'none'
  if (typeof details !== 'object') return 'unknown'
  const d = details as { actualStartTime?: unknown; actualEndTime?: unknown }
  const at = (x: unknown) => (typeof x === 'string' ? Date.parse(x) : Number.NaN)
  const start = at(d.actualStartTime)
  const end = at(d.actualEndTime)
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start) || !(end < now) || !(duration > 0)) return 'unknown'
  return 'finished'
}

export type DataApi = ReturnType<typeof dataApi>

/** Each method's cost in units, before it's called, so the ledger can refuse first. */
export const COST = { channel: 1, playlistPage: 1, videos: 1, playlistTitle: 1, channelPlaylists: 1 } as const

/** A time limit in words: milliseconds under 1000, else whole seconds ("1 second", "2 seconds"). */
export function timeLimitText(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  const s = Math.round(ms / 1000)
  return `${s} ${s === 1 ? 'second' : 'seconds'}`
}

/** How long one Data API call may take before the sync gives up on it. */
export const DEFAULT_TIMEOUT_MS = 15_000

export function dataApi(key: string, fetcher: typeof fetch, timeoutMs: number = DEFAULT_TIMEOUT_MS) {
  if (typeof key !== 'string' || !key) throw new Error('Playlists: the Data API needs a key.')
  async function get<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    const q = new URLSearchParams(Object.entries({ ...params, key }).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)] as [string, string]])))
    const ctl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        ctl.abort()
        reject(new YouTubeError(`YouTube ${path}: no answer in ${timeLimitText(timeoutMs)}`, 'timeout'))
      }, timeoutMs)
    })
    late.catch(() => undefined)
    // The call and the reading of its answer, both inside the time limit.
    const work = async (): Promise<T> => {
      let res: Response
      try {
        res = await fetcher(`${BASE}/${path}?${q}`, { headers: { Accept: 'application/json' }, signal: ctl.signal })
      } catch (error) {
        throw new YouTubeError(`YouTube ${path}: ${scrub((error as Error | null)?.message ?? 'no answer', key)}`, 'retry')
      }
      const body = (await res.json().catch(() => null)) as (T & { error?: { message?: string; errors?: { reason?: string }[] } }) | null
      if (!res.ok || !body) {
        const reason = body?.error?.errors?.[0]?.reason ?? ''
        const failure: YtFailure = /quotaExceeded|dailyLimitExceeded/i.test(reason)
          ? 'quota'
          : res.status === 429 || res.status >= 500 || /rateLimit/i.test(reason)
            ? 'retry'
            : 'other'
        throw new YouTubeError(`YouTube ${path}: ${scrub(body?.error?.message ?? String(res.status), key)}`, failure)
      }
      return body
    }
    try {
      return await Promise.race([work(), late])
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    /** A channel by handle (`@name`) or by channel ID (from a pasted link). */
    async channel(handleOrId: string): Promise<YtChannel | null> {
      const v = handleOrId.trim()
      const by = /^UC[\w-]{22}$/.test(v) ? { id: v } : { forHandle: v.startsWith('@') ? v : `@${v}` }
      const body = await get<{ items?: { id: string; snippet: { title: string; description: string; thumbnails?: Thumbs }; contentDetails: { relatedPlaylists: { uploads: string } } }[] }>('channels', {
        part: 'snippet,contentDetails',
        ...by,
      })
      const c = body.items?.[0]
      return c ? { id: c.id, title: c.snippet.title, description: c.snippet.description ?? '', avatar: thumb(c.snippet.thumbnails), uploads: c.contentDetails.relatedPlaylists.uploads } : null
    },
    /** One page of a playlist's video IDs (newest first for uploads). */
    async playlistPage(playlistId: string, pageToken?: string) {
      const body = await get<{ items?: { contentDetails: { videoId: string } }[]; nextPageToken?: string }>('playlistItems', { part: 'contentDetails', playlistId, maxResults: 50, pageToken })
      return { ids: (body.items ?? []).map((i) => i.contentDetails.videoId), next: body.nextPageToken ?? null }
    },
    /**
     * One page of a channel's public playlists, with whether YouTube marks each as a podcast and its own cover. When
     * YouTube leaves the status out, nothing is marked, and people add podcasts and shows by hand.
     */
    async channelPlaylists(channelId: string, pageToken?: string) {
      const body = await get<{ items?: { id: string; snippet?: { title?: string; thumbnails?: Thumbs }; status?: { podcastStatus?: string } }[]; nextPageToken?: string }>('playlists', { part: 'snippet,status', channelId, maxResults: 50, pageToken })
      return {
        playlists: (body.items ?? []).map((p) => ({ id: p.id, title: p.snippet?.title ?? '', podcast: p.status?.podcastStatus === 'enabled', cover: playlistCover(p.snippet?.thumbnails) })),
        next: body.nextPageToken ?? null,
      }
    },
    async playlistTitle(playlistId: string) {
      const body = await get<{ items?: { snippet: { title: string } }[] }>('playlists', { part: 'snippet', id: playlistId })
      return body.items?.[0]?.snippet.title ?? null
    },
    /** Details for up to 50 videos. Missing ones are gone (deleted or private). */
    async videos(ids: string[], now: number = Date.now()): Promise<YtVideo[]> {
      if (!ids.length) return []
      if (ids.length > 50) throw new Error('Playlists: at most 50 videos a call.')
      const body = await get<{
        items?: {
          id: string
          snippet: { title: string; description?: string; publishedAt: string; channelId?: string; thumbnails?: Thumbs; liveBroadcastContent?: string }
          contentDetails?: { duration?: string }
          liveStreamingDetails?: unknown
          player?: { embedWidth?: string | number; embedHeight?: string | number }
          status?: { embeddable?: boolean; madeForKids?: boolean }
        }[]
      }>('videos', { part: 'snippet,contentDetails,liveStreamingDetails,player,status', id: ids.join(','), maxResults: 50, maxWidth: 400 })
      return (body.items ?? []).map((v) => ({
        id: v.id,
        liveState: liveStateOf(v.snippet.liveBroadcastContent, v.liveStreamingDetails, seconds(v.contentDetails?.duration), now),
        channelId: typeof v.snippet.channelId === 'string' && v.snippet.channelId ? v.snippet.channelId : null,
        title: v.snippet.title,
        description: v.snippet.description ?? '',
        publishedAt: v.snippet.publishedAt,
        thumbnail: thumb(v.snippet.thumbnails),
        duration: seconds(v.contentDetails?.duration),
        live: Boolean(v.liveStreamingDetails) || (v.snippet.liveBroadcastContent ?? 'none') !== 'none',
        vertical: Number(v.player?.embedHeight) > Number(v.player?.embedWidth),
        // Only an explicit true embeds; anything else links out.
        embeddable: v.status?.embeddable === true,
        madeForKids: typeof v.status?.madeForKids === 'boolean' ? v.status.madeForKids : null,
      }))
    },
  }
}
