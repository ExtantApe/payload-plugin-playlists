import { APIError, commitTransaction, Forbidden, initTransaction, isolateObjectProperty, killTransaction, NotFound, type Payload, type PayloadRequest } from 'payload'

import { liveKindsOf, markerOf } from './live.js'
import { actionSites, holds, idOf, isAdmin, siteOf } from './access.js'
import { liftProblem, TITLE_MATCH, TITLE_RULE_SAVE, type TitleMatchContext, type TitleRuleSave } from './collections.js'
import { AlreadyDecided, NotLiftable } from './errors.js'
import { hostReq } from './mark.js'
import { logRuleUse, validRecordId } from './ruleLog.js'
import { hiddenPlaylists } from './shows.js'
import { optionsOf } from './sync.js'
import { cleanPattern, patternKey, patternProblem, titleMatcher } from './titlePattern.js'
import type { ResolvedOptions } from './types.js'

/**
 * Title patterns on a creator's hidden videos, for the curators and editors of the creator's site (and admins):
 *
 * - `titleMatches` previews the hidden videos whose titles match, newest first, up to 500, with a count of the matches
 *   a channel rule holds back.
 * - `showMatches` shows the chosen ones, each as that person's Always show, through the normal access rules, hooks and
 *   review claim. Each one is checked again inside its own write's transaction.
 * - `saveTitleRule` saves the pattern as a rule the sync applies to new videos, or turns an old one back on.
 *
 * Signed out is 401, no curator or editor role is 403, and another site's creator is the same 404 as a missing one.
 * With `titleRules.enabled: false` all three answer 404.
 */

export const PREVIEW_LIMIT = 500

export type TitleMatch = { id: string; title: string; publishedAt: string | null }
export type TitleMatchPreview = { pattern: string; count: number; matches: TitleMatch[]; truncated: boolean; heldByChannelRule: number }
export type ShowMatchesResult = { pattern: string; shown: number; refused: { id: string; reason: string }[] }
export type SavedTitleRule = { rule: { id: string; pattern: string; enabled: boolean }; added: boolean }

type CreatorDoc = { id: string; titleRules?: { id?: string | null; pattern?: string | null; enabled?: boolean | null; addedAt?: string | null; addedBy?: string | null }[] | null; [k: string]: unknown }

const bad = (message: string) => new APIError(message, 400, undefined, true)

type TitleRuleAction = 'titleRules.preview' | 'titleRules.show' | 'titleRules.save'

/** The creator, when the person holds `action` on its site. */
async function creatorFor(o: ResolvedOptions, payload: Payload, req: PayloadRequest, id: unknown, action: TitleRuleAction): Promise<CreatorDoc> {
  return (await checkedCreator(o, payload, req, id, action)).creator
}

/** The creator, when the person may curate its site, and whether the person is an admin. */
async function checkedCreator(o: ResolvedOptions, payload: Payload, req: PayloadRequest, id: unknown, action: TitleRuleAction): Promise<{ creator: CreatorDoc; admin: boolean }> {
  if (!o.titleRules.enabled) throw new NotFound(req?.t)
  if (!req?.user) throw new APIError('Sign in first.', 401, undefined, true)
  const admin = await isAdmin(o, req)
  const sites = admin ? [] : await actionSites(o, req, action)
  if (!admin && !sites.length) throw new Forbidden(req.t)
  const creator = typeof id === 'string' && id && validId(payload, o.collections.creators, id) ? ((await payload.findByID({ collection: o.collections.creators, id, depth: 0, overrideAccess: true, disableErrors: true, req })) as CreatorDoc | null) : null
  if (!creator) throw new NotFound(req.t)
  if (!admin && !holds(o, sites, o.scope.field ? creator[o.scope.field] : null)) throw new NotFound(req.t)
  return { creator, admin }
}

function matcherOf(pattern: unknown) {
  const problem = patternProblem(pattern)
  if (problem) throw bad(problem)
  return { clean: cleanPattern(pattern as string), match: titleMatcher(pattern as string) }
}

type Candidate = Record<string, unknown> & { id: string; title?: string | null; publishedAt?: string | null; hiddenReason?: string | null }

