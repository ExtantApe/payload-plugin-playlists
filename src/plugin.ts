import type { Config, Plugin } from 'payload'

import { keepQueryGuardLast } from './access.js'
import { creatorsCollection, PACKAGE, permissionsCollection, ruleLogCollection, usageCollection, videosCollection } from './collections.js'
import { YOUTUBE_IMAGE_HOSTS } from './ids.js'
import { keepNoCopy, keepShape } from './noCopy.js'
import { functionsOf, protect } from './protect.js'
import type { Option, ResolvedOptions, PlaylistsOptions } from './types.js'

/** A short neutral list; a site passes its own. */
export const DEFAULT_KINDS: Option[] = [
  { label: 'Explainer', value: 'explainer' },
  { label: 'How-to', value: 'how-to' },
  { label: 'Field trip', value: 'field' },
  { label: 'Review', value: 'review' },
  { label: 'Vlog', value: 'vlog' },
  { label: 'Other', value: 'other' },
]
export const DEFAULT_SHOWN_KINDS = ['explainer', 'how-to', 'field']

const fail = (message: string): never => {
  throw new Error(`Playlists: ${message}`)
}
const isFn = (v: unknown) => typeof v === 'function'
const isZone = (z: unknown) => {
  if (typeof z !== 'string' || !z) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: z })
    return true
  } catch {
    return false
  }
}

