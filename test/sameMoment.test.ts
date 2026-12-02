import type { CollectionBeforeValidateHook, CollectionConfig, Payload, PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isDatabaseWriteConflict, SAME_MOMENT_MESSAGE } from '../src/collections.js'
import { saveTitleRule } from '../src/index.js'
import { person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// Two writes to one record at the same moment, over REST: the one the database refuses answers 409 with plain words,
// never a 500. A test-only hook pauses one person's write after its record was read, inside its transaction, while
// another write commits. Made-up people, creators and videos on made-up site A.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let h: Harness
let payload: Payload
let editor: Person, curator: Person, curator2: Person
const tokens: Record<string, string> = {}
const reqOf = (p: Person) => ({ user: p, payload, context: {} }) as unknown as PayloadRequest
let n = 0

/** One pause, for the next write by `user` that runs in a transaction. */
let gate: { user: string; reached: () => void; release: Promise<void> } | null = null
const pause: CollectionBeforeValidateHook = async ({ data, req }) => {
  const g = gate
  if (g && req.user && String(req.user.id) === g.user && req.transactionID) {
    gate = null
    g.reached()
    await g.release
  }
  return data
}
const withPause = (c: CollectionConfig): CollectionConfig => ({ ...c, hooks: { ...c.hooks, beforeValidate: [...(c.hooks?.beforeValidate ?? []), pause] } })

/** Arms the pause for `p`; `reached` settles once the write is paused, and `release()` lets it go on. */
function armPause(p: Person) {
  let reached!: () => void
  let release!: () => void
  const atGate = new Promise<void>((r) => (reached = r))
  gate = { user: p.id, reached, release: new Promise<void>((r) => (release = r)) }
  return { atGate, release: () => release() }
}

async function creator(data: Doc = {}) {
  return String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up creator ${++n}`, videosDefault: 'picked', channels: [{ handle: `@made${n}` }], ...data } as never })).id)
}
async function video(creatorId: string, data: Doc = {}) {
  const key = `m${++n}`
  return String((await payload.create({ collection: 'videos', data: { tenant: 'A', creator: creatorId, youtubeId: videoId(key), title: `Made-up video ${n}`, passedRules: true, source: 'api', kind: 'care', hiddenReason: null, ...data } as never })).id)
}
const get = async (collection: 'creators' | 'videos', id: string) => (await payload.findByID({ collection, id, overrideAccess: true, depth: 0 })) as unknown as Doc
const patch = (path: string, body: unknown, p: Person) => h.rest(path, { method: 'PATCH', body, token: tokens[p.id] })

beforeAll(async () => {
  h = await startPayload((o) => ({ ...o, suggestedKinds: ['vlog'], overrides: { creators: withPause, videos: withPause } }))
  payload = h.payload
  editor = await person(payload, 'A', 'staff')
  curator = await person(payload, 'A', 'curator')
  curator2 = await person(payload, 'A', 'curator')
  for (const p of [editor, curator, curator2]) tokens[p.id] = await tokenOf(payload, p)
})
afterAll(() => stopHarness(payload))

describe('two writes to one record at the same moment', () => {
  it('an editor’s save running while a curator saves a title rule answers 409 with plain words, and the rule is kept', async () => {
    const c = await creator()
    const { atGate, release } = armPause(editor)
    const editing = patch(`/creators/${c}`, { name: 'Made-up renamed creator' }, editor)
    await atGate
    // The curator's save commits while the editor's write waits inside its transaction.
    await saveTitleRule(payload, { req: reqOf(curator), creator: c, pattern: 'Workshop night' })
    release()
    const r = await editing
    expect(r.status).toBe(409)
    expect(r.body.errors[0].message).toBe(SAME_MOMENT_MESSAGE)
    const stored = await get('creators', c)
    expect(stored.name).not.toBe('Made-up renamed creator')
    expect((stored.titleRules as Doc[]).map((x) => x.pattern)).toEqual(['Workshop night'])
    // Saved again, the editor's change goes through.
    expect((await patch(`/creators/${c}`, { name: 'Made-up renamed creator' }, editor)).status).toBe(200)
  })

  it('a suggested kind saved while another curator decides answers 409 already decided, and the decision stands', async () => {
    const c = await creator()
    const v = await video(c)
    const { atGate, release } = armPause(curator)
    const suggesting = patch(`/videos/${v}`, { kind: 'vlog' }, curator)
    await atGate
    const deciding = await patch(`/videos/${v}`, { choice: 'show' }, curator2)
    expect(deciding.status).toBe(200)
    release()
    const r = await suggesting
    expect(r.status).toBe(409)
    expect(r.body.errors[0].message).toMatch(/already decided/)
    const stored = await get('videos', v)
    expect(stored.choice).toBe('show')
    expect(stored.kind).toBe('care')
    expect(String(stored.claim).split(':')[0]).toBe(curator2.id)
  })

  it('a suggested kind that commits first beats a choice paused in its transaction: the choice answers 409 and the suggestion stands', async () => {
    const c = await creator()
    const v = await video(c)
    const { atGate, release } = armPause(curator2)
    const deciding = patch(`/videos/${v}`, { choice: 'show' }, curator2)
    await atGate
    expect((await patch(`/videos/${v}`, { kind: 'vlog' }, curator)).status).toBe(200)
    release()
    const r = await deciding
    expect(r.status).toBe(409)
    expect(r.body.errors[0].message).toMatch(/already decided/)
    const stored = await get('videos', v)
    expect(stored.kind).toBe('vlog')
    expect(stored.choice ?? null).toBe(null)
  })

  it('an editor’s suggested kind saved while a curator decides answers 409, and the decision stands', async () => {
    const c = await creator()
    const v = await video(c)
    const { atGate, release } = armPause(editor)
    const suggesting = patch(`/videos/${v}`, { kind: 'vlog' }, editor)
    await atGate
    expect((await patch(`/videos/${v}`, { choice: 'show' }, curator2)).status).toBe(200)
    release()
    const r = await suggesting
    expect(r.status).toBe(409)
    const stored = await get('videos', v)
    expect(stored.choice).toBe('show')
    expect(stored.kind).toBe('care')
  })

  it('the suggested-kind write meets the database’s write conflict (code 112) and answers 409, over REST and the Local API', async () => {
    // Notes every error the claim's own update threw on the suggested-kind path, which sets the claim to null.
    const model = (payload.db as unknown as { collections: Record<string, { updateOne: (...a: any[]) => Promise<unknown> }> }).collections.videos! // eslint-disable-line @typescript-eslint/no-explicit-any
    const original = model.updateOne
    const thrown: Doc[] = []
    model.updateOne = function (this: unknown, ...a: any[]) { // eslint-disable-line @typescript-eslint/no-explicit-any
      const work = original.apply(this, a)
      if (a[1]?.$set && a[1].$set.claim === null) return Promise.resolve(work).catch((e: Doc) => { thrown.push(e); throw e })
      return work
    } as never
    try {
      const c = await creator()
      // Over REST.
      const v1 = await video(c)
      const first = armPause(curator)
      const suggesting = patch(`/videos/${v1}`, { kind: 'vlog' }, curator)
      await first.atGate
      expect((await patch(`/videos/${v1}`, { choice: 'show' }, curator2)).status).toBe(200)
      first.release()
      const r = await suggesting
      expect(r.status).toBe(409)
      expect(r.body.errors[0].message).toMatch(/already decided/)
      expect(thrown.map((e) => e.code)).toEqual([112])
      // Over the Local API, which has no error hook to fall back on.
      const v2 = await video(c)
      const second = armPause(curator)
      const local = payload.update({ collection: 'videos', id: v2, data: { kind: 'vlog' } as never, user: curator as never, overrideAccess: false, context: { site: 'A' } }).then(
        () => ({ ok: true }) as Doc,
        (e: Doc) => ({ ok: false, status: e.status, name: e.name }) as Doc,
      )
      await second.atGate
      expect((await patch(`/videos/${v2}`, { choice: 'hide' }, curator2)).status).toBe(200)
      second.release()
      expect(await local).toEqual({ ok: false, status: 409, name: 'AlreadyDecided' })
      expect(thrown.map((e) => e.code)).toEqual([112, 112])
      for (const [id, choice] of [[v1, 'show'], [v2, 'hide']] as const) {
        const stored = await get('videos', id)
        expect(stored.choice).toBe(choice)
        expect(stored.kind).toBe('care')
        expect(String(stored.claim).split(':')[0]).toBe(curator2.id)
      }
    } finally {
      model.updateOne = original
    }
  })

  it('a suggested kind and a decision sent together, 12 times over: each answers 200 or 409, never a 500, and what is stored agrees', async () => {
    const c = await creator()
    const seen = new Set<string>()
    for (let round = 0; round < 12; round++) {
      const v = await video(c)
      const [suggested, decided] = await Promise.all([patch(`/videos/${v}`, { kind: 'vlog' }, curator), patch(`/videos/${v}`, { choice: 'show' }, curator2)])
      seen.add(`${suggested.status}/${decided.status}`)
      expect([200, 409], `round ${round}`).toContain(suggested.status)
      expect([200, 409], `round ${round}`).toContain(decided.status)
      expect(suggested.status === 200 || decided.status === 200, `round ${round}`).toBe(true)
      const stored = await get('videos', v)
      expect(stored.kind, `round ${round}`).toBe(suggested.status === 200 ? 'vlog' : 'care')
      expect(stored.choice ?? null, `round ${round}`).toBe(decided.status === 200 ? 'show' : null)
      expect(typeof stored.claim === 'string' ? stored.claim.split(':')[0] : null, `round ${round}`).toBe(decided.status === 200 ? curator2.id : null)
    }
    expect([...seen].every((x) => ['200/200', '200/409', '409/200'].includes(x))).toBe(true)
  })

  it('only the database’s own write conflict counts', () => {
    expect(isDatabaseWriteConflict({ code: 112 })).toBe(true)
    expect(isDatabaseWriteConflict({ codeName: 'WriteConflict' })).toBe(true)
    expect(isDatabaseWriteConflict(new Error('WriteConflict error: this operation conflicted with another operation'))).toBe(true)
    expect(isDatabaseWriteConflict({ errorLabelSet: new Set(['TransientTransactionError']) })).toBe(false)
    expect(isDatabaseWriteConflict(new Error('NoSuchTransaction'))).toBe(false)
    expect(isDatabaseWriteConflict(new Error('made-up failure'))).toBe(false)
    expect(isDatabaseWriteConflict(null)).toBe(false)
  })

  it('other errors keep their own answer: a signed-out write is 403 and a bad value is 400', async () => {
    const c = await creator()
    expect((await h.rest(`/creators/${c}`, { method: 'PATCH', body: { name: 'Made-up' } })).status).toBe(403)
    expect((await patch(`/creators/${c}`, { videosDefault: 'made-up-value' }, editor)).status).toBe(400)
  })
})
