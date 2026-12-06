import type { Payload, PayloadRequest } from 'payload'

import { once, sitesFor } from './access.js'
import { ACTION_KEYS, DEFAULT_GRANTS, HOLDERS_MAX, isActionKey, POSITION_MAX, POSITION_PREFIX, type Grants, type Holder, type PlaylistsAction } from './actions.js'
import { hostReq } from './mark.js'
import type { ResolvedOptions, SiteId } from './types.js'

const isSite = (v: unknown): v is SiteId => (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v))
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))

/** Why one action's list of holders isn't valid, or null when it is. */
function holdersProblem(key: string, list: unknown, positionNames?: readonly string[] | null): string | null {
  if (!Array.isArray(list) || list.length > HOLDERS_MAX) return `“${key}” must be a list of who may do it.`
  const seen = new Set<string>()
  for (const holder of list) {
    if (typeof holder !== 'string' || seen.has(holder)) return `“${key}” lists a holder twice or in the wrong form.`
    seen.add(holder)
    if (holder === 'curate' || holder === 'edit') continue
    const name = holder.startsWith(POSITION_PREFIX) ? holder.slice(POSITION_PREFIX.length) : ''
    // eslint-disable-next-line no-control-regex
    if (!name || name.length > POSITION_MAX || /[\u0000-\u001f]/.test(name) || name !== name.trim()) return `“${key}” lists someone who isn’t curators, editors or a position.`
    if (positionNames && !positionNames.includes(name)) return `“${key}” names a position the site doesn’t have: ${name}.`
  }
  return null
}

/**
 * Checks a submitted settings value, for a save. Nothing stored (null or undefined) is fine and means the defaults.
 * Every key must be a grantable action, every holder `curate`, `edit` or `position:<name>`, with no repeats. With
 * `positionNames`, a position must also be one the host names.
 */
export function parseGrants(value: unknown, positionNames?: readonly string[] | null): { ok: true; grants: Grants } | { ok: false; problem: string } {
  if (value === null || value === undefined) return { ok: true, grants: {} }
  if (!plain(value)) return { ok: false, problem: 'The permissions must be an object with an entry for each action.' }
  const grants: Grants = {}
  for (const key of Object.keys(value)) {
    if (!isActionKey(key)) return { ok: false, problem: 'The permissions name an action that isn’t on the list.' }
    const problem = holdersProblem(key, value[key], positionNames)
    if (problem) return { ok: false, problem }
    grants[key] = [...(value[key] as Holder[])]
  }
  return { ok: true, grants }
}

/**
 * Reads a stored settings value, for a check. It keeps everything in the record that is valid, so one bad entry
 * doesn't put the rest of a site's settings back on the defaults:
 *
 * - a key that isn't an action on the list is skipped (`skipped`), and every action that is on the list keeps what the
 *   record says for it;
 * - an action whose entry isn't a valid list of holders goes to admins only (`closed`), since what the site meant
 *   for it can't be known;
 * - an action the record doesn't name keeps its default, which is how an action added in a later version starts.
 *
 * A value that isn't an object at all can't be read (`ok: false`).
 */
export function readGrants(value: unknown): { ok: true; grants: Grants; skipped: number; closed: PlaylistsAction[] } | { ok: false } {
  if (value === null || value === undefined) return { ok: true, grants: {}, skipped: 0, closed: [] }
  if (!plain(value)) return { ok: false }
  const grants: Grants = {}
  const closed: PlaylistsAction[] = []
  let skipped = 0
  for (const key of Object.keys(value)) {
    if (!isActionKey(key)) {
      skipped++
      continue
    }
    if (holdersProblem(key, value[key])) {
      grants[key] = []
      closed.push(key)
    } else grants[key] = [...(value[key] as Holder[])]
  }
  return { ok: true, grants, skipped, closed }
}

/** The position names the host offers, or none. A throw is none. */
export async function positionNames(o: ResolvedOptions, payload: Payload): Promise<string[]> {
  const names = o.scope.positions?.names
  try {
    const list = typeof names === 'function' ? await names(payload) : names
    return Array.isArray(list) ? [...new Set(list.filter((n): n is string => typeof n === 'string' && n.length > 0))] : []
  } catch {
    return []
  }
}

const logged = new WeakMap<object, Set<string>>()
function warnOnce(payload: Payload | undefined, id: string, why: string): void {
  if (!payload) return
  let seen = logged.get(payload)
  if (!seen) logged.set(payload, (seen = new Set()))
  const key = `${id}:${why}`
  if (seen.has(key)) return
  seen.add(key)
  payload.logger?.warn?.(`Playlists: the permissions record ${id} ${why}.`)
}

type Settings = Map<string, Grants>
/** Settings whose read failed: no site's holders are known, so only admins may do any action. */
const unreadable = new WeakSet<object>()

