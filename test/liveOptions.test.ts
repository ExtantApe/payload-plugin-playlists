import type { Config, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { checkOptions, waitingWhere, type PlaylistsOptions } from '../src/index.js'
import { withLive } from './liveHelpers.js'
import { as, person, startPayload, stopHarness, tokenOf, type Harness, type Person } from './harness.js'

// The `live` option: what startup refuses, who may set `allowLive` on a show, and that a site without `live` builds
// exactly what 0.9.0 built. Made-up people and creators.
const KINDS = [
  { label: 'Care', value: 'care' },
  { label: 'Episode', value: 'episode' },
  { label: 'Stream', value: 'stream' },
  { label: 'Build', value: 'build' },
]
const config = { collections: [] } as unknown as Config
const base = (): PlaylistsOptions => ({ scope: { sitesFor: () => [], isAdmin: () => false }, enabled: () => false, kinds: KINDS, shownKinds: ['care', 'episode'], featuredKinds: ['care'], suggestedKinds: ['stream', 'build'] })
const check = (live: unknown) => checkOptions({ ...base(), live } as never, config)

describe('startup checks of live', () => {
  it('refuses every wrong shape', () => {
    const bad: unknown[] = [true, 'all', [], { kinds: 'stream' }, { kinds: null }, { kinds: ['stream', 3] }, { kinds: ['stream', null] }, { kinds: ['stream'], scope: null }, { kinds: ['stream'], scope: '' }, { kinds: ['stream'], scope: 'All' }, { kinds: ['nothing'] }, { kinds: ['care'] }, { kinds: ['episode'] }]
    for (const live of bad) expect(() => check(live), JSON.stringify(live)).toThrow(/Playlists: /)
  })
  it('a kind outside suggestedKinds, in shownKinds or in featuredKinds is refused with its own message', () => {
    const o = { ...base(), suggestedKinds: ['stream'], kinds: KINDS }
    expect(() => checkOptions({ ...o, live: { kinds: ['build'] } } as never, config)).toThrow(/live/)
    expect(() => checkOptions({ ...o, shownKinds: ['care', 'stream'], live: { kinds: ['stream'] } } as never, config)).toThrow(/Playlists: /)
    expect(() => checkOptions({ ...o, featuredKinds: ['care'], shownKinds: ['care'], live: { kinds: ['care'] } } as never, config)).toThrow(/live/)
  })
  it('left out starts, and so do valid shapes; empty kinds means off', () => {
    expect(check(undefined).liveOpt).toBeNull()
    expect(check({ kinds: [] }).liveOpt).toBeNull()
    expect(check({ kinds: ['stream'] }).liveOpt).toEqual({ kinds: ['stream'], scope: 'shows' })
    expect(check({ kinds: ['stream', 'build'], scope: 'all' }).liveOpt).toEqual({ kinds: ['stream', 'build'], scope: 'all' })
  })
})

describe('waitingWhere with no live lists', () => {
  it('builds exactly the 0.9.0 query', () => {
    const o = check(undefined)
    expect(waitingWhere('A', o)).toMatchInlineSnapshot(`
      {
        "and": [
          {
            "or": [
              {
                "choice": {
                  "exists": false,
                },
              },
              {
                "choice": {
                  "equals": null,
                },
              },
            ],
          },
          {
            "unavailable": {
              "not_equals": true,
            },
          },
          {
            "shown": {
              "not_equals": true,
            },
          },
          {
            "creator.listed": {
              "equals": true,
            },
          },
          {
            "creator.doNotFeature": {
              "not_equals": true,
            },
          },
          {
            "or": [
              {
                "and": [
                  {
                    "passedRules": {
                      "equals": true,
                    },
                  },
                  {
                    "curation": {
                      "not_equals": "rules",
                    },
                  },
                ],
              },
              {
                "source": {
                  "equals": "rss",
                },
              },
              {
                "and": [
                  {
                    "kind": {
                      "in": [
                        "stream",
                        "build",
                      ],
                    },
                  },
                  {
                    "hiddenReason": {
                      "in": [
                        "Suggested: stream",
                        "Suggested: build",
                      ],
                    },
                  },
                ],
              },
            ],
          },
        ],
      }
    `)
    expect(waitingWhere('A', o, [])).toEqual(waitingWhere('A', o))
  })
})

describe('allowLive on show rows', () => {
  let h: Harness
  let payload: Payload
  let editor: Person, curator: Person, otherEditor: Person
  let cid = ''
  beforeAll(async () => {
    h = await startPayload(withLive({ kinds: ['stream'] }))
    payload = h.payload
    editor = await person(payload, 'A', 'staff')
    curator = await person(payload, 'A', 'curator')
    otherEditor = await person(payload, 'B', 'staff')
    const c = await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up live creator', listed: true, channels: [{ handle: '@liveguard' }], shows: [{ playlist: 'PLold', name: 'Old', allowLive: false }, { playlist: 'PLnone', name: 'None' }, { playlist: 'PLon', name: 'On', allowLive: true }] } as never })
    cid = String(c.id)
  })
  afterAll(() => stopHarness(payload))

  const rowsOf = async () => ((await payload.findByID({ collection: 'creators', id: cid, overrideAccess: true, depth: 0 })) as unknown as { shows: Record<string, unknown>[] }).shows
  const save = (p: Person, shows: unknown[]) => payload.update({ collection: 'creators', id: cid, data: { shows } as never, ...as(p, 'A') }).then(() => 200, (e: { status?: number }) => e.status ?? 500)
  const send = async (change: (r: Record<string, unknown>[]) => Record<string, unknown>[]) => change((await rowsOf()).map((r) => ({ ...r })))

  it('an editor sets and clears it', async () => {
    expect(await save(editor, await send((r) => r.map((x) => (x.playlist === 'PLnone' ? { ...x, allowLive: true } : x))))).toBe(200)
    expect((await rowsOf()).find((r) => r.playlist === 'PLnone')?.allowLive).toBe(true)
    expect(await save(editor, await send((r) => r.map((x) => (x.playlist === 'PLnone' ? { ...x, allowLive: false } : x))))).toBe(200)
    expect((await rowsOf()).find((r) => r.playlist === 'PLnone')?.allowLive).not.toBe(true)
  })

  it('a curator who changes it gets a 403 and nothing in the write is saved', async () => {
    const before = await rowsOf()
    const rows = await send((r) => r.map((x) => (x.playlist === 'PLold' ? { ...x, allowLive: true, comingSoon: true } : x)))
    expect(await save(curator, rows)).toBe(403)
    expect(await rowsOf()).toEqual(before)
  })

  it('a curator sending it unchanged with a comingSoon change saves; rows with no stored value, or stored false, stay as they were', async () => {
    for (const sent of [undefined, null, false]) {
      const rows = await send((r) => r.map((x) => (x.playlist === 'PLnone' ? { ...x, comingSoon: !x.comingSoon, ...(sent === undefined ? {} : { allowLive: sent }) } : x)))
      const stored = await rowsOf()
      const none = stored.find((r) => r.playlist === 'PLnone')!
      const hadKey = 'allowLive' in none && none.allowLive === true
      expect(hadKey).toBe(false)
      expect(await save(curator, rows)).toBe(200)
      expect((await rowsOf()).find((r) => r.playlist === 'PLnone')?.allowLive).not.toBe(true)
    }
    // A stored true is kept when a curator sends it back unchanged.
    expect(await save(curator, await send((r) => r.map((x) => (x.playlist === 'PLon' ? { ...x, comingSoon: !x.comingSoon } : x))))).toBe(200)
    expect((await rowsOf()).find((r) => r.playlist === 'PLon')?.allowLive).toBe(true)
    // True on a row that has none is refused.
    expect(await save(curator, await send((r) => r.map((x) => (x.playlist === 'PLnone' ? { ...x, allowLive: true } : x))))).toBe(403)
    // A stored false stays false when a curator sends null or leaves it out.
    for (const sent of [undefined, null]) {
      const rows = await send((r) => r.map((x) => (x.playlist === 'PLold' ? { ...x, comingSoon: !x.comingSoon, ...(sent === undefined ? {} : { allowLive: sent }) } : x)))
      expect(await save(curator, rows)).toBe(200)
      expect((await rowsOf()).find((r) => r.playlist === 'PLold')?.allowLive).not.toBe(true)
    }
  })

  it('a curator sending false for a row with no stored value leaves it with none, and an editor sending false stores it', async () => {
    const c = await payload.create({ collection: 'creators', data: { tenant: 'A', name: 'Made-up bare row', channels: [{ handle: '@livebare' }], shows: [{ playlist: 'PLbare', name: 'Bare' }] } as never, overrideAccess: true })
    const id = String(c.id)
    const row = async () => ((await payload.findByID({ collection: 'creators', id, overrideAccess: true, depth: 0 })) as unknown as { shows: Record<string, unknown>[] }).shows[0]!
    expect('allowLive' in (await row())).toBe(false)
    const shows = () => row().then((r) => [{ ...r, comingSoon: true, allowLive: false }])
    await payload.update({ collection: 'creators', id, data: { shows: await shows() } as never, ...as(curator, 'A') })
    const after = await row()
    expect(after.comingSoon).toBe(true)
    expect('allowLive' in after).toBe(false)
    await payload.update({ collection: 'creators', id, data: { shows: await shows() } as never, ...as(editor, 'A') })
    expect((await row()).allowLive).toBe(false)
    await payload.delete({ collection: 'creators', id, overrideAccess: true })
  })

  it('an editor of another site is refused, and a signed-out read has no allowLive', async () => {
    expect(await payload.update({ collection: 'creators', id: cid, data: { shows: await send((r) => r) } as never, ...as(otherEditor, 'B') }).then(() => 200, (e: { status?: number }) => e.status ?? 500)).not.toBe(200)
    const read = (await payload.findByID({ collection: 'creators', id: cid, depth: 0, ...as(null, 'A') })) as unknown as { shows?: Record<string, unknown>[] }
    for (const r of read.shows ?? []) expect('allowLive' in r).toBe(false)
    expect(JSON.stringify(read)).not.toContain('allowLive')
    const rest = await h.rest(`/creators/${cid}`, { site: 'A' })
    expect(JSON.stringify(rest.body)).not.toContain('allowLive')
    const c = await tokenOf(payload, curator)
    const asCurator = await h.rest(`/creators/${cid}`, { site: 'A', token: c })
    expect(JSON.stringify(asCurator.body)).toContain('allowLive')
  })
})
