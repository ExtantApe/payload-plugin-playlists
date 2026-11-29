import { EventEmitter } from 'node:events'

import type { SafeFetchDeps } from '../src/safeFetch.js'

/**
 * A made-up https transport and name resolver for the plugin's reader, so its own rules run with nothing on the
 * network. Each address answers with what a test sets; each name resolves to what a test sets (a public made-up address
 * unless told otherwise). Every connection attempt is recorded.
 */
export type FakeAnswer = { status?: number; type?: string; body?: Buffer | string; headers?: Record<string, string>; chunks?: number; hang?: boolean; noLength?: boolean }

export const PUBLIC_ADDRESS = '93.184.216.34'

export function fakeHttps() {
  const answers = new Map<string, FakeAnswer>()
  const names = new Map<string, string[]>()
  /** Every request that got as far as the transport, and how far each went. */
  const requests: { url: string; connected: boolean; destroyed: boolean; userAgent: string }[] = []

  const resolve: NonNullable<SafeFetchDeps['resolve']> = (hostname, _options, callback) => {
    const list = names.get(hostname) ?? [PUBLIC_ADDRESS]
    callback(
      null,
      list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })),
    )
  }

  const request = ((url: URL, options: { lookup: (host: string, o: object, cb: (err: Error | null, address: unknown) => void) => void; headers: Record<string, string> }, onResponse: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void }
    const entry = { url: url.toString(), connected: false, destroyed: false, userAgent: String(options.headers['user-agent'] ?? '') }
    requests.push(entry)
    req.destroy = () => {
      entry.destroyed = true
    }
    req.end = () => {
      // As Node does: the connection's lookup runs first, and its refusal is the request's error.
      options.lookup(url.hostname, {}, (err) => {
        if (err) return void queueMicrotask(() => req.emit('error', err))
        entry.connected = true
        const a = answers.get(url.toString())
        if (a?.hang) return
        const body = Buffer.isBuffer(a?.body) ? a.body : Buffer.from(a?.body ?? '')
        const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string>; destroy: () => void }
        res.statusCode = a ? (a.status ?? 200) : 404
        res.headers = { ...(a?.type ? { 'content-type': a.type } : {}), ...(a?.noLength ? {} : { 'content-length': String(body.length) }), ...(a?.headers ?? {}) }
        res.destroy = () => {
          entry.destroyed = true
        }
        queueMicrotask(() => {
          onResponse(res)
          const parts = Math.max(1, a?.chunks ?? 1)
          const size = Math.ceil(body.length / parts) || 1
          for (let i = 0; i < body.length; i += size) res.emit('data', body.subarray(i, i + size))
          res.emit('end')
        })
      })
    }
    return req
  }) as unknown as NonNullable<SafeFetchDeps['request']>

  return {
    deps: { request, resolve } satisfies SafeFetchDeps,
    requests,
    answer: (url: string, a: FakeAnswer) => void answers.set(new URL(url).toString(), a),
    drop: (url: string) => void answers.delete(new URL(url).toString()),
    name: (host: string, addresses: string[]) => void names.set(host, addresses),
    reset: () => (requests.length = 0),
  }
}
export type FakeHttps = ReturnType<typeof fakeHttps>

/** A real 1x1 PNG: a made-up picture. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
