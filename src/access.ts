import { Forbidden, isolateObjectProperty, type Access, type CollectionBeforeOperationHook, type FieldAccess, type Payload, type PayloadRequest, type Where } from 'payload'

import { closeMarkAfter, closeMarkOnRead, closedForHost, hostReq, markOf, READS_MARK, scopedByGuard, userIdentity, withMark } from './mark.js'
import { unwrapHook } from './unwrapHook.js'
import { noCopy } from './noCopy.js'
import { resolvePath, pathContext, segmentsOf } from './queryPaths.js'
import { shapeGuard } from './shape.js'
import { hiddenPlaylists, hiddenShowsWhere } from './shows.js'
import { actionSites } from './permissions.js'
import type { PlaylistsAction } from './actions.js'
import type { ResolvedOptions, SiteId } from './types.js'

/**
 * Only an answer of exactly `true` passes. Anything else is a no: `false`, a truthy value such as `1`, `'true'` or
 * `{}`, a promise of one of those, and an error thrown or rejected (so a broken check refuses, never a 500).
 */
export async function exactlyTrue(check: () => unknown): Promise<boolean> {
  try {
    return (await check()) === true
  } catch {
    return false
  }
}

const isSite = (v: unknown): v is SiteId => (typeof v === 'string' && v.length > 0) || (typeof v === 'number' && Number.isFinite(v))

/** The sites a person holds a role on. Anything but an array of ids, or a throw, is none. */
export async function sitesFor(o: ResolvedOptions, req: PayloadRequest, role: 'curate' | 'edit'): Promise<SiteId[]> {
  try {
    const list = await o.scope.sitesFor(hostReq(req), role)
    return Array.isArray(list) ? list.filter(isSite) : []
  } catch {
    return []
  }
}

/** The visitor's site, or null. Anything but a string or a number, or a throw, is null. */
export async function siteOf(o: ResolvedOptions, req: PayloadRequest): Promise<SiteId | null> {
  if (typeof o.scope.ofRequest !== 'function') return null
  try {
    const site = await o.scope.ofRequest(hostReq(req))
    return isSite(site) ? site : null
  } catch {
    return null
  }
}

type Answers = Map<string, Promise<unknown>>
/** A request's answers: for each signed-in user object, and for signed out, kept apart. */
type RequestAnswers = { people: WeakMap<object, Answers>; signedOut: Answers }
const memo = new WeakMap<object, RequestAnswers>()

const ANSWERS = Symbol('playlists.requestAnswers')
// What a request's answers are kept under: one object for the request and every copy made of it. The query guard's
// marked copy and the copies Payload makes while it checks a query's paths read this from the request they were made
// from, so they share its answers and nothing is worked out twice. Who the person is, which sites they hold and what
// a site's settings say don't depend on the copy. A request that can't take the key keeps answers of its own.
function answersKey(req: object): object {
  const holder = req as Record<symbol, unknown>
  const known = holder[ANSWERS]
  if (known && typeof known === 'object') return known
  const key = {}
  try {
    holder[ANSWERS] = key
  } catch {
    return req
  }
  return holder[ANSWERS] === key ? key : req
}

/** A copy of the request whose user stays `user`, whatever is later set on the request itself. */
function pinned(req: PayloadRequest, user: unknown): PayloadRequest {
  const copy = isolateObjectProperty(req, 'user')
  ;(copy as { user: unknown }).user = user
  return copy
}

/**
 * One answer per request and person for each question: field access asks for every field of every record. An answer
 * belongs to the request and the user it was worked out for, the user object and its collection and ID alike, so host
 * code that hands the same request to another user, or signs it out, gets fresh answers. Signed out keeps answers of
 * its own. A user that isn't an object is never remembered. `fn` is handed a copy of the request that keeps the user
 * the answer is stored under, and must read the user (and hand a request to host code) only through it, so an answer is
 * worked out wholly for that user even if the request's user changes while it runs.
 */
