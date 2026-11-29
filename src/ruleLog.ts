import type { Payload, PayloadRequest } from 'payload'

import { ownContext } from './collections.js'

export type RuleUse = { video: string; creator: string; pattern: string; rule: string | null; by: 'sync' | 'curator'; user: string | null; req?: PayloadRequest }

/**
 * One line in the rule log: which video, which pattern or saved rule, and who showed it (the sync, or a person). Written
 * by the server only, on a request of its own so nothing in it reaches the caller's request.
 */
export async function logRuleUse(payload: Payload, use: RuleUse): Promise<void> {
  const o = (payload.config.custom as { playlists: { collections: { ruleLog: string } } }).playlists
  const { req, ...line } = use
  await payload.create({ collection: o.collections.ruleLog, data: line as never, overrideAccess: true, depth: 0, ...(req ? { req: ownContext(req) } : {}) })
}
