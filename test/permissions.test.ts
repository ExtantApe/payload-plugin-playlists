import { configToSchema } from '@payloadcms/graphql'
import { createRequire } from 'node:module'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { actionSites } from '../src/access.js'
import { ACTION_KEYS, ACTIONS, DEFAULT_GRANTS, type Grants, type PlaylistsAction } from '../src/actions.js'
import { ONE_PER_SITE_MESSAGE } from '../src/collections.js'
import { parseGrants, readGrants } from '../src/permissions.js'
import { queueSitesOf } from '../src/curation.js'
import { reviewVideo, saveTitleRule, showMatches, syncNow, titleMatches } from '../src/index.js'
import { optionsOf } from '../src/sync.js'
import { as, person, startPayload, stopHarness, tokenOf, videoId, type Harness, type Person } from './harness.js'

// Who may do each staff action is set per site, on the permissions record. For every action: someone the site doesn't
// name is refused, someone it does name is allowed on that site only, another site's settings change nothing, and
// anything broken falls back to the plugin's defaults. Made-up people, sites and records.
const { graphql } = createRequire(import.meta.url)('graphql') as typeof import('graphql')
type Doc = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const SLUG = 'playlists-permissions'

let h: Harness
let payload: Payload
let staffA: Person, curatorA: Person, staffB: Person, curatorB: Person, producerA: Person, producerB: Person, internA: Person, memberA: Person, admin: Person
const tokens: Record<string, string> = {}
let n = 0
const next = (s: string) => `${s}${++n}`

const raw = () => (payload.db as unknown as { collections: Record<string, { collection: { deleteMany: (f: object) => Promise<unknown>; insertOne: (d: object) => Promise<unknown> } }> }).collections[SLUG]!.collection
const reqOf = (p: Person, site: string) => createLocalReq({ user: p as never, context: { site } }, payload)
const everyone = (holders: string[]): Grants => Object.fromEntries(ACTION_KEYS.map((k) => [k, holders])) as Grants
const clear = () => raw().deleteMany({})
/** Saves a site's settings the way the admin screen does: as an admin, with access checked. */
const save = (site: string, grants: unknown) => payload.create({ collection: SLUG as never, data: { tenant: site, grants } as never, ...as(admin, site) })

async function creator(site: string, extra: Doc = {}): Promise<string> {
  return String((await payload.create({ collection: 'creators', data: { tenant: site, name: next('Made-up creator '), listed: false, videosDefault: 'picked', channels: [{ handle: next('@made') }], ...extra } as never })).id)
}
async function video(site: string, creatorId: string, extra: Doc = {}): Promise<string> {
  return String((await payload.create({ collection: 'videos', data: { tenant: site, creator: creatorId, youtubeId: videoId(next('pv')), title: 'Made-up title', description: 'Made-up', passedRules: true, source: 'api', hiddenReason: 'Made-up reason', kind: 'care', ...extra } as never })).id)
}
const ok = (work: Promise<unknown>) => work.then(() => true, () => false)
/** Not refused: any answer but a sign-in, permission or missing-record refusal (Sync now stops at 400 here, since outside calls are off). */
const notRefused = (work: Promise<unknown>) => work.then(() => true, (e: { status?: number }) => ![401, 403, 404].includes(Number(e.status)))

