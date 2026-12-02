# K982: configurable action permissions

Design note, 2026-12-02. Playlists 0.10.0 (`9f8f073`). Nothing here is built yet.

## What the owner asked

The owner's answers, 2026-12-02:

- Who can hold a grant: "Positions too"
- Sync now: "It should be role/position agnostic and allow the site to configure so it's not opinionated though it can offer defaults"
- Where grants are set: "Both, as long as they agree and don't drift"

So a site can grant any staff action, Sync now included, to any role or position it names. With nothing set, every action keeps exactly today's rule. Grants can come from the config file, from an admin screen, or from both. When both are set they have to say the same thing, and the plugin checks that they do.

## Rules that don't change

1. An admin can do everything, on every site. Admins are never listed in a grant, and no setting can take anything away from them.
2. The public read stays as it is and fails closed. Grants only touch staff paths. A visitor with no grant still gets the public filter, and the query guard still refuses filters, sorts and distinct reads on internal fields.
3. Usage totals, the digests and the daily unit caps stay admin-only. They can't be granted.
4. A grant only reaches records that carry a site: creators, videos, the rule log (through its creator), and the per-site part of usage. Anything without a site stays with admins or with server code.
5. A grant never reaches past the person's own sites. Every holder answers with a list of sites, and an action is allowed only on a site in that list.

The query guard keeps running last, after every other hook. The review claim stays one atomic `updateOne` in the write's own session. Sync fields stay closed to every person, admins included. Duplicating stays off.

## The actions

Taken from the code as it stands at 0.10.0. Today a curator's sites are their curate sites plus their edit sites (`curateSites`), so an editor can do everything a curator can. The defaults below keep that.

| Action | Where it's checked today | Default holders |
| --- | --- | --- |
| `creators.read` | `readCreators`, staff branch; `staffField(o)` on creator fields; the query guard's staff narrowing | curate, edit |
| `creators.create` | `createAccess`; `siteGuard` on create | edit |
| `creators.update` | `curateAccess` with `curatorMay`: `shortName`, `comingSoon`, and `comingSoon` on show rows | curate, edit |
| `creators.updateAll` | `siteGuard`: every other field a person may write, show rows, `showsDisplay`, `coverUpload` | edit |
| `creators.delete` | `editAccess` | edit |
| `videos.read` | `readVideos`, staff branch; `staffField(o)`; the query guard (crossing to creators) | curate, edit |
| `videos.create` | `createAccess`; `siteGuard` on create | edit |
| `videos.update` | `curateAccess` with `curatorMay`: `shown`, `choice`, `kind`, `locked`, the topic fields | curate, edit |
| `videos.updateAll` | `siteGuard`: every other field a person may write | edit |
| `videos.delete` | `editAccess` | edit |
| `videos.overrideClaim` | the claim hook's `staff` test: who may change a choice another curator holds | edit |
| `review.decide` | `reviewVideo`, `POST /api/videos/:id/review` | curate, edit |
| `review.queue` | `reviewQueue`, `reviewQueueCount`, `queueSitesOf`, the review view and its nav link | curate, edit |
| `titleRules.preview` | `titleMatches` and its route, through `checkedCreator` | curate, edit |
| `titleRules.show` | `showMatches` and its route | curate, edit |
| `titleRules.save` | `saveTitleRule` and its route | curate, edit |
| `syncNow` | `syncNow`, `POST /api/creators/:id/sync`, the `SyncNowField` button | edit |
| `ruleLog.read` | `readRuleLog`, `staffFieldThrough` on the rule log | curate, edit |
| `usage.readOwnSites` | usage `read` (`createAccess`), `ownSitesUsage` filtering `bySite` | edit |

**Not grantable.** These stay admin-only, or closed to everyone, whatever a site sets:

- usage totals and the digest fields (`staffField(o, 'admin')`), and the usage collection's admin query guard
- `sendReviewDigest`, `syncDue`, `syncCreator` and `sweepGoneVideos`, which check no person and stay for server code
- the daily unit cap and the per-site cap, which are options and have no person path
- moving a record to another site
- writing sync and system fields (`SYNC_CREATOR_FIELDS`, `SYNC_VIDEO_FIELDS` and the rest)
- duplicating
- reading or changing the permissions setting itself

Usage, rule log and title rule writes by a person stay `nobody` and aren't actions.

