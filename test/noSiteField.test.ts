import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startPayload, stopMongo, videoId, type Harness } from './harness.js'

// A site that doesn't split its records by site gives no `scope.field`. The videos collection then has one unique
// index on youtubeId, and the field itself must not ask for a second, plain one: the database refuses two indexes
// with the same name (youtubeId_1) and the site fails to start. Made-up data.
let h: Harness

beforeAll(async () => {
  h = await startPayload((o) => ({ ...o, scope: { ...o.scope, field: undefined } }))
}, 120_000)
afterAll(async () => {
  await h?.payload.db.destroy?.()
  await stopMongo()
})

describe('videos without a site field', () => {
  it('starts, and keeps one video for each YouTube ID', async () => {
    const creator = String((await h.payload.create({ collection: 'creators', data: { name: 'Made-up source', videosDefault: 'rules', channels: [{ handle: '@made-up' }] } as never })).id)
    const data = { creator, youtubeId: videoId('one'), title: 'Made-up video', source: 'api' } as never
    await h.payload.create({ collection: 'videos', data })
    await expect(h.payload.create({ collection: 'videos', data })).rejects.toThrow()
    expect((await h.payload.count({ collection: 'videos' })).totalDocs).toBe(1)
  })
})
