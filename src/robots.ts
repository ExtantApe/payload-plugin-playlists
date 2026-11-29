import type { SafeGet } from './safeFetch.js'

/**
 * robots.txt for the reads made for podcasts and shows: a show's feed, the directory lookup and every cover image.
 * Each host's robots.txt is read once per sync run, with the same reader and limits as the reads it guards (https,
 * public addresses, no redirects, 5 seconds, 512 KB counted as it arrives).
 *
 * - A 200 is followed: the group for this reader's name if there is one, else the `*` group. The longest matching
 *   rule wins, and Allow wins a tie. `*` and a closing `$` work as in RFC 9309. No rule that matches means allowed.
 * - A 404 or 410 means the host has no robots.txt, so reading is allowed.
 * - Anything else (a 5xx, another 4xx, a redirect, a time-out, a network error, a private address, a file over the cap)
 *   means it can't be read, and every read from that host is refused for the rest of the run.
 */

export const ROBOTS_AGENT = 'payload-plugin-playlists'
export const ROBOTS_BYTES = 512 * 1024
/** Statuses that mean there's no robots.txt. */
const MISSING = [404, 410]

export type RobotsRule = { allow: boolean; path: string }

/** The rules that apply to `agent`, from a robots.txt file. */
export function robotsRules(text: string, agent = ROBOTS_AGENT): RobotsRule[] {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = []
  let current: (typeof groups)[number] | null = null
  let afterAgent = false
  for (const raw of String(text).split(/\r\n|\r|\n/)) {
    const m = /^\s*([A-Za-z-]+)\s*:\s*(.*)$/.exec(raw.replace(/#.*$/, ''))
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const value = m[2]!.trim()
    if (key === 'user-agent') {
      if (!current || !afterAgent) groups.push((current = { agents: [], rules: [] }))
      current.agents.push(value.toLowerCase())
      afterAgent = true
      continue
    }
    afterAgent = false
    // An empty Disallow allows everything, which is the same as no rule.
    if (current && (key === 'allow' || key === 'disallow') && value) current.rules.push({ allow: key === 'allow', path: value })
  }
  const name = agent.toLowerCase()
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && a !== '' && name.startsWith(a)))
  return (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules)
}

/** Whether a rule's path matches: plain text from the start, `*` for any run of characters, `$` at the end for the end. */
export function ruleMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split('*')
  if (!path.startsWith(parts[0]!)) return false
  let at = parts[0]!.length
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!
    if (anchored && i === parts.length - 1) return path.length - part.length >= at && path.endsWith(part)
    const found = path.indexOf(part, at)
    if (found < 0) return false
    at = found + part.length
  }
  return anchored ? at === path.length : true
}

/** Whether `path` (with its query) may be read under these rules. */
export function robotsAllow(rules: RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null
  for (const r of rules) {
    if (!ruleMatches(r.path, path)) continue
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r
  }
  return best ? best.allow : true
}

/** A reader that reads each host's robots.txt first, once, and refuses what it doesn't allow. One per sync run. */
export function robotsGate(get: SafeGet): SafeGet {
  const hosts = new Map<string, Promise<RobotsRule[] | null>>()
  const rulesOf = (origin: string) => {
    let rules = hosts.get(origin)
    if (!rules) {
      rules = get(`${origin}/robots.txt`, { maxBytes: ROBOTS_BYTES, answerStatuses: MISSING, allowEmpty: true })
        .then((res) => (!res ? null : MISSING.includes(res.status) ? [] : robotsRules(res.data.toString('utf8'))))
        .catch(() => null)
      hosts.set(origin, rules)
    }
    return rules
  }
  return async (url, options) => {
    let u: URL
    try {
      u = new URL(url)
    } catch {
      return null
    }
    const rules = await rulesOf(u.origin)
    if (!rules || !robotsAllow(rules, `${u.pathname}${u.search}`)) return null
    return get(url, options)
  }
}