Two actions split what is one rule today. `creators.update` and `creators.updateAll` are the curator and editor halves of `curateAccess` plus `siteGuard`. The split already exists in the code as `curatorMay`. It keeps the field lists fixed: a site can choose who gets the narrow set or the whole set, and can't invent a new set of fields.

## Config shape

One new option, all of it optional:

```ts
permissions?: {
  /** Role names the plugin may pass to `scope.sitesFor`. Default ['curate', 'edit']. */
  roles?: string[]
  /** The sites where this person holds the named position. Required when any grant names a position. */
  positions?: (req: PayloadRequest, name: string) => Maybe<SiteId[]>
  /** Who holds each action. An action left out keeps its default. */
  grants?: Partial<Record<PlaylistsAction, Holder[]>>
  /** Adds the admin screen and its stored setting. Default false. */
  adminScreen?: boolean
  /** What to do when the file and the screen disagree. Default 'narrow'. */
  onDrift?: 'narrow' | 'refuse'
}

type Holder = string | { position: string }
```

A plain string is a role name from `roles`. An object names a position. Example, letting curators run Sync now and a `producer` position review videos:

```ts
permissions: {
  grants: {
    syncNow: ['curate', 'edit'],
    'review.decide': ['curate', 'edit', { position: 'producer' }],
    'review.queue': ['curate', 'edit', { position: 'producer' }],
  },
  positions: async (req, name) => (await positionsOf(req.payload, req.user, { req }))
    .filter((p) => p.position === name && p.scope?.kind === 'site')
    .map((p) => p.scope.id),
}
```

`scope.sitesFor`'s second argument widens from `'curate' | 'edit'` to `string`. The plugin only ever passes a name listed in `roles`, so a host that sets nothing gets the same two names it gets today.

`checkOptions` refuses at startup, with a `Playlists:` message, when:

- an action key isn't in the list above, or names something that isn't grantable
- a holder is neither a listed role name nor `{ position: <non-empty string> }`
- a grant names a position and `positions` isn't a function
- `roles` is empty, has duplicates, or has a name that isn't a non-empty string
- `grants` or a holder list isn't the right shape, or `onDrift` isn't one of its two values

A grant list may be empty. That means admins only.

## How a holder resolves

For one request and one action, the plugin builds the action's sites:

1. If `isAdmin` answers exactly `true`, every site. Done.
2. For each role holder, `sitesFor(req, role)`, through the existing `sitesFor` in `access.ts`: only a proper array counts, a throw is an empty list.
3. For each position holder, `positions(req, name)`, with the same rule. A throw, a non-array, a missing callback, or no `req.user` gives an empty list for that holder.
4. The action's sites are all those lists joined. Without `scope.field`, any non-empty list means yes, as today.

Each answer is memoized per request and per user with `once`, keyed by role or position name, so a role or position asked for by several actions is asked once. Host callbacks get `hostReq(req)`, the copy with the query mark closed, as `scope` calls do now. Playlists imports nothing from the positions plugin. The site wires `positions` to it, which keeps Playlists standing alone.

Because every holder answers in sites, a grant can only reach sites the person already holds something on (rule 5). A position the person holds on no site gives nothing.

## The admin screen

Only when `adminScreen: true`.

**Where it's stored.** A Payload global, `playlists-permissions`, holding one `grants` json field in the same shape as the config option. One record for the whole install, the same reach as the config file. Its access is `isAdmin` for read and update, through the same `exactlyTrue` check. It has no hooks of its own beyond validation, and versions are on (`max: 50`) so admins can see who changed what and when.

**Who edits it.** Admins only. Anyone else gets a 403 on the REST, GraphQL and Local API paths with a user, and the screen isn't in their nav.

**The screen.** A table under the review view's admin path, one row per action, one column per role and position the site has named, grouped by collection. Each cell is a checkbox. Admin-only actions are listed below in plain text with the words "Admins only", so a reader sees what can't be granted and why. Positions show as columns only after they're named in config or typed into an "Add a position" field. A Save button writes the global. A "Copy as config" button gives the same grants as a `permissions.grants` block, so a site can paste them into its config file and keep the two in step.

