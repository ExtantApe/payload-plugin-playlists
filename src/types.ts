import type { CollectionConfig, Field, Payload, PayloadRequest } from 'payload'

import type { SafeGet } from './safeFetch.js'

export type SiteId = string | number

/** A site's answer that may be async. */
type Maybe<T> = T | Promise<T>

/**
 * Who belongs to which site, and who may do what. The plugin builds every query itself from these answers: a provider
 * never hands back a query that's passed through.
 *
 * Each answer must be exactly what's asked for. `isAdmin` passes only on `true`; `sitesFor` counts only when it's an
 * array (of strings or numbers); `ofRequest` counts only when it's a string or a number. Anything else, a thrown error
 * included, is a no.
 */
export type ScopeProvider = {
  /** The field that holds a record's site, e.g. `tenant`, added by the site's multi-tenant plugin. Leave it out on a single-site install. */
  field?: string
  /** The visitor's site. `null` means nothing is publicly readable. Not needed without `field`. */
  ofRequest?: (req: PayloadRequest) => Maybe<SiteId | null>
  /** The sites where this person may curate (review videos) or edit (manage creators and videos). Without `field`, any non-empty array means "yes". */
  sitesFor: (req: PayloadRequest, role: 'curate' | 'edit') => Maybe<SiteId[]>
  /** A platform admin: everything, every site. */
  isAdmin: (req: PayloadRequest) => Maybe<boolean>
  /**
   * Positions, for a host that has them. Who may do each staff action is set on the admin screen, per site, and each
   * action can be given to a role (`curate`, `edit`) or to a position. The plugin knows nothing else about positions.
   */
  positions?: {
    /** The position names the screen offers, or a function that lists them. */
    names: string[] | ((payload: Payload) => Maybe<string[]>)
    /** The sites where this person holds the position. Anything but an array of ids, or a throw, is none. */
    sitesFor: (req: PayloadRequest, name: string) => Maybe<SiteId[]>
  }
}

/** What the site's classifier says about one video. */
export type Classified = {
  /** One of `kinds`. */
  kind: string
  /** `false` when the video isn't about the site's subject (the site's own rule). Anything but `false` is "about it". */
  relevant?: boolean
  /** Names of the topics the video is about (e.g. scientific names), resolved by `topics.resolve`. */
  topics?: string[]
  /** The whole video is about one topic. */
  singleTopic?: boolean
}

/**
 * What the classifier is given for each video: titles and descriptions only (the owner, 2026-11-11),
 * with the channel's public name. No thumbnails, no comments, nothing about visitors.
 */
export type ClassifyInput = {
  key: string
  title: string
  description: string
  channel: string
  /** The name of the show (or podcast) the video belongs to, when it belongs to one. A site's editors set it, so it is untrusted text, cut to `classifyShowNameChars`. */
  show?: string
  /** Sent only for a finished live recording. */ live?: true }

export type ClassifyHook = (videos: ClassifyInput[], ctx: { req: PayloadRequest }) => Promise<Map<string, Classified>>

/** A message for the site's notifications (or Notifications plugin). */
export type PlaylistsNotice =
  | { kind: 'playlists.review'; site: SiteId | null; waiting: number; urgent: boolean }
  | { kind: 'playlists.sync-problem'; site: SiteId | null; creator: string; problem: 'quota' | 'cap' | 'site-cap' | 'channel-not-found' | 'error'; note: string }

export type TopicsOption = {
  /** The collection a video's topics point at, e.g. `taxa`. */
  relationTo: string
  /** Field names on videos (the site's own names are kept). */
  field?: string
  stateField?: string
  namesField?: string
  /** Field names on a creator's channels. */
  modeField?: string
  titlesField?: string
  /** The playlist rule value that puts a playlist's videos on topic pages automatically. */
  playlistRule?: string
  filterOptions?: Record<string, unknown>
  /** A topic id for a name the classifier gave, or null. */
  resolve: (name: string, req: PayloadRequest) => Maybe<SiteId | null>
}

export type Option = { label: string; value: string }

/** How the curator's yes is set: per creator (the owner, 2026-11-11), or per channel. */
export type CurationLevel = 'creator' | 'channel'
/**
 * Gone videos: keep their details, or clear YouTube's details after a grace period. The owner chose (2026-11-11)
 * to clear them if YouTube's terms call for it. The terms haven't been read yet, so the default stays `keep`.
 */