export function checkOptions(options: PlaylistsOptions, config: Config): ResolvedOptions {
  if (!options || typeof options !== 'object') fail('playlists() needs its options: scope and enabled at least.')
  const { scope } = options
  if (!scope || typeof scope !== 'object') fail('`scope` is required: { field?, ofRequest?, sitesFor, isAdmin }.')
  if (!isFn(scope.sitesFor) || !isFn(scope.isAdmin)) fail('`scope.sitesFor` and `scope.isAdmin` must be functions.')
  if (scope.field !== undefined && (typeof scope.field !== 'string' || !scope.field)) fail('`scope.field` must name the field that holds a record’s site, or be left out.')
  const pos = scope.positions as unknown
  if (pos !== undefined) {
    const p = pos as { names?: unknown; sitesFor?: unknown }
    if (!p || typeof p !== 'object' || !isFn(p.sitesFor) || !(isFn(p.names) || (Array.isArray(p.names) && p.names.every((n) => typeof n === 'string' && n.length > 0)))) fail('`scope.positions` needs `names` (a list of position names, or a function that gives one) and `sitesFor(req, name)`.')
  }
  if (scope.field && !isFn(scope.ofRequest)) fail('`scope.ofRequest` must be a function (req) => the visitor’s site, or null.')
  if (!isFn(options.enabled)) fail('`enabled` is required: (req) => boolean, whether outside calls are allowed.')
  const yt = options.youtube ?? {}
  if (yt.apiKey !== undefined && !isFn(yt.apiKey)) fail('`youtube.apiKey` must be a function (req) => the key, or null. The plugin never reads the environment.')
  const cap = yt.dailyUnitCap ?? 2000
  if (!(Number.isInteger(cap) && cap > 0)) fail('`youtube.dailyUnitCap` must be a whole number above 0.')
  const siteCap = yt.siteDailyUnitCap ?? null
  if (siteCap !== null && !(Number.isInteger(siteCap) && siteCap > 0 && siteCap <= cap)) fail('`youtube.siteDailyUnitCap` must be a whole number above 0 and no more than `youtube.dailyUnitCap`.')
  const timeoutMs = yt.timeoutMs ?? 15_000
  if (!(Number.isInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= 2_147_483_647)) fail('`youtube.timeoutMs` must be a whole number of milliseconds, from 1 to 2147483647.')
  const cooldown = options.syncNow?.cooldownMinutes ?? 10
  if (!(Number.isInteger(cooldown) && cooldown >= 0)) fail('`syncNow.cooldownMinutes` must be a whole number, 0 or more.')
  const quotaTimeZone = yt.quotaTimeZone ?? 'America/Los_Angeles'
  const timeZone = options.schedule?.timeZone ?? 'UTC'
  if (!isZone(quotaTimeZone) || !isZone(timeZone)) fail('`youtube.quotaTimeZone` and `schedule.timeZone` must be IANA time zones, e.g. "Europe/Paris".')
  const defaultHour = options.schedule?.defaultHour ?? 12
  if (!(Number.isInteger(defaultHour) && defaultHour >= 0 && defaultHour <= 23)) fail('`schedule.defaultHour` must be 0 to 23.')
  const videosDefault = options.defaults?.videosDefault ?? 'picked'
  if (!['rules', 'picked'].includes(videosDefault)) fail('`defaults.videosDefault` must be "rules" or "picked".')
  const curationLevel = options.curation?.level ?? 'creator'
  if (!['creator', 'channel'].includes(curationLevel)) fail('`curation.level` must be "creator" or "channel".')
  const urgentAt = options.curation?.urgentAt ?? 25
  if (!(Number.isInteger(urgentAt) && urgentAt > 0)) fail('`curation.urgentAt` must be a whole number above 0.')
  const goneMode = options.goneVideos?.mode ?? 'keep'
  if (!['keep', 'clear'].includes(goneMode)) fail('`goneVideos.mode` must be "keep" or "clear".')
  const clearAfterDays = options.goneVideos?.clearAfterDays ?? 30
  if (!(Number.isInteger(clearAfterDays) && clearAfterDays >= 0)) fail('`goneVideos.clearAfterDays` must be a whole number, 0 or more.')
  const kinds = options.kinds ?? DEFAULT_KINDS
  if (!Array.isArray(kinds) || !kinds.length || kinds.some((k) => !k || typeof k.value !== 'string' || !k.value || typeof k.label !== 'string')) fail('`kinds` must be a list of { label, value }.')
  const values = new Set(kinds.map((k) => k.value))
  const shownKinds = options.shownKinds ?? (options.kinds ? [] : DEFAULT_SHOWN_KINDS)
  const topicKinds = options.topicKinds ?? shownKinds
  const featuredKinds = options.featuredKinds ?? []
  const suggestedKinds = options.suggestedKinds ?? []
  const ownTab = options.ownTabKinds ?? []
  for (const [name, list] of [['shownKinds', shownKinds], ['topicKinds', topicKinds], ['featuredKinds', featuredKinds], ['ownTabKinds', ownTab], ['suggestedKinds', suggestedKinds]] as const)
    if (!Array.isArray(list) || list.some((k) => !values.has(k))) fail(`\`${name}\` must list values from \`kinds\`.`)
  if (suggestedKinds.some((k) => shownKinds.includes(k))) fail('`suggestedKinds` can’t name a kind from `shownKinds`. A shown kind passes by the rules, and a suggested kind waits for a curator.')
  const ownTabKinds = [...new Set([...ownTab, ...suggestedKinds])]
  if (featuredKinds.some((k) => ownTabKinds.includes(k))) fail('`featuredKinds` can’t name a kind from `ownTabKinds` or `suggestedKinds`. Those show only in their own tab.')
  let liveOpt: ResolvedOptions['liveOpt'] = null
  if (options.live !== undefined) {
    const l = options.live as unknown
    if (!l || typeof l !== 'object' || Array.isArray(l)) fail('`live` must be an object such as { kinds: ["stream"] }, or left out.')
    const { kinds: lk, scope: ls } = l as { kinds?: unknown; scope?: unknown }
    if (!Array.isArray(lk) || lk.some((k) => typeof k !== 'string')) fail('`live.kinds` must be a list of kind values (strings).')
    const liveKinds = lk as string[]
    if (liveKinds.some((k) => !values.has(k) || !suggestedKinds.includes(k))) fail('`live.kinds` must list values from `kinds` that are also in `suggestedKinds`.')
    if (liveKinds.some((k) => shownKinds.includes(k) || featuredKinds.includes(k))) fail('`live.kinds` can’t name a kind from `shownKinds` or `featuredKinds`.')
    if ('scope' in (l as object) && ls !== 'shows' && ls !== 'all') fail('`live.scope` must be "shows" or "all", or left out.')
    if (liveKinds.length) liveOpt = { kinds: [...new Set(liveKinds)], scope: ls === 'all' ? 'all' : 'shows' }
  }
  if (options.topics !== undefined) {
    const t = options.topics
    if (!t || typeof t.relationTo !== 'string' || !t.relationTo || !isFn(t.resolve)) fail('`topics` needs `relationTo` and `resolve(name, req)`.')
  }
  for (const k of ['classify', 'revalidate', 'notify'] as const) if (options[k] !== undefined && !isFn(options[k])) fail(`\`${k}\` must be a function, or left out.`)
  const showNameChars = options.classifyShowNameChars ?? 60
  if (!(Number.isInteger(showNameChars) && showNameChars >= 0)) fail('`classifyShowNameChars` must be a whole number, 0 or more.')
  const descriptionChars = options.classifyDescriptionChars ?? 700
  if (!(Number.isInteger(descriptionChars) && descriptionChars >= 0)) fail('`classifyDescriptionChars` must be a whole number, 0 or more.')
  const adminReviewPath = options.admin === false ? '' : (options.admin?.reviewPath ?? '/playlists-review')
  if (options.admin !== false && !/^\/[\w-]+(\/[\w-]+)*$/.test(adminReviewPath)) fail('`admin.reviewPath` must be a path under the admin route, such as "/watch-review".')
  if (options.listing !== undefined && (!options.listing || typeof options.listing !== 'object')) fail('`listing` must be an object such as { hideEmpty: false }, or left out.')
  const hideEmpty = options.listing?.hideEmpty === undefined ? true : options.listing.hideEmpty
  if (typeof hideEmpty !== 'boolean') fail('`listing.hideEmpty` must be true or false.')
  if (yt.fetch !== undefined && !isFn(yt.fetch)) fail('`youtube.fetch` must be a function, or left out.')
  if (options.overrides !== undefined) {
    for (const [k, fn] of Object.entries(options.overrides)) {
      if (!['creators', 'videos', 'usage', 'ruleLog'].includes(k)) fail(`\`overrides\` names "${k}"; it takes creators, videos, usage and ruleLog.`)
      if (!isFn(fn)) fail(`\`overrides.${k}\` must be a function (collection) => collection.`)
    }
  }
  const tr = options.titleRules
  if (tr !== undefined && (!tr || typeof tr !== 'object' || Array.isArray(tr) || (tr.enabled !== undefined && typeof tr.enabled !== 'boolean'))) fail('`titleRules` must be `{ enabled?: boolean }`, or left out.')
  const shows = options.shows
  if (shows !== undefined && (!shows || typeof shows !== 'object')) fail('`shows` must be an object, or left out.')
  for (const k of ['siteDisplay', 'get'] as const) if (shows?.[k] !== undefined && !isFn(shows[k])) fail(`\`shows.${k}\` must be a function, or left out.`)
  const coverHosts = shows?.coverHosts ?? YOUTUBE_IMAGE_HOSTS
  if (!Array.isArray(coverHosts) || !coverHosts.length || coverHosts.some((h) => typeof h !== 'string' || !(h === '*' || /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h)))) fail('`shows.coverHosts` must list host names in lowercase, such as "images.example.com", or "*" for any public host.')
  let showsMedia: ResolvedOptions['showsMedia'] = null
  if (shows?.media !== undefined) {
    const m = shows.media
    if (!m || typeof m !== 'object' || typeof m.collection !== 'string' || !m.collection) fail('`shows.media` needs `collection`, the slug of an upload collection.')
    const target = (config.collections ?? []).find((c) => c.slug === m.collection)
    if (!target) fail(`\`shows.media.collection\` names "${m.collection}", which isn’t a collection here.`)
    if (!target!.upload) fail(`\`shows.media.collection\` names "${m.collection}", which isn’t an upload collection.`)
    if (m.siteField !== undefined && (typeof m.siteField !== 'string' || !m.siteField)) fail('`shows.media.siteField` must name the field that holds a media record’s site, or be left out.')
    if (m.data !== undefined && !isFn(m.data)) fail('`shows.media.data` must be a function, or left out.')
    showsMedia = { collection: m.collection, siteField: m.siteField ?? scope.field ?? null, data: m.data }
  }
  const collections = { creators: 'creators', videos: 'videos', usage: 'playlists-usage', ruleLog: 'playlists-rule-log', permissions: 'playlists-permissions', ...(options.collections ?? {}) }
  const existing = new Set((config.collections ?? []).map((c) => c.slug))
  for (const slug of Object.values(collections)) if (existing.has(slug)) fail(`the config already has a "${slug}" collection. Remove it: the plugin adds it.`)
  if (options.topics && !existing.has(options.topics.relationTo)) fail(`\`topics.relationTo\` names "${options.topics.relationTo}", which isn’t a collection here.`)
  return {
    ...options,
    collections,
    kinds,
    shownKinds,
    topicKinds,
    featuredKinds: [...new Set(featuredKinds)],
    ownTabKinds,
    suggestedKinds: [...new Set(suggestedKinds)],
    liveOpt,
    curationLevel,
    urgentAt,
    goneMode,
    clearAfterDays,
    dailyUnitCap: cap,
    siteDailyUnitCap: siteCap,
    syncNowCooldownMs: cooldown * 60_000,
    quotaTimeZone,
    rss: yt.rss !== false,
    timeZone,
    defaultHour,
    videosDefault,
    descriptionChars,
    showNameChars,
    timeoutMs,
    adminReviewPath,
    showsMedia,
    coverHosts: [...coverHosts],
    hideEmpty,
    titleRules: { enabled: tr?.enabled !== false },
  }
}