/** The creator's videos that aren't shown and aren't gone, newest first. */
async function hiddenVideos(o: ResolvedOptions, payload: Payload, creator: CreatorDoc, req: PayloadRequest): Promise<Candidate[]> {
  const field = o.scope.field
  const { docs } = await payload.find({
    collection: o.collections.videos,
    where: { and: [{ creator: { equals: creator.id } }, ...(field ? [{ [field]: { equals: idOf(creator[field]) } }] : []), { shown: { not_equals: true } }, { unavailable: { not_equals: true } }] },
    sort: '-publishedAt',
    pagination: false,
    depth: 0,
    overrideAccess: true,
    req,
    select: { title: true, publishedAt: true, hiddenReason: true, choice: true, locked: true, shown: true, source: true, unavailable: true, creator: true, playlists: true, ...(field ? { [field]: true } : {}) } as never,
  })
  return (docs as unknown as Candidate[]).map((d) => ({ ...d, id: String(d.id) }))
}

/**
 * The playlists of the creator's site's hidden podcasts and shows. The site's own setting is used only when it's the
 * request's own site (or without scope); for any other site every show that might be hidden counts as hidden. A read
 * that fails answers an error, and nothing is previewed or shown.
 */
async function hiddenShowsOf(o: ResolvedOptions, creator: CreatorDoc, req: PayloadRequest): Promise<string[]> {
  const field = o.scope.field
  try {
    if (!field) return await hiddenPlaylists(o, hostReq(req), null)
    const raw = creator[field]
    const site = (raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : raw) as string | number | null
    const own = await siteOf(o, req)
    const ownSite = own !== null && String(own) === idOf(site)
    return await hiddenPlaylists(o, hostReq(req), site ?? null, ownSite ? undefined : 'hide')
  } catch {
    throw new APIError('This creator’s podcasts and shows couldn’t be checked, so nothing was done. Try again.', 503, undefined, true)
  }
}

/** Whether `id` has the form of a record ID for the collection, so a lookup with it can't fail on its form. */
const validId = (payload: Payload, slug: string, id: string): boolean => validRecordId(payload, slug, id)

/** How long the reason check waits, at most, for the other write's transaction to finish: a few short tries. */
const HELD_BY_TRIES = 8
const HELD_BY_WAIT_MS = 25
/** The most one `showMatches` call spends waiting in all, so many refused videos can't add up to a long answer. */
export const HELD_BY_TOTAL_MS = 1000

/**
 * Why a video another write decided at the same moment wasn't shown: the person's own other request, or someone else.
 * The other write may still be saving its show and its rule log line, so a video nobody holds yet is read again a few
 * times, briefly, before the answer says it changed. `spent` is the call's running total of waiting; once it reaches
 * the cap, a video is read once and answered without waiting.
 */
async function heldBy(o: ResolvedOptions, payload: Payload, id: string, me: string | null, spent: { ms: number } = { ms: 0 }): Promise<string> {
  for (let i = 0; ; i++) {
    const v = (await payload.findByID({ collection: o.collections.videos, id, depth: 0, overrideAccess: true, disableErrors: true }).catch(() => null)) as { claim?: string | null; choice?: string | null } | null
    const owner = typeof v?.claim === 'string' && v.claim ? v.claim.split(':')[0] : null
    if (owner && owner === me) return v?.choice === 'show' ? 'Already shown.' : 'You already decided on it.'
    if (owner) return 'Another curator holds it.'
    if (i + 1 >= HELD_BY_TRIES || spent.ms + HELD_BY_WAIT_MS > HELD_BY_TOTAL_MS) return 'It changed while saving. Try again.'
    spent.ms += HELD_BY_WAIT_MS
    await new Promise((done) => setTimeout(done, HELD_BY_WAIT_MS))
  }
}

