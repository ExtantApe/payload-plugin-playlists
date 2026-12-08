import { commitTransaction, createLocalReq, initTransaction, isolateObjectProperty, killTransaction, type Payload, type PayloadRequest } from 'payload'

import { exactlyTrue, idOf } from './access.js'
import { curationFor, ownContext, syncContext, topicNames } from './collections.js'
import { deleteUnusedCovers, dropCovers, ownedCovers, storeShowCover } from './covers.js'
import { ledger as makeLedger, type Ledger } from './ledger.js'
import { FeedError, readFeed, type FeedEntry } from './rss.js'
import { suggestedReason } from './tabs.js'
import { channelIdOf, lines, NOT_FINISHED, playlistIdOf, ruleHide, ruleKeyOf, showCover, youtubeImage, type ChannelRules } from './rules.js'
import { robotsGate } from './robots.js'
import { safeGet } from './safeFetch.js'
import { fullDue, isDue, recheckDue, SYNC_LOCK_MS } from './schedule.js'
import { displayOf, HELD_FOR_SHOWS, showsOf, siteDisplayOf, type ShowRow } from './shows.js'
import { patternProblem, ruleForTitle, type TitleRule } from './titlePattern.js'
import { logRuleUse } from './ruleLog.js'
import type { Classified, ResolvedOptions, SiteId, PlaylistsNotice } from './types.js'
import { COST, dataApi, scrub, YouTubeError, type DataApi, type YtVideo } from './youtube.js'

/**
 * The sync: per creator, per channel. The channel's feed first; the Data API only when the feed shows something new,
 * the rules changed, or a re-check, full read or back-catalog read is due. Every API call reserves its units in the
 * ledger first. Without a key, new feed videos are cataloged for review and never shown by the rules.
 */

export type SyncReport = {
  creator: string
  /** The creator's site, or null without scope. */
  site: SiteId | null
  /** Why nothing ran: outside calls off, the creator asked not to be featured, another run holds the lock. */
  skipped?: 'disabled' | 'do-not-feature' | 'busy' | 'not-found'
  added: number
  /** New videos a title rule showed this run. */
  ruleShown?: number
  updated: number
  passed: number
  review: number
  unavailable: number
  returned: number
  cleared: number
  units: number
  /** A stop for the day: the cap, this site's share of it, or YouTube's quota. */
  stopped?: 'cap' | 'site-cap' | 'quota'
  note: string
}

export type SyncOptions = { now?: Date; full?: boolean; recheck?: boolean; budget?: number; req?: PayloadRequest }

/** A Data API call that got no answer in time. The run ends and keeps nothing of itself on the creator but the attempt. */
class TimedOut extends Error {}

/** The video store refused a second copy of a video: another creator on the site already holds it. */
export const SHARED_CHANNEL_NOTE = 'A video from this channel is already held by another creator on this site, so the sync stopped. A channel can belong to one creator at a time on a site. Remove the channel from one of them.'
/** A create the store refused, which another creator's copy of the same video explains. */
class SharedChannel extends Error {
  constructor() {
    super('another creator on this site holds a video from this channel')
  }
}

class Stop extends Error {
  constructor(readonly why: 'cap' | 'site-cap' | 'quota') {
    super(why)
  }
}

export function optionsOf(payload: Payload): ResolvedOptions {
  const o = (payload.config.custom as { playlists?: ResolvedOptions } | undefined)?.playlists
  if (!o) throw new Error('Playlists isn’t installed in this Payload config: add playlists() to its plugins.')
  return o
}

type Channel = {
  id?: string
  handle: string
  title?: string | null
  channelId?: string | null
  uploads?: string | null
  playlists?: { id?: string; playlist: string; rule: string; title?: string | null; showName?: string | null }[] | null
  excludeKeywords?: string | null
  minMinutes?: number | null
  backfillToken?: string | null
  backfillDone?: boolean | null
  rssSeen?: string | null
  [k: string]: unknown
}
/** The sync's notes between runs, stored on the creator as `syncState`. */
type SyncState = {
  /** When the channels' playlists were last read for podcasts. */
  showsAt?: string | null
  /** The show playlists whose videos were last matched against every stored video. */
  showsRead?: string | null
  /** When the shows' covers were last looked at. */
  coversAt?: string | null
  /** Playlists the sync found as podcasts and a person removed: never added again. */
  removedShows?: string[]
  /** The media IDs this creator's stored covers live in, stored by the sync. Only these are ever deleted. */
  coverMedia?: string[]
  /** What the last finished start pull judged by: the kinds a recording could wait under, the scope and the allowed shows. */
  live?: { kinds: string[]; scope: string; shows: string[] }
}
/** Podcasts are looked for, and covers looked at, once a day. */
export const SHOWS_EVERY_MS = 24 * 3_600_000
/** Pages of a channel's playlists one sync reads (1 unit each). */
const CHANNEL_PLAYLIST_PAGES = 10
/** Pages of one podcast's or show's playlist one sync reads (1 unit and 50 videos each). */
export const SHOW_PAGES = 20
export { HELD_FOR_SHOWS }
type Creator = { id: string; name: string; bio?: string | null; avatar?: string | null; channels?: Channel[] | null; shows?: ShowRow[] | null; syncState?: SyncState | null; doNotFeature?: boolean | null; syncingSince?: string | null; [k: string]: unknown }
type Stored = { id: string; youtubeId: string; locked?: boolean | null; choice?: string | null; kind?: string | null; hiddenReason?: string | null; playlists?: string[] | null; ruleKey?: string | null; source?: string | null; unavailable?: boolean | null; unavailableSince?: string | null; title?: string; description?: string | null; thumbnail?: string | null; embeddable?: boolean | null; madeForKids?: boolean | null; ruleShown?: boolean | null }

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export const RETRY_WAITS_MS = [2000, 8000]

/** The plugin's context for one run: the gates, the key, the ledger. */
export async function contextFor(payload: Payload, o: ResolvedOptions, req: PayloadRequest, now: () => Date) {
  const enabled = await exactlyTrue(() => o.enabled(req))
  let key: string | null = null
  if (enabled && typeof o.youtube?.apiKey === 'function') {
    try {
      const k = await o.youtube.apiKey(req)
      key = typeof k === 'string' && k.trim() ? k.trim() : null
    } catch {
      key = null
    }
  }
  const fetcher = o.youtube?.fetch ?? globalThis.fetch
  return { enabled, key, fetcher, ledger: makeLedger(payload, o, now), sleep: o.youtube?.sleep ?? sleepReal }
}