export function once<T>(req: PayloadRequest, key: string, fn: (req: PayloadRequest) => Promise<T>): Promise<T> {
  if (!req || typeof req !== 'object') return fn(req)
  const user = (req as { user?: unknown }).user
  const own = pinned(req, user)
  if (user !== null && user !== undefined && typeof user !== 'object') return fn(own)
  const root = answersKey(req)
  let r = memo.get(root)
  if (!r) memo.set(root, (r = { people: new WeakMap(), signedOut: new Map() }))
  let m: Answers
  let full = key
  if (user) {
    m = r.people.get(user) ?? new Map()
    r.people.set(user, m)
    full = `${userIdentity(user)}|${key}`
  } else m = r.signedOut
  if (!m.has(full)) m.set(full, fn(own))
  return m.get(full) as Promise<T>
}

export const isAdmin = (o: ResolvedOptions, req: PayloadRequest) => once(req, 'admin', (r) => exactlyTrue(() => o.scope.isAdmin(hostReq(r))))

/**
 * The sites where a person may do one staff action: the holders the site's own settings name for it (or the defaults,
 * which are the plugin's original rules), each asked for their sites. Admins are handled by the caller.
 */
export { actionSites } from './permissions.js'

/** Where a person's sites are: a list of sites as a query, `true` without scope, false when they hold none. */
function onSites(o: ResolvedOptions, sites: SiteId[]): Where | boolean {
  if (!sites.length) return false
  if (!o.scope.field) return true
  return { [o.scope.field]: { in: sites } }
}

/** True when `site` is one of `sites` (or there's no scope and the list isn't empty). */
export const holds = (o: ResolvedOptions, sites: SiteId[], site: unknown): boolean =>
  sites.length > 0 && (!o.scope.field || sites.some((s) => String(s) === String(idOf(site))))

export const idOf = (v: unknown): string | null => (v && typeof v === 'object' ? String((v as { id: unknown }).id) : v || v === 0 ? String(v) : null)

/** Combine a list of access answers with OR, dropping refusals. */
function anyOf(parts: (Where | boolean)[]): Where | boolean {
  if (parts.some((p) => p === true)) return true
  const wheres = parts.filter((p): p is Where => typeof p === 'object' && p !== null)
  if (!wheres.length) return false
  return wheres.length === 1 ? wheres[0]! : { or: wheres }
}

/**
 * What the public may read, for a site (or every site without scope). Visitors and signed-in people with no role on
 * the site get only this. Fails closed: with scope and no site, nothing.
 */
async function publicPart(o: ResolvedOptions, req: PayloadRequest, visible: Where[], viaCreator = false): Promise<Where | false> {
  if (!o.scope.field) return { and: visible }
  const site = await siteOf(o, req)
  if (site === null) return false
  // A video shows on a site only when its creator is of that site too.
  const creatorSite: Where[] = viaCreator ? [{ [`creator.${o.scope.field}`]: { equals: site } }] : []
  return { and: [...visible, { [o.scope.field]: { equals: site } }, ...creatorSite] }
}

/** Creators the public may see: listed and not asked to be left out. */
export const publicCreatorWhere = (): Where[] => [{ listed: { equals: true } }, { doNotFeature: { not_equals: true } }]

/**
 * Videos the public may see: shown, not gone, from a listed creator who hasn't asked to be left out, and either a
 * curator's "Always show", a creator whose videos show by the rules, or a title rule the sync applied while title rules
 * are on. A missing or unknown curation counts as
 * "picked", so it never passes on its own.
 */
export function publicVideoWhere(o: ResolvedOptions): Where[] {
  const byRules: Where =
    o.curationLevel === 'creator' ? { and: [{ curation: { equals: 'rules' } }, { 'creator.videosDefault': { equals: 'rules' } }] } : { curation: { equals: 'rules' } }
  return [
    { shown: { equals: true } },
    { unavailable: { not_equals: true } },
    { 'creator.listed': { equals: true } },
    { 'creator.doNotFeature': { not_equals: true } },
    // A title rule's show counts only while title rules are on; turning them off hides those videos again.
    { or: [{ choice: { equals: 'show' } }, byRules, ...(o.titleRules?.enabled === false ? [] : [{ and: [{ ruleShown: { equals: true } }, { passedRules: { equals: true } }, { source: { equals: 'api' } }] }])] },
  ]
}

export function readCreators(o: ResolvedOptions): Access {
  return async ({ req }) => {
    if (await isAdmin(o, req)) return true
    return anyOf([await publicPart(o, req, publicCreatorWhere()), onSites(o, await actionSites(o, req, 'creators.read'))])
  }
}