/**
 * Playlists for Payload. Adds `creators`, `videos`, `playlists-usage` and `playlists-rule-log`, with the site's own fields and changes
 * brought in through `overrides`, and keeps the options at `config.custom.playlists` for the sync.
 */
export const playlists =
  (options: PlaylistsOptions): Plugin =>
  (config: Config): Config => {
    const o = checkOptions(options, config)
    const builders = { creators: creatorsCollection, videos: videosCollection, usage: usageCollection, ruleLog: ruleLogCollection, permissions: permissionsCollection } as const
    const collections = (Object.keys(builders) as (keyof typeof builders)[]).map((key) => {
      if (key === 'permissions') return builders.permissions(o)
      const base = builders[key](o)
      const override = o.overrides?.[key]
      if (!override) return base
      // A second build for the override to change as it likes; the plugin's rules are put back from `base`.
      const copy = builders[key](o)
      return protect(base, override(copy), functionsOf(copy))
    })
    const out: Config = {
      ...config,
      collections: [...(config.collections ?? []), ...collections],
      custom: { ...config.custom, playlists: o },
      // Runs after the site's own onInit and those of plugins listed before Playlists. It keeps the query guard last, the shape
      // check on the plugin's collections and duplicating off. A plugin listed after Playlists can still run code after this.
      onInit: async (payload) => {
        await config.onInit?.(payload)
        keepQueryGuardLast(payload, Object.values(o.collections))
        keepShape(payload, Object.values(o.collections))
        keepNoCopy(payload, Object.values(o.collections))
        const site = o.scope.field
        const settings = (payload.collections as Record<string, { config: { fields?: { name?: string }[] } } | undefined>)[o.collections.permissions]
        if (site && settings && !(settings.config.fields ?? []).some((f) => f.name === site))
          payload.logger?.warn?.(`Playlists: the "${o.collections.permissions}" collection has no "${site}" field, so the permissions screen can't save a site's settings and every site keeps the defaults. Add "${o.collections.permissions}" to the collections your multi-tenant plugin covers.`)
      },
    }
    if (options.admin === false) return out
    // The review view and its nav link. Both check the person themselves; a signed-out or unroled visit shows a refusal.
    const components = config.admin?.components
    return {
      ...out,
      admin: {
        ...config.admin,
        components: {
          ...components,
          afterNavLinks: [...(components?.afterNavLinks ?? []), `${PACKAGE}/rsc#ReviewNavLink`],
          views: { ...components?.views, playlistsReview: { Component: `${PACKAGE}/rsc#ReviewView`, path: o.adminReviewPath as `/${string}`, exact: true } },
        },
      },
    }
  }
