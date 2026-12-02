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
