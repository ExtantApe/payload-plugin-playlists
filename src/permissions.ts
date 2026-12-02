import type { Payload, PayloadRequest } from 'payload'

import { once, sitesFor } from './access.js'
import { ACTION_KEYS, DEFAULT_GRANTS, HOLDERS_MAX, isActionKey, POSITION_MAX, POSITION_PREFIX, type Grants, type Holder, type PlaylistsAction } from './actions.js'
import { hostReq } from './mark.js'
import type { ResolvedOptions, SiteId } from './types.js'

const isSite = (v: unknown): v is SiteId => (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v))
const plain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))

/**
 * Checks a stored or submitted settings value. Nothing stored (null or undefined) is fine and means the defaults. Every
 * key must be a grantable action, every holder `curate`, `edit` or `position:<name>`, with no repeats. With
 * `positionNames`, a position must also be one the host names.
 */
export function parseGrants(value: unknown, positionNames?: readonly string[] | null): { ok: true; grants: Grants } | { ok: false; problem: string } {
  if (value === null || value === undefined) return { ok: true, grants: {} }
  if (!plain(value)) return { ok: false, problem: 'The permissions must be an object with an entry for each action.' }
  const grants: Grants = {}
  for (const key of Object.keys(value)) {
    if (!isActionKey(key)) return { ok: false, problem: 'The permissions name an action that isn’t on the list.' }
    const list = value[key]
    if (!Array.isArray(list) || list.length > HOLDERS_MAX) return { ok: false, problem: `“${key}” must be a list of who may do it.` }
    const seen = new Set<string>()
    for (const holder of list) {
      if (typeof holder !== 'string' || seen.has(holder)) return { ok: false, problem: `“${key}” lists a holder twice or in the wrong form.` }
      seen.add(holder)
      if (holder === 'curate' || holder === 'edit') continue
      const name = holder.startsWith(POSITION_PREFIX) ? holder.slice(POSITION_PREFIX.length) : ''
      // eslint-disable-next-line no-control-regex
      if (!name || name.length > POSITION_MAX || /[\u0000-\u001f]/.test(name) || name !== name.trim()) return { ok: false, problem: `“${key}” lists someone who isn’t curators, editors or a position.` }
      if (positionNames && !positionNames.includes(name)) return { ok: false, problem: `“${key}” names a position the site doesn’t have: ${name}.` }
    }
    grants[key] = [...list]
  }
  return { ok: true, grants }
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
  payload.logger?.warn?.(`Playlists: the permissions record ${id} ${why}, so that site uses the default rules.`)
}

type Settings = Map<string, Grants>

/**
 * Every site's saved settings, read once per request with access off. Anything wrong falls back to the defaults for the
 * site it concerns: a record that fails validation, two records for one site, a record with no site, or a read that
 * fails (every site). The defaults are the plugin's original rules, so a broken setting never gives more than they do.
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
      warnOnce(payload, 'read', 'couldn’t be read')
      return out
    }
    const dropped = new Set<string>()
    for (const doc of docs) {
      const raw = o.scope.field ? doc[o.scope.field] : ''
      const site = raw === '' ? '' : raw && typeof raw === 'object' ? String((raw as { id?: unknown }).id ?? '') : raw === undefined || raw === null ? '' : String(raw)
      const id = String(doc.id)
      if (o.scope.field && !site) {
        warnOnce(payload, id, 'has no site')
        continue
      }
      const parsed = parseGrants(doc.grants)
      if (!parsed.ok) {
        warnOnce(payload, id, 'is invalid')
        dropped.add(site)
        continue
      }
      if (out.has(site) || dropped.has(site)) {
        warnOnce(payload, id, 'is a second record for its site')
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
export const holdersOn = (settings: Settings, o: ResolvedOptions, site: SiteId | null, action: PlaylistsAction): readonly Holder[] => settings.get(o.scope.field ? String(site) : '')?.[action] ?? DEFAULT_GRANTS[action]

/**
 * The sites where a person may do `action`: for each holder the site's settings name for it, the sites the host says
 * the person holds that role or position on, kept only where that site's own settings name that holder. A site's
 * settings never reach another site, and a holder the person isn't gets nothing. Admins are for the caller to handle.
 */
export function actionSites(o: ResolvedOptions, req: PayloadRequest, action: PlaylistsAction): Promise<SiteId[]> {
  if (!ACTION_KEYS.includes(action)) return Promise.resolve([])
  return once(req, `action:${action}`, async (r) => {
    const settings = await settingsOf(o, req)
    const holders = new Set<Holder>(DEFAULT_GRANTS[action])
    for (const g of settings.values()) for (const h of g[action] ?? []) holders.add(h)
    const out = new Map<string, SiteId>()
    for (const holder of holders) {
      for (const site of await holderSites(o, r, holder)) if (holdersOn(settings, o, site, action).includes(holder)) out.set(String(site), site)
    }
    return [...out.values()]
  })
}
