import type { Payload, PayloadRequest, Where } from 'payload'

import { idOf } from './access.js'
import { isDatabaseWriteConflict } from './collections.js'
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

/** ASCII letters lowered, one character for one, so positions match the original text. */
const lowerAscii = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())
const isWord = (c: string | undefined) => c !== undefined && /\w/.test(c)

/** The first `<name` at or after `from` that isn't the start of a longer name, or -1. */
function tagAt(lower: string, name: string, from: number): number {
  for (let at = lower.indexOf(name, from); at !== -1; at = lower.indexOf(name, at + 1)) if (!isWord(lower[at + name.length])) return at
  return -1
}

/** Where a tag that starts at `from` ends: its `>` outside quotes, or -1. */
function tagEnd(text: string, from: number): number {
  let quote: string | null = null
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === '"' || c === "'") quote = c
    else if (c === '>') return i
  }
  return -1
}

/** An attribute's quoted value inside one tag's text, or null. */
function attribute(tag: string, name: string): string | null {
  const lower = lowerAscii(tag)
  for (let at = lower.indexOf(name); at !== -1; at = lower.indexOf(name, at + 1)) {
    if (isWord(lower[at - 1]) || isWord(lower[at + name.length])) continue
    let i = at + name.length
    while (/\s/.test(tag[i] ?? '')) i++
    if (tag[i] !== '=') continue
    i++
    while (/\s/.test(tag[i] ?? '')) i++
    const quote = tag[i]
    if (quote !== '"' && quote !== "'") continue
    const close = tag.indexOf(quote, i + 1)
    if (close !== -1) return tag.slice(i + 1, close)
  }
  return null
}

/**
 * The show's artwork link in an RSS feed: `<itunes:image href>` on the channel first, then the channel's
 * `<image><url>`. Only the channel's own part is read (before the first `<item>`), so an episode's image is never taken.
 * Read by plain scanning, so the time it takes grows in step with the feed's size.
 */
export function artworkFromRss(xml: string): string | null {
  const text = String(xml)
  const lower = lowerAscii(text)
  let item = -1
  for (let at = lower.indexOf('<item'); at !== -1; at = lower.indexOf('<item', at + 1)) {
    const next = lower[at + 5]
    if (next === '>' || (next !== undefined && /\s/.test(next))) {
      item = at
      break
    }
  }
  const channelEnd = item === -1 ? text.length : item
  const channel = text.slice(0, channelEnd)
  const low = lower.slice(0, channelEnd)
  for (let at = tagAt(low, '<itunes:image', 0); at !== -1; ) {
    const end = tagEnd(channel, at)
    if (end === -1) break
    const href = attribute(channel.slice(at + 13, end), 'href')
    if (href) return decode(href)
    at = tagAt(low, '<itunes:image', end + 1)
  }
  const image = tagAt(low, '<image', 0)
  if (image === -1) return null
  const open = low.indexOf('>', image)
  const close = open === -1 ? -1 : low.indexOf('</image>', open + 1)
  if (close === -1) return null
  const inside = low.slice(open + 1, close)
  const from = inside.indexOf('<url>')
  const to = from === -1 ? -1 : inside.indexOf('</url>', from + 5)
  return to === -1 ? null : decode(channel.slice(open + 1 + from + 5, open + 1 + to))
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

/** `owned`: the media IDs the sync stored as covers for this creator; a cover stored now is added. */
export type CoverContext = { payload: Payload; o: ResolvedOptions; req: PayloadRequest; site: SiteId | null; creator: { id: string; name: string }; get: SafeGet; owned: Set<string> }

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
    ctx.owned.add(row.coverUpload)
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

/** The media IDs the sync stored as covers for one creator, from its `syncState.coverMedia`. Only these are ever deleted. */
export function ownedCovers(state: unknown): Set<string> {
  const list = state && typeof state === 'object' ? (state as { coverMedia?: unknown }).coverMedia : null
  return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && x !== '') : [])
}

/**
 * Takes the stored cover off each row that `hidden` picks, when the sync stored it. A logo a person uploaded stays.
 * Returns true when a row changed.
 */
export function dropCovers(rows: ShowRow[], owned: Set<string>, hidden: (row: ShowRow) => boolean): boolean {
  let changed = false
  for (const row of rows) {
    const id = idOf(row.coverUpload)
    if (id === null || !owned.has(String(id)) || !hidden(row)) continue
    row.coverUpload = null
    row.coverFrom = null
    changed = true
  }
  return changed
}

/**
 * Deletes the covers the sync stored that no row of this creator uses any more: replaced, taken off, or on a row
 * that was removed. One that another creator's show points at is kept and only forgotten. `owned` is updated in place.
 */
export async function deleteUnusedCovers(ctx: { payload: Payload; o: ResolvedOptions; req: PayloadRequest; creatorId: string | number | null }, rows: ShowRow[], owned: Set<string>): Promise<void> {
  const media = ctx.o.showsMedia
  if (!media) return
  const used = new Set(rows.flatMap((r) => [idOf(r.coverUpload), idOf(r.logoUpload)]).filter((x) => x !== null).map(String))
  for (const id of [...owned]) {
    if (used.has(id)) continue
    const elsewhere: Where = { or: [{ 'shows.coverUpload': { equals: id } }, { 'shows.logoUpload': { equals: id } }] }
    const { totalDocs } = await ctx.payload.count({ collection: ctx.o.collections.creators, where: ctx.creatorId === null ? elsewhere : { and: [elsewhere, { id: { not_equals: ctx.creatorId } }] }, overrideAccess: true, req: ctx.req })
    if (totalDocs > 0) {
      owned.delete(id)
      continue
    }
    try {
      await ctx.payload.delete({ collection: media.collection as never, id, overrideAccess: true, depth: 0, req: ctx.req })
    } catch (error) {
      // A write conflict ends the caller's transaction, so the loop stops there and the cover stays on the list.
      if (isDatabaseWriteConflict(error)) throw error
      // Already gone, or the host's own rules refused: nothing points at it from here any more.
    }
    owned.delete(id)
  }
}