async function tell(o: ResolvedOptions, req: PayloadRequest, enabled: boolean, notice: PlaylistsNotice) {
  if (!enabled || !o.notify) return
  try {
    await o.notify(notice, { req })
  } catch {
    // A notice that can't be sent doesn't stop the sync.
  }
}

/** The run lock: one atomic update, so a second run of the same creator is refused while the first holds it. */
async function lock(payload: Payload, o: ResolvedOptions, id: string, now: Date): Promise<boolean> {
  const model = (payload.db as unknown as { collections: Record<string, { updateOne: (f: object, u: object) => Promise<{ modifiedCount: number }> }> }).collections[o.collections.creators]
  if (!model?.updateOne) throw new Error('Playlists: the run lock needs MongoDB.')
  const stale = new Date(now.getTime() - SYNC_LOCK_MS)
  const r = await model.updateOne({ _id: id, $or: [{ syncingSince: null }, { syncingSince: { $exists: false } }, { syncingSince: { $lt: stale } }] }, { $set: { syncingSince: now } })
  return r.modifiedCount === 1
}

/** Lets go of this run's lock, as the lock was taken: outside any transaction. */
async function unlock(payload: Payload, o: ResolvedOptions, id: string, now: Date): Promise<void> {
  const model = (payload.db as unknown as { collections: Record<string, { updateOne: (f: object, u: object) => Promise<unknown> }> }).collections[o.collections.creators]
  await model?.updateOne({ _id: id, syncingSince: now }, { $set: { syncingSince: null } }).catch(() => undefined)
}

/**
 * Thrown by `syncCreator` when it was handed a request with a transaction and that transaction is gone: rolled back by a
 * write that failed, or by the sync itself because a video a title rule showed couldn't be saved with its rule log line.
 * Nothing the run did in that transaction is kept, and the run writes nothing more.
 */
export class SyncTransactionLost extends Error {
  constructor(why: string) {
    super(`Playlists: the sync stopped, and its caller’s transaction was rolled back: ${why}`)
    this.name = 'SyncTransactionLost'
  }
}

const transactionOf = async (req: PayloadRequest): Promise<string | number | null> => {
  const id = (req as { transactionID?: unknown }).transactionID
  const v = id instanceof Promise ? await id.catch(() => null) : id
  return typeof v === 'string' || typeof v === 'number' ? v : null
}

/** Whether the transaction `id` is still the request's and still open in the database. */
async function stillOpen(payload: Payload, req: PayloadRequest, id: string | number): Promise<boolean> {
  if ((await transactionOf(req)) !== id) return false
  const sessions = (payload.db as { sessions?: Record<string, { inTransaction?: () => boolean } | undefined> }).sessions
  if (!sessions) return true
  const session = sessions[String(id)]
  return Boolean(session && (typeof session.inTransaction !== 'function' || session.inTransaction()))
}

/**
 * Sync one creator. `full` reads the whole uploads list (monthly); `recheck` re-reads every stored video (weekly), marking
 * gone ones and bringing YouTube's titles up to date. `budget` caps how many videos are examined this run.
 */