export type GoneVideos = 'keep' | 'clear'

export type CollectionOverride = (collection: CollectionConfig) => CollectionConfig

export type PlaylistsOptions = {
  /** Slugs. `ruleLog` defaults to `playlists-rule-log`; a site with its own rule log passes that slug here. */
  collections?: { creators?: string; videos?: string; usage?: string; ruleLog?: string; permissions?: string }
  overrides?: { creators?: CollectionOverride; videos?: CollectionOverride; usage?: CollectionOverride; ruleLog?: CollectionOverride }
  scope: ScopeProvider
  youtube?: {
    /** The Data API key. The plugin never reads `process.env`. `null` means RSS-only. */
    apiKey?: (req: PayloadRequest) => Maybe<string | null>
    /** Units a day across every site, well under YouTube's quota. Default 2,000. */
    dailyUnitCap?: number
    /**
     * One site's share of the day's units, for every run of that site (the cron's and Sync now), so one site can't
     * spend every site's units. Left out, a site may use up to the whole cap.
     */
    siteDailyUnitCap?: number
    /** The zone YouTube's daily quota resets in (unverified: Pacific). Default `America/Los_Angeles`. */
    quotaTimeZone?: string
    /** Read each channel's public feed before any API call. Default true. Turn off if YouTube's terms or robots.txt say no. */
    rss?: boolean
    /** The fetch to use; tests pass a fake. Default the global fetch. */
    fetch?: typeof fetch
    /**
     * How long one Data API call may take, in milliseconds. Default 15,000. When it runs out, the sync fails closed:
     * it keeps nothing of the run on the creator except the time of the attempt and a note.
     */
    timeoutMs?: number
    /** Waits between retries; tests pass a fake. */
    sleep?: (ms: number) => Promise<void>
  }
  /** Outside calls allowed (YouTube, RSS, notifications). Only an exact `true` allows any. */
  enabled: (req: PayloadRequest) => Maybe<boolean>
  schedule?: { timeZone?: string; defaultHour?: number }
  /** A new creator's "Which videos". Default `picked`: a new creator's videos wait for a curator's yes, and a curator can set a trusted creator to `rules` (the owner, 2026-11-11). A stored creator with no value counts as `picked`. */
  defaults?: { videosDefault?: 'rules' | 'picked' }
  curation?: {
    level?: CurationLevel
    /** Videos waiting past this many send the digest at once. Default 25 (the site's team, 2026-11-11). */
    urgentAt?: number
  }
  goneVideos?: { mode?: GoneVideos; clearAfterDays?: number }
  /**
   * The creator list. `hideEmpty` (default `true`) leaves out a creator with no video showing, unless the creator is
   * marked Coming soon. `false` lists every listed creator.
   */
  listing?: { hideEmpty?: boolean }
  /** Sync now: minutes a creator rests after any sync before a person can start another. Default 10; 0 turns it off. */
  syncNow?: { cooldownMinutes?: number }
  kinds?: Option[]
  shownKinds?: string[]
  topicKinds?: string[]
  /**
   * The kinds on the grid's first tab, Featured. Left out or empty, the first tab is every video a visitor may see
   * except the own-tab kinds. Values from `kinds`, and none from `ownTabKinds` or `suggestedKinds`.
   */
  featuredKinds?: string[]
  /** Kinds that show only in a tab of their own, never on the first tab. Values from `kinds`. Default none. */
  ownTabKinds?: string[]
  /**
   * Kinds the sync only suggests: a video of one stays hidden and waits in the review queue until a curator says
   * Always show, whatever the creator's "Which videos". Each gets a tab of its own. Values from `kinds`, and none
   * from `shownKinds`. Default none.
   */
  suggestedKinds?: string[]
  /**
   * Finished recordings of live streams. Left out, every live video stays hidden. With `kinds` (each one of
   * `suggestedKinds`; empty means off), a finished recording goes to the classifier, and an answer in `kinds` or in
   * `shownKinds` waits in the review queue for a curator's yes on that one video. `scope` is `'shows'` (default: only
   * episodes of a show whose row has `allowLive` ticked) or `'all'` (any recording on the creator's channels).
   */
  live?: { kinds: string[]; scope?: 'shows' | 'all' }
  topics?: TopicsOption
  classify?: ClassifyHook
  /** How much of each description the classifier gets. Default 700 characters; 0 sends titles only. */
  classifyDescriptionChars?: number
  /** How much of a show's name the classifier gets, as untrusted context. Default 60; 0 leaves the name out. */
  classifyShowNameChars?: number
  /** The site's cache: called after a sync or a person's change. */
  revalidate?: (args: { site: SiteId | null; tag: 'creators' | 'videos' }) => void
  notify?: (notice: PlaylistsNotice, ctx: { req: PayloadRequest }) => Promise<void>
  /** Podcasts and shows. */
  shows?: {
    /**
     * The site's own setting for how podcasts and shows are displayed, for creators and shows set to follow it: `keep`
     * (under the creator), `own` (an entry of their own) or `hide`. Nothing, or any other answer, means `own`. A check
     * that throws hides them.
     */
    siteDisplay?: (req: PayloadRequest) => Maybe<'keep' | 'own' | 'hide' | null | undefined>
    /**
     * Where covers and people's own logos are kept: an upload collection of the site. With it, each show gets
     * `logoUpload`, `coverUpload`, `feed` and `coverFrom`, and the sync downloads a show's cover once and stores it
     * there. Without it, a show's picture is YouTube's cover link.
     */
    media?: {
      /** The upload collection's slug, e.g. `media`. */
      collection: string
      /** The field on that collection that holds a record's site. Default `scope.field`. */
      siteField?: string
      /** The fields of a new media record besides its site, such as alt text. Default `{ alt: '<name> cover' }`. */
      data?: (args: { site: SiteId | null; creator: { id: string; name: string }; show: { playlist: string; name: string }; req: PayloadRequest }) => Maybe<Record<string, unknown>>
    }
    /**
     * The hosts a cover may be downloaded from. Default YouTube's image hosts. A site that uses show feeds adds the
     * hosts its shows' artwork lives on; `'*'` allows any public https host.
     */
    coverHosts?: string[]
    /** The reader for feeds and covers; tests pass a fake. Default the plugin's own, with the limits in the README. */
    get?: SafeGet
  }
  labels?: { group?: string; listed?: string }
  /**
   * The admin's review view and its nav link. `reviewPath` is where it lives under the admin route (default
   * `/playlists-review`). `false` leaves both out; the Sync now button and the two routes stay.
   */
  admin?: { reviewPath?: string } | false
  ensureIndexes?: 'startup' | 'manual'
  /**
   * Title patterns and title rules: a curator previews a creator's hidden videos by title, shows the ones they pick, and
   * saves a pattern as a rule the sync applies to new videos. `enabled: false` turns off the three routes and the
   * sync step; stored rules stay. Default on.
   */
  titleRules?: { enabled?: boolean }
}