/** POST /api/<creators>/:id/title-matches with `{ "pattern": "…" }`. */
export async function titleMatches(payload: Payload, args: { req: PayloadRequest; creator: string; pattern: unknown }): Promise<TitleMatchPreview> {
  const o = optionsOf(payload)
  const creator = await creatorFor(o, payload, args.req, args.creator, 'titleRules.preview')
  const { clean, match } = matcherOf(args.pattern)
  const hidden = await hiddenShowsOf(o, creator, args.req)
  const stored = (await payload.findByID({ collection: o.collections.creators, id: String(creator.id), depth: 0, overrideAccess: true, disableErrors: true, select: { syncState: true } as never, req: args.req })) as { syncState?: unknown } | null
  const marker = markerOf(stored?.syncState)
  const m = { creator: String(creator.id), site: o.scope.field ? creator[o.scope.field] : null, match, hidden, liveKinds: marker.kind === 'bad' ? ('all' as const) : liveKindsOf(o, marker) }
  let held = 0
  const open: Candidate[] = []
  for (const v of await hiddenVideos(o, payload, creator, args.req)) {
    if (!match(v.title)) continue
    const problem = liftProblem(o, v, m)
    if (problem === 'A channel rule hides it.') held++
    else if (!problem) open.push(v)
  }
  return {
    pattern: clean,
    count: open.length,
    matches: open.slice(0, PREVIEW_LIMIT).map((v) => ({ id: v.id, title: String(v.title ?? ''), publishedAt: v.publishedAt ? String(v.publishedAt) : null })),
    truncated: open.length > PREVIEW_LIMIT,
    heldByChannelRule: held,
  }
}

/**
 * POST /api/<creators>/:id/show-matches with `{ "pattern": "…", "ids": ["…"], "rule"?: "…" }`. Every ID must be a
 * video of this creator, or nothing is written (400). Each is then shown in its own write, which checks it again
 * against the video as stored inside that write's transaction: one that changed since the preview (a person decided,
 * a channel rule now hides it, its title no longer matches, it's gone) or that another curator holds is refused and
 * left alone, and listed in `refused` with the reason. `rule`, when sent, must be one of the creator's saved rules.
 */
export async function showMatches(payload: Payload, args: { req: PayloadRequest; creator: string; pattern: unknown; ids: unknown; rule?: unknown }): Promise<ShowMatchesResult> {
  const o = optionsOf(payload)
  const { req } = args
  const { creator, admin } = await checkedCreator(o, payload, req, args.creator, 'titleRules.show')
  const { clean, match } = matcherOf(args.pattern)
  if (!Array.isArray(args.ids) || !args.ids.length || args.ids.length > PREVIEW_LIMIT || !args.ids.every((x) => typeof x === 'string' && x.length > 0 && x.length < 100))
    throw bad(`Send the IDs to show: 1 to ${PREVIEW_LIMIT} video IDs.`)
  const ids = [...new Set(args.ids as string[])]
  if (!ids.every((id) => validId(payload, o.collections.videos, id))) throw bad('Every video must be one of this creator’s. Nothing was shown.')
  let rule: string | null = null
  if (args.rule !== undefined && args.rule !== null) {
    const saved = (creator.titleRules ?? []).find((r) => r.id && r.id === args.rule)
    if (!saved) throw bad('That rule isn’t one of this creator’s title rules.')
    rule = String(saved.id)
  }
  const field = o.scope.field
  const { totalDocs } = await payload.count({ collection: o.collections.videos, where: { and: [{ id: { in: ids } }, { creator: { equals: creator.id } }, ...(field ? [{ [field]: { equals: idOf(creator[field]) } }] : [])] }, overrideAccess: true, req })
  if (totalDocs !== ids.length) throw bad('Every video must be one of this creator’s. Nothing was shown.')
  const hidden = await hiddenShowsOf(o, creator, req)
  const at = new Date().toISOString()
  const context: TitleMatchContext = { creator: String(creator.id), site: field ? creator[field] : null, pattern: clean, rule, at, hidden, match, admin }
  const result: ShowMatchesResult = { pattern: clean, shown: 0, refused: [] }
  const me = idOf(req.user)
  const spent = { ms: 0 }
  for (const id of ids) {
    // The show and its line in the rule log share one transaction of their own: both are saved, or neither is.
    const w = ownWrite(req)
    const mine = await initTransaction(w)
    try {
      await payload.update({ collection: o.collections.videos, id, data: { choice: 'show' } as never, overrideAccess: false, user: req.user, req: w, context: { [TITLE_MATCH]: context }, depth: 0 })
    } catch (error) {
      if (mine) await killTransaction(w)
      // The creator is no longer on the site the person was checked against: the same 404 as a missing creator.
      if (error instanceof NotFound) throw error
      if (error instanceof NotLiftable) {
        // The same person's other request may have shown it a moment ago.
        const again = error.message === 'A person already decided on it.' && (await heldBy(o, payload, id, me, spent)) === 'Already shown.'
        result.refused.push({ id, reason: again ? 'Already shown.' : error.message })
      } else if (error instanceof AlreadyDecided || isWriteConflict(error)) result.refused.push({ id, reason: await heldBy(o, payload, id, me, spent) })
      else {
        // Writes already made stay made, and the answer says which ones were not.
        payload.logger?.error?.({ err: error, msg: `Playlists: showing a title match failed for video ${id}` })
        result.refused.push({ id, reason: 'It couldn’t be saved. Try again.' })
      }
      continue
    }
    try {
      await logRuleUse(payload, { video: id, creator: String(creator.id), pattern: clean, rule, by: 'curator', user: me, req: w })
      if (mine) await commitTransaction(w)
      result.shown++
    } catch (error) {
      if (mine) {
        // Without its line the show is rolled back too, and listed as not saved.
        await killTransaction(w)
        payload.logger?.error?.({ err: error, msg: `Playlists: the rule log line for video ${id} couldn’t be written, so the video wasn’t shown` })
        result.refused.push({ id, reason: 'It couldn’t be saved. Try again.' })
      } else {
        // A database without transactions saved the show on its own, so it stands without its line.
        payload.logger?.error?.({ err: error, msg: `Playlists: video ${id} was shown, but its rule log line couldn’t be written` })
        result.shown++
      }
    }
  }
  return result
}