/** Tries one action as one person on one site, with access checked, and says whether it was allowed. */
const TRY: Record<PlaylistsAction, (p: Person, site: string) => Promise<boolean>> = {
  'creators.read': async (p, site) => ok(payload.findByID({ collection: 'creators', id: await creator(site), depth: 0, ...as(p, site) })),
  'creators.create': (p, site) => ok(payload.create({ collection: 'creators', data: { tenant: site, name: next('Made-up new '), videosDefault: 'picked', channels: [{ handle: next('@made') }] } as never, depth: 0, ...as(p, site) })),
  'creators.update': async (p, site) => ok(payload.update({ collection: 'creators', id: await creator(site), data: { shortName: 'Short' } as never, depth: 0, ...as(p, site) })),
  'creators.updateAll': async (p, site) => ok(payload.update({ collection: 'creators', id: await creator(site), data: { name: next('Made-up renamed ') } as never, depth: 0, ...as(p, site) })),
  'creators.delete': async (p, site) => ok(payload.delete({ collection: 'creators', id: await creator(site), ...as(p, site) })),
  'videos.read': async (p, site) => ok(payload.findByID({ collection: 'videos', id: await video(site, await creator(site)), depth: 0, ...as(p, site) })),
  'videos.create': async (p, site) => ok(payload.create({ collection: 'videos', data: { tenant: site, creator: await creator(site), youtubeId: videoId(next('pc')), title: 'Made-up by hand' } as never, depth: 0, ...as(p, site) })),
  'videos.update': async (p, site) => ok(payload.update({ collection: 'videos', id: await video(site, await creator(site)), data: { locked: true } as never, depth: 0, ...as(p, site) })),
  'videos.updateAll': async (p, site) => ok(payload.update({ collection: 'videos', id: await video(site, await creator(site)), data: { title: next('Made-up retitled ') } as never, depth: 0, ...as(p, site) })),
  'videos.delete': async (p, site) => ok(payload.delete({ collection: 'videos', id: await video(site, await creator(site)), ...as(p, site) })),
  'videos.overrideClaim': async (p, site) => {
    const id = await video(site, await creator(site), { claim: 'made-up-other:made-up-token' })
    return ok(payload.update({ collection: 'videos', id, data: { choice: 'hide' } as never, depth: 0, ...as(p, site) }))
  },
  'review.decide': async (p, site) => ok(reviewVideo(payload, { req: await reqOf(p, site), id: await video(site, await creator(site)), choice: 'show' })),
  'review.queue': async (p, site) => Boolean(await queueSitesOf(optionsOf(payload), await reqOf(p, site), site)),
  'titleRules.preview': async (p, site) => ok(titleMatches(payload, { req: await reqOf(p, site), creator: await creator(site), pattern: 'made' })),
  'titleRules.show': async (p, site) => {
    const c = await creator(site)
    return ok(showMatches(payload, { req: await reqOf(p, site), creator: c, pattern: 'made', ids: [await video(site, c, { shown: false })] }))
  },
  'titleRules.save': async (p, site) => ok(saveTitleRule(payload, { req: await reqOf(p, site), creator: await creator(site), pattern: next('made rule ') })),
  syncNow: async (p, site) => notRefused(syncNow(payload, { req: await reqOf(p, site), id: await creator(site) })),
  'ruleLog.read': async (p, site) => {
    const c = await creator(site)
    const log = await payload.create({ collection: 'playlists-rule-log', data: { video: await video(site, c), creator: c, pattern: 'made', by: 'sync' } as never, overrideAccess: true })
    return ok(payload.findByID({ collection: 'playlists-rule-log', id: String(log.id), depth: 0, ...as(p, site) }))
  },
  'usage.readOwnSites': async (p, site) => {
    await payload.delete({ collection: 'playlists-usage', where: {}, overrideAccess: true })
    await payload.create({ collection: 'playlists-usage', data: { day: '2026-12-01', units: 3, bySite: { s_A: 1, s_B: 2 } } as never, overrideAccess: true })
    const found = await payload.find({ collection: 'playlists-usage', depth: 0, ...as(p, site) }).catch(() => null)
    return Boolean(found?.docs.length && Object.keys((found.docs[0] as Doc).bySite ?? {}).includes(`s_${site}`))
  },
}

beforeAll(async () => {
  h = await startPayload((o) => ({
    ...o,
    enabled: () => false,
    scope: {
      ...o.scope,
      positions: {
        names: ['producer', 'intern'],
        sitesFor: (req, name) => {
          const u = req.user as { site?: string; position?: string } | undefined
          return u?.position === name && u.site ? [u.site] : []
        },
      },
    },
  }))
  payload = h.payload
  staffA = await person(payload, 'A', 'staff')
  curatorA = await person(payload, 'A', 'curator')
  staffB = await person(payload, 'B', 'staff')
  curatorB = await person(payload, 'B', 'curator')
  producerA = await person(payload, 'A', undefined, 'producer')
  producerB = await person(payload, 'B', undefined, 'producer')
  internA = await person(payload, 'A', undefined, 'intern')
  memberA = await person(payload, 'A')
  admin = await person(payload, 'A', 'admin')
  for (const p of [staffA, curatorA, producerA, memberA, admin, producerB]) tokens[p.id] = await tokenOf(payload, p)
})
afterAll(() => stopHarness(payload))

describe('with no settings saved, the defaults are the old rules', () => {
  for (const a of ACTIONS) {
    it(`${a.key}: ${a.defaults.join(' and ')} on their own site, nobody else`, async () => {
      await clear()
      const [curate, edit] = [(a.defaults as readonly string[]).includes('curate'), (a.defaults as readonly string[]).includes('edit')]
      expect(await TRY[a.key](staffA, 'A')).toBe(curate || edit)
      expect(await TRY[a.key](staffA, 'B')).toBe(false)
      expect(await TRY[a.key](curatorA, 'A')).toBe(curate)
      expect(await TRY[a.key](producerA, 'A')).toBe(false)
      expect(await TRY[a.key](memberA, 'A')).toBe(false)
      expect(await TRY[a.key](admin, 'A')).toBe(true)
    })
  }
})