**Reading it.** The plugin reads the global once per request, with `overrideAccess` and inside the request's transaction, and memoizes it with `once`. A read that throws, or a stored value that fails validation, counts as unreadable. Unreadable fails closed: every grantable action falls back to admins only, with a log line and the banner. Defaults don't come back on a failed read, because the stored value may have been narrower than the defaults.

## The agreement check

**Where grants come from.**

- Config sets `grants`, nothing stored: the config grants apply.
- Something stored, config sets no `grants`: the stored grants apply.
- Neither: the defaults apply.
- Both: they have to agree.

**What counts as drift.** Compare the two action by action, after filling in defaults for any action either side leaves out. They disagree when:

1. an action has a holder in one and not the other
2. one side names a position or role the other side doesn't know
3. the stored value names an action that isn't on the list or isn't grantable
4. the stored value can't be read or fails validation

Order inside a holder list doesn't matter.

**What the plugin does.**

- **On save.** When config sets `grants`, the screen refuses a save that would disagree with it. The message names each action that differs and what the config file says, and the change isn't written. So drift can only come from a config file that changed after the last save, or from a direct database write.
- **At startup and on each read.** With `onDrift: 'narrow'` (the default), each action uses only the holders both sides list. A holder in just one side gets nothing. The plugin logs one line per Payload instance and per stored version, naming the actions that differ, and the admin screen and review view show a banner to admins: what differs, what is in force, and how to fix it (save the screen to match, or change the file). Way 4 falls back to admins only, as above.
- With `onDrift: 'refuse'`, startup fails with a `Playlists:` message when the two disagree. A disagreement found after startup is handled as `narrow`, because a running server can't refuse to start.

Narrowing is the recommendation. A site with drift loses some staff access until an admin fixes it, and never gains any. Refusing to start is offered for sites that would rather stop than run narrowed.

## Effects on the query guard

The guard keeps running last, kept there by `keepQueryGuardLast`, and keeps its job. What changes is where it gets its sites.

- `queryGuard(o, …, role)` takes an action key in place of `'curate' | 'edit' | 'admin'`. Creators use `creators.read`, videos use `videos.read`, usage keeps `'admin'`, which stays a fixed admin-only key.
- `staffField(o, role)`, `staffFieldThrough` and `rowsListField` take the same read action. The internal-field query rule follows the read action of its collection, so a person who can read staff fields can filter on them, and no one else can.
- The mark it sets is unchanged in shape. It still records open or closed and the sites the guard narrowed to.
- `openFor`, the crossing check, the nested query check and the join check don't change.

The resolved site lists are memoized per request, so the guard asks no more host callbacks than today.

`siteGuard` reads `creators.update`, `creators.updateAll`, `videos.update` and `videos.updateAll` in place of curate and edit sites. A person who holds the narrow action and not the whole one is held to `curatorMay` exactly as a curator is today. The site-change rule (admin only) doesn't change.

The claim hook reads `videos.overrideClaim` in place of its `staff` test. The claim itself, the atomic `updateOne` in the write's session and the 409 `AlreadyDecided`, doesn't change.

## Effects on Hats (K981)

K981 found that Hats wraps hooks other plugins add, and that this moved Playlists' query guard. The fix in flight is Hats 0.6.1, which marks its wrappers with a pointer to the original, and Playlists 0.10.1, which unwraps through that pointer when it checks the guard is last. K982 builds on 0.10.1 and needs it merged first.

For K982:

- Any new hook (the global's validation, the banner's read) is checked the same way, through the 0.10.1 unwrap. None of them needs to run last.
- The `positions` callback and `sitesFor` get `hostReq(req)`, so a Hats wrapper that runs a query from inside them is judged on its own, with the mark closed.
- Playlists reads `req.user` as it finds it. If Hats has put a different hat on the request, the grants resolve for that hat, the same as `scope` answers do today.
- A test runs the guard-last and claim tests with Hats 0.6.1 installed and wrapping, with grants set.

## Migration

A host that sets no `permissions` and leaves `adminScreen` off gets the same behavior as 0.10.0. No new collection or global is added. The same role names reach `sitesFor`. The whole current test suite must pass unchanged as proof.

Visible changes for every host, to call out in the changelog:

- The 403 for Sync now reads "Sync now isn't open to you on this site." in place of "Sync now is for the site's editors.", because it's no longer only for editors.
- `ScopeProvider.sitesFor`'s role type widens to `string`. Hosts that switch on the role should handle a name they don't know by returning `[]`.

