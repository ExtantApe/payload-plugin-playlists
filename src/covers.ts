import type { Payload, PayloadRequest } from 'payload'

import { idOf } from './access.js'
import { showCover } from './ids.js'
import { playlistIdOf } from './rules.js'
import type { SafeGet } from './safeFetch.js'
import { directoryId, isFeedLink, type ShowRow } from './shows.js'
import type { ResolvedOptions, SiteId } from './types.js'

/**
 * A show's cover, kept in the site's own media collection. YouTube's podcast covers are links that can stop working,
 * so the sync downloads the cover once and points the show's `coverUpload` at the stored copy. A person's own logo
 * (`logoUpload`) always wins and is never touched here.
 *
 * A show may also have its own feed (an RSS feed, or its page in Apple's podcast directory). Then the feed's artwork is
 * stored in place of YouTube's cover, and `coverFrom` records which feed it came from, so a changed feed is read again
 * and a removed one goes back to YouTube's cover. When the feed's artwork can't be read, a cover already stored stays.
 */

export const FEED_BYTES = 512 * 1024
export const IMAGE_BYTES = 2 * 1024 * 1024
const LOOKUP_BYTES = 256 * 1024

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

/** The image type, read from the file's first bytes: JPEG, PNG or WebP. Anything else is null, whatever the server called it. */
export function imageType(data: Uint8Array): string | null {
  const b = Buffer.from(data.buffer, data.byteOffset, Math.min(data.byteLength, 12))
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp'
  return null
}

