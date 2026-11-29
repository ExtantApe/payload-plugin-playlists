# 0002: Merging the site's later features into Playlists

Status: **accepted, with the maintainers' changes folded in** (2026-11-29). Section 3 is built.

## Context

The site this plugin came from kept building on its own copy of the feature after 0001 was written. Before it can
switch to `@extantape/payload-plugin-playlists`, those later features have to land in Playlists, written as general plugin features with options, so
any site can use them. This record lists each one: what it does, the fields it adds, its defaults, who may read and
write it, the options it needs and the tests that prove it.

The owner's direction, 2026-11-26 and 2026-11-28 (decisions):

- Merge the site's stopgaps back into the plugin, then switch the site over.
- Plan four groups into the plugin: podcasts and shows; title patterns, title rules and a curated Featured set; a
  category filter any host can configure; and hourly feed reads with chunked heavy work, robots.txt checks, short
  creator names and hidden empty entries with a coming-soon override.
- When it switches, the site keeps what the plugin already does: the unit cap and each site's share of it, curator
  claims and the review queue, Sync now and the re-checks, and the sync fields a person can't write.

The rules every feature below follows are the ones the plugin already keeps: only an exact `true` passes an access
check, outside calls need `enabled`, a person's write drops the fields that belong to the sync, write data must be in
the shape of the fields, records can't be duplicated, and a creator and its videos stay on one site.

## Fields the site has that the plugin lacks

Everything new is optional, so stored records still read, and the names are the site's, so it can switch with no
migration.

| Collection | Field | Type | Who writes it | Public read |
|---|---|---|---|---|
| `creators` | `shortName` | text, at most 40 | curators and editors | yes |
| `creators` | `comingSoon` | checkbox | curators and editors | yes |
| `creators` | `titlePatterns` | ui (the preview and show tool) | nobody, stores nothing | no |
| `creators` | `titleRules[]`: `pattern`, `enabled`, `addedAt`, `addedBy` | array | curators and editors write `pattern` and `enabled`; the server stamps the other two | no |
| `creators` | `lastAttemptAt` | date | the sync only | no |
| `creators` | `syncState` | json | the sync only | no |
| `creators.shows[]` | `logoUpload` | upload to the site's media | curators and editors | yes, the image only |
| `creators.shows[]` | `coverUpload` | upload to the site's media | editors only | yes, the image only |
| `creators.shows[]` | `feed` | text, https only | curators and editors | no |
| `creators.shows[]` | `coverFrom` | text, hidden | the sync only | no |
| `creators.shows[]` | `comingSoon` | checkbox | curators and editors | yes |
| `videos` | `ruleShown` | checkbox | the sync only | no |
| `videos` | `shownByRule`: `pattern`, `rule`, `at` | group | the sync and the show tool only | no |
| new | rule log: `video`, `creator`, `pattern`, `rule`, `by` (`sync` or `curator`), `user` | collection | the server only | no; the site's reviewers read it |

The fields the plugin has and the site doesn't (`claim`, `curation`, `passedRules`, `source`, `embeddable`,
`madeForKids`, `unavailableSince`, `doNotFeature`, `doNotFeatureNote`, `rssSeen` and the usage ledger) are additive.
The site gains them when it switches. A switch script fills `curation` from each creator's `videosDefault` and leaves
the rest empty, which is how the plugin reads an old record already.

## 1. Short creator names

A creator may have a short name for tight spaces: cards, pills, the episode badge. Pages show the short name when
there is one and the full name otherwise, and give the full name as hover text and to screen readers.

- **Fields:** `creators.shortName`, text, at most 40 characters, trimmed.
- **Code:** `creatorDisplayName(creator)` and `creatorFullName(creator)` from `/server`, used by every page component.
  The card and badge components render `title` and an accessible name from the full name.
- **Access:** written by the site's curators and editors, read by the public.
- **Tests:** the short name is shown and the full name is the accessible name; a blank short name falls back; 41
  characters are refused; a curator of another site can't set it.

## 2. Coming soon and empty entries

A creator, or a show that has its own entry, is listed only while it has at least one video a visitor may see. A
curator can tick coming soon to list it anyway with a pill. The pill goes away by itself once a video shows; the box
stays ticked and does nothing.

- **Fields:** `creators.comingSoon` and `creators.shows[].comingSoon`.
- **Code:** `listCreators` counts visible videos per creator and per own-entry show in one aggregate, through the same
  public read the video list uses, so a hidden or picked-pending video never makes an entry appear. It returns
  `comingSoon: true` only for an entry with no visible video.