describe('a site names who may do each action', () => {
  for (const a of ACTIONS) {
    it(`${a.key}: given only to a position on site A`, async () => {
      await clear()
      await save('A', everyone(['position:producer']))
      // Named: allowed on site A. Not named: refused, the site's own staff included. Admins keep everything.
      expect(await TRY[a.key](producerA, 'A')).toBe(true)
      expect(await TRY[a.key](staffA, 'A')).toBe(false)
      expect(await TRY[a.key](curatorA, 'A')).toBe(false)
      expect(await TRY[a.key](internA, 'A')).toBe(false)
      expect(await TRY[a.key](memberA, 'A')).toBe(false)
      expect(await TRY[a.key](admin, 'A')).toBe(true)
      // Site B has no settings, so it keeps the defaults, and the position gives nothing there.
      expect(await TRY[a.key](producerB, 'B')).toBe(false)
      expect(await TRY[a.key](staffB, 'B')).toBe(a.defaults.length > 0)
      expect(await TRY[a.key](curatorB, 'B')).toBe((a.defaults as readonly string[]).includes('curate'))
      expect(await TRY[a.key](producerA, 'B')).toBe(false)
    })
    it(`${a.key}: an empty list is admins only`, async () => {
      await clear()
      await save('A', everyone([]))
      for (const p of [staffA, curatorA, producerA, internA, memberA]) expect(await TRY[a.key](p, 'A')).toBe(false)
      expect(await TRY[a.key](admin, 'A')).toBe(true)
      expect(await TRY[a.key](staffB, 'B')).toBe(true)
    })
  }
  it('a site can take an action from the roles that hold it by default, and hand it to the other role', async () => {
    await clear()
    await save('A', { ...everyone([...DEFAULT_GRANTS['creators.read']]), syncNow: ['curate'] })
    expect(await TRY.syncNow(curatorA, 'A')).toBe(true)
    expect(await TRY.syncNow(staffA, 'A')).toBe(true)
    expect(await TRY.syncNow(producerA, 'A')).toBe(false)
    await clear()
    await save('A', { syncNow: ['position:intern'] })
    expect(await TRY.syncNow(staffA, 'A')).toBe(false)
    expect(await TRY.syncNow(internA, 'A')).toBe(true)
    // An action the record leaves out keeps its default.
    expect(await TRY['creators.create'](staffA, 'A')).toBe(true)
  })
})

describe('other routes refuse someone who isn’t named', () => {
  const post = (path: string, p: Person, site: string, body?: unknown) => h.rest(path, { method: 'POST', token: tokens[p.id], site, body })
  it('REST: the review, Sync now and title routes, for each action', async () => {
    await clear()
    await save('A', { 'review.decide': ['position:producer'], syncNow: ['position:producer'], 'titleRules.preview': ['position:producer'], 'titleRules.show': ['position:producer'], 'titleRules.save': ['position:producer'], 'videos.read': ['curate', 'edit', 'position:producer'], 'videos.update': ['curate', 'edit', 'position:producer'], 'creators.read': ['curate', 'edit', 'position:producer'] })
    const c = await creator('A')
    const v = await video('A', c)
    const routes: [string, string, unknown][] = [
      [`/videos/${v}/review`, 'review.decide', { choice: 'show' }],
      [`/creators/${c}/sync`, 'syncNow', {}],
      [`/creators/${c}/title-matches`, 'titleRules.preview', { pattern: 'made' }],
      [`/creators/${c}/show-matches`, 'titleRules.show', { pattern: 'made', ids: [v] }],
      [`/creators/${c}/title-rules`, 'titleRules.save', { pattern: 'made rule' }],
    ]
    for (const [path, , body] of routes) {
      for (const who of [staffA, curatorA, memberA]) expect([403, 404], `${path} ${who.role}`).toContain((await post(path, who, 'A', body)).status)
      expect((await post(path, producerB, 'B', body)).status, `${path} other site`).toBeGreaterThanOrEqual(400)
    }
    for (const [path, , body] of routes.slice(1)) expect((await post(path, producerA, 'A', body)).status, path).not.toBeGreaterThanOrEqual(401)
    const fresh = await video('A', c)
    expect((await post(`/videos/${fresh}/review`, producerA, 'A', { choice: 'show' })).status).toBe(200)
  })
  it('REST: reading, changing, adding and deleting creators and videos', async () => {
    await clear()
    await save('A', everyone(['position:producer']))
    const c = await creator('A')
    const v = await video('A', c)
    const call = (method: string, path: string, p: Person, body?: unknown) => h.rest(path, { method, token: tokens[p.id], site: 'A', body })
    for (const who of [staffA, curatorA, memberA]) {
      expect((await call('GET', `/creators/${c}`, who)).status).toBeGreaterThanOrEqual(400)
      expect((await call('GET', `/videos/${v}`, who)).status).toBeGreaterThanOrEqual(400)
      expect((await call('PATCH', `/creators/${c}`, who, { name: 'Made-up' })).status).toBeGreaterThanOrEqual(400)
      expect((await call('PATCH', `/videos/${v}`, who, { locked: true })).status).toBeGreaterThanOrEqual(400)
      expect((await call('POST', '/creators', who, { tenant: 'A', name: 'Made-up new', videosDefault: 'picked', channels: [{ handle: '@made-up-rest' }] })).status).toBeGreaterThanOrEqual(400)
      expect((await call('DELETE', `/creators/${c}`, who)).status).toBeGreaterThanOrEqual(400)
      expect((await call('DELETE', `/videos/${v}`, who)).status).toBeGreaterThanOrEqual(400)
    }
    expect((await call('GET', `/creators/${c}`, producerA)).status).toBe(200)
    expect((await call('PATCH', `/videos/${v}`, producerA, { locked: true })).status).toBe(200)
    expect((await call('DELETE', `/videos/${v}`, producerA)).status).toBe(200)
  })
  it('GraphQL: reading and deleting, for someone who isn’t named and someone who is', async () => {
    await clear()
    await save('A', everyone(['position:producer']))
    const c = await creator('A')
    const { schema } = configToSchema(payload.config)
    const ask = async (p: Person, source: string) => {
      const req = await createLocalReq({ user: p as never, context: { site: 'A' } }, payload)
      const r = await graphql({ schema, source, contextValue: { req, headers: new Headers() } })
      return { errors: r.errors?.length ?? 0, data: r.data as Doc | null }
    }
    for (const who of [staffA, curatorA]) {
      const read = await ask(who, `{ Creator(id: "${c}") { id } }`)
      expect(read.errors > 0 || read.data?.Creator === null).toBe(true)
      expect((await ask(who, `mutation { deleteCreator(id: "${c}") { id } }`)).errors).toBeGreaterThan(0)
    }
    expect((await ask(producerA, `{ Creator(id: "${c}") { id } }`)).data?.Creator?.id).toBe(c)
    expect((await ask(producerA, `mutation { deleteCreator(id: "${c}") { id } }`)).data?.deleteCreator?.id).toBe(c)
  })
})

