import { isolateObjectProperty, type CollectionAfterOperationHook, type CollectionBeforeReadHook, type PayloadRequest } from 'payload'

/**
 * The mark the query guard puts on one query's own request once it has kept a curator's or editor's query to their
 * own sites. It lives on a copy of the request made for that query alone, under a key no client can send, so another
 * query on the same request (a host collection's, an earlier or later one, or one running alongside) never carries it.
 * The guard is the last `beforeOperation` hook, so no other hook of that query is handed the copy. It closes when the
 * query's records come back from the database, so a query made later inside this one's hooks doesn't carry it either.
 */
const SCOPED = Symbol('playlists.scopedQuery')
/** `user` and `who`: the user the guard judged the query for, so the mark passes only while the request still has them. */
type ScopedMark = { open: boolean; user: unknown; who: string }

/** A user's collection and ID, as text, for telling users apart. Signed out is its own value. */
export function userIdentity(user: unknown): string {
  if (!user || typeof user !== 'object') return 'signed-out'
  const u = user as { collection?: unknown; id?: unknown }
  return JSON.stringify([String(u.collection ?? ''), String(u.id ?? '')])
}

const userOfReq = (req: PayloadRequest): unknown => (req as { user?: unknown }).user ?? null

export const markOf = (req: PayloadRequest): ScopedMark | undefined =>
  req && typeof req === 'object' ? ((req as unknown as Record<symbol, unknown>)[SCOPED] as ScopedMark | undefined) : undefined

/**
 * True only while the query guard's mark is open on this query's request, and the request still has the user the
 * guard judged the query for (the same user object, collection and ID). A request handed to another user, or signed
 * out, fails.
 */
export const scopedByGuard = (req: PayloadRequest): boolean => {
  const m = markOf(req)
  if (m?.open !== true) return false
  const user = userOfReq(req)
  return m.user === user && m.who === userIdentity(user)
}

/** A copy of the request for one query, carrying a mark of its own: open, or closed so an inherited one can't pass. */
export function withMark(req: PayloadRequest, open: boolean): PayloadRequest {
  const copy = isolateObjectProperty(req, SCOPED as unknown as keyof PayloadRequest)
  const user = userOfReq(req)
  ;(copy as unknown as Record<symbol, unknown>)[SCOPED] = { open, user, who: userIdentity(user) } satisfies ScopedMark
  return copy
}

/**
 * The request to hand to code the host wrote (`scope.isAdmin`, `scope.sitesFor`, `scope.ofRequest`,
 * `shows.siteDisplay`, an override's access): a copy with a closed mark when this one's is open, else the same request.
 */
export const hostReq = (req: PayloadRequest): PayloadRequest => (scopedByGuard(req) ? withMark(req, false) : req)

/** The plugin's own field rules that read the mark. Every other field rule on its collections gets `hostReq`. */
export const READS_MARK = new WeakSet<object>()
const FOR_HOST = new WeakSet<object>()

type AnyAccess = (args: { req?: PayloadRequest } & Record<string, unknown>) => unknown

/** A field rule that is handed a request with a closed mark: the plugin's mark readers are left as they are. */
export function closedForHost<T>(fn: T): T {
  if (typeof fn !== 'function' || READS_MARK.has(fn) || FOR_HOST.has(fn)) return fn
  const wrapped: AnyAccess = (args) => (fn as unknown as AnyAccess)(args?.req ? { ...args, req: hostReq(args.req) } : args)
  FOR_HOST.add(wrapped)
  return wrapped as T
}

/** Closes the mark on this request, if it carries one. */
export const closeScopedMark = (req: PayloadRequest): void => {
  const m = markOf(req)
  if (m) m.open = false
}

/** First in `beforeRead`: the mark closes once the records are back, before any other hook of the read runs. */
export const closeMarkOnRead: CollectionBeforeReadHook = ({ doc, req }) => {
  closeScopedMark(req)
  return doc
}

/** First in `afterOperation`: the same for a count, a distinct read and a find with no records. */
export const closeMarkAfter: CollectionAfterOperationHook = ({ req, result }) => {
  closeScopedMark(req)
  return result
}