/**
 * Every video the public may read on one site (`site` is ignored without scope): `publicVideoWhere`, without the
 * episodes of the site's hidden podcasts and shows (`hidden`, from `hiddenPlaylists`), on that site, from a creator of
 * that site. The read rule for videos and the review screen's New queue both build their query here, so the two say
 * the same thing.
 */
export function publicVideoOnSite(o: ResolvedOptions, site: SiteId | null, hidden: string[]): Where {
  const visible = [...publicVideoWhere(o), ...hiddenShowsWhere(hidden)]
  const field = o.scope.field
  if (!field) return { and: visible }
  return { and: [...visible, { [field]: { equals: site } }, { [`creator.${field}`]: { equals: site } }] }
}

/**
 * The episodes of the site's hidden podcasts and shows are left out of what the public reads, except a video a curator
 * set to Always show. One read of the site's creators per request. If it can't be made, nothing is public.
 */
async function publicVideos(o: ResolvedOptions, req: PayloadRequest): Promise<Where | false> {
  const site = o.scope.field ? await siteOf(o, req) : null
  if (o.scope.field && site === null) return false
  let hidden: string[]
  try {
    hidden = await once(req, `hiddenShows:${JSON.stringify(site)}`, (r) => hiddenPlaylists(o, hostReq(r), site))
  } catch {
    return false
  }
  return publicVideoOnSite(o, site, hidden)
}

export function readVideos(o: ResolvedOptions): Access {
  return async ({ req }) => {
    if (await isAdmin(o, req)) return true
    return anyOf([await publicVideos(o, req), onSites(o, await actionSites(o, req, 'videos.read'))])
  }
}

/** Holders of `action` on the record's site, or an admin. */
export function editAccess(o: ResolvedOptions, action: PlaylistsAction): Access {
  return async ({ req }) => {
    if (await isAdmin(o, req)) return true
    return onSites(o, await actionSites(o, req, action))
  }
}

/** Create: a holder of `action` somewhere (the site written is checked in a hook), or an admin. */
export function createAccess(o: ResolvedOptions, action: PlaylistsAction): Access {
  return async ({ req }) => (await isAdmin(o, req)) || (await actionSites(o, req, action)).length > 0
}

/**
 * Update: holders of either action on the record's site, or an admin. What a holder of the narrow action alone may
 * change is narrowed by a hook.
 */
export function updateAccess(o: ResolvedOptions, narrow: PlaylistsAction, full: PlaylistsAction): Access {
  return async ({ req }) => {
    if (await isAdmin(o, req)) return true
    const sites = [...(await actionSites(o, req, narrow)), ...(await actionSites(o, req, full))]
    return onSites(o, [...new Map(sites.map((x) => [String(x), x])).values()])
  }
}

export const adminOnly =
  (o: ResolvedOptions): Access =>
  ({ req }) =>
    isAdmin(o, req)

export const nobody: Access = () => false

// ---------------------------------------------------------------- internal fields

export { unwrapHook } from './unwrapHook.js'
export { closeMarkAfter, closeMarkOnRead, closeScopedMark, scopedByGuard } from './mark.js'

/**
 * Read access for a field that isn't for the public: only an admin, or a curator or editor of the record's own site.
 * Without a record (Payload asking whether a filter, sort or distinct read may use the field), a curator or editor
 * passes only on a query to one of the plugin's own collections that the query guard has kept to their own sites.
 * Anywhere else, a host collection's query through a relationship included, only an admin passes.
 */
export function staffField(o: ResolvedOptions, role: PlaylistsAction | 'admin'): FieldAccess {
  const rule: FieldAccess = async ({ req, doc }) => {
    // Whether the guard marked this query is judged as the rule is asked, before anything is awaited.
    const marked = scopedByGuard(req)
    if (await isAdmin(o, req)) return true
    if (role === 'admin') return false
    const sites = await actionSites(o, req, role)
    if (!doc) return sites.length > 0 && marked
    return holds(o, sites, o.scope.field ? (doc as Record<string, unknown>)[o.scope.field] : null)
  }
  READS_MARK.add(rule)
  return rule
}

