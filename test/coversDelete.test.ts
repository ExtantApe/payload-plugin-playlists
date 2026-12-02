import type { Payload, PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'

import { deleteUnusedCovers } from '../src/covers.js'
import type { ResolvedOptions } from '../src/types.js'

// The loop that deletes the covers no row uses any more, on a made-up payload that answers as told.
const o = { showsMedia: { collection: 'media' }, collections: { creators: 'creators' } } as unknown as ResolvedOptions
const req = {} as PayloadRequest

function run(owned: string[], failWith: (id: string) => unknown) {
  const deleted: string[] = []
  const payload = {
    count: async () => ({ totalDocs: 0 }),
    delete: async ({ id }: { id: string }) => {
      const failure = failWith(id)
      if (failure) throw failure
      deleted.push(id)
    },
  } as unknown as Payload
  const set = new Set(owned)
  return { deleted, set, done: deleteUnusedCovers({ payload, o, req, creatorId: 'c1' }, [], set) }
}

describe('deleteUnusedCovers', () => {
  it('deletes each unused cover and forgets it', async () => {
    const r = run(['a', 'b'], () => null)
    await r.done
    expect(r.deleted).toEqual(['a', 'b'])
    expect([...r.set]).toEqual([])
  })

  it('stops at a write conflict, throws it, and keeps the covers not yet deleted on the list', async () => {
    const r = run(['a', 'b', 'c'], (id) => (id === 'b' ? Object.assign(new Error('Write conflict during plan execution'), { code: 112 }) : null))
    await expect(r.done).rejects.toMatchObject({ code: 112 })
    expect(r.deleted).toEqual(['a'])
    expect([...r.set]).toEqual(['b', 'c'])
  })

  it('goes on past a cover that is already gone or refused, and forgets it', async () => {
    const r = run(['a', 'b'], (id) => (id === 'a' ? new Error('Not found') : null))
    await r.done
    expect(r.deleted).toEqual(['b'])
    expect([...r.set]).toEqual([])
  })
})
