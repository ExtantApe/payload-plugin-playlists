import { APIError, isolateObjectProperty, isValidID, type Payload, type PayloadRequest } from 'payload'

export type RuleUse = { video: string; creator: string; pattern: string; rule: string | null; by: 'sync' | 'curator'; user: string | null; req?: PayloadRequest }

/** Whether `id` has the form of a record ID for the collection, so a lookup with it can't fail on its form. */
export function validRecordId(payload: Payload, slug: string, id: unknown): id is string {
  if (typeof id !== 'string' || !id || id.length >= 100) return false
  const custom = (payload.collections?.[slug] as { customIDType?: 'number' | 'text' } | undefined)?.customIDType
  const db = payload.db as { name?: string; defaultIDType?: 'number' | 'text' }
  const type = custom ?? (db.name === 'mongoose' ? 'ObjectID' : (db.defaultIDType ?? 'text'))
  if (type === 'number') return /^\d{1,15}$/.test(id)
  return isValidID(id, type)
}

const refused = () => new APIError('The rule log takes only a video of that creator that a title pattern or rule showed. Nothing was written.', 400, undefined, true)

/**
 * A copy of the request for one of the log's reads or writes: a fresh context of its own, and the request's own
 * transaction, when it has one.
 */
function logReq(req: PayloadRequest): PayloadRequest {
  const own = isolateObjectProperty(req, 'context')
  ;(own as { context: unknown }).context = {}
  return own
}

const idText = (v: unknown): string | null => (v && typeof v === 'object' ? String((v as { id: unknown }).id) : v || v === 0 ? String(v) : null)

/**
 * One line in the rule log: which video, which pattern or saved rule, and who showed it (the sync, or a person).
 *
 * The line is written in the transaction of `req`, when it has one, so it is saved or rolled back with the show it
 * records: pass the request whose transaction made the show. Before writing, the video is read through that same
 * request, and the line is refused (a 400, with nothing written) unless the video exists, belongs to `creator`, the
 * creator exists, and the video records this show (`shownByRule` with the same pattern and rule). It resolves only once
 * the line is saved, and rejects when it isn't. As with any Payload write, a line that fails inside a transaction rolls
 * that transaction back.
 */
export async function logRuleUse(payload: Payload, use: RuleUse): Promise<void> {
  const o = (payload.config.custom as { playlists: { collections: { ruleLog: string; videos: string; creators: string } } }).playlists
  const { req, ...line } = use
  const { videos, creators, ruleLog } = o.collections
  if (!validRecordId(payload, videos, line.video) || !validRecordId(payload, creators, line.creator)) throw refused()
  if (typeof line.pattern !== 'string' || !line.pattern || (line.rule !== null && typeof line.rule !== 'string')) throw refused()
  if ((line.by !== 'sync' && line.by !== 'curator') || (line.user !== null && typeof line.user !== 'string')) throw refused()
  const via = req ? { req: logReq(req) } : {}
  const video = (await payload.findByID({ collection: videos as never, id: line.video, depth: 0, overrideAccess: true, disableErrors: true, select: { creator: true, shownByRule: true } as never, ...via })) as {
    creator?: unknown
    shownByRule?: { pattern?: unknown; rule?: unknown } | null
  } | null
  if (!video || idText(video.creator) !== line.creator) throw refused()
  const by = video.shownByRule
  if (!by || by.pattern !== line.pattern || (by.rule ?? null) !== (line.rule ?? null)) throw refused()
  const creator = await payload.findByID({ collection: creators as never, id: line.creator, depth: 0, overrideAccess: true, disableErrors: true, ...via })
  if (!creator) throw refused()
  await payload.create({ collection: ruleLog, data: line as never, overrideAccess: true, depth: 0, ...(req ? { req: logReq(req) } : {}) })
}