/**
 * Read access for a field of a collection with no site field of its own, whose records take their site from a has-one
 * relationship (`creator` on the rule log): only an admin, or a curator or editor of the related record's site, read
 * from the database. A record whose related record or site can't be read is for an admin only. Without a record, the
 * same as `staffField`: a curator or editor passes only on a query the query guard has kept to their own sites.
 */
export function staffFieldThrough(o: ResolvedOptions, own: string, relation: string, related: string, action: PlaylistsAction = 'ruleLog.read'): FieldAccess {
  const rule: FieldAccess = async ({ req, doc }) => {
    // Whether the guard marked this query is judged as the rule is asked, before anything is awaited.
    const marked = scopedByGuard(req)
    if (await isAdmin(o, req)) return true
    const sites = await actionSites(o, req, action)
    if (!doc) return sites.length > 0 && marked
    if (!sites.length) return false
    if (!o.scope.field) return true
    const site = await siteThrough(o, req, own, relation, related, doc as Record<string, unknown>)
    return site !== null && holds(o, sites, site)
  }
  READS_MARK.add(rule)
  return rule
}

/** The site of a record's related record, read with access off, once per request for each record. Null when unknown. */
async function siteThrough(o: ResolvedOptions, req: PayloadRequest, own: string, relation: string, related: string, doc: Record<string, unknown>): Promise<string | null> {
  const field = o.scope.field
  const payload = req?.payload
  if (!field || !payload) return null
  const read = (collection: string, id: string, key: string) =>
    once(req, `through:${collection}:${id}`, async (r) => {
      try {
        const found = (await payload.findByID({ collection: collection as never, id, depth: 0, overrideAccess: true, disableErrors: true, select: { [key]: true } as never, req: hostReq(r) })) as Record<string, unknown> | null
        return found?.[key] ?? null
      } catch {
        return null
      }
    })
  // A read that selected only some fields may have left the relationship out.
  const target = relation in doc ? idOf(doc[relation]) : doc.id !== undefined && doc.id !== null ? idOf(await read(own, String(doc.id), relation)) : null
  if (target === null) return null
  return idOf(await read(related, target, field))
}

/**
 * Read access for a field or list whose values aren't all public (a creator's `shows`, an old own-filter name). A
 * stored record's hidden values are taken out by the collection's read hook, so reading passes. Without a record
 * (Payload asking whether a filter, sort or distinct read may use it), an admin passes, and a curator or editor passes
 * only on a query to one of the plugin's own collections that the query guard has kept to their own sites. A query
 * from a host collection through a relationship, a has-many `contains` included, is for an admin only.
 */
export function rowsListField(o: ResolvedOptions): FieldAccess {
  const rule: FieldAccess = async ({ req, doc }) => {
    // Whether the guard marked this query is judged as the rule is asked, before anything is awaited.
    const marked = scopedByGuard(req)
    if (doc) return true
    if (await isAdmin(o, req)) return true
    return (await actionSites(o, req, 'creators.read')).length > 0 && marked
  }
  READS_MARK.add(rule)
  return rule
}

