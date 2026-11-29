import type { Where } from 'payload'

import type { Option, ResolvedOptions } from './types.js'

/**
 * The tabs of the video grid. The first tab is the grid with no kind chosen: the Featured kinds when the site names
 * some, and otherwise every video except the kinds that have a tab to themselves. After it comes one tab per shown
 * kind, then one per own-tab kind. No Payload calls here: `listVideos` reads through these as a visitor.
 */

/** Why a video of a suggested kind is hidden until a curator decides. Stored in `hiddenReason`; the review queue reads it. */
export const suggestedReason = (kind: string): string => `Suggested: ${kind}`

/** The tabs after the first: the shown kinds in the order of `kinds`, then the own-tab kinds. */
export function tabsOf(o: Pick<ResolvedOptions, 'kinds' | 'shownKinds' | 'ownTabKinds'>): Option[] {
  const shown = o.kinds.filter((k) => o.shownKinds.includes(k.value))
  const own = o.kinds.filter((k) => o.ownTabKinds.includes(k.value) && !o.shownKinds.includes(k.value))
  return [...shown, ...own]
}

/**
 * What a tab asks of the videos, on top of what a visitor may see. A kind: exactly that kind. No kind, the first tab:
 * the Featured kinds when the site names some, and otherwise everything but the own-tab kinds. With neither set it
 * asks nothing, so the grid is every video a visitor may see.
 */
export function tabWhere(o: Pick<ResolvedOptions, 'featuredKinds' | 'ownTabKinds'>, kind?: string | null): Where {
  if (kind) return { kind: { equals: kind } }
  if (o.featuredKinds.length) return { kind: { in: [...o.featuredKinds] } }
  if (o.ownTabKinds.length) return { or: [{ kind: { not_in: [...o.ownTabKinds] } }, { kind: { exists: false } }] }
  return {}
}