describe('who may use the settings record', () => {
  it('only an admin reads, adds, changes or deletes it, over the Local API, REST and GraphQL', async () => {
    await clear()
    const record = await save('A', everyone([]))
    for (const who of [staffA, curatorA, producerA, memberA]) {
      expect(await ok(payload.find({ collection: SLUG as never, ...as(who, 'A') }))).toBe(false)
      expect(await ok(payload.findByID({ collection: SLUG as never, id: String(record.id), ...as(who, 'A') }))).toBe(false)
      expect(await ok(payload.create({ collection: SLUG as never, data: { tenant: 'B', grants: everyone(['edit']) } as never, ...as(who, 'B') }))).toBe(false)
      expect(await ok(payload.update({ collection: SLUG as never, id: String(record.id), data: { grants: everyone(['edit', 'curate']) } as never, ...as(who, 'A') }))).toBe(false)
      expect(await ok(payload.delete({ collection: SLUG as never, id: String(record.id), ...as(who, 'A') }))).toBe(false)
      const rest = (method: string, path: string, body?: unknown) => h.rest(path, { method, token: tokens[who.id], site: 'A', body })
      expect((await rest('GET', `/${SLUG}`)).status).toBeGreaterThanOrEqual(400)
      expect((await rest('GET', `/${SLUG}/${record.id}`)).status).toBeGreaterThanOrEqual(400)
      expect((await rest('POST', `/${SLUG}`, { tenant: 'B', grants: everyone(['edit']) })).status).toBeGreaterThanOrEqual(400)
      expect((await rest('PATCH', `/${SLUG}/${record.id}`, { grants: everyone(['edit']) })).status).toBeGreaterThanOrEqual(400)
      expect((await rest('DELETE', `/${SLUG}/${record.id}`)).status).toBeGreaterThanOrEqual(400)
      const { schema } = configToSchema(payload.config)
      const req = await createLocalReq({ user: who as never }, payload)
      const g = await graphql({ schema, source: '{ PlaylistsPermissionsDocs { docs { id } } }', contextValue: { req, headers: new Headers() } })
      expect((g.errors?.length ?? 0) > 0 || g.data?.PlaylistsPermissionsDocs === null).toBeTruthy()
      const m = await graphql({ schema, source: `mutation { deletePlaylistsPermissions(id: "${record.id}") { id } }`, contextValue: { req, headers: new Headers() } })
      expect(m.errors?.length ?? 0).toBeGreaterThan(0)
    }
    // Nothing above changed it.
    const still = (await payload.findByID({ collection: SLUG as never, id: String(record.id), overrideAccess: true, depth: 0 })) as Doc
    expect(still.grants['syncNow']).toEqual([])
    // An admin may.
    const asAdmin = (method: string, path: string, body?: unknown) => h.rest(path, { method, token: tokens[admin.id], site: 'A', body })
    expect((await asAdmin('GET', `/${SLUG}/${record.id}`)).status).toBe(200)
    expect((await asAdmin('PATCH', `/${SLUG}/${record.id}`, { grants: everyone(['edit']) })).status).toBe(200)
    expect(await ok(payload.delete({ collection: SLUG as never, id: String(record.id), ...as(admin, 'A') }))).toBe(true)
  })
  it('a person who holds every action still can’t reach it, and signed out gets nothing', async () => {
    await clear()
    await save('A', everyone(['position:producer', 'curate', 'edit']))
    expect(await ok(payload.find({ collection: SLUG as never, ...as(producerA, 'A') }))).toBe(false)
    expect(await ok(payload.find({ collection: SLUG as never, ...as(null, 'A') }))).toBe(false)
    expect((await h.rest(`/${SLUG}`, { site: 'A' })).status).toBeGreaterThanOrEqual(400)
  })
  it('one record for each site: a second for the same site is refused, another site’s is fine', async () => {
    await clear()
    await save('A', everyone([]))
    expect(await ok(save('A', everyone(['edit'])))).toBe(false)
    expect(await ok(save('B', everyone(['edit'])))).toBe(true)
    // Moving a record onto a site that has one is refused too.
    const b = (await payload.find({ collection: SLUG as never, where: { tenant: { equals: 'B' } }, overrideAccess: true, depth: 0 })).docs[0] as Doc
    expect(await ok(payload.update({ collection: SLUG as never, id: String(b.id), data: { tenant: 'A' } as never, ...as(admin, 'A') }))).toBe(false)
  })
  it('six saves for one site at the same moment store one record, and the site keeps what was saved', async () => {
    const stored = async () => (await payload.find({ collection: SLUG as never, where: { tenant: { equals: 'A' } }, overrideAccess: true, depth: 0, pagination: false })).docs as Doc[]
    // Over REST, as the admin screen saves.
    for (let round = 0; round < 4; round++) {
      await clear()
      const answers = await Promise.all(Array.from({ length: 6 }, () => h.rest(`/${SLUG}`, { method: 'POST', token: tokens[admin.id], site: 'A', body: { tenant: 'A', grants: everyone([]) } })))
      const statuses = answers.map((a) => a.status)
      expect(statuses.filter((x) => x === 201), `round ${round}: ${statuses.join(' ')}`).toHaveLength(1)
      // The rest are refused: by the hook or the unique index (400), or by the database's write conflict (409).
      expect(statuses.filter((x) => x !== 201).every((x) => x === 400 || x === 409), `round ${round}: ${statuses.join(' ')}`).toBe(true)
      for (const a of answers.filter((x) => x.status === 400)) expect(a.body.errors[0].message).toBe(ONE_PER_SITE_MESSAGE)
      const docs = await stored()
      expect(docs, `round ${round}`).toHaveLength(1)
      expect(docs[0]!.siteKey).toBe('A')
      // The site is still as narrow as it was saved, where six stored records used to read as the defaults.
      expect(await TRY.syncNow(staffA, 'A'), `round ${round}`).toBe(false)
      expect(await TRY['creators.read'](curatorA, 'A'), `round ${round}`).toBe(false)
    }
    // Over the Local API.
    for (let round = 0; round < 3; round++) {
      await clear()
      const settled = await Promise.allSettled(Array.from({ length: 6 }, () => save('A', everyone([]))))
      expect(settled.filter((x) => x.status === 'fulfilled'), `local round ${round}`).toHaveLength(1)
      expect(await stored(), `local round ${round}`).toHaveLength(1)
      expect(await TRY.syncNow(staffA, 'A'), `local round ${round}`).toBe(false)
    }
    // Another site saves at the same moment as this one: both are stored.
    await clear()
    const both = await Promise.all(['A', 'B'].map((site) => h.rest(`/${SLUG}`, { method: 'POST', token: tokens[admin.id], site, body: { tenant: site, grants: everyone([]) } })))
    expect(both.map((x) => x.status)).toEqual([201, 201])
  })
  it('the unique site key refuses a second record the count didn’t see, with the same words, and stores nothing', async () => {
    await clear()
    // A record that holds site A's key under another site name: the hook's count for site A finds none.
    await raw().insertOne({ tenant: 'made-up-elsewhere', siteKey: 'A', grants: everyone([]) })
    const r = await h.rest(`/${SLUG}`, { method: 'POST', token: tokens[admin.id], site: 'A', body: { tenant: 'A', grants: everyone(['edit']) } })
    expect(r.status).toBe(400)
    expect(r.body.errors[0].message).toBe(ONE_PER_SITE_MESSAGE)
    const local = await save('A', everyone(['edit'])).then(() => null, (e: Doc) => e)
    expect(local?.status).toBe(400)
    expect(local?.name).toBe('ValidationError')
    expect((await payload.count({ collection: SLUG as never, overrideAccess: true })).totalDocs).toBe(1)
    expect((await payload.count({ collection: SLUG as never, where: { tenant: { equals: 'A' } }, overrideAccess: true })).totalDocs).toBe(0)
  })
  it('the site key is the plugin’s to write: a sent value is replaced on create and on every change, and a move takes it along', async () => {
    await clear()
    const made = (await payload.create({ collection: SLUG as never, data: { tenant: 'A', siteKey: 'B', grants: everyone([]) } as never, ...as(admin, 'A') })) as Doc
    const read = async () => (await payload.findByID({ collection: SLUG as never, id: String(made.id), overrideAccess: true, depth: 0 })) as Doc
    expect((await read()).siteKey).toBe('A')
    await payload.update({ collection: SLUG as never, id: String(made.id), data: { siteKey: 'made-up', grants: everyone(['edit']) } as never, ...as(admin, 'A') })
    expect((await read()).siteKey).toBe('A')
    // Site B's key was never taken, so site B can still save its own.
    expect(await ok(save('B', everyone([])))).toBe(true)
    await raw().deleteMany({ tenant: 'B' })
    await payload.update({ collection: SLUG as never, id: String(made.id), data: { tenant: 'B' } as never, ...as(admin, 'A') })
    expect((await read()).siteKey).toBe('B')
    expect(await ok(save('B', everyone([])))).toBe(false)
    expect(await ok(save('A', everyone([])))).toBe(true)
  })
  it('refuses a record with no site', async () => {
    await clear()
    expect(await ok(payload.create({ collection: SLUG as never, data: { grants: everyone([]) } as never, ...as(admin, 'A') }))).toBe(false)
  })
  it('refuses what isn’t a valid setting, and stores nothing', async () => {
    await clear()
    const bad: [string, unknown][] = [
      ['an action that isn’t on the list', { 'made.up': ['edit'] }],
      ['an action that can’t be granted', { 'usage.readTotal': ['edit'] }],
      ['a holder that isn’t a role or a position', { syncNow: ['admin'] }],
      ['an unknown position', { syncNow: ['position:nobody'] }],
      ['an empty position', { syncNow: ['position:'] }],
      ['a position name with spaces around it', { syncNow: ['position: producer'] }],
      ['a holder twice', { syncNow: ['edit', 'edit'] }],
      ['a list that isn’t a list', { syncNow: 'edit' }],
      ['holders that aren’t text', { syncNow: [1] }],
      ['an array', [1, 2]],
      ['a number', 5],
      ['too many holders', { syncNow: Array.from({ length: 61 }, (_, i) => `position:p${i}`) }],
    ]
    for (const [label, grants] of bad) expect(await ok(save('A', grants)), label).toBe(false)
    expect((await payload.count({ collection: SLUG as never, overrideAccess: true })).totalDocs).toBe(0)
    expect(await ok(save('A', { syncNow: ['edit', 'position:producer'] }))).toBe(true)
  })
})