/**
 * Every site's saved settings, read once per request with access off (see `readGrants` for a record with a bad
 * entry). A site falls back to the defaults when its record's value isn't an object, when it has two records, or when
 * a record with no site applies to none. The defaults are the plugin's original rules, so
 * these never give more than the plugin gave before settings existed. They can give more than a site's own narrower
 * settings did, which is why a record is read entry by entry and a second record is refused by a unique index.
 */
async function settingsOf(o: ResolvedOptions, req: PayloadRequest): Promise<Settings> {
  return once(req, 'permissions', async (r) => {
    const out: Settings = new Map()
    const payload = r?.payload
    if (!payload) return out
    let docs: Record<string, unknown>[]
    try {
      const field = o.scope.field
      const found = await payload.find({ collection: o.collections.permissions as never, depth: 0, pagination: false, overrideAccess: true, select: { grants: true, ...(field ? { [field]: true } : {}) } as never, req: hostReq(r) })
      docs = found.docs as unknown as Record<string, unknown>[]
    } catch {
      warnOnce(payload, 'read', 'couldn’t be read, so only admins may do any action until it can')
      unreadable.add(out)
      return out
    }
    const dropped = new Set<string>()
    for (const doc of docs) {
      const raw = o.scope.field ? doc[o.scope.field] : ''
      const site = raw === '' ? '' : raw && typeof raw === 'object' ? String((raw as { id?: unknown }).id ?? '') : raw === undefined || raw === null ? '' : String(raw)
      const id = String(doc.id)
      if (o.scope.field && !site) {
        warnOnce(payload, id, 'has no site, so it applies to no site')
        continue
      }
      const parsed = readGrants(doc.grants)
      if (!parsed.ok) {
        warnOnce(payload, id, 'isn’t an object of actions, so that site uses the default rules')
        dropped.add(site)
        continue
      }
      if (parsed.skipped) warnOnce(payload, id, 'names an action that isn’t on the list, which is skipped')
      if (parsed.closed.length) warnOnce(payload, id, `has an entry that isn’t a valid list of holders (${parsed.closed.join(', ')}), so only admins may do that on its site`)
      if (out.has(site) || dropped.has(site)) {
        warnOnce(payload, id, 'is a second record for its site, so that site uses the default rules')
        out.delete(site)
        dropped.add(site)
        continue
      }
      out.set(site, parsed.grants)
    }
    return out
  })
}

/** The sites where this person holds a position. Anything but an array of ids, or a throw, is none. */
async function positionSites(o: ResolvedOptions, req: PayloadRequest, name: string): Promise<SiteId[]> {
  const fn = o.scope.positions?.sitesFor
  if (typeof fn !== 'function' || !req?.user) return []
  try {
    const list = await fn(hostReq(req), name)
    return Array.isArray(list) ? list.filter(isSite) : []
  } catch {
    return []
  }
}

const holderSites = (o: ResolvedOptions, req: PayloadRequest, holder: Holder): Promise<SiteId[]> =>
  once(req, `holder:${holder}`, (r) => (holder === 'curate' || holder === 'edit' ? sitesFor(o, r, holder) : holder.startsWith(POSITION_PREFIX) ? positionSites(o, r, holder.slice(POSITION_PREFIX.length)) : Promise.resolve([])))

/** Who holds `action` on a site: the site's own setting, or else the default. */
export const holdersOn = (settings: Settings, o: ResolvedOptions, site: SiteId | null, action: PlaylistsAction): readonly Holder[] => unreadable.has(settings) ? [] : settings.get(o.scope.field ? String(site) : '')?.[action] ?? DEFAULT_GRANTS[action]

/**
 * The sites where a person may do `action`: for each holder the site's settings name for it, the sites the host says
 * the person holds that role or position on, kept only where that site's own settings name that holder. A site's
 * settings never reach another site, and a holder the person isn't gets nothing. Admins are for the caller to handle.
 */
export function actionSites(o: ResolvedOptions, req: PayloadRequest, action: PlaylistsAction): Promise<SiteId[]> {
  if (!ACTION_KEYS.includes(action)) return Promise.resolve([])
  return once(req, `action:${action}`, async (r) => {
    const settings = await settingsOf(o, req)
    if (unreadable.has(settings)) return []
    const holders = new Set<Holder>(DEFAULT_GRANTS[action])
    for (const g of settings.values()) for (const h of g[action] ?? []) holders.add(h)
    const out = new Map<string, SiteId>()
    for (const holder of holders) {
      for (const site of await holderSites(o, r, holder)) if (holdersOn(settings, o, site, action).includes(holder)) out.set(String(site), site)
    }
    return [...out.values()]
  })
}
