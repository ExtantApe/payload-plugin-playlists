# Test audit

Newest first.


## 2026-12-07: attempts, the Data API time limit, the show name, a shared channel

**Promises:** `lastSyncedAt` is set only by a run that finished clean; `lastAttemptAt` every run; the cron queue is oldest attempt first; a Data API call that doesn't answer in `youtube.timeoutMs` ends the run with no retry and nothing kept on the creator but the attempt; the classifier gets a capped, flattened show name; a channel held by two creators on a site gives a plain note.

**Covered** (`test/watchDifferences.test.ts`, 19 tests): both times after a good run; a failed run, a never-synced failing creator and a cap stop each keeping `lastSyncedAt` as it was; queue order by attempt against order by last sync, a creator without `lastAttemptAt`, and a failed creator coming back on the next run; the client's timeout with a fetch that honors the abort, one that ignores it and an answer whose body never ends, with the key absent from the message; the default and the refused values of both options; a timed-out sync leaving channels, bio, sync state and videos alone and not retrying; a timed-out creator not stopping the others in the cron run; the show name on an episode and not on a standalone video; a long name with line breaks and a control character; the shared-channel note, the first creator's videos staying, and two sites holding one channel with no error; Sync now's cooldown counting the attempt.

**Moved:** the skipped retry test and two to-dos in `test/siteGaps.test.ts` now live, and pass, in the new file.

**Gaps skipped (and why):** a timeout inside a caller's transaction (the same unlock path as any other failure, which the transaction tests cover); the order when two creators have the same attempt time (falls back to the database's order, which no promise rests on); the README note and test that a title rule never shows a suggested-kind video (waits for a curator's yes).

## 2026-12-02: cases a host's own sync suite had, compared with this suite

A host that ran its own sync before moving to the plugin had about 30 cases (or groups) it could no longer run against the plugin. Each was compared with this suite.

**Covered already, so nothing added:** the rules in order and the classifier (`sync`: the rules); include and exclude playlists; picked and rules creators; RSS first with no units for nothing new; gone videos marked, kept and cleared when back (`sync`: re-check); a locked video kept through a sync; a changed rule judging stored videos again; a second run refused while the first holds the lock; the hourly cron picking only what is due; who may read and change videos and creators, and what the public never sees (`access`, `pages`, `personWrites`, `comingSoon`, `shortNames`); a curator's Always show recorded as the choice; which setting wins for a show and which videos each public list holds (`shows`, `pages`); a show's cover stored once, replaced and deleted (`shows`); title patterns, the matches routes, saved rules, who may use them and the rule log (`titleRules`, `ruleLogAccess`, `sameMoment`); Featured and own tabs with suggested kinds (`tabs`); the live kind for recorded streams (`liveSync`, `liveQueue`).

**Gaps added (with the tests, all in `test/siteGaps.test.ts`):**
- The channel's avatar and first line of description fill an empty creator, and never replace typed values.
- A rule playlist is stored as its ID with its title.
- A show row with no name takes the channel's playlist title; a typed name stays.
- A cover link off YouTube's image hosts is kept out of a found show and dropped when written by hand.
- A stored cover is fetched again when its media record is gone.
- A long history comes in slices under a small budget, with no video stored twice.
- An old video made public later is found only on a full read.
- A lock older than the lock time doesn't block; the re-check and full-read times are recorded.
- A curator's Always hide takes a video off and locks it through a later sync.
- A creator whose sync fails says why, is let go of, and doesn't stop the others in `syncDue`.
- A title rule turned off or deleted shows no new matches and keeps what it showed; Always hide beats a rule.

**Gaps skipped (and why):**
- A failed creator still counts as synced for the day, and no time of the last try is kept (skipped test; a design change).
- A suggested kind is never shown by a title rule at a sync (skipped test; a design question).
- The Data API client has no time limit of its own (to do); the classifier gets no show name (to do).
- Cases about one host's own categories, wording, species review, podcast policy, redirects, masquerading and scripts are not the plugin's.
- Only checkable against YouTube or a live site: real answers, real feeds.

## 2026-12-02: who may do each staff action, set per site

**New promises:** each of 19 actions follows the site's settings (defaults are the old rules); someone not named is refused over the Local API, REST and GraphQL; a site's record changes nothing on another site; only admins use the settings; one record for each site, also for saves at the same moment; an unknown key in a stored record is skipped and the rest holds; a malformed entry gives that action to admins only; a record that can't be used at all reads as the defaults; admins and the closed things stay closed.

**Covered:** `test/permissions.test.ts` runs every action as staff, curator, a position holder, a member and an admin, on a site with no record, a record granting a position only, and an empty record. It also covers REST routes (review, Sync now, title routes, creator and video CRUD), GraphQL reads and deletes, who may read, add, change or delete the settings (all three APIs, signed out too), one record for each site (a second refused in turn, six saves at the same moment over REST and the Local API storing one, the unique key refusing a record the hook's count didn't see, and the key rewritten on every save and moved with the record), refused saves, stored records with an unknown key (a narrowed site stays narrow for all 19 actions, a position-only grant is kept), with a malformed entry in 9 forms (admins only for that action, the other entries and another site unchanged) and with a value that isn't an object, doubled, site-less and unreadable records, positions that throw or answer badly, host roles that answer badly, narrow versus full field sets, the review claim with two positions at once, and one settings read for each request. `test/client/permissions.test.tsx` covers the screen. The existing wrapped-hook and query-mark tests still pass, and the field rules now take the mark before their first await.

**Gaps added after review:** the same-moment saves (fails with all six stored when the unique index is taken out), the unique key's refusal and its wording, the key staying the plugin's to write, the three stored-record cases above, unit cases for `readGrants`, and one settings read for a whole query through a video's creator (14 without the shared answers).

**Gaps skipped:** a real positions plugin and the screen in a built admin (made-up host answers and jsdom); SQL adapters; Payload's own access internals; the one-record rule without a site field (the same hook and index with the key `all`; the harness can't start without a site field, because the videos collection then asks for two indexes named `youtubeId_1`); a database with index building off; a request object that can't take the answers key (it falls back to answers of its own, as before); `titleRules.preview` given without `videos.read` (it answers by design, and the README names the pairing).

## 2026-12-02: review follow-ups (replaced field rules across collections, the suggested-kind race)

**New promises:** a field rule put on creators or videos after startup is handed a closed mark for a query on another of the plugin's collections that reaches it through `creator` or `video`, as it already was for a query on its own collection. A suggested kind saved while another curator decides answers 409 "already decided", over REST and the Local API.

**Covered:** `test/replacedRules.test.ts`: a rule swapped in on a creators field and a field added to creators at runtime, each asked by a curator's query on videos and on the rule log through `creator.<field>` (4 tests). Each checks that the rule never saw an open mark, that the rule's own query about another site's hidden show is refused with a 400, and that a value that exists and one that doesn't get the same answer. All 4 fail without the change (the rule saw an open mark every time). `test/sameMoment.test.ts`: a test hook pauses a curator's suggested-kind write inside its transaction, after the video and its claim were read, while a second curator's decision commits. The test records the error the claim update threw (code 112, once over REST and once over the Local API), checks the 409 and its reason, and checks that the choice, kind and claim stored are the decider's. A second test sends the two writes at the same time 12 times over and checks every answer is 200 or 409 and the stored video agrees with the answers.

**Gaps added:** the 6 tests above. The earlier entry for this pull request's first commit had no audit entry of its own; its tests are listed in the CHANGELOG (a rule swapped in on its own collection, `syncDue` freeing finished creators, a moved creator in `showMatches`, the total wait, the cover delete conflict).

**Gaps skipped:** a field rule replaced while a query is already running (no test replaces one between the guard and the field check of the same query); GraphQL for the two races (the claim runs in the same hook for every API); the `showMatches` re-read of the creator, which doesn't lock the creator (no test moves a creator between that read and the write's commit); cover deletes against a real write conflict (a mock throws it; a real one needs two transactions on the uploads collection); SQL adapters.

## 2026-12-02: guard hooks found behind wrappers (K981)

**New promises:** with Hats 0.6.0's wrappers on every hook, a curator's filter and sort on `locked` and other internal fields work; no role, another site's curator and an ordinary user are refused as before; a foreign hook after the guard or before the closing hooks still closes the mark; the guard stays closed on a loop or a chain over 32.

**Covered:** `test/wrappedHooks.test.ts`: `unwrapHook` unit cases (plain function, several wrappers, a non-function key, a loop, a wrapped foreign hook not counting as ours), and on in-memory MongoDB every hook on creators and videos wrapped, with the refusals and the two foreign-hook cases. The security review ran probes of its own (a foreign hook claiming one of ours, 31 and 40 chained wrappers, hooks kept at the same count after every re-keep, filters and sorts over REST and the Local API for each role, duplicate and `$where` refusals).

**Gaps skipped:** a real run beside Hats (not a dependency here; the wrapper is simulated); SQL adapters (no database code in the change); GraphQL; a throwing symbol getter (host code only, it fails closed).

## 2026-12-01: the Live kind, after review