describe('anything broken reads as the defaults, never as more', () => {
  const narrow = async () => {
    await clear()
    await save('A', everyone([]))
    expect(await TRY.syncNow(staffA, 'A')).toBe(false)
  }
  it('one unknown key in a record leaves a narrowed site as narrow as it was, for every action', async () => {
    await narrow()
    await save('B', everyone([]))
    await raw().deleteMany({ tenant: 'A' })
    await raw().insertOne({ tenant: 'A', siteKey: 'A', grants: { ...everyone([]), 'made.up': ['curate', 'edit'], 'usage.readTotal': ['edit'] } })
    for (const a of ACTIONS) {
      expect(await TRY[a.key](staffA, 'A'), a.key).toBe(false)
      expect(await TRY[a.key](curatorA, 'A'), a.key).toBe(false)
    }
    expect(await TRY.syncNow(admin, 'A')).toBe(true)
    // Site B's own valid record still holds.
    expect(await TRY.syncNow(staffB, 'B')).toBe(false)
  })
  it('an unknown key next to a position-only grant keeps the grant: the position holds it and the site’s staff don’t', async () => {
    await clear()
    await raw().insertOne({ tenant: 'A', siteKey: 'A', grants: { syncNow: ['position:producer'], 'made.up': ['edit'] } })
    expect(await TRY.syncNow(producerA, 'A')).toBe(true)
    expect(await TRY.syncNow(staffA, 'A')).toBe(false)
    expect(await TRY.syncNow(producerB, 'B')).toBe(false)
  })
  it('an action whose entry is malformed goes to admins only, and the record’s other actions keep what it says', async () => {
    const malformed: unknown[] = [['made-up-holder'], { edit: true }, [null], 'edit', ['edit', 'edit'], ['position:'], Array.from({ length: 61 }, (_, i) => `position:p${i}`), 7, null]
    for (const entry of malformed) {
      await clear()
      await raw().insertOne({ tenant: 'A', siteKey: 'A', grants: { syncNow: entry, 'creators.read': ['position:producer'] } })
      const label = JSON.stringify(entry)?.slice(0, 40)
      // Editors hold Sync now by default; with a malformed entry nobody but an admin does.
      expect(await TRY.syncNow(staffA, 'A'), label).toBe(false)
      expect(await TRY.syncNow(producerA, 'A'), label).toBe(false)
      expect(await TRY.syncNow(admin, 'A'), label).toBe(true)
      // The valid entry beside it is kept as it is.
      expect(await TRY['creators.read'](producerA, 'A'), label).toBe(true)
      expect(await TRY['creators.read'](staffA, 'A'), label).toBe(false)
      // An action the record doesn't name is on its default.
      expect(await TRY['creators.create'](staffA, 'A'), label).toBe(true)
      expect(await TRY['creators.create'](curatorA, 'A'), label).toBe(false)
      // Another site is unchanged.
      expect(await TRY.syncNow(staffB, 'B'), label).toBe(true)
    }
  })
  it('two records for one site are read as the defaults for it', async () => {
    await clear()
    await raw().insertOne({ tenant: 'A', grants: everyone([]) })
    await raw().insertOne({ tenant: 'A', grants: everyone([]) })
    expect(await TRY.syncNow(staffA, 'A')).toBe(true)
  })
  it('a record with no site applies to no site', async () => {
    await clear()
    await raw().insertOne({ grants: everyone([]) })
    expect(await TRY.syncNow(staffA, 'A')).toBe(true)
  })
  it('a record whose grants aren’t an object at all is the defaults', async () => {
    for (const grants of ['text', 7, [1], true]) {
      await clear()
      await raw().insertOne({ tenant: 'A', grants })
      expect(await TRY.syncNow(staffA, 'A'), JSON.stringify(grants)).toBe(true)
      expect(await TRY.syncNow(memberA, 'A')).toBe(false)
    }
  })
  it('a read that fails leaves only admins, even for a site narrowed to nobody', async () => {
    await narrow()
    const original = payload.find.bind(payload)
    ;(payload as unknown as { find: unknown }).find = (args: { collection: string }) => (args.collection === SLUG ? Promise.reject(new Error('made-up read failure')) : original(args as never))
    try {
      expect(await TRY.syncNow(staffA, 'A')).toBe(false)
      expect(await TRY.syncNow(memberA, 'A')).toBe(false)
      expect(await TRY.syncNow(producerA, 'A')).toBe(false)
    } finally {
      ;(payload as unknown as { find: unknown }).find = original
    }
    // Once the read works again, the site's own narrowing applies.
    expect(await TRY.syncNow(staffA, 'A')).toBe(false)
  })
  it('a position the host can’t answer for gives nothing, and a stored position that has gone is no one', async () => {
    await clear()
    await save('A', { syncNow: ['position:producer'] })
    const o = optionsOf(payload)
    const real = o.scope.positions!
    for (const sitesFor of [() => { throw new Error('made-up') }, () => Promise.reject(new Error('made-up')), () => true, () => 'A', () => undefined, () => [{}, '', null]] as never[]) {
      o.scope.positions = { ...real, sitesFor }
      expect(await TRY.syncNow(producerA, 'A')).toBe(false)
      expect(await TRY.syncNow(staffA, 'A')).toBe(false)
    }
    o.scope.positions = undefined
    expect(await TRY.syncNow(producerA, 'A')).toBe(false)
    o.scope.positions = real
    expect(await TRY.syncNow(producerA, 'A')).toBe(true)
    // A record that names a position the host no longer lists is still read, and answers by the host's own sites.
    await clear()
    await raw().insertOne({ tenant: 'A', grants: { syncNow: ['position:gone'] } })
    expect(await TRY.syncNow(producerA, 'A')).toBe(false)
    expect(await TRY.syncNow(staffA, 'A')).toBe(false)
  })
  it('a role answer that isn’t a list of sites gives nothing, whatever the settings say', async () => {
    await clear()
    await save('A', everyone(['curate', 'edit']))
    const o = optionsOf(payload)
    const real = o.scope.sitesFor
    try {
      for (const bad of [() => true, () => 'A', () => { throw new Error('made-up') }]) {
        o.scope.sitesFor = bad as never
        expect(await TRY['creators.read'](staffA, 'A')).toBe(false)
      }
    } finally {
      o.scope.sitesFor = real
    }
  })
})