export async function syncCreator(payload: Payload, creatorId: string, opts: SyncOptions = {}): Promise<SyncReport> {
  const o = optionsOf(payload)
  const nowDate = opts.now ?? new Date()
  const now = () => nowDate
  const req = opts.req ?? (await createLocalReq({}, payload))
  // The caller's transaction, when it handed one: the run's writes join it, and the run never goes on without it.
  const callerTx = opts.req ? await transactionOf(opts.req) : null
  const env = await contextFor(payload, o, req, now)
  const report: SyncReport = { creator: creatorId, site: null, added: 0, updated: 0, passed: 0, review: 0, unavailable: 0, returned: 0, cleared: 0, units: 0, note: '' }
  const creator = (await payload.findByID({ collection: o.collections.creators, id: creatorId, depth: 0, overrideAccess: true, disableErrors: true })) as unknown as Creator | null
  if (!creator) return { ...report, skipped: 'not-found', note: 'No such creator.' }
  if (creator.doNotFeature === true) return { ...report, skipped: 'do-not-feature', note: 'Asked not to be featured: not synced.' }
  if (!env.enabled) return { ...report, skipped: 'disabled', note: 'Outside calls are off: not synced.' }
  if (!(await lock(payload, o, creatorId, nowDate))) return { ...report, skipped: 'busy', note: 'Another run of this creator is going.' }

  const site: SiteId | null = o.scope.field ? (idOf(creator[o.scope.field]) as SiteId | null) : null
  report.site = site
  const t = topicNames(o)
  const titleRules = o.titleRules.enabled ? ((creator.titleRules ?? []) as TitleRule[]).filter((r) => r && r.enabled !== false && typeof r.pattern === 'string' && !patternProblem(r.pattern)) : []
  const channels: Channel[] = structuredClone(creator.channels ?? [])
  const notes: string[] = []
  let budget = opts.budget ?? 150
  let avatar = creator.avatar ?? null
  let bio = creator.bio ?? null
  const shows: ShowRow[] = structuredClone(creator.shows ?? [])
  for (const s of shows) if (typeof s.playlist === 'string') s.playlist = playlistIdOf(s.playlist)
  const state: SyncState = creator.syncState && typeof creator.syncState === 'object' && !Array.isArray(creator.syncState) ? { ...creator.syncState } : {}
  const removedShows = new Set(Array.isArray(state.removedShows) ? state.removedShows : [])
  const live = o.liveOpt
  /** The playlists of this creator's shows with `allowLive` ticked: exactly `true` counts. */
  const allowShows = shows.filter((r) => r.allowLive === true && typeof r.playlist === 'string').map((r) => r.playlist as string)
  const liveNow = live ? { kinds: [...new Set([...live.kinds, ...o.shownKinds])].sort(), scope: live.scope, shows: [...new Set(allowShows)].sort() } : null
  const storedLive = state.live
  /** A marker is there when it isn't undefined or null. A there-but-misshapen one is never cleared unless a pull finishes. */
  const markerGiven = storedLive !== undefined && storedLive !== null
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((k) => typeof k === 'string')
  const markerOk = markerGiven && typeof storedLive === 'object' && !Array.isArray(storedLive) && strings(storedLive.kinds) && strings(storedLive.shows) && typeof storedLive.scope === 'string'
  const markerKinds: string[] = markerOk ? (storedLive!.kinds as string[]) : []
  const markerShows: string[] = markerOk ? (storedLive!.shows as string[]) : []
  /** True once the start pull has finished, or had nothing to do for a first marker. Only then does the run change the marker. */
  let livePulled = false
  const since = (at?: string | null) => (at ? nowDate.getTime() - new Date(at).getTime() : Infinity)
  const forced = Boolean(opts.full || opts.recheck)
  const showsDue = forced || !(since(state.showsAt) < SHOWS_EVERY_MS)
  const coversDue = forced || !(since(state.coversAt) < SHOWS_EVERY_MS)
  let detected = 0
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))
  /** Every podcast's and show's playlist, the old "own filter" rules included. */
  const showPlaylists = () => showsOf({ shows, channels }).map((s) => s.playlist)
  /**
   * Each show playlist's videos, once read this run. `complete` is false when the read failed or stopped at the page
   * limit: a video it didn't list may still be in it, so what's stored for that video stays.
   */
  const showLists = new Map<string, { ids: Set<string>; complete: boolean }>()
  /** The playlists of shows that are hidden, or hidden if the site's setting is: a new video's place in them is checked before it can show. */
  const mayHide = () => showsOf({ shows, channels, showsDisplay: creator.showsDisplay as string | null }, 'hide').filter((s) => s.display === 'hide').map((s) => s.playlist)
  /** True when the run stopped before it could finish: an error, a cap or the quota. Such a run records the attempt but isn't a sync. */
  let failed = false
  const usage = await env.ledger.usage()
  const api: DataApi | null = env.key && !usage.quotaStopped ? dataApi(env.key, env.fetcher, o.timeoutMs) : null
  if (env.key && usage.quotaStopped) {
    report.stopped = 'quota'
    failed = true
    notes.push('YouTube’s daily quota is used up; the API waits for tomorrow.')
  }
  if (!env.key) notes.push('No API key: new videos from the feed wait for review, unchecked by the rules.')

  /** One API call: units reserved first, a rate limit or YouTube error tried twice more after 2 and 8 seconds. */
  async function call<T>(units: number, fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const reserved = await env.ledger.reserve(units, site)
      if (reserved !== 'ok') throw new Stop(reserved)
      report.units += units
      try {
        return await fn()
      } catch (error) {
        if (error instanceof YouTubeError && error.failure === 'quota') {
          await env.ledger.stopForQuota()
          throw new Stop('quota')
        }
        if (error instanceof YouTubeError && error.failure === 'retry' && attempt < RETRY_WAITS_MS.length) {
          await env.sleep(RETRY_WAITS_MS[attempt]!)
          continue
        }
        if (error instanceof YouTubeError && error.failure === 'timeout') throw new TimedOut(error.message)
        throw error
      }
    }
  }

  /** The podcasts YouTube marks on one channel, once a day and only on a run that already uses the API for it. */
  const detect = async (ch: Channel) => {
    let token: string | undefined
    for (let page = 0; page < CHANNEL_PLAYLIST_PAGES; page++) {
      const r = await call(COST.channelPlaylists, () => api!.channelPlaylists(ch.channelId!, token))
      for (const pl of r.playlists) {
        const row = shows.find((s) => s.playlist === pl.id)
        const cover = showCover(pl.cover)
        if (row) {
          // A row that's already there keeps everything a person set. Only YouTube's own cover link follows YouTube,
          // and an empty name is filled in.
          if (cover || row.detected || !showCover(row.logo)) row.logo = cover
          if (!row.name?.trim()) row.name = pl.title.slice(0, 60)
        } else if (pl.podcast && !removedShows.has(pl.id)) {
          shows.push({ playlist: pl.id, name: pl.title.slice(0, 60), kind: 'podcast', display: 'inherit', logo: cover, detected: true })
        }
      }
      if (!r.next) return
      token = r.next
    }
  }
  /** Which videos are in each podcast's and show's playlist (1 unit a page), for the ones not read yet this run. */
  const readShows = async () => {
    for (const pid of showPlaylists()) {
      if (showLists.has(pid)) continue
      const ids = new Set<string>()
      try {
        let token: string | undefined
        let complete = false
        for (let page = 0; page < SHOW_PAGES; page++) {
          const r = await call(COST.playlistPage, () => api!.playlistPage(pid, token))
          for (const v of r.ids) ids.add(v)
          if (!r.next) {
            complete = true
            break
          }
          token = r.next
        }
        showLists.set(pid, { ids, complete })
        if (!complete) notes.push(`A podcast’s or show’s playlist has more than ${SHOW_PAGES * 50} videos; only the first ${SHOW_PAGES * 50} were read.`)
      } catch (error) {
        if (!(error instanceof YouTubeError)) throw error
        showLists.set(pid, { ids, complete: false })
        notes.push('A podcast’s or show’s playlist couldn’t be read; its episodes stay as they were.')
      }
    }
  }
  /** A video's podcast and show playlists: from this run's reads, else what's stored for it. */
  const showPart = (id: string, existing?: Stored): string[] =>
    showPlaylists().filter((pid) => {
      const read = showLists.get(pid)
      if (read?.ids.has(id)) return true
      return read?.complete ? false : Boolean(existing?.playlists?.includes(pid))
    })
  /**
   * The name of the first show or podcast a video is in, for the classifier: editors' text, so untrusted. Control
   * characters and runs of space are flattened and the name is cut to `classifyShowNameChars`. Null when it has none.
   */
  const showNameFor = (id: string, existing?: Stored): string | null => {
    if (o.showNameChars === 0) return null
    const pid = showPart(id, existing)[0]
    const row = pid ? showsOf({ shows, channels }).find((s) => s.playlist === pid) : null
    const name = Array.from((row?.name ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()).slice(0, o.showNameChars).join('').trim()
    return name || null
  }
  /**
   * True for a video that is new (or held before) and might be in a hidden show whose list wasn't read in full this
   * run. It's stored without showing until a run reads that list in full.
   */
  const heldBack = (id: string, existing?: Stored): boolean =>
    (!existing || existing.hiddenReason === HELD_FOR_SHOWS) && mayHide().some((pid) => !showLists.get(pid)?.complete && !showLists.get(pid)?.ids.has(id))

  /** Before each write: a run whose caller's transaction is gone writes nothing more. */
  const ensureTx = async () => {
    if (callerTx !== null && !(await stillOpen(payload, req, callerTx))) throw new SyncTransactionLost('a write in it failed')
  }
  const write = async (existing: Stored | undefined, data: Record<string, unknown>, via: PayloadRequest = req): Promise<string> => {
    await ensureTx()
    const scoped = o.scope.field ? { ...data, [o.scope.field]: creator[o.scope.field] !== undefined ? idOf(creator[o.scope.field]) : undefined } : data
    if (existing) {
      await payload.update({ collection: o.collections.videos, id: existing.id, data: scoped as never, overrideAccess: true, depth: 0, context: syncContext, req: ownContext(via) })
      report.updated++
      return String(existing.id)
    }
    let made: { id: string | number }
    try {
      made = await payload.create({ collection: o.collections.videos, data: scoped as never, overrideAccess: true, depth: 0, context: syncContext, req: ownContext(via) })
    } catch (error) {
      // The store's unique key refused a second copy. If another creator on this site holds the video, say so plainly.
      const other = typeof data.youtubeId === 'string' ? await payload.find({ collection: o.collections.videos, where: { and: [{ youtubeId: { equals: data.youtubeId } }, { creator: { not_equals: creatorId } }, ...(o.scope.field && creator[o.scope.field] !== undefined ? [{ [o.scope.field]: { equals: idOf(creator[o.scope.field]) } }] : [])] }, limit: 1, depth: 0, overrideAccess: true, select: { id: true } as never, pagination: false, req: ownContext(via) }).catch(() => null) : null
      if (other?.docs.length) throw new SharedChannel()
      throw error
    }
    report.added++
    return String(made.id)
  }
  /**
   * A video a title rule showed, with its line in the rule log, in one transaction: the caller's, when its request has
   * one, else one of its own. Both are saved, or neither is, and a failure stops the run like any failed write.
   */
  const writeWithLine = async (existing: Stored | undefined, data: Record<string, unknown>, by: { pattern: string; rule: string | null }): Promise<void> => {
    const w = isolateObjectProperty(req, ['context', 'transactionID'])
    const mine = await initTransaction(w)
    try {
      const video = await write(existing, data, w)
      await logRuleUse(payload, { video, creator: creatorId, pattern: by.pattern, rule: by.rule, by: 'sync', user: null, req: w })
      if (mine) await commitTransaction(w)
    } catch (error) {
      if (mine) await killTransaction(w)
      else if (callerTx !== null) {
        // The video was written in the caller's transaction: roll it back, so the show can't stay without its line.
        await killTransaction(req)
        throw new SyncTransactionLost(`a video a title rule showed couldn’t be saved with its rule log line (${(error as Error | null)?.message ?? 'unknown error'})`)
      }
      throw error
    }
  }

  const storedOf = async () =>
    new Map(
      (
        (
          await payload.find({
            collection: o.collections.videos,
            where: { creator: { equals: creatorId } },
            depth: 0,
            pagination: false,
            overrideAccess: true,
            select: { youtubeId: true, locked: true, choice: true, kind: true, hiddenReason: true, playlists: true, ruleKey: true, source: true, unavailable: true, unavailableSince: true, title: true, description: true, thumbnail: true, embeddable: true, madeForKids: true, ruleShown: true } as never,
          })
        ).docs as unknown as Stored[]
      ).map((d) => [String(d.youtubeId), d]),
    )

  /**
   * Live recordings waiting for a curator are taken out of Waiting when the marker no longer matches what this run uses.
   * It spends no API units. A pull that throws leaves the old marker to be written back, and the next run does it again.
   */
  const pullLive = async () => {
    const same = liveNow !== null && markerOk && storedLive!.scope === liveNow.scope && sameSet(markerKinds, liveNow.kinds) && sameSet(markerShows, liveNow.shows)
    if (same) return
    if (!markerGiven && !liveNow) return
    if (!markerGiven) {
      livePulled = true
      return
    }
    if (!markerOk && !liveNow) {
      // Which kinds waited can't be known, so nothing is pulled and the marker stays, which keeps title lifting refused.
      notes.push('The Live marker couldn’t be read, so it was left as it is.')
      return
    }
    const everything = !liveNow || !markerOk || storedLive!.scope !== liveNow.scope || !sameSet(markerKinds, liveNow.kinds)
    const lost = new Set(liveNow ? markerShows.filter((p) => !liveNow.shows.includes(p)) : [])
    const names = new Set([...markerKinds, ...(live ? [...live.kinds, ...o.shownKinds] : [])].map(suggestedReason))
    for (const d of (await storedOf()).values()) {
      // A marker that can't be read doesn't say which kinds waited, so every Suggested recording is pulled.
      if (d.locked || d.choice || !d.hiddenReason || !(names.has(d.hiddenReason) || (!markerOk && d.hiddenReason.startsWith('Suggested: ')))) continue
      if (!everything && !(d.playlists ?? []).some((p) => lost.has(p))) continue
      await write(d, { hiddenReason: 'Rule: live stream', kind: null })
      report.updated--
    }
    livePulled = true
  }

  let timedOut = false
  try {
    try {
      await pullLive()
    } catch (error) {
      if (callerTx !== null && (error instanceof SyncTransactionLost || !(await stillOpen(payload, req, callerTx)))) throw error
      notes.push('Live recordings couldn’t all be taken out of Waiting; the next run tries again.')
    }
    for (const ch of channels) {
      if (budget <= 0) break
      // The live allowance under scope 'all' uses only a channel ID stored on the row before this run.
      const storedChannelId = typeof ch.channelId === 'string' ? ch.channelId : ''
      ch.channelId ||= channelIdOf(ch.handle)
      // 1. The channel: its ID (free from a pasted link), and its uploads list (one API call, once).
      if (api && (!ch.channelId || !ch.uploads)) {
        const found = await call(COST.channel, () => api.channel(ch.channelId || ch.handle))
        if (!found) {
          notes.push(`No YouTube channel found for ${ch.handle}.`)
          await tell(o, req, env.enabled, { kind: 'playlists.sync-problem', site, creator: creatorId, problem: 'channel-not-found', note: ch.handle })
          continue
        }
        Object.assign(ch, { channelId: found.id, title: found.title, uploads: found.uploads })
        avatar ??= youtubeImage(found.avatar)
        if (!bio) bio = found.description.split('\n')[0]?.slice(0, 300) || null
      }
      if (!ch.channelId) {
        notes.push(`${ch.handle}: paste the channel link (or add an API key) so its feed can be read.`)
        continue
      }
      // 2. The feed: is anything new?
      let feed: FeedEntry[] | null = null
      if (o.rss) {
        try {
          feed = await readFeed(ch.channelId, env.fetcher)
        } catch (error) {
          notes.push(`${ch.handle}: ${error instanceof FeedError ? error.message : 'The feed could not be read.'}${api ? ' Used the API instead.' : ''}`)
        }
      }
      const playlistRules = (ch.playlists ?? []).filter((p) => p.rule !== 'show')
      const keywords = lines(ch.excludeKeywords)
      const titles = o.topics ? lines(ch[t.titles] as string | null) : []
      const ruleKey = ruleKeyOf([ch.minMinutes ?? 0, o.topics ? (ch[t.mode] ?? 'review') : null, playlistRules.map((p) => [playlistIdOf(p.playlist), p.rule]), keywords, titles, o.shownKinds, ...(o.suggestedKinds.length ? [o.suggestedKinds] : []), ...(live ? [['live', live.kinds, live.scope, ...(live.scope === 'shows' ? [[...new Set(allowShows)].sort()] : [])]] : [])])
      const known = await storedOf()
      const stale = [...known.values()].some((d) => !d.locked && !d.unavailable && d.ruleKey !== ruleKey)
      const feedNew = feed ? feed.filter((e) => !known.has(e.id)) : null
      const held = [...known.values()].some((d) => d.hiddenReason === HELD_FOR_SHOWS)
      const notFinished = Boolean(live) && [...known.values()].some((d) => !d.locked && !d.unavailable && d.hiddenReason === NOT_FINISHED)
      const extra = Boolean(opts.full || opts.recheck || stale || held || notFinished || (api && !ch.backfillDone))
      if (feed && !feedNew!.length && !extra) {
        ch.rssSeen = feed[0]?.id ?? ch.rssSeen ?? null
        continue // nothing new: no units spent
      }
      if (!api) {
        // Feed only: catalog new videos for review. They never show by the rules.
        for (const e of (feedNew ?? []).slice(0, budget)) {
          await write(undefined, {
            creator: creatorId,
            channelId: ch.channelId,
            youtubeId: e.id,
            title: e.title || e.id,
            description: e.description,
            publishedAt: e.published,
            thumbnail: e.thumbnail,
            source: 'rss',
            passedRules: false,
            hiddenReason: 'Waiting for review: from the feed only, not checked by the rules',
          })
          report.review++
          budget--
        }
        if (feed) ch.rssSeen = feed[0]?.id ?? ch.rssSeen ?? null
        continue
      }
      if (showsDue) {
        try {
          await detect(ch)
          detected++
        } catch (error) {
          if (!(error instanceof YouTubeError)) throw error
          notes.push(`${ch.handle}: the channel’s playlists couldn’t be read for podcasts.`)
        }
      }
      // 3. Rule playlists: which videos are in each.
      const rules: ChannelRules = { include: new Set(), exclude: new Set(), topic: new Set(), keywords, minMinutes: ch.minMinutes }
      const inPlaylist = new Map<string, string[]>()
      for (const p of playlistRules) {
        const pid = playlistIdOf(p.playlist)
        p.playlist = pid
        if (!p.title) p.title = await call(COST.playlistTitle, () => api.playlistTitle(pid))
        let token: string | undefined
        for (let page = 0; page < 20; page++) {
          const r = await call(COST.playlistPage, () => api.playlistPage(pid, token))
          for (const v of r.ids) {
            if (p.rule === 'include') rules.include.add(v)
            else if (p.rule === 'exclude') rules.exclude.add(v)
            else if (o.topics && p.rule === t.rule) rules.topic.add(v)
            inPlaylist.set(v, [...new Set([...(inPlaylist.get(v) ?? []), pid])])
          }
          if (!r.next) break
          token = r.next
        }
      }
      // 4. Which videos to look at: new ones, then ones to judge again, then the back catalog, then retries.
      const wanted: string[] = []
      if (feedNew && !opts.full) wanted.push(...feedNew.map((e) => e.id))
      else if (ch.uploads) {
        let token: string | undefined
        for (let page = 0; page < (opts.full ? 100 : 10) && budget > wanted.length; page++) {
          const r = await call(COST.playlistPage, () => api.playlistPage(ch.uploads!, token))
          const fresh = r.ids.filter((id) => !known.has(id))
          wanted.push(...fresh)
          if ((!opts.full && fresh.length < r.ids.length) || !r.next) break
          token = r.next
        }
      }
      // A video's stored playlists hold its rule playlists and its podcasts and shows; only the rule ones are judged here.
      const ofShows = new Set(showPlaylists())
      const rulePart = (d: Stored) => (d.playlists ?? []).filter((p) => !ofShows.has(p) || inPlaylist.get(d.youtubeId)?.includes(p))
      for (const [id, d] of known) if (!d.locked && !d.unavailable && (d.ruleKey !== ruleKey || !sameSet(rulePart(d), inPlaylist.get(id) ?? []))) wanted.push(id)
      if (!ch.backfillDone && ch.uploads) {
        let next = ch.backfillToken ?? undefined
        while (wanted.length < budget) {
          const r = await call(COST.playlistPage, () => api.playlistPage(ch.uploads!, next))
          wanted.push(...r.ids.filter((id) => !known.has(id)))
          if (!r.next) {
            ch.backfillDone = true
            ch.backfillToken = null
            break
          }
          next = r.next
          ch.backfillToken = next
        }
      }
      for (const [id, d] of known) if (!d.locked && !d.unavailable && (d.source === 'rss' || d.hiddenReason === HELD_FOR_SHOWS || (live && d.hiddenReason === NOT_FINISHED) || (!d.kind && !d.hiddenReason?.startsWith('Rule')))) wanted.push(id)
      const ids = [...new Set(wanted)].slice(0, budget)
      budget -= ids.length
      // 5. Details, rules, classification.
      const details: YtVideo[] = []
      for (let i = 0; i < ids.length; i += 50) {
        const batch = ids.slice(i, i + 50)
        details.push(...(await call(COST.videos, () => api.videos(batch, nowDate.getTime()))))
      }
      // A new video is written with its podcast or show, so a hidden show's episode is never public in between.
      if (details.length) await readShows()
      /** Whether a finished recording may pass the live check: from this run's complete read of an allowed show, or from the channel. */
      const allowed = (v: YtVideo): boolean => {
        if (!live) return false
        if (live.scope === 'all') return typeof v.channelId === 'string' && v.channelId !== '' && storedChannelId !== '' && v.channelId === storedChannelId
        return shows.some((r) => {
          if (r.allowLive !== true || typeof r.playlist !== 'string') return false
          const read = showLists.get(r.playlist)
          return read?.complete === true && read.ids.has(v.id)
        })
      }
      const judged = (v: YtVideo) => ruleHide(v, rules, { on: Boolean(live), allowed: allowed(v) })
      const toClassify = details.filter((v) => !judged(v) && !known.get(v.id)?.locked)
      let classes = new Map<string, Classified>()
      if (toClassify.length && o.classify) {
        try {
          const got = await o.classify(
            toClassify.map((v) => {
              const show = showNameFor(v.id, known.get(v.id))
              return { key: v.id, title: v.title, description: v.description.slice(0, o.descriptionChars), channel: ch.title ?? ch.handle, ...(show ? { show } : {}), ...(v.live ? { live: true as const } : {}) }
            }),
            { req },
          )
          if (got instanceof Map) classes = got
        } catch (error) {
          notes.push(`Typing videos failed; they wait unclassified (${scrub((error as Error | null)?.message ?? 'no reason', env.key ?? '').slice(0, 120)}).`)
        }
      }
      for (const v of details) {
        const existing = known.get(v.id)
        if (existing?.locked) continue
        const hidden = judged(v)
        const recording = !hidden && v.live
        const c = classes.get(v.id)
        const valid = c && typeof c.kind === 'string' && o.kinds.some((k) => k.value === c.kind)
        const relevant = Boolean(valid) && c!.relevant !== false
        const held = !hidden && heldBack(v.id, existing)
        const passedRules = !hidden && !held && !recording && relevant && o.shownKinds.includes(c!.kind)
        // A recording is never shown by the sync: a live kind or a shown kind, with relevant exactly true, waits for a yes.
        const waits = recording && !held && valid && c!.relevant === true && Boolean(live && (live.kinds.includes(c!.kind) || o.shownKinds.includes(c!.kind)))
        const data: Record<string, unknown> = {
          creator: creatorId,
          channelId: ch.channelId,
          youtubeId: v.id,
          title: v.title.slice(0, 300) || v.id,
          description: v.description.slice(0, 2000),
          publishedAt: v.publishedAt,
          duration: v.duration,
          thumbnail: youtubeImage(v.thumbnail),
          playlists: [...new Set([...(inPlaylist.get(v.id) ?? []), ...showPart(v.id, existing)])],
          ruleKey,
          kind: recording ? (waits ? c!.kind : null) : valid ? c!.kind : null,
          embeddable: v.embeddable,
          madeForKids: v.madeForKids,
          source: 'api',
          passedRules,
          hiddenReason: hidden ?? (held ? HELD_FOR_SHOWS : recording ? (waits ? suggestedReason(c!.kind) : 'Rule: live stream') : valid ? (passedRules ? null : !relevant ? 'Not about the site’s subject' : o.suggestedKinds.includes(c!.kind) ? suggestedReason(c!.kind) : `Type: ${c!.kind}`) : c ? 'The classifier’s answer couldn’t be read' : 'Not classified yet'),
        }
        // 5b. Title rules: a new video that passed the rules but waits under a picked creator is shown when its title
        // matches a rule that's on. A channel rule, the classifier or a person's choice is never overridden here.
        if (!(passedRules && existing?.ruleShown === true)) {
          const fresh = !existing || existing.source !== 'api'
          const hit = passedRules && fresh && titleRules.length && curationFor(o, creator as never, ch.channelId) !== 'rules' ? ruleForTitle(v.title, titleRules) : null
          data.ruleShown = Boolean(hit)
          // The record of a pattern is the sync's to write only when the sync's own rule showed the video. A curator's
          // show from a pattern keeps its record.
          if (hit) data.shownByRule = { pattern: hit.pattern, rule: hit.id ?? null, at: nowDate.toISOString() }
          else if (existing?.ruleShown === true) data.shownByRule = { pattern: null, rule: null, at: null }
          if (hit) report.ruleShown = (report.ruleShown ?? 0) + 1
        }
        if (o.topics) Object.assign(data, await topicState(o, req, ch, c, passedRules, rules.topic.has(v.id) || titles.some((x) => v.title.toLowerCase().includes(x))))
        if (data.ruleShown === true) await writeWithLine(existing, data, data.shownByRule as { pattern: string; rule: string | null })
        else await write(existing, data)
        if (passedRules) report.passed++
        else if (!hidden && !(recording && !held && !waits)) report.review++
      }
      if (feed) ch.rssSeen = feed[0]?.id ?? ch.rssSeen ?? null
    }
    // 6. Podcasts and shows. Every stored video is matched against their playlists when this run read one already, when
    // the list of shows changed, and at the weekly re-check. A run with nothing new spends nothing here.
    if (showsDue && detected === channels.length) state.showsAt = nowDate.toISOString()
    const showsKey = showPlaylists().sort().join(',')
    if (api && showsKey && (forced || showLists.size > 0 || showsKey !== (state.showsRead ?? ''))) {
      await readShows()
      const ofShows = new Set(showPlaylists())
      for (const d of (await storedOf()).values()) {
        const want = [...new Set([...(d.playlists ?? []).filter((p) => !ofShows.has(p)), ...showPart(d.youtubeId, d)])]
        if (sameSet(want, d.playlists ?? [])) continue
        await write(d, { playlists: want })
        report.updated--
      }
      if ([...showLists.values()].every((l) => l.complete)) state.showsRead = showsKey
    }
    if (!showsKey) state.showsRead = null
    if (o.showsMedia) {
      // Covers are stored only for shows the public can see, of a creator the public can see. Any other stored cover
      // is taken off, and covers no row uses any more are deleted.
      const owned = ownedCovers(state)
      const siteDisplay = await siteDisplayOf(o, req)
      const unlisted = creator.listed === false
      const hidden = (row: ShowRow) => unlisted || displayOf(row, { showsDisplay: creator.showsDisplay as string | null }, siteDisplay) === 'hide'
      dropCovers(shows, owned, hidden)
      if (coversDue) {
        // robots.txt is read once per host for this run, before any feed, lookup or cover read from that host.
        const get = robotsGate(o.shows?.get ?? safeGet)
        for (const row of shows) {
          if (hidden(row)) continue
          await ensureTx()
          const result = await storeShowCover({ payload, o, req: ownContext(req), site, creator: { id: creatorId, name: creator.name }, get, owned }, row).catch(() => 'failed' as const)
          if (result === 'failed' || result === 'feed-failed') notes.push(`${row.name?.trim() || 'A show'}: ${result === 'failed' ? 'its cover couldn’t be read.' : 'its feed gave no cover, so the one before stays.'}`)
        }
        state.coversAt = nowDate.toISOString()
      }
      await ensureTx()
      await deleteUnusedCovers({ payload, o, req: ownContext(req), creatorId }, shows, owned)
      state.coverMedia = [...owned]
    }
    if (api && (opts.recheck || opts.full)) await recheck(await storedOf(), (b) => call(COST.videos, () => api.videos(b)), write, report)
  } catch (error) {
    if (callerTx !== null && (error instanceof SyncTransactionLost || !(await stillOpen(payload, req, callerTx)))) {
      await killTransaction(req)
      await unlock(payload, o, creatorId, nowDate)
      throw error instanceof SyncTransactionLost ? error : new SyncTransactionLost((error as Error | null)?.message ?? 'unknown error')
    }
    if (error instanceof Stop) {
      failed = true
      report.stopped = error.why
      notes.push(error.why === 'cap' ? `Today’s cap of ${o.dailyUnitCap} units is reached; the next run continues.` : error.why === 'site-cap' ? `This site’s share of today’s units (${o.siteDailyUnitCap}) is used; the next run continues tomorrow.` : 'YouTube’s daily quota is used up; the next run continues.')
      await tell(o, req, env.enabled, { kind: 'playlists.sync-problem', site, creator: creatorId, problem: error.why, note: notes.at(-1)! })
    } else {
      failed = true
      timedOut = error instanceof TimedOut
      const message = error instanceof SharedChannel ? SHARED_CHANNEL_NOTE : scrub((error as Error | null)?.message ?? 'unknown error', env.key ?? '')
      notes.push(timedOut ? `Sync stopped: ${message}. Nothing else on this creator was changed.` : `Sync stopped: ${message}`)
      await tell(o, req, env.enabled, { kind: 'playlists.sync-problem', site, creator: creatorId, problem: 'error', note: message })
    }
  }
  /** The run's last writes: in a caller's transaction, one that fails, or finds the transaction gone, ends the run. */
  const lastly = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      await ensureTx()
      return await work()
    } catch (error) {
      if (callerTx === null) throw error
      await killTransaction(req)
      await unlock(payload, o, creatorId, nowDate)
      throw error instanceof SyncTransactionLost ? error : new SyncTransactionLost((error as Error | null)?.message ?? 'unknown error')
    }
  }
  if (o.goneMode === 'clear' && !timedOut) report.cleared = await lastly(() => clearGone(payload, o, creatorId, nowDate, req))
  const done = channels.every((c) => c.backfillDone)
  notes.unshift(
    `${report.added} new, ${report.updated} updated: ${report.passed} passed the rules, ${report.review} wait for review.${report.unavailable ? ` ${report.unavailable} gone from YouTube.` : ''}${report.returned ? ` ${report.returned} back on YouTube.` : ''}${report.units ? ` ${report.units} API units.` : ''}${!api || done ? '' : ' More history next run.'}`,
  )
  report.note = notes.join(' ')
  const finished = !report.stopped
  if (livePulled) {
    if (liveNow) state.live = liveNow
    else delete state.live
  }
  const attempt = { lastAttemptAt: nowDate.toISOString(), syncNote: report.note, syncingSince: null }
  // A stopped run (an error, a cap, the quota) records the attempt but isn't a sync: `lastSyncedAt` stays as it was. A
  // run that timed out keeps nothing else of itself on the creator.
  await lastly(() => payload.update({
    collection: o.collections.creators,
    id: creatorId,
    data: (timedOut ? attempt : {
      ...attempt,
      channels,
      shows,
      syncState: state,
      avatar,
      bio,
      ...(failed ? {} : { lastSyncedAt: nowDate.toISOString() }),
      ...(finished && api && (opts.recheck || opts.full) ? { lastRecheckAt: nowDate.toISOString() } : {}),
      ...(finished && api && opts.full ? { lastFullSyncAt: nowDate.toISOString() } : {}),
    }) as never,
    overrideAccess: true,
    depth: 0,
    context: syncContext,
    req: ownContext(req),
  }))
  return report
}

