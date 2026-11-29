import { APIError, Forbidden, NotFound, type Payload, type PayloadRequest } from 'payload'

import { curateSites, holds, idOf, isAdmin } from './access.js'
import { liftProblem, MAX_TITLE_RULES, ownContext, TITLE_MATCH, type TitleMatchContext } from './collections.js'
import { AlreadyDecided, NotLiftable } from './errors.js'
import { logRuleUse } from './ruleLog.js'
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

/** The creator, when the person may curate its site. */
async function creatorFor(o: ResolvedOptions, payload: Payload, req: PayloadRequest, id: unknown): Promise<CreatorDoc> {
  if (!o.titleRules.enabled) throw new NotFound(req?.t)
  if (!req?.user) throw new APIError('Sign in first.', 401, undefined, true)
  const admin = await isAdmin(o, req)
  const sites = admin ? [] : await curateSites(o, req)
  if (!admin && !sites.length) throw new Forbidden(req.t)
  const creator = typeof id === 'string' && id ? ((await payload.findByID({ collection: o.collections.creators, id, depth: 0, overrideAccess: true, disableErrors: true, req })) as CreatorDoc | null) : null
  if (!creator) throw new NotFound(req.t)
  if (!admin && !holds(o, sites, o.scope.field ? creator[o.scope.field] : null)) throw new NotFound(req.t)
  return creator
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
    select: { title: true, publishedAt: true, hiddenReason: true, choice: true, locked: true, shown: true, source: true, unavailable: true, creator: true, ...(field ? { [field]: true } : {}) } as never,
  })
  return (docs as unknown as Candidate[]).map((d) => ({ ...d, id: String(d.id) }))
}

/** POST /api/<creators>/:id/title-matches with `{ "pattern": "…" }`. */
export async function titleMatches(payload: Payload, args: { req: PayloadRequest; creator: string; pattern: unknown }): Promise<TitleMatchPreview> {
  const o = optionsOf(payload)
  const creator = await creatorFor(o, payload, args.req, args.creator)
  const { clean, match } = matcherOf(args.pattern)
  const m = { creator: String(creator.id), site: o.scope.field ? creator[o.scope.field] : null, match }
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
  const creator = await creatorFor(o, payload, req, args.creator)
  const { clean, match } = matcherOf(args.pattern)
  if (!Array.isArray(args.ids) || !args.ids.length || args.ids.length > PREVIEW_LIMIT || !args.ids.every((x) => typeof x === 'string' && x.length > 0 && x.length < 100))
    throw bad(`Send the IDs to show: 1 to ${PREVIEW_LIMIT} video IDs.`)
  const ids = [...new Set(args.ids as string[])]
  let rule: string | null = null
  if (args.rule !== undefined && args.rule !== null) {
    const saved = (creator.titleRules ?? []).find((r) => r.id && r.id === args.rule)
    if (!saved) throw bad('That rule isn’t one of this creator’s title rules.')
    rule = String(saved.id)
  }
  const field = o.scope.field
  const { totalDocs } = await payload.count({ collection: o.collections.videos, where: { and: [{ id: { in: ids } }, { creator: { equals: creator.id } }, ...(field ? [{ [field]: { equals: idOf(creator[field]) } }] : [])] }, overrideAccess: true, req })
  if (totalDocs !== ids.length) throw bad('Every video must be one of this creator’s. Nothing was shown.')
  const at = new Date().toISOString()
  const context: TitleMatchContext = { creator: String(creator.id), site: field ? creator[field] : null, pattern: clean, rule, at, match }
  const result: ShowMatchesResult = { pattern: clean, shown: 0, refused: [] }
  for (const id of ids) {
    try {
      await payload.update({ collection: o.collections.videos, id, data: { choice: 'show' } as never, overrideAccess: false, user: req.user, req: ownContext(req), context: { [TITLE_MATCH]: context }, depth: 0 })
      result.shown++
      await logRuleUse(payload, { video: id, creator: String(creator.id), pattern: clean, rule, by: 'curator', user: idOf(req.user), req })
    } catch (error) {
      if (error instanceof NotLiftable) result.refused.push({ id, reason: error.message })
      else if (error instanceof AlreadyDecided) result.refused.push({ id, reason: 'Another curator holds it.' })
      else throw error
    }
  }
  return result
}

/** POST /api/<creators>/:id/title-rules with `{ "pattern": "…" }`: saves a rule, on, or turns an old one back on. */
export async function saveTitleRule(payload: Payload, args: { req: PayloadRequest; creator: string; pattern: unknown }): Promise<SavedTitleRule> {
  const o = optionsOf(payload)
  const { req } = args
  const creator = await creatorFor(o, payload, req, args.creator)
  const { clean } = matcherOf(args.pattern)
  const key = patternKey(clean)
  const rows = (creator.titleRules ?? []).map((r) => ({ ...r }))
  const same = rows.find((r) => typeof r.pattern === 'string' && patternKey(r.pattern) === key)
  if (same) same.enabled = true
  else if (rows.length >= MAX_TITLE_RULES) throw bad(`A creator can have at most ${MAX_TITLE_RULES} title rules. Turn one off or remove one first.`)
  else rows.push({ pattern: clean, enabled: true })
  // Written by the server once the person is checked; the stamp hook takes `addedBy` and `addedAt` from this request.
  const saved = (await payload.update({ collection: o.collections.creators, id: creator.id, data: { titleRules: rows } as never, overrideAccess: true, user: req.user, req: ownContext(req), depth: 0 })) as unknown as CreatorDoc
  const rule = (saved.titleRules ?? []).find((r) => typeof r.pattern === 'string' && patternKey(r.pattern) === key)!
  return { rule: { id: String(rule.id), pattern: String(rule.pattern), enabled: rule.enabled !== false }, added: !same }
}