describe('what settings can’t change', () => {
  it('admins keep every action when every list is empty', async () => {
    await clear()
    await save('A', everyone([]))
    for (const a of ACTIONS) expect(await TRY[a.key](admin, 'A'), a.key).toBe(true)
  })
  it('the day’s unit total, the digests and the public read stay as they are with every action given to everyone', async () => {
    await clear()
    await save('A', everyone(['curate', 'edit', 'position:producer', 'position:intern']))
    await payload.delete({ collection: 'playlists-usage', where: {}, overrideAccess: true })
    await payload.create({ collection: 'playlists-usage', data: { day: '2026-12-02', units: 9, digests: { A: { daily: 1 } }, bySite: { s_A: 1 } } as never, overrideAccess: true })
    const doc = (await payload.find({ collection: 'playlists-usage', depth: 0, ...as(producerA, 'A') })).docs[0] as Doc | undefined
    expect(doc?.units).toBeUndefined()
    expect(doc?.digests).toBeUndefined()
    expect(await ok(payload.find({ collection: 'playlists-usage', where: { units: { greater_than: 0 } }, ...as(producerA, 'A') }))).toBe(false)
    // A visitor still reads only what's public, and a filter on an internal field is still refused.
    const c = await creator('A', { listed: false })
    const found = await payload.find({ collection: 'creators', depth: 0, ...as(null, 'A') })
    expect(found.docs.map((d) => String(d.id))).not.toContain(c)
    expect(await ok(payload.find({ collection: 'creators', where: { syncNote: { exists: true } }, ...as(null, 'A') }))).toBe(false)
  })
  it('a holder’s sync fields and site stay closed: moving a record to another site is for admins only', async () => {
    await clear()
    await save('A', everyone(['position:producer']))
    const c = await creator('A')
    expect(await ok(payload.update({ collection: 'creators', id: c, data: { tenant: 'B' } as never, ...as(producerA, 'A') }))).toBe(false)
    expect(await ok(payload.update({ collection: 'creators', id: c, data: { syncNote: 'Made-up note' } as never, ...as(producerA, 'A') }))).toBe(true)
    const stored = (await payload.findByID({ collection: 'creators', id: c, overrideAccess: true, depth: 0 })) as Doc
    expect(stored.syncNote ?? null).toBeNull()
    expect(stored.tenant).toBe('A')
  })
  it('a curator named for the narrow action only changes the narrow fields', async () => {
    await clear()
    await save('A', { 'creators.update': ['position:producer'], 'creators.updateAll': ['edit'], 'videos.update': ['position:producer'], 'videos.updateAll': ['edit'] })
    const c = await creator('A')
    expect(await ok(payload.update({ collection: 'creators', id: c, data: { shortName: 'Short' } as never, ...as(producerA, 'A') }))).toBe(true)
    expect(await ok(payload.update({ collection: 'creators', id: c, data: { name: 'Renamed' } as never, ...as(producerA, 'A') }))).toBe(false)
    const v = await video('A', c)
    expect(await ok(payload.update({ collection: 'videos', id: v, data: { locked: true } as never, ...as(producerA, 'A') }))).toBe(true)
    expect(await ok(payload.update({ collection: 'videos', id: v, data: { title: 'Retitled' } as never, ...as(producerA, 'A') }))).toBe(false)
    // The editors, named for the whole action, still change anything.
    expect(await ok(payload.update({ collection: 'videos', id: v, data: { title: 'Retitled' } as never, ...as(staffA, 'A') }))).toBe(true)
  })
  it('the review claim stays atomic when it is given to a position: two at once, one answer', async () => {
    await clear()
    await save('A', { 'review.decide': ['position:producer', 'position:intern'], 'videos.read': ['position:producer', 'position:intern'], 'videos.update': ['position:producer', 'position:intern'] })
    const v = await video('A', await creator('A'))
    const [x, y] = await Promise.allSettled([
      reviewVideo(payload, { req: await reqOf(producerA, 'A'), id: v, choice: 'show' }),
      reviewVideo(payload, { req: await reqOf(internA, 'A'), id: v, choice: 'hide' }),
    ])
    expect([x.status, y.status].sort()).toEqual(['fulfilled', 'rejected'])
  })
  it('the settings read is asked for once for each request, however many actions are checked', async () => {
    await clear()
    await save('A', everyone(['position:producer']))
    const original = payload.find.bind(payload)
    let reads = 0
    ;(payload as unknown as { find: unknown }).find = (args: { collection: string }) => {
      if (args.collection === SLUG) reads++
      return original(args as never)
    }
    try {
      const o = optionsOf(payload)
      const req = await reqOf(producerA, 'A')
      for (const a of ACTION_KEYS) await actionSites(o, req, a)
      expect(reads).toBe(1)
    } finally {
      ;(payload as unknown as { find: unknown }).find = original
    }
  })
})