/** Topic pages: automatic only for topic playlists, title phrases or single-topic channels, and only for `topicKinds`. */
async function topicState(o: ResolvedOptions, req: PayloadRequest, ch: Channel, c: Classified | undefined, passed: boolean, inTopicPlaylist: boolean) {
  const t = topicNames(o)
  const names = Array.isArray(c?.topics) ? c!.topics.filter((n) => typeof n === 'string' && n).slice(0, 20) : []
  const ids: (string | number)[] = []
  for (const n of names) {
    try {
      const id = await o.topics!.resolve(n, req)
      if ((typeof id === 'string' && id) || typeof id === 'number') ids.push(id)
    } catch {
      // An unresolved name is simply not linked.
    }
  }
  const mode = ch[t.mode] ?? 'review'
  const proposed = !passed
    ? 'none'
    : inTopicPlaylist
      ? ids.length === 1
        ? 'auto'
        : ids.length > 1
          ? 'review'
          : names.length
            ? 'none'
            : 'review'
      : mode === 'never' || c?.singleTopic !== true || ids.length !== 1
        ? 'none'
        : mode === 'single-species'
          ? 'auto'
          : 'review'
  const state = proposed === 'auto' && !o.topicKinds.includes(c!.kind) ? 'review' : proposed
  return { [t.field]: ids, [t.names]: names, [t.state]: state }
}

