import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { request as httpsRequest } from 'node:https'
import { BlockList, isIP } from 'node:net'

/**
 * Reads one public https address: a show's feed, a podcast directory's lookup, a cover image. The links come from a
 * person's field or from someone else's feed, so every read follows the same rules:
 *
 * - https only, on the default port, with no user name or password in the link.
 * - Every address the name resolves to must be public. The check runs inside the connection's own lookup, so the
 *   address that's checked is the one that's used.
 * - No redirects: any answer but a 200 is refused, unless the caller asks for a 4xx or 5xx status alone.
 * - A time limit for the whole read (5 seconds unless the caller gives one) and a size cap, checked against the
 *   declared length and again as the body arrives.
 *
 * Anything else is null, never an error, so one bad link can't stop a sync.
 */

/** `status` is 200, or one of the caller's `answerStatuses` (then `data` is empty: that body is never read). */
export type SafeResponse = { data: Buffer; contentType: string; status: number }
export type SafeGetOptions = {
  maxBytes: number
  /** Lowercase media types without parameters, such as `application/json`. Left out, any type is read. */
  accept?: (contentType: string) => boolean
  timeoutMs?: number
  /** Statuses besides 200 that answer with the status alone, such as 404 for a robots.txt that isn't there. Never a redirect. */
  answerStatuses?: number[]
  /** A 200 with an empty body answers empty data. Left out, it's refused. */
  allowEmpty?: boolean
}
export type SafeGet = (url: string, options: SafeGetOptions) => Promise<SafeResponse | null>

export const SAFE_TIMEOUT_MS = 5000

/** Kept apart: a list with IPv6 rules for mapped addresses would also match plain IPv4 ones. */
const blocked = new BlockList()
const blocked6 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  // IPv4 inside IPv6: compatible (::a.b.c.d), mapped (::ffff:a.b.c.d) and translated (::ffff:0:a.b.c.d). These also hold :: and ::1.
  ['::', 96],
  ['::ffff:0:0', 96],
  ['::ffff:0:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2001::', 32],
  ['2002::', 16],
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked6.addSubnet(net, bits, 'ipv6')

/**
 * True for an address anyone on the internet could reach: not loopback, private, link-local, shared or reserved. An IPv6
 * address that carries an IPv4 one (mapped, compatible, translated, 6to4 or Teredo) is refused whatever it carries.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !blocked.check(address, 'ipv4')
  if (family === 6) {
    return !blocked6.check(address, 'ipv6')
  }
  return false
}

/** The link if it's one the reader may open (https, default port, no credentials, not a private or local address), else null. */
export function safeUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null
  // A name with dots at the end is the same name (`localhost.` is `localhost`).
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null
  if (isIP(host)) return isPublicAddress(host) ? url : null
  // A name with no dot is looked up on the local network, and so are a home network's names and the local machine's.
  if (!host.includes('.') || host === 'localhost.localdomain' || host === 'home.arpa' || host.endsWith('.home.arpa')) return null
  return url
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void
type Resolver = (hostname: string, options: { all: true } & Record<string, unknown>, callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void

/** A `dns.lookup` that refuses a name when any address it resolves to isn't public. It's the connection's own lookup. */
export function publicLookup(resolve: Resolver = dnsLookup as unknown as Resolver) {
  return (hostname: string, options: { all?: boolean } & Record<string, unknown>, callback: LookupCallback): void => {
    resolve(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err, '')
      const list = Array.isArray(addresses) ? addresses : []
      if (!list.length || list.some((a) => !isPublicAddress(a.address))) return callback(Object.assign(new Error('That name resolves to an address that isn’t public.'), { code: 'EPRIVATE' }), '')
      if (options.all) return callback(null, list)
      callback(null, list[0]!.address, list[0]!.family)
    })
  }
}

export type SafeFetchDeps = { request?: typeof httpsRequest; resolve?: Resolver }

/** The reader described above. `deps` is for tests: a made-up `https.request` and resolver. */
export function makeSafeGet(deps: SafeFetchDeps = {}): SafeGet {
  const request = deps.request ?? httpsRequest
  const lookup = publicLookup(deps.resolve)
  return (raw, options) =>
    new Promise<SafeResponse | null>((resolve) => {
      const url = safeUrl(raw)
      const limit = options.timeoutMs ?? SAFE_TIMEOUT_MS
      if (!url || !(limit > 0) || !(options.maxBytes > 0)) return resolve(null)
      let done = false
      let stop = () => {}
      const finish = (value: SafeResponse | null) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (!value) stop()
        resolve(value)
      }
      const timer = setTimeout(() => finish(null), limit)
      try {
        const req = request(url, { method: 'GET', lookup: lookup as never, timeout: limit, headers: { 'user-agent': 'payload-plugin-playlists', accept: '*/*' } }, (res) => {
          stop = () => {
            res.destroy()
            req.destroy()
          }
          const contentType = String(res.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()
          const declared = Number(res.headers['content-length'] ?? 0)
          const status = res.statusCode ?? 0
          // A redirect is any 3xx: it isn't followed, and can't be asked for as a status alone.
          if (status !== 200 && status >= 400 && options.answerStatuses?.includes(status)) {
            stop()
            return finish({ data: Buffer.alloc(0), contentType, status })
          }
          if (status !== 200 || (options.accept && !options.accept(contentType)) || declared > options.maxBytes) return finish(null)
          const chunks: Buffer[] = []
          let size = 0
          res.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > options.maxBytes) return finish(null)
            chunks.push(chunk)
          })
          res.on('end', () => finish(size || options.allowEmpty ? { data: Buffer.concat(chunks), contentType, status } : null))
          res.on('error', () => finish(null))
        })
        stop = () => req.destroy()
        req.on('timeout', () => finish(null))
        req.on('error', () => finish(null))
        req.end()
      } catch {
        finish(null)
      }
    })
}

export const safeGet: SafeGet = makeSafeGet()