describe('the settings read during one query', () => {
  it('a curator’s filter through a video’s creator reads the settings once, across the copies of the request made for it', async () => {
    await clear()
    await save('A', everyone(['curate']))
    const c = await creator('A', { shows: [{ playlist: 'PLmadeupReadOnce', name: 'Made-up show', kind: 'show', display: 'own' }] })
    await video('A', c)
    const original = payload.find.bind(payload)
    let reads = 0
    ;(payload as unknown as { find: unknown }).find = (args: { collection: string }) => {
      if (args.collection === SLUG) reads++
      return original(args as never)
    }
    try {
      const found = await payload.count({ collection: 'videos', where: { and: [{ locked: { not_equals: true } }, { 'creator.shows.name': { equals: 'Made-up show' } }] }, ...as(curatorA, 'A') })
      expect(found.totalDocs).toBe(1)
      expect(reads).toBe(1)
    } finally {
      ;(payload as unknown as { find: unknown }).find = original
    }
  })
})

describe('checking a setting', () => {
  it('accepts nothing stored, the defaults and a mix of roles and positions', () => {
    expect(parseGrants(undefined).ok).toBe(true)
    expect(parseGrants(null).ok).toBe(true)
    expect(parseGrants({}).ok).toBe(true)
    expect(parseGrants(Object.fromEntries(ACTIONS.map((a) => [a.key, a.defaults]))).ok).toBe(true)
    expect(parseGrants({ syncNow: ['edit', 'curate', 'position:producer'] }, ['producer']).ok).toBe(true)
  })
  it('refuses a position the site doesn’t offer only when it is given the site’s list', () => {
    expect(parseGrants({ syncNow: ['position:other'] }).ok).toBe(true)
    expect(parseGrants({ syncNow: ['position:other'] }, ['producer']).ok).toBe(false)
  })
  it('refuses keys that could reach the prototype or aren’t actions', () => {
    expect(parseGrants(JSON.parse('{"__proto__": ["edit"]}')).ok).toBe(false)
    expect(parseGrants({ constructor: ['edit'] }).ok).toBe(false)
    expect(parseGrants(new Map()).ok).toBe(false)
  })
  it('reading a stored value skips unknown keys, closes a malformed entry and leaves the rest', () => {
    const read = readGrants(JSON.parse('{"__proto__": ["edit"], "made.up": ["edit"], "syncNow": ["position:producer"], "creators.read": "edit", "videos.read": []}'))
    expect(read).toEqual({ ok: true, grants: { syncNow: ['position:producer'], 'creators.read': [], 'videos.read': [] }, skipped: 2, closed: ['creators.read'] })
    expect(Object.getPrototypeOf((read as { grants: object }).grants)).toBe(Object.prototype)
    expect(readGrants(undefined)).toEqual({ ok: true, grants: {}, skipped: 0, closed: [] })
    expect(readGrants(null)).toEqual({ ok: true, grants: {}, skipped: 0, closed: [] })
    for (const v of ['text', 7, [1], new Map(), true]) expect(readGrants(v)).toEqual({ ok: false })
    // A save is still all or nothing.
    expect(parseGrants({ 'made.up': ['edit'], syncNow: ['edit'] }).ok).toBe(false)
    expect(parseGrants({ syncNow: 'edit' }).ok).toBe(false)
  })
  it('the defaults are the rules from before settings existed', () => {
    expect(DEFAULT_GRANTS['syncNow']).toEqual(['edit'])
    expect(DEFAULT_GRANTS['review.decide']).toEqual(['curate', 'edit'])
    expect(DEFAULT_GRANTS['creators.delete']).toEqual(['edit'])
    expect(ACTION_KEYS).toHaveLength(19)
  })
})