/**
 * Re-read stored videos, 50 at a time. Gone ones are marked, never deleted here, and a curator's choices stay; ones
 * that came back are judged again at the next sync. YouTube's own title, description and thumbnail follow YouTube, for
 * locked videos too.
 */
async function recheck(stored: Map<string, Stored>, videos: (ids: string[]) => Promise<YtVideo[]>, write: (e: Stored, d: Record<string, unknown>) => Promise<unknown>, report: SyncReport) {
  const all = [...stored.values()]
  for (let i = 0; i < all.length; i += 50) {
    const batch = all.slice(i, i + 50)
    const live = new Map((await videos(batch.map((v) => v.youtubeId))).map((v) => [v.id, v]))
    for (const v of batch) {
      const y = live.get(v.youtubeId)
      const data: Record<string, unknown> = {}
      if (!y) {
        if (!v.unavailable) {
          data.unavailable = true
          report.unavailable++
        }
      } else {
        if (v.unavailable) {
          data.unavailable = false
          if (!v.locked) data.ruleKey = null
          report.returned++
        }
        const title = y.title.slice(0, 300) || y.id
        const description = y.description.slice(0, 2000)
        if (title !== v.title) data.title = title
        if (description !== (v.description ?? '')) data.description = description
        const thumbnail = youtubeImage(y.thumbnail)
        if (thumbnail && thumbnail !== v.thumbnail) data.thumbnail = thumbnail
        if (y.embeddable !== v.embeddable) data.embeddable = y.embeddable
        if (y.madeForKids !== (v.madeForKids ?? null)) data.madeForKids = y.madeForKids
      }
      if (Object.keys(data).length) {
        await write(v, data)
        report.updated--
      }
    }
  }
}

