/**
 * Title patterns, for showing a creator's hidden videos by their titles.
 *
 * Plain text matches anywhere in the title, ignoring case: `Live Q&A`. A `*` stands for any run of characters, so
 * `Ep. *` matches "Ep. 12: Setting up" and `Ep. * part 2` matches "Ep. 4 Making a frame, part 2". Spaces are squeezed to
 * one on both sides, and letters are compared in their Unicode NFKC form, so a title with a non-breaking space or
 * full-width letters still matches.
 *
 * The match runs left to right with `indexOf`, with no regular expressions, so no pattern can make it slow.
 */

export const MAX_PATTERN_LENGTH = 100
/** At least this many characters besides `*` and spaces, so a rule picks out a kind of video and not most of them. */
export const MIN_PATTERN_TEXT = 3
/** More `*` than this adds nothing a curator needs, and keeps patterns readable. */
export const MAX_WILDCARDS = 5
/** Anything longer is refused before it's normalized. */
const MAX_RAW_LENGTH = 1000

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()

/** The pattern as it's stored and shown: NFKC, trimmed, spaces squeezed, runs of `*` made one. */
export const cleanPattern = (pattern: string) =>
  String(pattern)
    .slice(0, MAX_RAW_LENGTH)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .replace(/\*+/g, '*')
    .trim()

/** The form two patterns are compared in, to keep one rule per pattern. */
export const patternKey = (pattern: string) => normalize(cleanPattern(pattern))

/** Why a pattern can't be used, in words for the curator, or null when it can. */
export function patternProblem(pattern: unknown): string | null {
  if (typeof pattern !== 'string' || !pattern.trim()) return 'Type part of a title, for example Live Q&A or Ep. *.'
  if (pattern.length > MAX_RAW_LENGTH) return `Keep the pattern under ${MAX_PATTERN_LENGTH} characters.`
  const clean = cleanPattern(pattern)
  if (clean.length > MAX_PATTERN_LENGTH) return `Keep the pattern under ${MAX_PATTERN_LENGTH} characters.`
  const text = clean.replace(/[*\s]/g, '')
  if (!text) return 'Type some text as well as *. A * on its own would match every video.'
  if ([...text].length < MIN_PATTERN_TEXT) return `Type at least ${MIN_PATTERN_TEXT} characters of the title, not counting * and spaces.`
  if ((clean.match(/\*/g) ?? []).length > MAX_WILDCARDS) return `Use at most ${MAX_WILDCARDS} * in one pattern.`
  return null
}

/** A matcher for one pattern. Throws on a pattern `patternProblem` refuses. */
export function titleMatcher(pattern: string): (title: string | null | undefined) => boolean {
  const problem = patternProblem(pattern)
  if (problem) throw new Error(problem)
  const parts = normalize(cleanPattern(pattern))
    .split('*')
    .filter(Boolean)
  return (title) => {
    if (!title) return false
    const text = normalize(String(title))
    let at = 0
    for (const part of parts) {
      const found = text.indexOf(part, at)
      if (found === -1) return false
      at = found + part.length
    }
    return true
  }
}

export type TitleRule = { id?: string | null; pattern?: string | null; enabled?: boolean | null }

/** The first rule that's on and matches the title, or null. A rule with a pattern that can't be used is skipped. */
export function ruleForTitle<R extends TitleRule>(title: string | null | undefined, rules: readonly R[] | null | undefined): R | null {
  for (const rule of rules ?? []) {
    if (rule.enabled === false || !rule.pattern || patternProblem(rule.pattern)) continue
    if (titleMatcher(rule.pattern)(title)) return rule
  }
  return null
}
