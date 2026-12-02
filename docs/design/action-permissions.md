# Who may do each staff action

Design note, revised 2026-12-02 after the owner's answers. It replaces the first draft, which also had config options and a drift check. Those are gone.

## What the owner decided (2026-12-02)

- The plugin has no opinion about roles or positions. The site decides who may do each staff action, and the plugin offers defaults, which are today's rules. Positions count as well as roles.
- There is one settings record for each site.
- The admin screen is the only place the settings are made. It is on by default, each site sets it once, and the plugin supplies the actions, the roles and positions to pick from, and safe defaults. Nothing is set in code, so nothing can drift.
- Missing, unreadable or broken settings fall back to the defaults (today's rules) and never to wider access.
- Every action has a refusal test. Someone not granted is refused over the Local API (access checked), REST and GraphQL wherever a route exists. A site's settings never reach another site. Who may edit the screen is tested, refusals included.

## Rules that don't change

1. An admin can do everything, on every site. Admins are never listed, and no setting takes anything from them.
2. The public read stays as it is and fails closed. Settings touch staff paths only. The query guard still refuses filters, sorts and distinct reads on internal fields, and it still runs last.
3. The day's unit total, the digests and the daily caps stay with admins. They can't be granted.
4. A grant reaches only records that carry a site, and never past the person's own sites. Every holder answers with a list of sites, and an action is allowed on a site in that list only.
5. The review claim stays one atomic write. Sync fields stay closed to every person. Duplicating stays off. Moving a record to another site is for admins.

## The actions

| Action | What it covers | Default holders |
| --- | --- | --- |
| `creators.read` | reading every creator of the site, with the staff-only fields | curators, editors |
| `creators.create` | adding creators | editors |
| `creators.update` | a creator's short name and Coming soon | curators, editors |
| `creators.updateAll` | every other creator field | editors |
| `creators.delete` | deleting creators | editors |
| `videos.read` | reading every video of the site, with the staff-only fields | curators, editors |
| `videos.create` | adding videos by hand | editors |
| `videos.update` | whether a video shows, its kind, its lock and the topic fields | curators, editors |
| `videos.updateAll` | every other video field | editors |
| `videos.delete` | deleting videos | editors |
| `videos.overrideClaim` | changing a choice another curator already made | editors |
| `review.decide` | showing or hiding a waiting video | curators, editors |
| `review.queue` | the review queue and its count | curators, editors |
| `titleRules.preview` | previewing a title pattern | curators, editors |
| `titleRules.show` | showing the videos a pattern matches | curators, editors |
| `titleRules.save` | saving a pattern as a rule | curators, editors |
| `syncNow` | Sync now on a creator | editors |
| `ruleLog.read` | the title rule log | curators, editors |
| `usage.readOwnSites` | the site's own YouTube unit use | editors |

The split between `creators.update` and `creators.updateAll`, and between `videos.update` and `videos.updateAll`, is the split the plugin already had between a curator's fields and an editor's fields. The field lists stay fixed. A site chooses who gets the narrow set and who gets the whole set. It can't invent a new set.

Not grantable: the unit total and digests, the server-side calls that check no person (`sendReviewDigest`, `syncDue`, `syncCreator`, `sweepGoneVideos`), moving a record to another site, the fields only the sync writes, duplicating, and the settings themselves.

Some actions need others to be useful. Someone who may decide on waiting videos also needs `videos.read` and `videos.update`, and showing a pattern's matches needs `videos.update`. The screen doesn't enforce these pairs. Each action checks only itself, so a missing pair gives a refusal and never extra access.

## Holders

A holder is `curate` or `edit`, the two roles the host's `scope.sitesFor` already answers for, or `position:<name>`, a position the host answers for through a new optional `scope.positions`:

```ts
positions?: {
  /** The position names the screen offers: a list, or a function of the Payload instance. */
  names: string[] | ((payload: Payload) => string[] | null | undefined)
  /** The sites where this person holds the named position. */
  sitesFor: (req: PayloadRequest, name: string) => SiteId[] | null | undefined
}
```

Playlists imports no positions plugin. The host wires its own. Without `scope.positions` only the two roles are offered.

## The settings record

A new collection, `playlists-permissions` (the slug is `collections.permissions`), holds one record for each site. The record has the site field the host's multi-tenant plugin adds and one json field, `grants`, shaped `{ [action]: Holder[] }`. An action left out keeps its default. An empty list means admins only.

- **Only admins** can read, create, change or delete it, over every API. It has the same guards as the plugin's other collections.
- **One record for each site.** A hook refuses a second record for a site, and a record with no site. The hook counts and then writes, so two saves at the same moment could both pass it. Each record therefore also carries `siteKey`, a hidden text field the hook writes on every save (the site as text, or `all` without a site field), with a unique index, and the database refuses the second. The key is the plugin's own field, so the index doesn't depend on the host having added the site field. The plugin still warns at startup when the site field is missing.
- **Checked on save.** Unknown actions, holders that are neither a role nor `position:<name>`, a position the host doesn't offer, repeated holders, over-long lists and anything that isn't an object are refused with a 400, and nothing is stored.
- **No versions.** Versions would add a surface to guard. The record is small and an admin can see it.

## How a holder resolves

For one request and one action:

1. An admin has every site.
2. The plugin collects the holders the defaults name, plus any a site's record names for that action.
3. For each holder it asks the host for the person's sites. Only a proper list counts, and a throw is an empty list.
4. A holder's site counts only when that site's own record (or the default, where the site has none) names that holder for the action.

So one site's record can never widen access on another site. The settings are read once for each request, with access off, and kept for the request and the user, like the plugin's other answers. The copies made of a request during one query (the query guard's marked copy, and Payload's own while it checks paths) share those answers.

## Failing closed

- A stored record is read entry by entry. A key that isn't an action is skipped and the rest of the record holds. An action whose entry isn't a valid list of holders goes to admins only. An action the record doesn't name keeps its default, which is also how an action added in a later version starts. Each is logged once.
- A record whose value isn't an object at all, or a duplicate for one site, is read as the defaults for that site, with a warning logged once. A record without a site applies to no site.
- A settings read that fails gives the defaults for every site.
- A position answer that isn't a list gives nothing for that holder.
- The defaults are today's rules, so falling back to them never gives more than the plugin gave before. It can give more than a site's own narrower settings did. That is why the fallback is kept to the cases where nothing in the record can be used, and why a second record is refused by an index.

A site that never opens the screen behaves exactly as before.

## The admin screen

The `grants` field renders a custom screen: a group for each area (creators, videos, review, title rules, sync, logs and usage), a fieldset for each action, and a checkbox for each role and position, labeled as a sentence ("Editors may run Sync now on a creator"). Each box is 20 pixels with a 44 pixel row. A Use the defaults button restores today's rules, and a list at the bottom says what stays with admins. A position saved earlier that the host no longer offers stays listed, so it is never dropped silently.

## Message change

Sync now's 403 used to say "Sync now is for the site's editors." It now says "Sync now isn't open to you on this site.", because who may use it is no longer fixed.

## Not built

- Versions or an audit trail on the settings.
- Setting grants from the config file. The screen is the only place.
- Rules for pairs of actions.