export const GONE_TITLE = 'Gone from YouTube'

/**
 * `goneVideos.mode: 'clear'`: a video gone longer than `clearAfterDays` keeps only the site's own notes (its YouTube ID,
 * the curator's choice, its topic links); YouTube's title, description and thumbnail are cleared. A video that comes back
 * gets them again at the next re-check.
 */
async function clearGone(payload: Payload, o: ResolvedOptions, creatorId: string, now: Date, req: PayloadRequest): Promise<number> {
  const before = new Date(now.getTime() - o.clearAfterDays * 86_400_000).toISOString()
  const { docs } = await payload.find({
    collection: o.collections.videos,
    where: { and: [{ creator: { equals: creatorId } }, { unavailable: { equals: true } }, { unavailableSince: { less_than_equal: before } }, { title: { not_equals: GONE_TITLE } }] },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    select: { id: true } as never,
    req,
  })
  for (const d of docs as unknown as { id: string }[]) await payload.update({ collection: o.collections.videos, id: d.id, data: { title: GONE_TITLE, description: null, thumbnail: null, duration: null, playlists: [] } as never, overrideAccess: true, depth: 0, context: syncContext, req: ownContext(req) })
  return docs.length
}

export type CronReport = { due: number; synced: number; skipped: number; busy: number; stopped: 'cap' | 'quota' | null; reports: SyncReport[] }