/** How many times a save is tried when another write to the same creator commits at the same moment. */
const SAVE_ATTEMPTS = 5

/** The database refused a write because another one changed the same record at the same moment. */
export function isWriteConflict(error: unknown): boolean {
  const e = error as { code?: number; codeName?: string; errorLabels?: string[]; errorLabelSet?: Set<string>; message?: string } | null
  if (!e || typeof e !== 'object') return false
  return e.code === 112 || e.codeName === 'WriteConflict' || Boolean(e.errorLabelSet?.has('TransientTransactionError')) || Boolean(e.errorLabels?.includes('TransientTransactionError')) || /WriteConflict|NoSuchTransaction/i.test(String(e.message ?? ''))
}

/** A copy of the request for one of the plugin's own writes: its own context, and its own transaction. */
function ownWrite(req: PayloadRequest): PayloadRequest {
  const own = isolateObjectProperty(req, ['context', 'transactionID'])
  delete (own as { transactionID?: unknown }).transactionID
  return own
}

/**
 * POST /api/<creators>/:id/title-rules with `{ "pattern": "…" }`: saves a rule, on, or turns an old one back on.
 *
 * The person is checked here; the rows are then built inside the write's own transaction from the creator as stored
 * at that moment (`titleRuleSave` in the collection), so a rule turned off or added a moment earlier stays as it is.
 * Only this write may change `titleRules` for a curator who isn't an editor. When another write to the creator commits
 * at the same moment, the save is tried again, up to five times, and then answered with a 409.
 */
export async function saveTitleRule(payload: Payload, args: { req: PayloadRequest; creator: string; pattern: unknown }): Promise<SavedTitleRule> {
  const o = optionsOf(payload)
  const { req } = args
  const { creator, admin } = await checkedCreator(o, payload, req, args.creator, 'titleRules.save')
  const { clean } = matcherOf(args.pattern)
  const key = patternKey(clean)
  for (let attempt = 1; ; attempt++) {
    // Only for this creator, and only while it's still on the site checked above (or for an admin).
    const save: TitleRuleSave = { pattern: clean, creator: String(creator.id), admin, site: o.scope.field ? (creator[o.scope.field] ?? null) : null }
    try {
      const saved = (await payload.update({ collection: o.collections.creators, id: creator.id, data: {} as never, overrideAccess: true, user: req.user, req: ownWrite(req), context: { [TITLE_RULE_SAVE]: save }, depth: 0 })) as unknown as CreatorDoc
      const rule = (saved.titleRules ?? []).find((r) => typeof r.pattern === 'string' && patternKey(r.pattern) === key)
      if (!rule) throw new APIError('The rule wasn’t saved. Try again.', 409, undefined, true)
      return { rule: { id: String(rule.id), pattern: String(rule.pattern), enabled: rule.enabled !== false }, added: save.added === true }
    } catch (error) {
      if (!isWriteConflict(error)) throw error
      if (attempt >= SAVE_ATTEMPTS) throw new APIError('Someone else changed this creator at the same moment. Try again.', 409, undefined, true)
      await new Promise((r) => setTimeout(r, 5 + Math.floor(Math.random() * 20 * attempt)))
    }
  }
}