/** Every key a Where uses, `and` and `or` (in any case, as Payload reads them) included, at any depth. */
export function pathsOf(where: unknown, out: string[] = []): string[] {
  if (!where || typeof where !== 'object') return out
  if (Array.isArray(where)) {
    for (const w of where) pathsOf(w, out)
    return out
  }
  for (const [k, v] of Object.entries(where as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if ((key === 'and' || key === 'or') && Array.isArray(v)) pathsOf(v, out)
    else out.push(k)
  }
  return out
}

/** Every path a sort uses: a list, or text with commas, each with or without a leading `-` or `+`. */
export function sortPaths(sort: unknown): string[] {
  const parts = Array.isArray(sort) ? sort.flatMap((s) => (typeof s === 'string' ? s.split(',') : [])) : typeof sort === 'string' ? sort.split(',') : []
  return parts.map((x) => x.trim()).filter(Boolean)
}

/**
 * `own`: internal paths on this collection. A path is internal when it equals one or starts with it and a dot, so a
 * list named here covers every field in it, later ones included. `related`: the same through a relationship.
 */
export type InternalPaths = { own: string[]; related?: Record<string, string[]> }

/** A query path as Payload resolves it: no sort sign, GraphQL's `__` read as a dot, compared without case. */
const normalPath = (path: string): string =>
  path
    .trim()
    .replace(/^[-+]/, '')
    .replace(/__/g, '.')
    .replace(/\.(equals|in|exists|like|contains|not_equals|not_in|all|near|within|intersects|greater_than|greater_than_equal|less_than|less_than_equal|not_like)$/i, '')
    .toLowerCase()

/** True when a query path names an internal field, here or through a relationship (`creator.syncNote`). */
export function touchesInternal(path: string, internal: InternalPaths): boolean {
  const clean = normalPath(path)
  const under = (p: string, f: string) => {
    const field = f.toLowerCase()
    return p === field || p.startsWith(`${field}.`)
  }
  if (internal.own.some((f) => under(clean, f))) return true
  for (const [rel, fields] of Object.entries(internal.related ?? {})) {
    const r = rel.toLowerCase()
    if (clean.startsWith(`${r}.`) && fields.some((f) => under(clean.slice(r.length + 1), f))) return true
  }
  return false
}

/** Operators whose value is a GeoJSON object, not a query. */
const GEO = new Set(['near', 'within', 'intersects'])

/** True when a Where holds a query inside a value (a has-many `contains` with conditions on the related records). */
export function hasNestedQuery(where: unknown): boolean {
  if (!where || typeof where !== 'object') return false
  if (Array.isArray(where)) return where.some(hasNestedQuery)
  for (const [k, v] of Object.entries(where as Record<string, unknown>)) {
    const key = k.toLowerCase()
    if ((key === 'and' || key === 'or') && Array.isArray(v)) {
      if (hasNestedQuery(v)) return true
      continue
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue
    for (const [op, value] of Object.entries(v as Record<string, unknown>))
      if (!GEO.has(op.toLowerCase()) && value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) return true
  }
  return false
}

/** True when a read asks for joined records with a filter or sort of its own. */
const hasJoinQuery = (joins: unknown): boolean =>
  Boolean(joins) && typeof joins === 'object' && Object.values(joins as Record<string, unknown>).some((j) => Boolean(j) && typeof j === 'object' && ('where' in (j as object) || 'sort' in (j as object)))

/** The query guards, so `keepQueryGuardLast` can find them once the config is built. */
const QUERY_GUARDS = new WeakSet<object>()

/** Hooks of the plugin's own that may run after the query guard: they never read or pass on the request. */
const AFTER_GUARD = new Set<unknown>([noCopy, shapeGuard])

type GuardArgs = { where?: Where; sort?: string | string[]; field?: string; overrideAccess?: boolean; joins?: unknown; depth?: unknown; req?: PayloadRequest }
type HookLists = { beforeOperation?: unknown[]; beforeRead?: unknown[]; afterOperation?: unknown[] }
type CollectionLike = { slug?: string; fields?: unknown[]; defaultSort?: unknown; hooks?: HookLists }

const warned = new WeakSet<object>()
/** Logs once per Payload instance that the guard's hooks were moved, so staff filters on internal fields are refused. */
function outOfPlace(payload: Payload | undefined, slug: string | undefined): void {
  if (!payload || warned.has(payload)) return
  warned.add(payload)
  payload.logger?.warn?.(`Playlists: a beforeOperation hook was added after the query guard on "${slug}", or a beforeRead or afterOperation hook before its closing hooks. Curators' and editors' filters, sorts and distinct reads on non-public fields are refused until they're back in place. List Playlists after any plugin that adds such hooks when Payload starts.`)
}

/**
 * Whether this query may carry an open mark. Fails closed: yes only when the guard is the last hook of its kind (only
 * the plugin's own `noCopy` and shape check may follow it), the mark's closing hooks come first in `beforeRead` and
 * `afterOperation`, the query has no nested query in a value and no filtered or sorted join, a distinct read asks for
 * no depth, and every filter and sort path, the default sort included, stays on the record (see `resolvePath`). The
 * one way off the record allowed is a field named in `crossings`: a has-one relationship to that collection, with the
 * rest of the path on the related record. Those field names come back in `crossed`, for the guard to keep the related
 * records to the person's sites too.
 */
function openFor(guard: unknown, collection: CollectionLike | undefined, a: GuardArgs, operation: string, payload: Payload | undefined, crossings: Record<string, string>): { open: boolean; crossed: string[] } {
  const no = { open: false, crossed: [] }
  if (!collection || !Array.isArray(collection.fields)) return no
  const before = collection.hooks?.beforeOperation ?? []
  const roots = before.map(unwrapHook)
  const at = roots.lastIndexOf(guard)
  const inPlace = at >= 0 && roots.slice(at + 1).every((h) => AFTER_GUARD.has(h)) && unwrapHook(collection.hooks?.beforeRead?.[0]) === closeMarkOnRead && unwrapHook(collection.hooks?.afterOperation?.[0]) === closeMarkAfter
  if (!inPlace) {
    outOfPlace(payload, collection.slug)
    return no
  }
  if (hasNestedQuery(a.where) || hasJoinQuery(a.joins)) return no
  if (operation === 'readDistinct' && a.depth !== undefined && a.depth !== null && a.depth !== 0 && a.depth !== '0') return no
  const sort = a.sort ?? (operation === 'read' ? collection.defaultSort : undefined)
  const paths = [...pathsOf(a.where), ...sortPaths(sort), ...(a.field !== undefined ? [a.field] : [])]
  const ctx = pathContext(payload?.config)
  const crossed = new Set<string>()
  for (const path of paths) {
    if (typeof path !== 'string') return no
    const where = resolvePath(collection.fields as never, path, ctx)
    if (where.kind === 'own') continue
    if (where.kind !== 'crossing') return no
    const f = where.field
    const target = f.name ? crossings[f.name] : undefined
    // Only a top-level has-one relationship named in `crossings`, to that collection, with nothing localized.
    if (!target || f.type !== 'relationship' || f.relationTo !== target || f.hasMany || f.localized || segmentsOf(path)[0] !== f.name) return no
    const related = (payload?.collections as Record<string, { config?: CollectionLike }> | undefined)?.[target]?.config
    if (!related || !Array.isArray(related.fields) || resolvePath(related.fields as never, where.rest.join('.'), ctx).kind !== 'own') return no
    crossed.add(f.name!)
  }
  return { open: true, crossed: [...crossed] }
}

/**
 * The query guard: a filter, sort or distinct read that uses an internal field is refused for anyone without a role,
 * and kept to their own sites for a curator or editor. An admin is left alone. A curator's or editor's query that the
 * guard kept to their sites gets its own copy of the request, with a mark the internal fields' read rule asks for. The
 * mark is open only when `openFor` says so; otherwise it's closed, and a curator's or editor's use of an internal field
 * is refused. Any other query gets a closed mark if its request carried one. The guard runs last among the
 * collection's `beforeOperation` hooks (`keepQueryGuardLast`), so it judges the query as the other hooks left it, and
 * none of them is handed the copy.
 *
 * `crossings` names relationship fields whose related records the guard may keep to the person's sites as well, so a
 * path through them can carry an open mark: `{ creator: 'creators' }` on videos.
 *
 * `sitePath` is where a record's site is, for a collection without a site field of its own: `creator.<field>` on the
 * rule log. It defaults to the scope field.
 */
export function queryGuard(o: ResolvedOptions, internal: InternalPaths, role: PlaylistsAction | 'admin', crossings: Record<string, string> = {}, sitePath?: string): CollectionBeforeOperationHook {
  const guard: CollectionBeforeOperationHook = async ({ args, collection, operation, req: hookReq }) => {
    if (!['read', 'count', 'readDistinct'].includes(operation)) return args
    const a = args as GuardArgs
    const req = a.req ?? hookReq
    // A mark carried in from an outer query is closed for this one.
    const inherited = () => {
      if (a.req && markOf(a.req)) a.req = withMark(a.req, false)
      return args
    }
    if (a.overrideAccess === true) return inherited()
    const used = [...pathsOf(a.where), ...sortPaths(a.sort), ...(typeof a.field === 'string' ? [a.field] : [])]
    if (!used.some((p) => touchesInternal(p, internal))) return inherited()
    if (await isAdmin(o, req)) return inherited()
    const sites = role === 'admin' ? [] : await actionSites(o, req, role)
    if (!sites.length) throw new Forbidden(req.t)
    const field = o.scope.field
    const { open, crossed } = openFor(guard, collection as unknown as CollectionLike, a, operation, req?.payload, crossings)
    // A rule swapped in or a field added after startup is closed here, before any field rule of this query can see the
    // mark: on this collection and on every collection a path of this guard may cross into, whose field rules are
    // asked with the same request.
    if (open) {
      closeFieldRules(collection as unknown as RuleHolder)
      const all = req?.payload?.collections as Record<string, { config?: RuleHolder } | undefined> | undefined
      for (const target of new Set(Object.values(crossings))) {
        const related = all?.[target]?.config
        if (related) closeFieldRules(related)
      }
    }
    if (field) {
      // A path through a relationship reaches the related records only on sites where the person may also read them.
      const crossLimits: Where[] = []
      if (open)
        for (const name of crossed) {
          const target = crossings[name]
          const read: PlaylistsAction | null = target === o.collections.creators ? 'creators.read' : target === o.collections.videos ? 'videos.read' : null
          const allowed = read ? new Set((await actionSites(o, req, read)).map(String)) : null
          crossLimits.push({ [`${name}.${field}`]: { in: allowed ? sites.filter((s) => allowed.has(String(s))) : sites } })
        }
      const limits: Where[] = [{ [sitePath ?? field]: { in: sites } }, ...crossLimits]
      a.where = a.where && Object.keys(a.where).length ? { and: [a.where, ...limits] } : limits.length === 1 ? limits[0]! : { and: limits }
    }
    if (a.req) a.req = withMark(a.req, open)
    return args
  }
  QUERY_GUARDS.add(guard)
  return guard
}

/**
 * Puts the query guard last among each collection's `beforeOperation` hooks, and the mark's closing hooks first in
 * `beforeRead` and `afterOperation`, once the whole config is built. Called before `keepShape` and `keepNoCopy`, which
 * then wrap their own checks around it. If code that runs after this adds a hook in one of those places, every query's
 * mark stays closed (staff filters on internal fields are refused), and the first such query logs a warning.
 */
export function keepQueryGuardLast(payload: Payload, slugs: string[]): void {
  for (const slug of slugs) {
    const config = (payload.collections as Record<string, { config: { hooks: HookLists } } | undefined>)[slug]?.config
    if (!config) continue
    const before = config.hooks.beforeOperation ?? []
    config.hooks.beforeOperation = [...before.filter((h) => !QUERY_GUARDS.has(unwrapHook(h) as object)), ...before.filter((h) => QUERY_GUARDS.has(unwrapHook(h) as object))]
    config.hooks.beforeRead = [closeMarkOnRead, ...(config.hooks.beforeRead ?? []).filter((h) => unwrapHook(h) !== closeMarkOnRead)]
    config.hooks.afterOperation = [closeMarkAfter, ...(config.hooks.afterOperation ?? []).filter((h) => unwrapHook(h) !== closeMarkAfter)]
    closeFieldRules(config as unknown as RuleHolder)
  }
  // Blocks shared through `blockReferences` keep their fields in the config's own list.
  for (const block of (payload.config as { blocks?: RuleHolder[] }).blocks ?? []) closeFieldRules(block)
}

type RuleHolder = { access?: Record<string, unknown>; fields?: RuleHolder[]; flattenedFields?: RuleHolder[]; tabs?: RuleHolder[]; blocks?: RuleHolder[] }

/**
 * Every field rule on the collection that isn't one of the plugin's mark readers (a host's own, from an override or a
 * later plugin) is handed a request with a closed mark. Payload's flattened copies share the rule objects, and both
 * are walked.
 */
function closeFieldRules(holder: RuleHolder, seen = new WeakSet<object>()): void {
  if (!holder || typeof holder !== 'object' || seen.has(holder)) return
  seen.add(holder)
  if (holder.access && typeof holder.access === 'object' && !seen.has(holder.access)) {
    seen.add(holder.access)
    for (const key of Object.keys(holder.access)) holder.access[key] = closedForHost(holder.access[key])
  }
  for (const list of [holder.fields, holder.flattenedFields, holder.tabs, holder.blocks]) for (const f of Array.isArray(list) ? list : []) closeFieldRules(f, seen)
}