/**
 * The site's cron calls this (hourly): the creators whose scheduled time has passed since their last sync, oldest first,
 * within a time budget (the rest next hour). Each is re-checked weekly and read in full monthly in the same run. The site
 * checks its own cron secret first; this function doesn't read one.
 */
export async function syncDue(payload: Payload, opts: { now?: Date; budgetMs?: number; req?: PayloadRequest } = {}): Promise<CronReport> {
  const o = optionsOf(payload)
  const now = opts.now ?? new Date()
  const start = Date.now()
  const budgetMs = opts.budgetMs ?? 240_000
  const { docs } = await payload.find({
    collection: o.collections.creators,
    where: { doNotFeature: { not_equals: true } },
    depth: 0,
    pagination: false,
    overrideAccess: true,
    select: { lastSyncedAt: true, lastAttemptAt: true, syncDays: true, syncHour: true, lastRecheckAt: true, lastFullSyncAt: true } as never,
  })
  const out: CronReport = { due: 0, synced: 0, skipped: 0, busy: 0, stopped: null, reports: [] }
  // The oldest attempt first. A creator stored before `lastAttemptAt` existed counts by its last sync, and one never tried (time 0) goes first.
  const tried = (c: { lastAttemptAt?: string | null; lastSyncedAt?: string | null }) => {
    const at = Date.parse(String(c.lastAttemptAt ?? c.lastSyncedAt ?? ''))
    return Number.isFinite(at) ? at : 0
  }
  const queue = (docs as unknown as { id: string; lastAttemptAt?: string | null; lastSyncedAt?: string | null; syncDays?: string[] | null; syncHour?: number | null; lastRecheckAt?: string | null; lastFullSyncAt?: string | null }[]).map((c, i) => ({ c, i })).sort((a, b) => tried(a.c) - tried(b.c) || a.i - b.i).map((x) => x.c)
  for (const c of queue) {
    if (!isDue(now, c, o.timeZone, o.defaultHour)) continue
    out.due++
    if (Date.now() - start > budgetMs || out.stopped) {
      out.skipped++
      continue
    }
    const full = fullDue(now, c.lastFullSyncAt)
    let r: SyncReport
    try {
      r = await syncCreator(payload, String(c.id), { now, full, recheck: full || recheckDue(now, c.lastRecheckAt), req: opts.req })
    } catch (error) {
      // The caller's transaction is gone, and with it the unlock of every creator this call already finished in it.
      // Each took its lock outside the transaction, so each is freed here rather than left until the lock goes stale.
      if (error instanceof SyncTransactionLost) for (const done of out.reports) if (!done.skipped) await unlock(payload, o, done.creator, now)
      throw error
    }
    out.reports.push(r)
    if (r.skipped === 'busy') out.busy++
    else if (r.skipped) out.skipped++
    else out.synced++
    // One site's share being used stops that site only; the cap and the quota stop everyone.
    if (r.stopped === 'cap' || r.stopped === 'quota') out.stopped = r.stopped
  }
  // The site's cache, once per site that changed.
  if (o.revalidate)
    for (const site of new Set(out.reports.filter((r) => !r.skipped && (r.added || r.updated)).map((r) => r.site)))
      for (const tag of ['videos', 'creators'] as const)
        try {
          o.revalidate({ site, tag })
        } catch {
          // the site's cache
        }
  // Past the threshold, the curators hear at once (at most once a day per site).
  const grew = [...new Set(out.reports.filter((r) => !r.skipped && r.added > 0).map((r) => r.site))]
  if (grew.length) {
    const { sendReviewDigest } = await import('./curation.js')
    await sendReviewDigest(payload, { mode: 'urgent', sites: grew, now, req: opts.req }).catch(() => undefined)
  }
  return out
}

export type { Ledger }
