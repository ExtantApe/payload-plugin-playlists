// The staff actions a site can hand out, and the plugin's defaults for them. Plain data, no Node imports and no hooks,
// so the server checks, the settings collection and the admin screen all read one list.

export type ActionInfo = {
  key: string
  /** The group the admin screen puts it under. */
  group: 'Creators' | 'Videos' | 'Review' | 'Title rules' | 'Sync' | 'Logs and usage'
  /** What the action is called. */
  title: string
  /** Finishes the sentence "<Who> may …". */
  phrase: string
  /** Who holds it until the site's settings say otherwise: the plugin's original rules. */
  defaults: readonly string[]
}

const STAFF = ['curate', 'edit'] as const
const EDITORS = ['edit'] as const

export const ACTIONS = [
  { key: 'creators.read', group: 'Creators', title: 'Read creators', phrase: 'read every creator of the site, listed or not, with the staff-only fields', defaults: STAFF },
  { key: 'creators.create', group: 'Creators', title: 'Add creators', phrase: 'add creators', defaults: EDITORS },
  { key: 'creators.update', group: 'Creators', title: 'Change a creator’s short name and Coming soon', phrase: 'change a creator’s short name and Coming soon setting', defaults: STAFF },
  { key: 'creators.updateAll', group: 'Creators', title: 'Change everything else on a creator', phrase: 'change every other field on a creator, including channels, shows and covers', defaults: EDITORS },
  { key: 'creators.delete', group: 'Creators', title: 'Delete creators', phrase: 'delete creators', defaults: EDITORS },
  { key: 'videos.read', group: 'Videos', title: 'Read videos', phrase: 'read every video of the site, shown or not, with the staff-only fields', defaults: STAFF },
  { key: 'videos.create', group: 'Videos', title: 'Add videos', phrase: 'add videos by hand', defaults: EDITORS },
  { key: 'videos.update', group: 'Videos', title: 'Change whether a video shows, its kind and its lock', phrase: 'change whether a video shows, its kind and its lock', defaults: STAFF },
  { key: 'videos.updateAll', group: 'Videos', title: 'Change everything else on a video', phrase: 'change every other field on a video', defaults: EDITORS },
  { key: 'videos.delete', group: 'Videos', title: 'Delete videos', phrase: 'delete videos', defaults: EDITORS },
  { key: 'videos.overrideClaim', group: 'Videos', title: 'Change a choice another curator holds', phrase: 'change a choice that another curator already made', defaults: EDITORS },
  { key: 'review.decide', group: 'Review', title: 'Decide on waiting videos', phrase: 'show or hide a waiting video from the review queue', defaults: STAFF },
  { key: 'review.queue', group: 'Review', title: 'See the review queue', phrase: 'see the review queue and its count', defaults: STAFF },
  { key: 'titleRules.preview', group: 'Title rules', title: 'Preview title matches', phrase: 'preview which hidden videos a title pattern matches', defaults: STAFF },
  { key: 'titleRules.show', group: 'Title rules', title: 'Show the videos a title matches', phrase: 'show the videos a title pattern matches', defaults: STAFF },
  { key: 'titleRules.save', group: 'Title rules', title: 'Save title rules', phrase: 'save a title pattern as a rule the sync applies', defaults: STAFF },
  { key: 'syncNow', group: 'Sync', title: 'Run Sync now', phrase: 'run Sync now on a creator', defaults: EDITORS },
  { key: 'ruleLog.read', group: 'Logs and usage', title: 'Read the title rule log', phrase: 'read the title rule log', defaults: STAFF },
  { key: 'usage.readOwnSites', group: 'Logs and usage', title: 'See the site’s YouTube unit use', phrase: 'see how many YouTube units the site used', defaults: EDITORS },
] as const satisfies readonly ActionInfo[]

export type PlaylistsAction = (typeof ACTIONS)[number]['key']
export const ACTION_KEYS: readonly PlaylistsAction[] = ACTIONS.map((a) => a.key)
export const GROUPS: readonly ActionInfo['group'][] = [...new Set(ACTIONS.map((a) => a.group))]

/**
 * Who holds an action: `curate` or `edit` (the two roles `scope.sitesFor` answers for), or `position:<name>` for a
 * position the host's `scope.positions` answers for.
 */
export type Holder = string
export type Grants = Partial<Record<PlaylistsAction, Holder[]>>

export const DEFAULT_GRANTS: Readonly<Record<PlaylistsAction, readonly Holder[]>> = Object.fromEntries(ACTIONS.map((a) => [a.key, a.defaults])) as unknown as Record<PlaylistsAction, readonly Holder[]>

/** What admins keep whatever a site sets, and what no setting can reach. Shown on the screen in plain words. */
export const ADMIN_ONLY = [
  'The day’s YouTube unit total and the review digests.',
  'Moving a record to another site.',
  'The fields only the sync writes.',
  'Duplicating records.',
  'These settings themselves.',
] as const

export const ROLES = ['curate', 'edit'] as const
export const ROLE_NAMES: Record<(typeof ROLES)[number], string> = { curate: 'Curators', edit: 'Editors' }
export const POSITION_PREFIX = 'position:'
/** The longest position name a setting may hold. */
export const POSITION_MAX = 100
/** The most holders one action may list. */
export const HOLDERS_MAX = 60

export const positionHolder = (name: string): Holder => `${POSITION_PREFIX}${name}`
export const isActionKey = (v: unknown): v is PlaylistsAction => typeof v === 'string' && (ACTION_KEYS as readonly string[]).includes(v)

/** "Curators", "Editors" or "People in the position producer". */
export const holderLabel = (holder: Holder): string =>
  holder === 'curate' || holder === 'edit' ? ROLE_NAMES[holder] : holder.startsWith(POSITION_PREFIX) ? `People in the position ${holder.slice(POSITION_PREFIX.length)}` : holder