Turning on `adminScreen` adds the global and its screen. Nothing is stored until an admin saves, so the config grants or the defaults keep applying until then.

## Accessibility of the admin screen

- Built with Payload's admin components and theme variables, so text and controls meet 4.5:1 contrast in light and dark, and focus rings stay visible.
- Each group of actions is a `fieldset` with a `legend`. Each checkbox has a real label that reads as a sentence, such as "Curators may run Sync now", so a screen reader doesn't depend on the table's headers.
- Every control works by keyboard in reading order: Tab to move, Space to tick, Enter on Save. No drag, no hover-only controls.
- The drift banner is a `role="status"` region at the top, in plain words, with an icon and text, so it never relies on color. A save refused for disagreement moves focus to the message, which is tied to the rows it names with `aria-describedby`.
- Admin-only actions are plain text, so a screen reader doesn't announce them as broken controls.
- The table reflows to one column per action at phone width and at 200% zoom, with no sideways scroll.

The accessibility analyst reviews the built screen before release.

## Tests

Each against a real Payload with in-memory MongoDB, as the current suite does.

**One refusal per action.** For each of the 19 actions, a person who holds the default role on site A, and a grant that leaves their role out, is refused on site A through every path the action has (Local API with a user, REST, and the route or server function where there is one). The same person with the grant is allowed on site A and refused on site B.

**One test per way to disagree.**

1. A holder in config and not stored: the action narrows, the log line and banner name it.
2. A holder stored and not in config: the same.
3. A role or position known to one side only: the same.
4. A stored action that isn't on the list or isn't grantable: refused on save, and narrowed if written to the database directly.
5. A stored value that can't be read or fails validation: every action falls to admins only.
6. Each of 1 to 4 with `onDrift: 'refuse'`: startup fails with its message.
7. A save that disagrees with config: refused, nothing written, message names the actions.

**The rest.**

- No `permissions`: every existing test passes unchanged, and a check that no global was added.
- Admin keeps everything with `grants` set to empty lists for every action.
- A visitor's public read and the internal-field refusal are the same with and without grants.
- Usage totals, digests and the caps stay admin-only with every action granted to every holder.
- No non-grantable key is accepted in config (startup fails) or on save.
- `positions` that throws, answers a non-array, answers `true`, or is missing: that holder gets nothing.
- A position held on site B gives nothing on site A.
- A non-admin can't read or update the global through any API.
- `checkOptions` refusals, one per bad shape listed above.
- The guard stays last and the claim stays atomic with `videos.overrideClaim` granted to curators, two curators deciding at once, one 409.
- Sync now's cooldown and 409 still apply to a newly granted holder.
- The guard-last and claim tests with Hats 0.6.1 wrapping.
- `hostReq` reaches the `positions` callback with the mark closed.

## Risks

- **A host's `sitesFor` that assumes two names.** One written as `role === 'curate' ? a : b` would answer a new role with edit sites. The plugin only passes names from `roles`, and the README says to return `[]` for an unknown name, but a host can still get this wrong.
- **A wide grant is the site's choice.** Granting `creators.updateAll` or `videos.delete` to a broad position does what it says. The screen's sentence labels and the changelog have to make that clear.
- **Stale reads across instances.** The global is read once per request, so a save takes effect on each instance's next request. A request already running keeps the grants it started with.
- **A database blip locks staff out.** An unreadable setting falls to admins only. That is the safe side, and it's loud, but a site will notice it.
- **More callback calls.** A request that uses many actions can ask the positions plugin several times, once per position name. Memoizing keeps this to one call per name per request.
- **Direct database writes skip the save check.** They are caught as drift on the next read.
- **K981 ordering.** Building before Playlists 0.10.1 lands would repeat the guard-order bug under Hats.
- **The split of update into two actions** adds a place where the curator field list and the editor field list could drift apart in code. Both lists stay single constants, tested by name.

## Open questions

1. Should the admin screen hold one setting for the whole install, as proposed, or one per site, so each site's admins set their own grants? Per site needs a site-scoped admin, which Playlists doesn't model today.
2. Should `adminScreen` default to off, as proposed, so nothing changes for hosts that set nothing, or on?
3. Is narrowing the right default on drift, or should the default be to refuse startup?