const decode = (s: string) =>
  s
    .replace(/^<!\[CDATA\[|\]\]>$/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim()

/**
 * The show's artwork link in an RSS feed: `<itunes:image href>` on the channel first, then the channel's
 * `<image><url>`. Only the channel's own part is read (before the first `<item>`), so an episode's image is never taken.
 */
export function artworkFromRss(xml: string): string | null {
  const channel = String(xml).split(/<item[\s>]/i)[0] ?? ''
  const itunes = /<itunes:image\b[^>]*\bhref\s*=\s*(["'])(.*?)\1/i.exec(channel)?.[2]
  if (itunes) return decode(itunes)
  const image = /<image\b[^>]*>([\s\S]*?)<\/image>/i.exec(channel)?.[1]
  const url = image && /<url>([\s\S]*?)<\/url>/i.exec(image)?.[1]
  return url ? decode(url) : null
}

const JSON_TYPES = new Set(['application/json', 'text/javascript', 'application/javascript'])

/** Where a podcast directory page's artwork is looked up. Its host must be in `shows.coverHosts`. */
export const directoryLookup = (id: string) => `https://itunes.apple.com/lookup?id=${id}&entity=podcast`

/**
 * The artwork link for a show's feed, or null when it can't be found. The feed's host, or the directory's lookup host,
 * must be in `hosts` (`shows.coverHosts`), so a typed address can only reach hosts the site listed. Never throws.
 */
export async function feedArtwork(feed: string, get: SafeGet, hosts: string[]): Promise<string | null> {
  try {
    const id = directoryId(feed)
    if (id) {
      if (!coverHostAllowed(directoryLookup(id), hosts)) return null
      const res = await get(directoryLookup(id), { accept: (t) => JSON_TYPES.has(t), maxBytes: LOOKUP_BYTES })
      if (!res) return null
      const found = (JSON.parse(res.data.toString('utf8')) as { results?: { artworkUrl600?: unknown; artworkUrl100?: unknown }[] }).results?.[0]
      const art = found?.artworkUrl600 || found?.artworkUrl100
      return typeof art === 'string' ? art : null
    }
    if (!isFeedLink(feed) || !coverHostAllowed(feed.trim(), hosts)) return null
    const res = await get(feed.trim(), { maxBytes: FEED_BYTES })
    return res ? artworkFromRss(res.data.toString('utf8')) : null
  } catch {
    return null
  }
}

/** Whether a cover may be downloaded from this link: https, and a host in `shows.coverHosts` (`*` allows any public host). */
export function coverHostAllowed(url: string, hosts: string[]): boolean {
  try {
    const u = new URL(url)
    return u.protocol === 'https:' && (hosts.includes('*') || hosts.includes(u.hostname.toLowerCase()))
  } catch {
    return false
  }
}

/**
 * `person`: a person's own logo wins. `kept`: already stored. `stored`: saved now. `no-cover`: YouTube gave none.
 * `failed`: the link couldn't be read. `feed-failed`: the show's feed gave no artwork, so the stored or YouTube cover
 * is used.
 */
export type CoverResult = 'person' | 'kept' | 'stored' | 'no-cover' | 'failed' | 'feed-failed'

export type CoverContext = { payload: Payload; o: ResolvedOptions; req: PayloadRequest; site: SiteId | null; creator: { id: string; name: string }; get: SafeGet }

/**
 * Makes sure one show's cover is stored. It changes `row.coverUpload` and `row.coverFrom` in place when it stores a
 * cover, so the caller saves the row with the rest of the creator. A refused or failed read leaves a stored cover alone.
 */
export async function storeShowCover(ctx: CoverContext, row: ShowRow): Promise<CoverResult> {
  const { payload, o, req, get } = ctx
  const media = o.showsMedia
  if (!media) return 'no-cover'
  if (idOf(row.logoUpload)) return 'person'
  const feed = (typeof row.feed === 'string' && row.feed.trim()) || null
  const from = (typeof row.coverFrom === 'string' && row.coverFrom.trim()) || null
  const stored = idOf(row.coverUpload)
  const exists = stored ? Boolean(await payload.findByID({ collection: media.collection as never, id: stored, depth: 0, overrideAccess: true, disableErrors: true, req })) : false

  const read = async (url: string) => {
    if (!coverHostAllowed(url, o.coverHosts)) return null
    const res = await get(url, { maxBytes: IMAGE_BYTES })
    const mimetype = res ? imageType(res.data) : null
    return res && mimetype ? { data: res.data, mimetype } : null
  }
  const save = async (image: { data: Buffer; mimetype: string }, source: string | null) => {
    const playlist = playlistIdOf(String(row.playlist ?? '')).replace(/[^\w-]/g, '')
    const show = { playlist, name: (typeof row.name === 'string' && row.name.trim()) || playlist }
    const given = media.data ? await media.data({ site: ctx.site, creator: ctx.creator, show, req }) : { alt: `${show.name} cover` }
    const data = { ...(given && typeof given === 'object' ? given : {}), ...(media.siteField ? { [media.siteField]: ctx.site } : {}) }
    const doc = await payload.create({
      collection: media.collection as never,
      data: data as never,
      file: { data: image.data, mimetype: image.mimetype, name: `show-${playlist}.${EXT[image.mimetype]}`, size: image.data.length },
      overrideAccess: true,
      depth: 0,
      req,
    })
    row.coverUpload = String((doc as { id: unknown }).id)
    row.coverFrom = source
  }
  const fromYouTube = async (): Promise<CoverResult> => {
    const clear = () => {
      row.coverUpload = null
      row.coverFrom = null
    }
    const url = showCover(row.logo)
    if (!url) {
      if (stored && (!exists || from)) clear()
      return 'no-cover'
    }
    const image = await read(url)
    if (!image) {
      // A read that fails keeps a cover that's still there; the next daily look tries again.
      if (stored && !exists) clear()
      return 'failed'
    }
    await save(image, null)
    return 'stored'
  }

  if (feed) {
    if (exists && from === feed) return 'kept'
    const art = await feedArtwork(feed, get, o.coverHosts)
    const image = art ? await read(art) : null
    if (image) {
      await save(image, feed)
      return 'stored'
    }
    if (exists) return 'feed-failed'
    const fallback = await fromYouTube()
    return fallback === 'stored' ? 'feed-failed' : fallback
  }
  if (exists && !from) return 'kept'
  return fromYouTube()
}