export type ResolvedOptions = PlaylistsOptions & {
  collections: { creators: string; videos: string; usage: string; ruleLog: string; permissions: string }
  kinds: Option[]
  shownKinds: string[]
  topicKinds: string[]
  /** Empty when the site names none. */
  featuredKinds: string[]
  /** The site's `ownTabKinds` and its `suggestedKinds` together. */
  ownTabKinds: string[]
  suggestedKinds: string[]
  /** `live`, checked. Null when `live` is left out or has no kinds. */
  liveOpt: { kinds: string[]; scope: 'shows' | 'all' } | null
  curationLevel: CurationLevel
  urgentAt: number
  goneMode: GoneVideos
  clearAfterDays: number
  dailyUnitCap: number
  siteDailyUnitCap: number | null
  syncNowCooldownMs: number
  quotaTimeZone: string
  rss: boolean
  timeZone: string
  defaultHour: number
  videosDefault: 'rules' | 'picked'
  descriptionChars: number
  showNameChars: number
  timeoutMs: number
  adminReviewPath: string
  /** `shows.media`, checked, with its site field filled in. Null without it. */
  showsMedia: { collection: string; siteField: string | null; data?: NonNullable<NonNullable<PlaylistsOptions['shows']>['media']>['data'] } | null
  coverHosts: string[]
  hideEmpty: boolean
  titleRules: { enabled: boolean }
}

export type { Field }