- **Option:** `listing.hideEmpty`, default `true`. `false` keeps the old behavior of listing every listed creator.
- **Access:** curators and editors write it; the public reads it.
- **Tests:** an empty creator is left out; coming soon lists it with the flag; the flag drops once a video shows; a
  hidden video, a picked-pending video and an unlisted creator's video don't count; the count is per site.

## 3. Podcasts and shows

The plugin has the `shows` fields already, with no display or detection. This adds both, with covers.

### Display

Each show decides how its episodes appear: `keep` (with the creator's other videos, with a badge), `own` (its own
entry in the list), `hide`, or `inherit`. The most specific setting wins: the video's own choice, then a title rule
that showed it, then the show's setting, then the creator's `showsDisplay`, then the site's, then `own`.

- **Option:** `shows.siteDisplay(req)`, returning one of the four values or nothing. The site keeps its site-wide
  setting where it is and passes it in. Default: `own`.
- **Code:** `showsOf(creator)` (also reading the old per-playlist `show` rule as an `own` entry, so no data moves),
  `showOfVideo(video, creator)` for the badge, and a `where` builder for the public lists: an own entry's page, the
  creator's page without own-entry episodes, and the main list. `VideoGrid` shows the badge with the show's name and
  logo.
- **Tests:** each step of the order wins over the ones after it; an old show rule reads as `own`; a hidden show's
  episodes reach no public list but stay in review; the badge names the show; the filters are the same for a
  signed-out visitor whoever is signed in.

### Detection

The sync reads each channel's playlists (already in its list cache, below) and marks a playlist that looks like a
podcast or a show, from YouTube's podcast flag where it gives one, as a show row with `detected` ticked. It never
changes a row a person added or edited. A curator can add a show by its playlist ID. A detected row a person deletes
stays deleted: the sync remembers its playlist in `syncState`.

- **Tests:** a podcast playlist becomes a detected row; a person's row is never touched; a deleted detected row
  doesn't come back; detection spends no units beyond the list read.

### Covers

A show's logo comes from, in order: the curator's own `logoUpload`, the editors' `coverUpload`, then a cover the sync
found. The sync looks for a cover once a day: the playlist's own image from YouTube (never a video thumbnail, which
the check already refuses), or the artwork of the show's `feed` (an RSS feed's `itunes:image`, or a podcast directory
page's lookup). It downloads the cover once into the site's media collection and records where it came from in
`coverFrom`, so it isn't fetched again.

- **Options:** `shows.media` (the upload collection's slug and a function giving the fields of a new media record,
  such as its site and alt text); `shows.coverHosts`, every host a show's reads may reach, default YouTube's image
  hosts. Without `shows.media` the sync only links to YouTube's image, as now.
- **Hosts:** `shows.coverHosts` covers every read made for a show: cover images, the show's `feed` (its host is
  whatever a curator typed, so it must be listed), and the podcast directory's lookup host. A feed or directory page
  on a host that isn't listed is never read, and its cover falls back to YouTube's. `'*'` allows any public host.
- **Outside calls:** only with `enabled`. https only on the default port, no credentials in the link, no redirects,
  a 5 second timeout, and a size cap counted while the body streams in, as well as against its declared length
  (512 KB for a feed and for robots.txt, 2 MB for an image). The host's name is resolved, every address it returns is
  checked (IPv4, IPv6 and IPv4-mapped IPv6), and the connection is made to those checked addresses, inside the
  connection's own lookup; any private, local or reserved address refuses the read before connecting. SVG is refused;
  an image must be JPEG, PNG or WebP, checked from its bytes whatever the server calls it.
- **robots.txt:** read once per host per sync run, with the same reader and limits, before any feed, directory or
  cover read from that host, so it applies to cover reads too. The group for the plugin's own name wins over `*`.
  A 404 or 410 means there is none, and reading is allowed. A 5xx, any other 4xx, a redirect, a timeout, a network
  error or a file over the cap counts as a refusal of every read from that host for that run.
- **Access:** `logoUpload` and `coverUpload` are filtered to the creator's own site's images; `coverUpload` is for
  editors only. `feed` is staff only.
- **Tests:** the order of covers; a video thumbnail is refused; an http feed, a redirect, a private address, an
  oversized body, SVG and a wrong image type are each refused and leave the stored cover alone; a feed or directory
  host outside `shows.coverHosts` is never read; robots.txt allows on 404, refuses on a Disallow, and refuses the host
  for the run on a 5xx, a timeout or a network error; nothing is fetched without
  `enabled`; a cover is fetched once; a curator can't set `coverUpload`; an image from another site is refused.

