import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { closeMarkAfter, closeMarkOnRead, unwrapHook } from '../src/access.js'
import { as, person, startPayload, stopHarness, videoId, type Person } from './harness.js'

// Another plugin (Hats) wraps every hook that isn't its own and tags the wrapper with Symbol.for('extantape.hook.original').
// The guard has to find its own hooks behind such wrappers, and still close the mark when a hook that isn't ours comes
// after it. The wrapper here is a simulation of Hats' (same key, same shape); it isn't Hats itself.
const KEY = Symbol.for('extantape.hook.original')
type Fn = (...args: unknown[]) => unknown
const wrap = (fn: Fn): Fn => {
  const w: Fn = (...a) => fn(...a)
  ;(w as unknown as Record<symbol, unknown>)[KEY] = unwrapHook(fn)
  return w
}
const SLUGS = ['creators', 'videos'] as const
type Lists = Record<string, unknown[]>

describe('unwrapHook', () => {
  it('returns a plain function, and anything else, as it is', () => {
    const f: Fn = () => 1
    expect(unwrapHook(f)).toBe(f)
    expect(unwrapHook(undefined)).toBeUndefined()
    expect(unwrapHook(7)).toBe(7)
  })
  it('follows the key down to the root, through several wrappers', () => {
    const f: Fn = () => 1
    expect(unwrapHook(wrap(f))).toBe(f)
    const twice = wrap(wrap(f))
    expect(unwrapHook(twice)).toBe(f)
    const manual: Fn = () => 2
    ;(manual as unknown as Record<symbol, unknown>)[KEY] = wrap(f)
    expect(unwrapHook(manual)).toBe(f)
  })
  it('ignores a key that isn’t a function, and stops on a loop', () => {
    const f: Fn = () => 1
    ;(f as unknown as Record<symbol, unknown>)[KEY] = 'nope'
    expect(unwrapHook(f)).toBe(f)
    const a: Fn = () => 1
    const b: Fn = () => 2
    ;(a as unknown as Record<symbol, unknown>)[KEY] = b
    ;(b as unknown as Record<symbol, unknown>)[KEY] = a
    expect(typeof unwrapHook(a)).toBe('function')
  })
  it('does not count a wrapper of a hook that isn’t ours as ours', () => {
    const foreign: Fn = () => 1
    expect(unwrapHook(wrap(foreign))).not.toBe(closeMarkOnRead)
    expect(unwrapHook(wrap(foreign))).not.toBe(closeMarkAfter)
  })
})

describe('with every hook wrapped as Hats does', () => {
  let payload: Payload
  let curator: Person, curatorB: Person, staff: Person, member: Person
  let saved: Record<string, Lists>
  const hooks = (slug: string) => (payload.collections as unknown as Record<string, { config: { hooks: Lists } }>)[slug]!.config.hooks
  const wrapAll = () => {
    for (const slug of SLUGS) {
      const h = hooks(slug)
      for (const k of Object.keys(h)) if (Array.isArray(h[k])) h[k] = h[k]!.map((f) => (typeof f === 'function' ? wrap(f as Fn) : f))
    }
  }
  const restore = () => {
    for (const slug of SLUGS) {
      const h = hooks(slug)
      for (const k of Object.keys(h)) delete h[k]
      for (const [k, v] of Object.entries(saved[slug]!)) h[k] = [...v]
    }
  }
  const lockedCount = (p: Person | null, site = 'A') => payload.count({ collection: 'videos', where: { locked: { equals: true } }, ...as(p, site) }).then((r) => r.totalDocs)

  beforeAll(async () => {
    const h = await startPayload()
    payload = h.payload
    curator = await person(payload, 'A', 'curator')
    curatorB = await person(payload, 'B', 'curator')
    staff = await person(payload, 'A', 'staff')
    member = await person(payload, 'A')
    const creator = String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up wrapped', videosDefault: 'rules', channels: [{ handle: '@wrapped' }] } as never })).id)
    await payload.create({ collection: 'videos', data: { tenant: 'A', creator, youtubeId: videoId('wrapped1'), title: 'Made-up wrapped video', kind: 'care', passedRules: true, source: 'api', locked: true } as never })
    saved = Object.fromEntries(SLUGS.map((s) => [s, Object.fromEntries(Object.entries(hooks(s)).map(([k, v]) => [k, [...(v as unknown[])]]))]))
  })
  afterAll(() => stopHarness(payload))

  it('baseline, unwrapped: a curator and staff can filter on locked; others are refused or see nothing of site A', async () => {
    expect(await lockedCount(curator)).toBe(1)
    expect(await lockedCount(staff)).toBe(1)
    await expect(lockedCount(member)).rejects.toBeTruthy()
    await expect(lockedCount(null)).rejects.toBeTruthy()
    expect(await lockedCount(curatorB)).toBe(0) // kept to their own site: site A's locked video isn't seen
  })

  it('the guard, closeMarkOnRead and closeMarkAfter still count as in place, so a curator’s filter on locked works', async () => {
    wrapAll()
    const h = hooks('videos')
    expect(h.beforeRead![0]).not.toBe(closeMarkOnRead)
    expect(unwrapHook(h.beforeRead![0])).toBe(closeMarkOnRead)
    expect(unwrapHook(h.afterOperation![0])).toBe(closeMarkAfter)
    expect(await lockedCount(curator)).toBe(1)
    expect(await lockedCount(staff)).toBe(1)
    expect((await payload.find({ collection: 'videos', where: { locked: { equals: true } }, sort: 'locked', depth: 0, ...as(curator, 'A') })).totalDocs).toBe(1)
  })

  it('wrapped, no role, an ordinary user and another site are still refused or see nothing', async () => {
    await expect(lockedCount(member)).rejects.toBeTruthy()
    await expect(lockedCount(null)).rejects.toBeTruthy()
    expect(await lockedCount(curatorB)).toBe(0)
  })

  it('a foreign hook after the guard still closes the mark, even when wrapped', async () => {
    wrapAll()
    const foreign: Fn = (a) => a
    hooks('videos').beforeOperation!.push(wrap(foreign))
    await expect(lockedCount(curator)).rejects.toBeTruthy()
    restore()
    wrapAll()
    expect(await lockedCount(curator)).toBe(1)
  })

  it('a foreign hook put before the closing hooks closes the mark, even when wrapped', async () => {
    restore()
    const h = hooks('videos')
    h.beforeRead = [wrap((() => undefined) as Fn), ...h.beforeRead!]
    wrapAll()
    await expect(lockedCount(curator)).rejects.toBeTruthy()
    restore()
    const h2 = hooks('videos')
    h2.afterOperation = [wrap((() => undefined) as Fn), ...h2.afterOperation!]
    wrapAll()
    await expect(lockedCount(curator)).rejects.toBeTruthy()
    restore()
    expect(await lockedCount(curator)).toBe(1)
  })
})
