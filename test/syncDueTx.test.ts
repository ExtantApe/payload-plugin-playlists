import { commitTransaction, createLocalReq, initTransaction, killTransaction, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { syncDue, type ClassifyHook } from '../src/index.js'
import { fakeYoutube } from './fakeYoutube.js'
import { channelId, startPayload, stopHarness, videoId } from './harness.js'

// syncDue with several due creators under one caller's transaction. Made-up channels and videos.
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
let payload: Payload
const yt = fakeYoutube()
const classify: ClassifyHook = async (videos) => new Map(videos.map((v) => [v.key, { kind: 'care' }]))
const NOW = new Date('2026-11-11T19:30:00Z')

beforeAll(async () => {
  payload = (await startPayload((o) => ({ ...o, classify, schedule: { timeZone: 'UTC', defaultHour: 12 }, youtube: { apiKey: () => 'made-up-key', fetch: (...a) => yt.fetch(...a), sleep: async () => {} } }))).payload
})
afterAll(() => stopHarness(payload))

async function due(key: string) {
  const ch = channelId(key)
  yt.addChannel(ch, `@${key}`)
  yt.upload(ch, { id: videoId(`${key}1`), title: `Made-up ${key} video`, seconds: 900 })
  return String((await payload.create({ collection: 'creators', data: { tenant: 'A', name: `Made-up ${key}`, videosDefault: 'rules', lastSyncedAt: '2026-11-11T10:00:00Z', channels: [{ handle: `@${key}`, channelId: ch }] } as never })).id)
}
const get = async (id: string) => (await payload.findByID({ collection: 'creators', id, overrideAccess: true, depth: 0 })) as unknown as Doc

describe('syncDue under a caller’s transaction', () => {
  it('two due creators: the transaction is lost and neither creator is left locked', async () => {
    const a = await due('lockeda')
    const b = await due('lockedb')
    const req = await createLocalReq({}, payload)
    await initTransaction(req)
    await expect(syncDue(payload, { now: NOW, req })).rejects.toMatchObject({ name: 'SyncTransactionLost' })
    await commitTransaction(req).catch(() => killTransaction(req).catch(() => undefined))
    for (const id of [a, b]) {
      const c = await get(id)
      expect(c.syncingSince ?? null, id).toBeNull()
      expect(c.syncNote ?? null, id).toBeNull()
    }
  })

  it('with no transaction of the caller’s, both creators sync and are freed', async () => {
    const a = await due('freea')
    const b = await due('freeb')
    const report = await syncDue(payload, { now: NOW })
    expect(report.reports.filter((r) => [a, b].includes(r.creator)).length).toBe(2)
    for (const id of [a, b]) expect((await get(id)).syncingSince ?? null).toBeNull()
  })
})