**Covered:** the sync path for both scopes, an exact-`true` allowance, the marker (kept, rewritten, pulled), the waiting queue and count, title lifting, startup checks and who can set `allowLive` (see the Live entries in the CHANGELOG).

**Gaps added (with the tests):**
- A marker that can't be read is never cleared without a successful pull, live off or on, and no budget is needed to pull (`test 13c`).
- Under `scope: 'all'`, a channel row with only a handle gets no allowance on the run that finds its ID, and can on the next (`test 7`). The same test checks that the recording isn't counted for review.
- A missing `liveBroadcastContent` is unknown, and only an exact `none` is finished (`test 5`, both the sync table and the unit test).

**Gaps skipped (and why):** a real YouTube live stream, premiere or recording still processing (only checkable against YouTube); GraphQL reads of `allowLive` and the SQL adapters (covered by Payload's own projects).

## 2026-11-29: answers kept to the user they were worked out for, and the sync without its caller's transaction

- **Promises:** a check the plugin remembers (admin, curate sites, edit sites, a site's hidden shows, a related record's site) is worked out entirely for the user it's kept under, and every host callback it calls is handed a request with that user, even if the request is handed to someone else while it runs; the sync in a caller's transaction never goes on, or reports normally, once that transaction is gone: a line that can't be written or is refused, or any write that fails and takes the transaction with it, rolls the transaction back, frees the creator, writes nothing more (no last sync time, no note) and throws `SyncTransactionLost`, the run's last writes included, and a show never stays without its line there; with the caller's transaction still open, the run reports as usual and the caller's commit keeps both; two requests showing the same video at once answer each other's show as Already shown.
- **Added:** 3 tests in `test/ruleLogAccess.test.ts` (a member's request handed to a site B curator while its curate sites are worked out, to an admin while the admin check runs, and an editor's request handed to a member while its edit sites are worked out), and 5 in `test/titleRules.test.ts` (the sync in a caller's transaction with a failed line, a refused line, a failed video write, a caller write before the run, and with the transaction left open). The earlier test that expected the sync to stop with a note in a caller's transaction now expects the throw.
- **Seen to fail:** all 3 user-switch tests failed with the 15ce2be access code, and the 3 lost-transaction tests failed with the 15ce2be sync code, each for the reason it checks. The caller-wrote-first test failed with a raw database error and a locked creator before the run's last writes were guarded. The open-transaction test holds either way. The fixes were put back and the tests pass. The same-moment `showMatches` test, written earlier, failed about 2 runs in 11 with both versions (the losing request read the video before the other's show and line were saved); with the brief wait in the reason check it passed 10 runs in 10.
- **Checked and left as they are:** every function that goes through the memo now reads the user and calls host code only through the copy of the request pinned to that user; the sync's inner catches cover YouTube, the feed and the classifier only, so no write error is swallowed; the run lock is taken and freed outside any transaction; `showMatches` uses its own transaction per show and never the caller's; `syncNow` builds its own request with no transaction.
- **Corrections to entries below:** the title patterns entry further down is back to the text released in 0.8.0. The entry for the rule log merged with 0.8.0 lists 2 transaction tests, but the 4 rule log tests in `test/titleRules.test.ts` (a line for each show by a person and by the sync, reads limited to the logged creator's site, no API writes, the slug) and the rule log in `test/duplicate.test.ts` came with it, and its seen-to-fail list also covers reads open to any reader and no line for a person's show. Its promise that a failed line leaves the show in place was replaced by the entry above it, and by this one for the sync in a caller's transaction.
- **Skipped, with why:** a database without transactions, which the in-memory MongoDB replica set can't stand in for; the README states the limit. An in-place change to a user object's roles or sites on the same request keeps the old answer by design; the README says to use a new request.
- **Not tested:** GraphQL, the SQL adapters, a real race between two requests or two runs, a host whose callbacks read the user from somewhere other than the request they're handed, a live site.

## 2026-11-29: answers kept per user, and the rule log saved with its show

- **Promises:** an access answer worked out for one request is used only for the same user on that request, the user object, collection and ID alike, and signed out gets answers of its own, so a request handed to another user or signed out is judged afresh; a query's mark passes only while its request still has the user it was set for; a show and its rule log line are saved in one transaction, so neither stays without the other: `showMatches` uses a transaction of its own per show and reports a show whose line failed as not saved, and the sync joins the caller's transaction or uses its own and stops on a failed line; `logRuleUse` writes in its request's transaction and refuses a missing video or creator, an ID that isn't one, another creator's video, and a show the video doesn't record, writing nothing.
- **Added:** 5 tests in `test/ruleLogAccess.test.ts` (one request handed from an admin to a member, from a site B curator to a site A curator, between editors, to signed out and back, and the query mark), and 7 in `test/titleRules.test.ts` (a failed line in `showMatches`, with and without a caller's transaction and with a caller's rollback; the sync in a rolled-back caller transaction, with a failed line on its own and inside a caller's transaction; `logRuleUse`'s refusals; `logRuleUse` in a rolled-back transaction). They replace 3 tests that held the earlier behavior, where a failed line left the show in place.
- **Seen to fail:** all 5 per-user tests failed with the request-only memo and the user-blind mark, and all 7 rule log tests failed with the earlier rule log code, each for the reason it checks. Both fixes were put back and the tests pass.
- **Checked and left as they are:** the other per-request state: the title match and title rule save contexts (a fresh context on each write's own copy of the request), the sync's context (constant), and the plugin's start-up sets and maps (not per request). The memo of hidden shows now also keys on the site.
- **Skipped, with why:** a database without transactions, which the in-memory MongoDB replica set can't stand in for; the README states the limit.
- **Not tested:** the SQL adapters, a real two-request race on the log, the memo on creators, videos and the unit ledger beyond the shared answers these tests read, a live site.

## 2026-11-29: the rule log, merged with 0.8.0

- **Promises:** a line is on its creator's site, and only admins and that site's curators and editors read it or filter, sort, count or ask for distinct values on any of its fields, its times included; a curator's or editor's own queries stay on their own sites' lines, `creator.` and `video.` paths included, for a second site's people too; a member and a visitor are refused, alike for a value that's there and one that isn't; through a host collection's relationship, a populated relationship or a join the site adds to creators, the log's fields are for admins only; with a hook a host adds after the query guard, a curator's filter is refused and a plain list still works; a line that can't be written leaves the show in place and in the answer, and leaves a caller's transaction and everything else in it whole, in `showMatches` and in the sync, which says so in its note; nobody writes the log through the API; the slug is neutral and a site can replace it.
- **Added:** `test/ruleLogAccess.test.ts` (12 tests, with a host collection related to the log and a join added to creators by override), and 2 tests in `test/titleRules.test.ts` for a caller's transaction (now 42 in the file, 7 of them on the rule log).
- **Seen to fail:** 5 of the 12 new access tests failed with the log's earlier field rule and query check, and the other 7 hold either way, and both transaction tests failed with the line written in the caller's transaction. Earlier, writing the line inside the show's own error handling failed a test. Each was put back.
- **Covered elsewhere, not repeated:** videos, creators and the unit ledger under the shared query guard (`test/hostQueries.test.ts`, `test/queryMark.test.ts`, `test/queryPaths.test.ts`), which pass unchanged.
- **Skipped, with why:** three-step paths from a host collection into the log (such as `line.creator.<field>`). Payload's own path check leaves an unhandled rejection behind for them in tests, and the two-step paths prove the same refusal.
- **Not tested:** a real admin's list view of the log, the SQL adapters, a live site, an outer transaction that rolls back after its line was saved.

## 2026-11-29: same-moment saves, title rules on the creator's site, and title patterns with hidden shows

- **Promises:** a person's REST write to a creator or video that meets another write committed at the same moment answers 409 with plain words and saves nothing; only the database's own write conflict counts, and other errors (signed out, a bad value) keep their answers; a suggested kind saved while another curator decides answers 409 already decided and the decision stands; a title rule save keeps to the creator and site it was made for, and an admin isn't tied to a site; a title pattern never shows an episode of a hidden podcast or show or a video held for one, in the preview or in show-matches.
- **Added:** `test/sameMoment.test.ts` (4 tests, REST with a test-only hook that pauses one write inside its transaction) and 3 tests in `test/titleRules.test.ts` (now 35).
- **Seen to fail:** without the error hook the paused write answered 500; without the atomic claim release the suggested kind got the same-moment message instead of already decided; each new title rule test failed without its change. Each was put back.
- **Skipped, with why:** GraphQL and the Local API conflict forms, because Payload runs collection error hooks only for REST, and the README tells hosts what those callers get.
- **Not tested:** the SQL adapters, a real admin, a live site, a show hidden by another person during the same request.

## 2026-11-29: saving title rules as a curator, and the matches route

- **Promises:** a curator who isn't an editor saves a title rule through the route, and still can't write `titleRules` another way (REST, the Local API, a context named like the save); a change made between the check and the write stays; saves at the same moment each get a 200 or a 409, never a 500, and every saved rule is kept; a pattern has at least 3 characters besides `*` and spaces; with title rules off the public doesn't see videos a rule showed; malformed IDs are a 400 or 404; a failed write on one video still answers with the others kept; the same curator's two requests at once never call their own claim another curator's; a sync that judges a video again keeps the pattern a person showed it with.
- **Added** (`test/titleRules.test.ts`, 11 tests, now 32).
- **Seen to fail:** removing the guard exception, building the rows from the earlier read, dropping the retry, ignoring the option in the read rule, dropping the ID check, the sync clearing the pattern, and letting one failure stop the answer each failed at least one of them, and were put back.
- **Skipped, with why:** GraphQL, because the mark is a symbol key and no GraphQL argument can become one; hosts without transactions, because the harness runs a replica set.
- **Not tested:** a real admin, a real curator, a host without MongoDB transactions.

## 2026-11-29: title patterns and title rules

- **Promises:** pattern limits and normalization; plain string search that stays fast; the preview's list and counts; a pattern never lifts a channel rule, a person's choice, a person's edit, a gone or a feed-only video; every chosen ID belongs to the creator; the check runs again at write time; another curator's claim holds; the stamp can't be forged; one rule per pattern, at most 50; `titleRules` read by the site's staff only and not filterable by the public; a person can't write `ruleShown` or `shownByRule`; the sync's step and what it never does; every route's refusals; the option off; a bad option refuses startup.
- **Added** (`test/titleRules.test.ts`, 21 tests), and the route list in `test/units.test.ts`.
- **Seen to fail:** skipping the write-time check, keeping a sent stamp on a stored row, and leaving `ruleShown` and `shownByRule` writable by a person each failed one test, and were put back.
- **Skipped:** the category filter (section 6 isn't built); the rule log (its own change).
- **Not tested:** a real admin, a real curator, the SQL adapters.

## 2026-11-29: the merged review queues, with suggested kinds and hidden shows

- **Promises:** New and its count list only videos a signed-out visitor can read on that site, by the public read rule (creator listed and not marked not to feature, shown, not unavailable, not an episode of a hidden podcast or show), for a curator on each site and for an admin across sites; listing or unlisting a creator moves their videos in or out of New; a curator who saves a suggested kind leaves the video as the sync would (hidden, no choice, `Suggested: <kind>`, no claim), listed under Waiting for every curator of the site, and another curator's yes shows it; a choice already made, or sent in the same write, is kept; a rule's reason is kept; the holder's own claim is let go, and another holder's claim or decision still answers 409; a video moved from suggested to a shown or hidden kind and back never becomes public without a person's yes; a bulk update behaves the same as a single one; the component says a suggested-kind save is hidden and waiting, and never says a hidden New video is still shown.
- **Added:** `test/reviewQueuesPublic.test.ts` (11 tests, Local API and REST, sites A and B, an unlisted creator, one marked not to feature, a hidden show and a site B show) and 2 component tests in `test/client/admin.test.tsx`.
- **Seen to fail:** on the merged tree before this change, 9 of the 11 queue tests failed; the 2 that passed check behavior that already held. The 2 component tests weren't run without the change.
- **Skipped, with why:** the existing 14 tests in `test/reviewQueues.test.ts` still cover sites apart, refusals for signed-out visitors and members, filters and the Reviewed tab, so they weren't repeated; the hidden-show rule itself is covered by the podcasts and shows entries below.
- **Gap noted:** a shown video the public can't read (unlisted creator, not to feature, hidden show, or another site's possibly hidden show in an admin's view) is in no tab; it's found in the Videos list. A video given a shown kind after a suggested one stays hidden and claimed and is in no tab, as main already does for hidden videos given a shown kind.
- **Not tested:** the admin view in a browser or with a screen reader, GraphQL, the SQL adapters, other Payload versions, a live site.

## 2026-11-29: saving a kind in the review queues

- **Promises:** a curator who saves a kind the site doesn't show hides the video, recorded as their Always hide and listed under Reviewed, and a signed-out visitor no longer reads it; a channel rule's reason and a person's Always show are kept; a choice sent in the same write wins; saving a kind takes the claim, so a second curator gets a 409 on the choice and the kind, while the same kind sent back, an admin and the claim's holder pass; a select value that isn't text is refused with a 400 over REST and the Local API, with nothing changed; the component says when a saved kind hid the video or left it shown, moves a newly hidden video off New, and says something when Save kind is pressed with nothing changed.
- **Added:** 4 tests in `test/reviewQueues.test.ts` and 3 in `test/client/admin.test.tsx`.
- **Seen to fail:** without the hook that hides on a kind, 2 queue tests failed; without the kind in the claim check, 1 failed; without the select check, 1 failed; with the component from before, the 3 component tests failed. Each change was put back.
- **Skipped, with why:** the topic pages lock, which `test/reviewQueues.test.ts` already checks (`locked: true` after a yes) and which is now documented; relationship and other single-value fields holding objects, outside this change.
- **Not tested:** the admin view in a browser or with a screen reader, GraphQL, the SQL adapters.

## 2026-11-29: the review queues

- **Promises:** each tab lists what its hint says; a curator sees only their own sites' videos and is refused another site's; signed out and members are refused on every queue; the counts match the lists with the same filters; the creator and kind filters narrow the list, and another site's creator or an unknown kind can't widen it; there is no Topic pages queue without `topics`; an inline show, hide or kind edit takes the claim, locks the video and is refused for another site's curator; a second curator can't undo the first's decision; the component sends each tab's request in the right shape and keeps the row where it should.
- **Added:** `test/reviewQueues.test.ts` (10 tests, Local API and REST) and 5 component tests in `test/client/admin.test.tsx`. `test/staff.test.ts` now expects the rows' `choice` and `topicState`.
- **Seen to fail:** with the reason check taken out of Hidden by kind and the not-decided check taken out of New, 3 of the 10 queue tests failed. The source was then restored.
- **Skipped:** the admin view's tabs and filter form, which are links and a GET form over `reviewQueue`, whose inputs are tested. A browser and screen reader check is still due.
- **Not tested:** the admin view in a browser, GraphQL, the SQL adapters.

## 2026-11-29: what the query mark covers

- **Promises:** a curator's or editor's filter, sort or distinct read on a non-public field answers only when every path stays on the record, or goes through a video's `creator` to a field on the creator's record, and then only for their own sites' creators; a path through a relationship a host adds (also in the double-underscore spelling, and with a public field behind it) is refused alike for a value that's there and one that isn't, for staff of the record's site and of another; a host hook before a read, added by override or by a later plugin, is never handed the marked request, and a query it makes with its request is refused alike; the same for a host field rule (in a group, added by a later plugin, or in a shared block), `scope.ofRequest`, `scope.sitesFor`, `scope.isAdmin`, `shows.siteDisplay` and an override's access; with the guard out of place, staff get no pass.
- **Added** (`test/queryMark.test.ts`, 13 tests) with a host relationship from creators to creators, a host group field, a later plugin's field, hook and shared block, and a host collection pointing at creators. Nine of them failed on the code before this change; the four that passed are the ones that check what still answers. With only the field rule change taken out, three failed. (`test/queryPaths.test.ts`, 66 tests): where a path leads, for dotted and double-underscore spellings, sort signs, groups, unnamed groups, rows, collapsibles, named and unnamed tabs, arrays, blocks, shared blocks (found and missing), locales, has-one, has-many and polymorphic relationships, uploads, joins, virtual and UI fields, JSON, wrong case and empty segments.
- **Changed** (`test/units.test.ts`): the guard on its own now gets the collection Payload hands it, and gives no pass when a hook sits after it or a path names a field the collection doesn't have.
- **Skipped:** REST and GraphQL forms of the new cases; they reach the same guard and field rules as the Local API, and the entry below already covers both for host collections.
- **Correction:** the entry below says the pass belongs to the one query the guard scoped. The pass now also needs every path to stay on the record, and host hooks, and field rules in place at start-up, get a request without it; this entry's tests cover both.

## 2026-11-29: podcasts and shows, third review

- **Promises:** through a relationship or a has-many `contains` from a host's own collection, a filter on a creator's non-public fields, a show row's field or a rule's `showName` is refused for every role but an admin, the creator's own site's staff included, alike for a value that's there and one that isn't, over the Local API, REST and GraphQL; a staff query on the plugin's own collections still answers, kept to the staff's sites; that pass belongs to the one query the guard scoped, so an earlier, later or concurrent query on the same request, a query nested inside it, a nested query in a value and a filtered join get none; a rule's `showName` is blank for the public when its show is hidden (find, findByID, a select, REST, GraphQL) and full for the site's staff and an admin, and can't be filtered, sorted or read as distinct values by the public; the rule's `playlist` stays public; links to a name with no dot, `home.arpa` and names under it, and `localhost.localdomain` are refused.
- **Added** (`test/hostQueries.test.ts`, 13 tests) with two made-up host collections, one with a relationship to creators and one with a has-many; unit tests for `hasNestedQuery`. (`test/units.test.ts`): the field rule without a record passes staff only on the guard's own request copy, and an inner query gets a closed mark. (`test/safeFetch.test.ts`): nine local names refused, public IPv4, IPv6 and dotted names accepted.
- **Changed** (`test/pages.test.ts`): a visitor's filter on `channels.playlists.showName` is now expected to be refused over REST, and a filter on `channels.playlists.playlist` to answer. (`test/units.test.ts`): staff without a record no longer pass on a request the guard didn't scope.
- **Seen to fail:** the staff pass taken off the list rule (5 tests) or off the internal field rule (3); the `showName` blanking off (2); `showName` left out of the guard and the field rule (5); the new local name check off (1); inherited marks left open with no close (1); the nested and join check off (3). All were put back.
- **Skipped, with why:** the closing hooks on their own, because a query nested in a read already gets a closed mark of its own and the unit test checks both; every operator on every field, because the rules look at the path only.
- **Not tested:** the SQL adapters, a real admin, a host collection's relationship sort over REST or GraphQL (tested over the Local API), GraphQL's count form, joins from a real host collection.

## 2026-11-29: podcasts and shows, second review

- **Promises:** a visitor or a person with no role on the site can't filter, sort or ask for distinct values on a creator's `shows` or any field in its rows, fields added later included, so a hidden show's row gives the same answer as one that doesn't exist; that holds over the Local API with access on, REST find and count, and GraphQL, inside `and` and `or` in any case, with `__` paths, paths in other cases or with spaces, comma sort lists, and through a relationship from videos or from a host's own collection; an admin and the site's curators and editors still filter and sort, kept to their own sites; the public pages still list the creator and its open shows; feed and cover links to local names with dots at the end are refused.
- **Added** (`test/showRowQueries.test.ts`, 12 tests) for the promises above, with a made-up host collection that points at creators, and unit tests for `pathsOf`, `sortPaths` and `touchesInternal`. (`test/safeFetch.test.ts`): local names and an address with one or more dots at the end, refused; a public name with a dot at the end, accepted.
- **Changed** (`test/pages.test.ts`): a visitor's filter on `shows.playlist` now expects a refusal, as recorded in `docs/decisions.md` on 2026-11-29; reading `shows` is still checked there.
- **Seen to fail:** without the read rule on `shows`, the relationship test failed (1); without `shows` in the query guard, the sort and distinct test failed (1); with both off, 6 failed. All were put back.
- **Skipped, with why:** every operator on every row field, because the guard and the read rule look at the path only; the read rule is checked once per field read from the config.
- **Not tested:** the SQL adapters, a real admin, a host collection's relationship sort over REST or GraphQL (tested over the Local API), GraphQL's count form.

## 2026-11-29: podcasts and shows, after review

- **Promises:** a new video that might be in a hidden show whose list wasn't read in full waits, and takes its place once the list reads in full; a show that isn't hidden holds nothing back; covers are stored only for shows the public can see, of listed creators; hiding a show, unlisting a creator or marking them not to be featured deletes the stored cover, as does the site hiding shows at the next sync; a replaced cover and a removed row's cover are deleted; a person's own upload stays; a feed's artwork is read in time that grows with the feed; a hidden show's row reaches no visitor over REST or the Local API, with or without a select, and stays for the site's staff and server code; IPv6 forms carrying IPv4, site-local and Teredo addresses are refused; same-named shows get their own slugs; curators keep the short-names and coming-soon limits on creators after the merge.
- **Added** (`test/shows.test.ts`): three tests for held videos (a failing read, a list past 1000 videos with the partial read keeping a video it reached, and an unhidden show's failure holding nothing); four for covers (hidden show, unlisted creator and site setting store none; each of three person changes deletes; the sync deletes on the site's setting; replaced and removed-row covers deleted, a person's upload kept); two for hidden rows over the Local API, REST, a select, staff, server code, the site setting and another site's curator; same-named slugs in the `showsOf` unit test. (`test/safeFetch.test.ts`): eleven IPv6 forms, one per range, with public neighbors; artwork with upper case, single quotes, spaces, a longer tag name and an unclosed image; nine malformed 512 KB feeds each read under 250 ms.
- **Changed:** the shows tests write show rows as an editor; a curator adding a row, changing a display or `showsDisplay` or removing a row is refused, and ticking `comingSoon` on a row that's there works. The fake YouTube can refuse one playlist's reads.
- **Seen to fail:** no hold (2 tests), a list that stops at its limit counted as complete (1), covers stored for hidden shows in the sync (2), the creator hook taken off (2), no clean-up in the sync (2), the read filter taken off (2), the old IPv6 checks (1), the old artwork patterns (about 9 seconds on one feed). All were put back.
- **Skipped, with why:** GraphQL reads of hidden rows, because the filter is a collection read hook that GraphQL runs through the same operations; a real upload adapter's delete, because the fake upload collection has no storage.
- **Not tested:** a real YouTube playlist past 1000 videos, a real feed, the SQL adapters, a real admin.

## 2026-11-29: podcasts and shows

- **Promises:** the order of display settings; an old own-filter rule reads as `own`; a hidden show's episodes reach no public read but stay in review, and a curator's Always show still shows one; the badge names the show; entries are listed only with a video a visitor can see or a coming-soon mark, which drops once a video shows; public answers are the same whoever is signed in; sites stay separate; a curator changes only shows and their display, never the stored cover or the sync's fields; another site's curator, a visitor and a person with no role change nothing; images come from the creator's own site; `feed`, `coverFrom` and `syncState` aren't public or filterable; detection adds podcasts once a day, keeps a person's row and never re-adds a removed one; a video thumbnail is never a cover; covers are stored once, a person's logo wins, a feed's artwork replaces YouTube's, a failed feed keeps the stored cover; nothing is read without `enabled`; bad `shows` options stop startup.
- **Added** (`test/shows.test.ts`, 24 tests) for all of the above on the real harness, and (`test/safeFetch.test.ts`) for the reader on its own: public addresses, link rules, the connection's lookup, redirects, size caps by header and as the body arrives, types, time limits, a throwing transport, image types by bytes, feed artwork and the directory lookup.
- **Added** for the reads: hosts outside `shows.coverHosts` never read for a feed or directory page; robots.txt groups, longest match, ties, `*` and `$`, a long rule on a long path; 404, 410 and an empty file allow; a Disallow, 5xx, 403, redirect, timeout, private address and oversized file refuse the host for the run; the same through the sync for a cover. A curator's changed `createdAt` or `_order` is refused.
- **Seen to fail:** with hidden shows left out of the read rule, 3 tests failed; with a curator's `coverUpload` kept, 1 failed; with `createdAt` and `_order` left out of a curator's comparison, 1 failed. All were put back.
- **Skipped as overkill:** the page components' new markup beyond the existing jsdom tests (the badge and entry are plain links and badges); every combination of the four display values, which the unit test of `displayOf` covers.
- **Not tested:** a real YouTube playlist list or podcast flag, a real feed or directory lookup, a real upload adapter or image resizing, the SQL adapters, the admin in a browser.

## 2026-11-29: tabs merged with coming soon

- **Changed:** `test/shortNames.test.ts` now expects an empty creator to be marked Coming soon in the list, since a creator with no video showing is listed only with the mark. `test/client/pages.test.tsx`'s byline test passes the grid's `tabs` and `featured` keys, which `VideosPage` now reads. Neither change loosens what the tests check.
- **Kept:** every test from both sides, and the made-up Payload in `test/transactions.test.ts` answers both `count` and `findDistinct`. The full suite: 460 passed, 2 skipped without the parity snapshot.
- **Not tested:** a real Payload admin, a browser, a screen reader, GraphQL, the SQL adapters.

## 2026-11-29: tabs, Featured and suggested kinds

- **Promises:** the first tab shows only the Featured kinds when some are named, and otherwise everything but the own-tab kinds; an own-tab kind shows in its own tab and no other; a suggested kind is hidden by the sync, waits in the review queue under any creator, and shows only in its own tab after a curator's yes; counts are what a visitor would see, per site and per topic; the grid is the same for every role; a bad option stops startup; with nothing set, nothing changes.
- **Added** (`test/tabs.test.ts`, 16 tests): three site setups (all three options, only an own-tab kind, none) over the same made-up videos: shown, hidden, waiting, chosen from outside the shown kinds, with no kind, and on another site. Each tab's list and count; the counts equal to each tab's total whichever tab is open; five kinds of signed-in person against a visitor on three tabs; site B's own tabs and a request with no site; a topic's list and counts; a kind outside `kinds` refused. A real sync on a made-up YouTube and classifier: the suggested reason under a rules creator and a picked one, a rule hiding first, a plain hidden type staying out of the queue, the queue and its count for the site's curator and for another site's, nothing public before a yes, a yes and a no, and a second sync leaving both alone. A video moved to another kind leaving the queue. The options: defaults, the union of own-tab and suggested kinds, the order of tabs, `tabWhere` in each of its three forms, six bad values for each list, and the two contradictions.
- **Added** (`test/client/pages.test.tsx`, 1 test): the Featured label and the site's own wording, an empty own-tab link left out and drawn while open, the 44 pixel targets, and data without `tabs`.
- **Changed:** `test/pages.test.ts` expects `tabs` and `featured` with no options set. `test/transactions.test.ts` gives its made-up Payload a `count` and checks each tab count is made as the visitor, with access checked, on the request's transaction.
- **Seen to fail:** ten one-line changes, each put back afterward: each branch of `tabWhere` removed, counts read with access off, the suggested reason not written, the queue without its suggested branch and without its kind check, each of the two startup refusals removed, the topic's first tab filtered like the grid's, and suggested kinds left out of the own-tab list.
- **Skipped, with why:** the digest for suggested videos, because it counts with the same `waitingWhere` the queue test reads; `overrides` on the new options, because they add no field or access rule; `scripts/mutate.py` has no new entries.
- **Changed:** the open tab's link is expected to carry `aria-current="page"` in the kind filter and both tabs tests. With `"true"` back, two tests failed; put back.
- **Not tested:** the admin's review view with a suggested video, a browser, a screen reader, GraphQL, the SQL adapters.

## 2026-11-29: coming soon and empty creators

- **Promises:** the creator list leaves out a creator with no video a visitor can see; a marked creator is listed while empty with the mark; public answers hide the mark once a video shows, with the stored value unchanged, and show it again if the video is hidden; hidden, gone, feed-only and waiting videos never count, and neither do an unlisted or asked-out creator's or another site's; the list is the same for every role; a creator's page answers when empty; a site's curators, editors and admins set the mark; a curator changes nothing else on a creator, and inside `shows` only the mark on rows already there; another site's staff, a member and a signed-out visitor are refused; an override can't open it; the public reads both marks on their own site only; `listing.hideEmpty` takes only `true` or `false`.
- **Added** (`test/comingSoon.test.ts`, 15 tests): the list on two sites with full, empty, marked, hidden-only, waiting-only, unlisted and asked-out creators, and a video stored on the wrong site; the same answer for five kinds of signed-in person; the mark dropping and returning; a waiting video counting after a curator's yes over REST; `getCreator` for marked, unmarked, full, past-the-last-page, unlisted and other-site creators; each role setting the mark over REST and the Local API; four refused writers on three sites, for the creator's mark and the row's; ten other creator fields each refused for a curator, with a channel row changed under its own id, and the stored record compared before and after; a curator's create and delete; the sync's fields; eight refused changes to `shows` (rename, another playlist, another display, a row dropped, all dropped, reordered, added, sent without its id) and an editor's change passing; the public REST read and filter; the option's values and a second site setup with `hideEmpty: false`.
- **Added** (`test/client/pages.test.tsx`, 2 tests): the words on a card outside the link and heading, and on a creator's page with the site's own wording.
- **Changed:** `test/pages.test.ts` expects `comingSoon` among a creator card's keys. `test/transactions.test.ts` gives its made-up Payload a `findDistinct`, expects the empty creator off the list, and checks the grouped read is one query as the visitor with no limit and the request's transaction.
- **Seen to fail:** six one-line changes, each put back afterward. Counting with access off failed the hidden videos test. A mark that ignores the count, and a list that ignores the option, failed the list tests. Skipping the row comparison failed the shows test. The old comparison by id failed the channel row case. No check on the option failed its test.
- **Skipped, with why:** the exact `true` rule for the update check, because `creators` now uses the same `curateAccess` that `videos` does and `test/security.test.ts` covers it there; a per-show count, because videos aren't tied to shows until section 3; `scripts/mutate.py` has no new entries.
- **Added** (`test/curatorGuard.test.ts`, 7 tests): a curator's change to `createdAt` and to `_order`, one test per key on creators and one per key on videos, each refused over REST and the Local API with the stored value unchanged; `POST /api/reorder` by a curator refused with nothing moved, and by a site editor still working; the stored `createdAt` and `_order` sent back unchanged still saving. Seen to fail: with `createdAt` and `_order` back in the keys a curator's comparison skips, five of the seven failed; put back.
- **Changed:** the first curator test also expects `CREATOR_CURATOR_FIELDS` to be `['shortName', 'comingSoon']` and `CREATOR_CURATOR_ROW_FIELDS` `{ shows: ['comingSoon'] }`, the lists shared with the short names change. The admin description and README now say public answers hide the mark once a video shows and the stored value stays; the existing test already checks the stored value.
- **Not tested:** a real admin, a browser, a screen reader, GraphQL, the SQL adapters' `findDistinct`, a very long creator list.

## 2026-11-29: short creator names

- **Promises:** `shortName` takes text of at most 40 characters, trimmed, with a blank stored as none; a site's curators, editors and admins set it; a curator changes no other creator field and can't add or delete a creator; another site's staff, a member and a signed-out visitor are refused; an override can't open it; the public reads it and filters on it for listed creators of their own site only; the four public server functions answer it, the same for staff as for a visitor; cards and bylines show the short name with the full name as hover text and as the accessible name.
- **Added** (`test/shortNames.test.ts`, 14 tests): the two helpers; 40 and 41 characters over REST and the Local API, for a person and for server code, on update and create; trimming and blanks; a value that isn't text (an object with a `$` key, a list, an object); each of the three roles setting it; a curator sending the whole record back as the admin does; 14 other creator fields each refused for a curator, alone and beside a short name, with the stored record compared before and after; a curator's create and delete; five refusals (another site's curator and editor, a member, a visitor, a visitor with no site) over REST and the Local API, and a bulk update; an override returning `true` for update; public reads and filters, with an unlisted creator's and another site's short names answering nothing; the server functions for a visitor, a member, a curator, an editor, an admin and another site's editor; a stored value that got past the field.
- **Added** (`test/client/pages.test.tsx`, 4 tests): a card and both bylines with a short name (seen text, `title`, accessible name, the 44 pixel target), the creator page's heading, and plain text when there is no short name, a blank one or one equal to the name.
- **Changed:** `test/pages.test.ts` expects `shortName` among a creator card's keys.
- **Added after review of the sister change:** a curator changing a channel or show row under the id it keeps (four cases, over REST and the Local API). The guard used to match list rows by id alone, so these passed; it now compares field by field, on creators and videos.
- **Seen to fail:** five one-line changes to `src/collections.ts`, each put back afterward. The old comparison by id failed the rows test. A curator allowed any field failed the 14 fields test. No `maxLength` failed the 41 characters test. No trim hook failed the trimming test. `shortName` added to the internal fields failed the three public read tests.
- **Skipped, with why:** the exact `true` rule for the update check, because `creators` now uses the same `curateAccess` that `videos` does and `test/security.test.ts` covers it there; the sync leaving a short name alone, because the sync's creator update names its fields and this isn't one; `scripts/mutate.py` has no new entries.
- **Added** (`test/curatorGuard.test.ts`, 7 tests): a curator's change to `createdAt` and to `_order`, one test per key on creators and one per key on videos, each refused over REST and the Local API with the stored value unchanged; `POST /api/reorder` by a curator refused with nothing moved, and by a site editor still working; the stored `createdAt` and `_order` sent back unchanged still saving, on a creator and beside a review change on a video. Seen to fail: with `createdAt` and `_order` back in the keys a curator's comparison skips, five of the seven failed; put back.
- **Changed:** the `CREATOR_CURATOR_FIELDS` test expects `['shortName', 'comingSoon']` and `CREATOR_CURATOR_ROW_FIELDS` `{ shows: ['comingSoon'] }`, the lists shared with the Coming soon change.
- **Not tested:** the field in a real admin, a screen reader, a browser, GraphQL.

## 2026-11-28: a test database that fails to start

- **Promises:** every test removes what it created, pass or fail. A taken port gets three attempts and any other start error is thrown at once; a failing cleanup doesn't hide the start error; a failed start leaves no data folder; `afterAll` still stops MongoDB when setup failed or Payload fails to close; the harness's mongods have no Unix socket, so a launch that fails for real leaves nothing in /tmp.
- **Added** (`test/harnessStart.test.ts`, 6 tests): one taken port, three taken ports, another error with a failing cleanup, a start after a failed one, no Unix socket while running (skipped on Windows), and the `afterAll` helper. Each test has its own temp folder.
- **The taken port is faked:** a spy on `MongoInstance.prototype.start` rejects with the library's own message, `Port "<port>" already in use`, before mongod is spawned, and later launches are real. A real mongod on a held port left a socket in /tmp, and after "address already in use" mongodb-memory-server-core 11.3.0 stops the instance in the background, which can send `shutdown` to whatever holds the port, another test's database included. With the fake no process starts, so there is nothing for that stop to do, and the data folder is the harness's own.
- **Seen to fail:** on the harness before the fix, the three-taken-ports test failed on the data folder check (a `mongo-mem-` folder was left), and so did the other start tests. On the first version of the fix, only the socket test failed, since mongod still made `/tmp/mongodb-<port>.sock`.
- **Not tested:** the library's own behaviour on a real port collision, which can still happen on the retry path; Linux (this was run on macOS). The describe-level `afterAll` blocks have no test of their own.

## 2026-11-28: after the rename to Playlists

- **Promises:** the package, factory, types, options key, default usage slug, notice kinds, review view and path, data attributes and context key carry the new name; the old context key gives a write nothing; a site that keeps its ledger with `collections: { usage: 'watchlist-usage' }` keeps today's unit count.
- **Added** (4 tests): `test/units.test.ts`, the names a site depends on (`config.custom.playlists` and no `config.custom.watchlist`, the `playlists-usage` slug, `SYNC_CONTEXT`, the review view, its path and import map entry); `test/personWrites.test.ts`, a person's Local API create and update carrying `{ watchlistSync: true }`, with access checked and overridden (2 tests); `test/staff.test.ts`, a kept `watchlist-usage` ledger already at the cap, where the sync stops with `cap` and spends 0 units. The last one guards behaviour the `collections` option already had, so it isn't expected to fail on the old code.
- **Seen to fail:** the old source can't prove much here, because the new names don't import from it. So after the rename was committed, one line at a time was changed and then restored. With `SYNC_CONTEXT` back at `'watchlistSync'`, both old context key tests failed (the person's claim was not taken out of the write) and so did the names test. With the default usage slug back at `watchlist-usage`, the names test failed. With the plugin ignoring a `collections.usage` override, the kept ledger test failed with a TypeError while seeding, because the old slug had no collection. That last check shows only that the test depends on the override; its cap and unit assertions weren't reached.
- **Tightened:** two checks could have passed without testing anything after a rename. `test/harness.ts` now builds indexes from the plugin's own collection list and fails if one is missing. `test/duplicate.test.ts` now refuses every GraphQL mutation that starts with `duplicate`, apart from those of Payload's own `duplicatePayload…` collections.
- **Renamed:** the parity snapshot's variable is now `PLAYLISTS_PARITY_SNAPSHOT`. The comparison was skipped.
- **Mutations:** the old and new strings in `scripts/mutate.py` follow the rename. Dry run only: 141 of 142 entries find their line. "S2: people never write the claim" doesn't, as before the rename, and is left as it was.

## 2026-11-28: after checking the shape of write data

- **Promises:** a create or update on `creators`, `videos` or `watchlist-usage` is refused with a 400 when its data has a key that starts with `$` or contains a dot (json and rich text field contents excepted), or when one list has two rows with the same id, for every write, server code included; a list field takes a list, `null`, `0` or `'0'`, and anything else gets the same refusal; a refused write changes nothing; a channel row pointed at a different channel starts its sync over, and a row that resolves to the same channel keeps its state.
- **Added** (`test/writeShape.test.ts`, 36 tests): refusals over REST and the Local API with and without a person, the same answer for an id no record has, nothing changed or created, bulk updates, rows and the top level, the unit ledger, repeated row ids, data added by hooks that come after Watchlist's, a json field, GraphQL create and update, a moved channel row through the API and a whole-record save, the same channel under another link, reordered rows, and a draft save and restore. Also list fields sent as something else (an object, text, false) as staff over REST PATCH and POST, through the Local API with access checked for update and create, and with no person; 0 and '0' saved as an empty list at the top level and inside a row, over REST PATCH and POST; stored sync state kept when a row carries '0'; and null still clearing a list.
- **Added** (`test/shapeWalk.test.ts`, 11 tests): the check called directly over groups, tabs, layout fields, inline and referenced blocks, localized fields, fields it doesn't walk, row ids and data that isn't an object.
- **Covered** (`test/personWrites.test.ts`): the same refusal and message for data outside the fields' shape, at each of three ways in, with the record unchanged on update.
- **Mutations:** the nine new `scripts/mutate.py` entries were each caught by `test/writeShape.test.ts`, in a copy. The entries for `src/collections.ts`, `src/noCopy.ts` and `src/plugin.ts` were rerun: 23 of 25 caught. The other two are older entries that need a look: one no longer finds its line, and one survives its tests. Entries for other files weren't rerun.
- **Not tested:** the SQL adapters, the admin in a browser, GraphQL through its HTTP route, and other Payload versions.

## 2026-11-27: after keeping the sync's and the review's fields to themselves

- **Promises:** a write with a person on the request never sets the fields the README lists as the sync's and the review's, on create or update; the stored values stay; the settings and notes people write are still theirs; the sync, the review, the sweep and server writes still set everything; the plugin's own writes don't change how the caller's later writes are treated.
- **Covered** (`test/personWrites.test.ts`): creates and updates of both collections by staff and an admin over REST, the Local API and the Local API with access overridden; each listed field, on the creator and on existing and new channel rows; the do-not-feature note and the other people settings kept; a whole record saved back; a curator still refused; a curator's claim on a video a person created; one REST request over several creators; later writes on the same request after a re-judging change, a sync and a sweep; server writes with no person and a person-started sync.
- **Gaps skipped:** GraphQL (it runs the same collection hooks), the admin in a browser, the SQL adapters. A site's own hooks are site code and aren't tested here. No new `scripts/mutate.py` entries, and the older ones weren't rerun.

## 2026-11-27: after turning duplicating off

- **Promises:** none of the three collections can be duplicated by anyone, server code included, through any of Payload's ways in; the answer doesn't depend on the id; the site's config can't turn it back on; ordinary creates work as before.
- **Covered** (`test/duplicate.test.ts`): the flag on all three; `payload.duplicate` and `create` with `duplicateFromID` (real, unknown, malformed and empty ids) for a visitor, a member, a curator, editors of both sites, an admin and server code, with record counts unchanged; no REST route and no GraphQL mutation; with a later plugin and every override turning the flag off, the startup rule, the host's `onInit`, a later hook that sets `duplicateFromID`, and Local, REST and GraphQL with the flag off while running; editor and server creates still work; a direct create of each collection is refused for people without the role on that site.
- **Gaps skipped:** GraphQL over its HTTP route (the harness has none; the resolvers are run from the built schema), the admin in a browser and the SQL adapters. The older mutation entries weren't rerun; the four new ones were each caught, in a copy of the repo.

## 2026-11-26: sweep after the transaction fix and 0.1.0

The only source change since the last entry is c924087 (`getCreator` and `getVideo` stop paginating their lookups). The
rest of this sweep maps what the README and `docs/decisions.md` promise at 0.1.0 to the tests that prove it. Still on
fakes only, as before. Test names are shortened where they're long.

- **Promises** (README and `docs/decisions.md`):
  - Transactions: a find that carries a request, and so can run inside its transaction, sends no count, unless it pages for a person.
  - Access: only an exact `true` passes; the public, curator, editor and admin rows of the README's table; a record never moves or points across sites; `shown` can't be set around the rules; overrides only narrow.
  - What the public can read: the listed fields only, with filters and sorts on the others refused, in `and`/`or` and through `creator.`.
  - Public pages: read as a signed-out visitor whoever is signed in; hidden, unlisted and missing all answer `notFound`; only the named filters; plain JSON with no detail of a failure; nothing kept in the browser.
  - The sync: the rules in order, `picked` by default, RSS first, feed-only without a key, the daily cap and a site's share, the quota stop, retries, the re-check, the run lock, the cron.
  - The key and outside calls: the key is never read from env and never appears in a note or error; `enabled` anything but `true` means no outside call.
  - Curation: one curator decides (the atomic claim), people never write the claim, the review queue and its count, the digest.
  - Sync now: who may run it, the refusals, the 409 and the 429.
  - Gone videos: `keep` does nothing; `clear` clears only on YouTube's fresh answer.
  - The player: no iframe before the click, youtube-nocookie only, a link out when embedding is off.
- **Covered:**
  - Transactions, the fix: `transactions.test.ts`: "a creator's page: the lookup by slug sends no count; only the list that pages for the visitor does" and "a video's page: its one find sends no count".
  - Exact `true`: `units.test.ts`: "exactlyTrue refuses ...", "isAdmin answering ... grants nothing", "sitesFor answering ... is no role", "ofRequest answering ... means no public reads"; `staff.test.ts`: "a provider that answers anything but what's asked is a no".
  - The access table: `access.test.ts`: all of "reading" and "changing", including "a signed-out visitor with no site sees nothing", "a curator can't change anything but the review fields, can't touch another site, and can't manage creators", "staff manage creators and videos of their own site only, and can't move a record to another site" and "the unit ledger is for editors and admins only".
  - Across sites: `security.test.ts`: "refuses a site-A video pointing at a site-B creator, for staff and for a system write" and "a stored cross-site video never shows publicly, and a mode change re-judges only the creator's own site".
  - `shown` and fail closed on stored records: `access.test.ts`: "Shown can't be set around the rules, even by a system write", "records changed outside Payload's hooks still fail closed", "unlisting a creator or marking do-not-feature hides their videos at once".
  - Overrides: `units.test.ts`: "a removed field or a changed type is refused", "access is only narrowed, and the plugin's hooks run first", "the plugin's routes stay, and stay first".
  - What the public can read: `security.test.ts`: all of "B1: internal fields"; `pages.test.ts`: all of "the fields the site's pages read"; `units.test.ts`: "the query guard on its own" and "internal field access on its own".
  - Public pages: `pages.test.ts`: "the video grid: only what the public may see, newest first, the same for staff and admins as for a visitor", "another site sees only its own; no site sees nothing", "a creator's page: unlisted, asked out, another site's and missing all get the same answer", "a video's page: hidden, gone, picked-pending, unlisted and missing all get the same answer", "the kind and topic filters, and pages", "a stored website that isn't an http or https link never reaches a page", "a failure is answered in plain words, with no details"; `client/pages.test.tsx`: "nothing is kept in the browser".
  - The sync: `sync.test.ts`: "the rules, through a first sync", "RSS first", "quota", "re-check, gone videos and locks", "the cron"; `units.test.ts`: "the rules", "the feed parser", "the schedule"; `topics.test.ts`.
  - The key and outside calls: `sync.test.ts`: "never reads the key from the environment", "the key never appears in a note, a report or an error", "`enabled` answering ... means no outside call at all, RSS included", "`enabled` throwing is a no"; `units.test.ts`: "errors carry YouTube's message without the key or the URL"; `curation.test.ts`: "a sync problem is told to the site, without the key".
  - Curation: `curation.test.ts`: "two curators at once: exactly one decides", "a member, a signed-out visitor and another site's curator can't decide, and leave no claim"; `security.test.ts`: all of "S2: a claim holds against plain edits"; `staff.test.ts`: all of "the review queue" and "the daily digest"; `units.test.ts`: "a signed-out request holds no queue".
  - Sync now: `staff.test.ts`: all of "Sync now", including "refuses a signed-out visitor, a member, a curator and another site's editor, and starts nothing", "two clicks at once run one sync" and "a creator rests after any sync".
  - Gone videos: `staff.test.ts`: all of "the gone-videos sweep", including "clears nothing without YouTube's answer: no key, outside calls off, or the cap reached"; `sync.test.ts`: "goneVideos "clear" keeps only the site's own notes after the grace period".
  - The player: `client/player.test.tsx`; `client/pages.test.tsx`: "the title as the h1 and the click-to-play player".
- **Gaps added** (`test/transactions.test.ts`, 7 tests, on a made-up Payload whose `find` writes down its arguments, with no database):
  - The fix had no test. The two tests named above failed on the source before c924087 ("the creators find must pass pagination: false: expected undefined to be false", and the same for videos; 2 failed, 5 passed) and pass on the fix (7 passed).
  - "the creator list sends no count; the video grid is the only read that pages": pins `listCreators`, and names the paged lists as the exception the fix left alone.
  - "a new creator is put in its place by name with one find, and no count" and "a creator's mode change re-judges its videos with one find, and no count, in the same transaction": the two hook finds that always run inside a write's transaction. They were right already and nothing held them there. With `pagination: false` taken out of both in the lane, both tests failed; restored, they pass.
  - "a change that leaves the mode alone reads nothing".
  - "every public find is made with the request, as a signed-out visitor, with access checked": the arguments themselves (`user: null`, `overrideAccess: false`) on all five public finds. The page tests prove the outcome; this is small and reads the cause.
- **Gaps skipped (and why):**
  - The race itself (NoSuchTransaction): it needs the find and its count to collide on a real replica set, about 1 run in 7 where it was found. A test that fails by luck is worse than none, so the test reads the arguments.
  - The paged lists inside a transaction (`listVideos`, a creator's videos in `getCreator`, `reviewQueue`): they need the count for their totals and the fix left them as they are, on the grounds that they run outside any transaction. Nothing in the code holds a caller to that, so it's on the lead's list as a question.
  - A source scan for new paginated finds with a request: the shared lint is meant to catch those across the plugins.
  - Payload's own transaction handling, the Mongo adapter and its count query: framework internals, covered by their own projects.
  - The mutation check wasn't rerun: one source file changed since the last run and its two guards were broken by hand above. The three known second-wall survivors stand as recorded.
  - Unchanged from earlier entries: the admin view in a real Payload admin, real browsers and screen readers, YouTube's real answers, and the parity snapshot (2 tests skipped without it).

291 tests in all: 289 run without the parity snapshot, and 2 are skipped. `npm run typecheck` and `npm test` both pass.

## 2026-11-11: before the first public push (after the security read of f81e50a)

| Promise | Tests |
|---|---|
| Sync now's cooldown: a click within 10 minutes of any sync, a person's or the cron's, is a 429 that says when to try again, for editors and admins, and spends nothing; after it, the click runs; someone who may not sync learns nothing | `staff`: Sync now |
| A site's share of the day's units: at its share a site stops with `site-cap` and spends nothing; another site still syncs; the cron goes on past it; the cap and a site's share are told apart | `staff`: Sync now |
| The gone-videos sweep leaves a site at its share for the next run and still sweeps the others | `staff`: the gone-videos sweep |
| The review route answers a signed-out visitor 401, with the same body as Sync now | `staff`: the review queue |
| A stored website that isn't http or https never reaches a page | `pages` |
| The new options are checked | `units`: options |
| Field parity with a site that had the feature built in | `parity`, only with a snapshot given by `WATCHLIST_PARITY_SNAPSHOT` (not in this repo). Without it 2 tests are skipped and say so; run locally with the snapshot, they pass |

**Mutation check (in four copies of the repo in a scratch folder, never the live tree):** the list is now 129 guards:
the 119 before, and 10 new. This round ran the 82 guards in the ten source files that changed (`syncNow`, `ledger`,
`sync`, `gone`, `curation`, `plugin`, `collections`, `server/public`, `server/staff`, `server/result`); the other 47
are in files that didn't change since the full run below, and a dry run found every one of the 129 still in place.
Of the 82: 78 killed on the first run, 4 survived. One was a real gap: "a site past its share is left alone" in the
sweep (with one site in the test, stopping early looked the same). It has a two-site test now and was killed when run
again in a copy. So **79 of 82 killed, 3 survivors**, the same three second walls as before (`reviewVideo`'s own site
check, the "claim is free" filter on a plain edit, and the queue's read with the person's access). All 10 new guards
are killed. With the full run below, that's 126 of 129.

284 tests in all: 282 run without the parity snapshot, and 2 are skipped.

## 2026-11-11: phase 2 (Sync now, the review queue, the digest, the public pages, the gone-videos sweep)

Still on fakes only: Payload 3.92 with an in-memory MongoDB, the made-up YouTube, and the components in jsdom. The
global `fetch` throws in every test. Not tested at all: the admin view, nav link and Sync now field inside a real
Payload admin (they're thin server components around tested parts, and are only type-checked); any page in a real
browser, on a phone, or with a screen reader; and the `/rsc` entry outside a bundler.

| Promise | Tests |
|---|---|
| Sync now is for an editor of the creator's site or an admin: signed out 401, a member and a curator 403, another site's editor the same 404 as a missing creator; a refusal starts nothing | `staff`: Sync now |
| Sync now goes through the unit ledger and the daily cap, and stores nothing new on the creator | `staff`: Sync now; `units`: the admin's view, link and button (a `ui` field); `parity` |
| Two clicks at once run one sync; the other gets a 409 (Local API and REST) | `staff`: Sync now |
| Outside calls off, or a creator who asked out: said in words, no call | `staff`: Sync now |
| The plugin's routes stay first through `overrides` | `units`: overrides |
| The review queue: signed out `signIn`, a member `notStaff`, a curator only their own site, another site's curator never this site's, an admin every site | `staff`: the review queue |
| `reviewQueueCount(payload, { req })`: their sites, every site for an admin, 0 for anyone else and for a site that isn't theirs | `staff`: the review queue |
| The review route: refusals leave the video undecided and unclaimed; a yes shows it; a second curator gets 409 | `staff`: the review queue |
| The queue's buttons are real, named with the title, 44 pixels, one decision at a time; results in a live region, refusals as an alert, the video stays; focus moves to the next video or the heading | `client/admin` |
| The Sync now button: one run however many clicks, the result in a live region, a refusal as an alert | `client/admin` |
| The digest: once a day when videos wait, none when empty, at once only past the threshold, a failed send tried again on the next run, the daily one skipped after the "at once" one; sent after Sync now and the cron | `staff`: the daily digest, Sync now, the cron; `curation` |
| The gone-videos sweep: `keep` does nothing; `clear` clears only videos YouTube still reports gone after the grace period, keeps the ID, choice, kind and topic links, marks returned ones back, and clears nothing without a key, with outside calls off, at the cap, on a quota stop or an error | `staff`: the gone-videos sweep |
| The public server functions read as a signed-out visitor whoever asks: staff, admins and another site's staff get the visitor's answer; no site, nothing | `pages`: the public server functions |
| Unlisted, asked-out, another site's, hidden, gone and picked-pending all answer the same `notFound` as missing | `pages` |
| Only the named filters, checked: a bad kind, topic, slug or video ID is refused; an extra `where` is ignored; topic pages show only automatic and approved videos | `pages` |
| Plain JSON or `{ error: { code, message } }`, with only the public fields, and no detail of a failure | `pages` |
| The fields the site's pages read (the site's team, 2026-11-11) are readable and filterable by a visitor and a member, `videosDefault` and `creator.videosDefault` included; the internal ones still aren't, in `and`/`or`, sorts and through `creator.` | `pages`: the fields the site's pages read; `security`: B1 |
| The pages: one `main` and `h1`, lists, `<time>`, named navs, 44-pixel links, kinds in words, the site's shell, empty state and topic filter, a plain message for a refusal | `client/pages` |
| No iframe until the play button; nothing in web storage or cookies | `client/pages`, `client/player`, `client/admin` |

**Gaps skipped (and why):** the admin view inside Payload's admin and `@payloadcms/next`'s template (needs a running
Next.js app: for the site's team on test at the switch); real focus order and screen-reader speech (jsdom can't; the
markup, names and focus moves are tested); responsive layout (inline CSS grid, checked only as a style string);
Payload's own CSRF and cookie handling on the two routes.

**Mutation check (`scripts/mutate.py`, in five copies of the repo in a scratch folder, never the live tree; each file
restored exactly, checked by hash):** 119 guards, the 62 from phase 1 and 57 new ones for phase 2. The full run killed
115 and left 4. One of the 4 was a real gap and now has a test, so the result is **116 of 119 killed, 3 survivors**.

- "Signed out holds no sites" (`queueSitesOf`) survived the full run: the test providers say no to a request without a
  person, so nothing could tell. It matters when a site's provider says yes without looking at the person. New test:
  `units`, "whose review queue". Run again on its own in a fresh copy: killed.
- Survivor, kept: "the queue is read with the person's access" (`reviewQueue`'s `overrideAccess: false`). A true second
  wall: the list of sites the person holds is already in the query, so the same rows come back either way. It's there
  in case that list is ever wrong.
- Survivor, kept: `reviewVideo`'s own site check (phase 1). The update access refuses anyway.
- Survivor, kept: the "claim is free" filter on a plain edit's claim (phase 1). The owner check and MongoDB's write
  conflict refuse the second curator; it matters only on a database without transactions, which the tests can't run.

All 56 other new guards were killed on the first run.

280 tests in all.

## 2026-11-11: after the security read of 5177185

Each fix had a test that failed first: 43 of the 44 in `test/security.test.ts` failed before the fixes; the one that
passed checks that public filters still work.

| Promise | Tests |
|---|---|
| Internal fields never reach the public: REST and Local API, signed out and as a member, depth 0 and 1 | `security`: B1 |
| Filters and sorts on internal fields refused for the public, in `and`/`or` and through `creator.`; count too | `security`: B1; `units`: the query guard on its own |
| A curator or editor sees internal fields only on their own site's records, and their internal filters stay on their sites | `security`: B1; `units` |
| Field access without a record passes only someone with a role | `units`: internal field access |
| No video points at another site's creator; the public read checks both; re-judging stays in the site | `security`: S1 |
| A claim holds against another curator's plain edit; a plain edit claims atomically; people never write the claim | `security`: S2 |
| Ledger per site; http(s) websites; quota reported as quota; iframe allows autoplay | `security`: nits; `client/player` |

**Mutation check (run in a copy of the repo, never the live tree):** 62 guards, 60 killed. The 18 new ones for these
fixes: 16 killed on the first run after the tests were written, 17 after unit tests for the field access and the query
guard were added. Two survive, both second walls with no test that can tell them apart:
- `reviewVideo`'s own site check (the update access refuses anyway);
- the "claim is free" filter on a plain edit's claim: with it removed, a second curator is still refused, by the owner
  check when the first has committed and by MongoDB's write conflict when both are in flight. It matters only on a
  database without transactions, which the tests can't run.

**Gaps skipped:** none new.

## 2026-11-11: phase 1 (the core, on fakes)

Everything runs on Payload 3.92 with an in-memory MongoDB, a made-up YouTube (`test/fakeYoutube.ts`) and made-up
feeds. The global `fetch` throws in every test (`test/setup.ts`), so nothing reaches the network.

**Promises and the tests that prove them**

| Promise | Tests |
|---|---|
| Only an exact `true` passes; `1`, `'true'`, `{}`, promises of those, throws and `undefined` refuse | `units`: gates fail closed (isAdmin, sitesFor, ofRequest, exactlyTrue) |
| The public reads only shown, not-gone videos of listed, not-do-not-feature creators that aren't picked-pending, on its own site; no site means nothing | `access`: reading (Local API with `overrideAccess: false`, and REST) |
| Member as visitor; curator reviews own site only; staff manage own site only; admin everything | `access`: reading and changing |
| A curator changes only the review fields; nobody moves a record to another site | `access`: changing |
| Overrides can't widen access or remove fields | `access` (an override opening reads), `units`: overrides |
| Shown can't be set around the rules, even by a system write; mode changes, unlisting and do-not-feature apply at once | `access`: changing |
| New creators default to `picked` (the owner, 2026-11-11); a stored creator with no value counts as `picked` | `sync`, `units`: options |
| The rules, in order, and the classifier; unclassified and unreadable answers never show; no hook means nothing shows | `sync`: the rules; `units`: the rules |
| RSS first: nothing new costs no units; a new video costs one details call; a broken feed falls back to the API; no key means feed-only videos for review | `sync`: RSS first |
| The key is never read from env and never appears in a note, report, error or notice | `sync`: gates; `units`: the Data API client; `curation`: a sync problem |
| `enabled` not exactly `true` means no outside call at all, RSS and notices included | `sync`: gates; `curation`: digest |
| The cap is never passed; a quota error stops every creator; retries after 2 and 8 seconds | `sync`: quota |
| Re-check: gone videos marked and hidden, the choice kept, back again later; locked videos kept; changed rules re-judge | `sync`: re-check |
| `goneVideos: 'clear'` keeps only the site's notes after 30 days (the owner, 2026-11-11) | `sync`: re-check |
| Classifier gets titles and descriptions only (the owner, 2026-11-11) | `sync`: the rules |
| Run lock; do-not-feature never synced; the cron syncs only what's due in the site's zone | `sync`: gates, the cron; `units`: the schedule |
| Two curators can't both decide; refusals leave no claim | `curation` |
| Digest: daily once when videos wait, none when empty, urgent once past the threshold | `curation` |
| Topic pages: automatic only where the design says | `topics` |
| Player: no iframe before the click, youtube-nocookie only, a named button, focus moves, link out when not embeddable | `client/player` |
| Images only from YouTube's hosts over https | `units`, `client/player` |
| Field parity with a site that had the feature built in | `parity` (only with a snapshot given by `WATCHLIST_PARITY_SNAPSHOT`, which isn't in this repo; skipped without it) |

**Mutation check:** see the section below.

**Gaps skipped (and why):** Payload's own field validation, the Mongo adapter and React's rendering (covered by
their own projects); the feed's real format and YouTube's real answers (only checkable against YouTube, by the site's team
on test at the switch); podcasts and shows, the review view and the Sync now endpoint (not built yet).

**Mutation check (2026-11-11, `scripts/mutate.py`):** 44 guards broken one at a time, each file restored exactly
(checked by hash). The first run killed 37. Six survivors were real gaps, now covered: the public read's picked-pending,
gone and creator-mode clauses (only reachable when a record is changed outside Payload's hooks: new test), "nothing new
costs nothing" (only visible with a rule playlist: test changed), the ledger's quota stop for a run already going (new
test), and the unclassified guard (rewritten so the check isn't doubled). After that, 43 of 44 killed. The one
survivor, `reviewVideo`'s own site check, is a second wall: without it the curator's update still fails on the
plugin's update access and the claim is let go, so no test can tell them apart. Kept as defense in depth.

## 2026-12-07: review of the watch-differences change

**Found:** a run that began with the day's quota already used up still set `lastSyncedAt` (only a mid-run stop was
covered), which contradicted the README and CHANGELOG; the shared-channel error had no message, so a lost caller
transaction ended with an empty reason; the lookup behind it read one page; `youtube.timeoutMs` above 2^31-1 passed
start-up and then timed out every call; a limit under 500 ms was reported as 0 seconds; a show name cut by UTF-16 unit
could leave half an emoji.

**Tests added** (`test/watchDifferences.test.ts`, 19 to 24): quota stop at the start of a run keeps `lastSyncedAt` and
records the attempt; the lost-transaction reason text for a shared channel; the largest accepted `timeoutMs` and the
refusal of 2147483648 and 1e12; the millisecond wording under a second and seconds above it; an emoji at the show-name cut.

**Mutation check:** with `failed = true` taken out of the start-of-run quota branch by hand, the new quota test failed
(`lastSyncedAt` moved to the run's time). The file was restored from a copy and the suite passed again.

**Skipped:** the paging flag on the shared-channel lookup (a read with no visible difference at one result).

## 2026-12-13: a site with no site field

A site that gives no `scope.field` asked for two indexes named `youtubeId_1`. With `ensureIndexes: true` it failed to start; on Payload's default settings it started with only the plain index and accepted duplicate YouTube IDs. Every other test runs with a site field, so none could see it.

**Gap added:** `test/noSiteField.test.ts` starts the plugin without `scope.field`, creates a video and refuses a second one with the same YouTube ID. Seen to fail with "An existing index has the same name as the requested index" before the change, and to pass after.

**Skipped:** a database that already has the old plain index, and the default adapter setting (the harness builds indexes at start). Both need a real database that ran the old version; the changelog gives the host steps to find repeats and drop the old index. A start-up check for the missing unique index is not built.
