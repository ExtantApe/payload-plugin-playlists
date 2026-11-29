// A creator's short name. No Node imports and no hooks, so the server functions, the pages and a site's own components
// can all use it, and every place that shows a creator agrees.

/** The most characters a short name may have. */
export const SHORT_NAME_MAX = 40

export type NamedCreator = { name?: string | null; shortName?: string | null }

const clean = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** What tight spaces show: the short name when there is one, else the full name. */
export const creatorDisplayName = (creator?: NamedCreator | null): string => clean(creator?.shortName) || clean(creator?.name)

/** The full name when a different short name is shown, for hover text and screen readers. Otherwise null. */
export const creatorFullName = (creator?: NamedCreator | null): string | null => {
  const full = clean(creator?.name)
  const shown = creatorDisplayName(creator)
  return full && shown && full !== shown ? full : null
}