## 4. Tabs, Featured and suggested kinds

The public list gets tabs, one per shown kind, plus kinds that only ever appear in their own tab (a site might call
one Vlogs). The first tab, with no kind picked, shows a curated Featured set of kinds. Some kinds are only suggested:
the sync holds them hidden for a curator, and a curator's yes shows them in their own tab.

- **Options:** `featuredKinds` (default: every shown kind), `ownTabKinds` (default none), `suggestedKinds` (default
  none). Each must be in `kinds`; the plugin refuses to start otherwise.
- **Code:** `tabWhere(kind)` and a `tabs` list for the page component, with counts.
- **Tests:** Featured shows only its kinds; an own-tab kind never appears in Featured or another tab; a suggested
  kind stays hidden until a curator's yes and then shows only in its own tab; a bad option stops startup.

## 5. Title patterns and title rules

A curator can show hidden videos by a pattern in their titles: a case-insensitive match where `*` stands for any
text. The tool on each creator previews the matches, shows the ones the curator picks, and can save the pattern as a
rule so the sync shows new videos that match.

- **Pattern rules:** compared after Unicode NFKC and with runs of spaces squeezed; at most 100 characters and 5
  wildcards; `*` alone is refused. The match is done with plain string search, with no regular expressions, so no
  pattern can be slow.
- **What a rule can do:** lift a hide that came from the video's kind or from the creator's picked default. It never
  lifts a channel rule (Shorts, length, excluded playlists, keywords), Always hide, the category filter, a person's
  choice or a gone video. At sync time a rule shows only videos the classifier put in a shown or suggested kind.
- **Routes:** `POST /api/creators/:id/title-matches` (preview: up to 500 hidden videos, with a count of those a
  channel rule holds back), `POST /api/creators/:id/show-matches` (shows the chosen IDs), `POST
  /api/creators/:id/title-rules` (saves a rule, or turns an old one back on). Server functions of the same names.
- **Writes:** showing a match is a curator's review, through `reviewVideo` and its claim, so a video another curator
  holds is answered 409 and left alone. The sync's own shows set `ruleShown` and `shownByRule`. Both write a line to
  the rule log.
- **Fields:** listed in the table above. `titleRules` is read by the site's staff only; `addedAt` and `addedBy` come
  from the request and can't be sent.
- **Access:** all three routes need a curator or editor of the creator's site (signed out 401, no role 403, another
  site's creator the same 404 as a missing one). The rule log is read by curators and editors of the viewer's own
  sites only, and written only by the server. Its `by` and `user` fields never reach a public read.
- **Checked at write time:** every ID sent to show-matches must be a video of that creator, and still one a rule may
  lift when the write happens. A channel rule, Always hide, the category filter, a person's choice and a gone video
  are each refused. The check and the write run in one transaction, with the video's lock, a person's decision and
  `updatedAt` read again inside it.
- **Options:** `titleRules.enabled`, default `true`; the rule log's slug in `collections`, with a neutral default
  (`playlists-rule-log`) that a site passes its own slug over.
- **Tests:** the pattern limits and normalization; a rule never lifts a channel rule, Always hide, the category filter
  or a person's choice; show-matches refuses another creator's video and one a rule can no longer lift; the rule log
  is limited to the viewer's sites and its `by` and `user` never reach a public read; preview counts; show-matches respects another curator's claim; the stamp can't be forged; a
  person can't write `ruleShown`, `shownByRule` or the rule log; every route's refusals; a long pattern on a long
  title stays fast.

## 6. A category filter for any site

The site hides videos that aren't about its subject. The plugin makes that a general option: the classifier may
answer a category, and the site says which categories are shown. A video in another category is hidden with a reason
the review queue can show.

- **Options:** `categories.values` (what the classifier may answer, such as `on-topic`, `other`, `mixed`, `none`) and
  `categories.shown` (which pass). No default: without `categories` nothing is filtered by category.
- **Classifier hook:** each answer may carry `category`. An answer with a category not in `values` is treated as not
  shown. Episodes are sent with their show's name, which helps the classifier tell a show about the subject from one
  that isn't.
