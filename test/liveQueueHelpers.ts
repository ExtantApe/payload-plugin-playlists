import type { Payload, PayloadRequest } from 'payload'

import type { Person } from './harness.js'

/** A request as a signed-in person, for the plugin's own functions. */
export const reqOf = (payload: Payload, p: Person) => ({ user: p, payload, context: {} }) as unknown as PayloadRequest

import { optionsOf } from '../src/sync.js'

/** Runs `fn` with the live option, the shown kinds or the suggested kinds changed in place, then puts them back. */
export async function withOpts<T>(
  payload: Payload,
  patch: { live?: { kinds: string[]; scope: 'shows' | 'all' } | null; shownKinds?: string[]; suggestedKinds?: string[] },
  fn: () => Promise<T>,
): Promise<T> {
  const o = optionsOf(payload)
  const before = { liveOpt: o.liveOpt, shownKinds: o.shownKinds, suggestedKinds: o.suggestedKinds }
  if ('live' in patch) o.liveOpt = patch.live ?? null
  if (patch.shownKinds) o.shownKinds = patch.shownKinds
  if (patch.suggestedKinds) o.suggestedKinds = patch.suggestedKinds
  try {
    return await fn()
  } finally {
    o.liveOpt = before.liveOpt
    o.shownKinds = before.shownKinds
    o.suggestedKinds = before.suggestedKinds
  }
}