- **Live streams:** the plugin hides recorded live streams by default. A show a curator added by hand may let its
  recorded live episodes through: `shows[].allowLive`, default off. (On the site this was a fixed rule for curator
  added podcasts; here it's a choice per show.)
- **Tests:** a category outside `shown` hides the video with its reason; an unknown category hides it; no option
  means no filtering; a title rule can't lift it; a live episode passes only in a show that allows it.

## 7. Reclassify, with a dry run first

When the classifier or the options change, an admin can see what would change before anything does.

- **Code:** `planReclassify(payload, { req, creator?, show? })` runs the classifier over the chosen videos and returns
  the videos that would be shown or hidden, with their old and new kind and category. `applyPlan(payload, { req, plan
  })` writes only those videos, and only the ones nobody has changed since the plan was made. The plan is never
  taken from the client: the server keeps it by an ID it hands out, or works it out again, and `plan` is that ID. For
  each video, the lock, a person's decision and `updatedAt` are read again in the same transaction as the write, and
  a video that changed is skipped and reported. A video a person decided is never in a plan.
- **Access:** admins only. It spends classifier calls, so it also needs `enabled`.
- **Tests:** a plan writes nothing; apply writes only the planned videos; a plan edited or made up by a client
  changes nothing; a video changed after the plan is skipped and reported; a locked video is never planned; a curator is refused.

## 8. Hourly feed reads and chunked heavy work

The site checks every creator's feed each hour and keeps the heavy work in small pieces, so no run goes past a
function's time limit.

- **Order:** `syncDue` reads every due creator's feed in parallel first (feeds cost no units), then works through
  creators by the oldest `lastAttemptAt`, so one creator that keeps failing can't starve the rest.
- **Chunks:** the monthly full read, the weekly re-check and reads of long playlists each keep their place in
  `syncState` and go on at the next run: by default 10 pages of a full read, 500 videos of a re-check, 10 pages of a
  playlist. The channel's playlist list is cached in `syncState` and refreshed weekly.
- **Time budgets:** a run stops starting new work after `budgets.runSeconds` (200), one creator after
  `budgets.creatorSeconds` (90), Sync now after `budgets.syncNowSeconds` (120). Work cut off by a budget goes on next
  time from its saved place.
- **robots.txt:** before reading a feed the plugin checks the host's robots.txt, cached for a day, and treats a
  refusal as a refusal: the feed isn't read, the sync note says why, and the Data API is used only if the site gave a
  key. This follows the rule to respect a publisher's no.
- **Schedule:** the cron runs hourly. Each creator still has `syncDays` and `syncHour` for its daily check, in the
  `schedule` time zone. The feed read itself is hourly for everyone.
- **Fields:** `lastAttemptAt` and `syncState`, both written only by the sync and dropped from a person's write.
- **Tests:** a failing creator moves to the back; a cut-off full read resumes where it stopped and finishes; a
  re-check over 500 videos takes several runs and covers each video once; budgets stop new work; a robots.txt no
  stops the feed read; the cache is refreshed weekly; a person can't write either field; the run lock still holds.

## 9. The review queues

The plugin has one queue, the curator's yes for picked videos. The site has five, as tabs of one review screen. They
join the plugin's view as more tabs, each with a hint line, a creator and kind filter, and twenty to a page.

| Queue | What's in it |
|---|---|
| Waiting for a yes | the plugin's queue as it is |
| Topic review | videos whose topic state is `review` |
| New | shown by the rules and not yet looked at by a person |
| Suggested | hidden videos of a suggested kind, not yet decided |
| Hidden by type | hidden because of their kind or category, leaving out channel rules and suggested kinds |
| Reviewed | decided by a person |

Rows play the video in place and edit shown, kind, topics and topic state inline, through the viewer's own access.
Any edit counts as a person's decision, so the sync leaves the video alone afterward.

- **Access:** each queue lists only what the viewer may review, the same as `reviewQueue` now. Inline edits go
  through the collections' access and the claim.
- **Tests:** each queue's filter; a curator sees only their sites; an inline edit takes the claim and locks the video;
  a viewer with no role gets nothing; the counts match the lists.

## Order of work

Each step is its own release, 0.x, and each is safe on its own.

1. 0.4.0: short names, coming soon and empty entries, tabs with Featured and suggested kinds.
2. 0.5.0: podcasts and shows: display, detection and covers.
3. 0.6.0: title patterns, title rules and the rule log.
4. 0.7.0: the category filter, live episodes per show, and reclassify.
5. 0.8.0: hourly feed reads, chunks, budgets and robots.txt.
6. 0.9.0: the review queues.

Then the site switches, with the plugin pinned at an exact version, and its own copy is removed in the same change.

## Settled by the maintainers

- The rule log's slug has a neutral default, `playlists-rule-log`, and a site passes its own through `collections`.
- `coverUpload` (editors only) and `logoUpload` both stay.
- The live-episode choice is per show, and off by default.
