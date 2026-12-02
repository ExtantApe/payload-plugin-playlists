# 0003: A live kind for recorded live streams

Status: proposed, 2026-12-01 (K967). Nothing here is built. Revised six times the same day after review; the fifth revision folds in the owner's answers to the four open questions (see Decided, below), and the sixth widens the Waiting queue to live recordings, limits the leftover clause to the marker's kinds, and states that a held recording stays held. The seventh exports the widened Waiting query as `waitingWhereFor` for hosts and leaves `waitingWhere` unchanged.

**The one rule for a live recording.** A finished live recording is never shown by the sync, the classifier or a title rule. When the classifier calls it a live kind or a shown kind, it waits, hidden, as `Suggested: <kind>` in Waiting until a curator says yes to that one video. Title pattern lifting (`showMatches`, `liftProblem`) skips it. Every other outcome keeps it hidden as `Rule: live stream`. The section "After the classifier" gives the details; nothing else in this design adds a way for a live recording to be shown.

## The problem

`ruleHide` hides every video with `live: true` first, so the classifier never sees one. `live` is true for an upcoming stream, one in progress and a finished recording alike (`liveStreamingDetails` present, or `liveBroadcastContent` other than `none`). A site that wants finished recordings in a tab of their own, each with a curator's yes, has no way to get there.

## Options

1. **A site option that names live kinds** (recommended). Finished recordings go to the classifier. An answer in the site's live kinds or its shown kinds waits as a suggested kind for a curator's yes; any other answer stays hidden as today. A narrowing `scope` keeps the settled per-show choice from `0002-merge-back.md` section 6 as the default.
2. **Per show only** (`shows[].allowLive`, as planned in section 6). Covers podcast and show episodes, and leaves a channel's other recordings out with no way in. The host asked for per site or per show, so this alone may be too narrow.
3. **The plugin sets the live kind itself**, skipping the classifier. Simpler, but the host asked for the classifier, and a recording that isn't about the site's subject would still reach the queue.

## Config

```ts
live?: {
  kinds: string[]          // each must be in suggestedKinds; empty means off
  scope?: 'shows' | 'all'  // default 'shows'
}
```

Show rows gain `allowLive` (checkbox, off unless ticked). The field has no `defaultValue`, and everything that reads it treats only `true` as ticked: missing, `null` and `false` all mean off. Both scopes stay, decided by the owner on 2026-12-01:

- **`scope: 'shows'`** (the default). A recording passes the live check only when it's an episode of a show whose row has `allowLive` ticked. An editor ticks it for a show whose streams all serve one clear purpose, so that show's recordings are considered as a whole. Each one still waits for a curator's yes.
- **`scope: 'all'`**, per episode. Any finished recording on the creator's channels passes the live check. This is safe to offer because every recording that gets past the classifier still needs a curator's yes on that video alone.

### Who can set `allowLive`

Only the site's editors (and an admin) can change `allowLive`. It's added to `INTERNAL_SHOW_FIELDS` in `src/collections.ts`, which uses the read rule those fields already have: an admin and the creator's own site's curators and editors can read it, and the public can't. No new read rule is added, so the site's curators can see whether a show allows live recordings.

It stays out of `CREATOR_CURATOR_ROW_FIELDS`, so a curator can't change it. `siteGuard` (`src/collections.ts` around lines 179-189) compares a curator's show rows with the stored rows, leaving only `comingSoon` out, and any other difference throws `Forbidden`. A curator's write that changes `allowLive` therefore gets a 403 and nothing in that write is saved; it isn't dropped while the rest goes through. A curator's write that sends the stored value unchanged passes as today. An editor of another site is refused by the existing site rules.

**Rows saved before `allowLive` existed.** Their stored row has no `allowLive`, while the admin form (or a client that fills in checkbox values) sends `false` for it. `sameDeep` treats `undefined` and `null` as equal but not `false`, so without care a curator's `comingSoon` change on such a row would get a 403. To avoid that, `siteGuard`'s show row comparison maps `allowLive` to `true` when it's exactly `true` and to `null` otherwise, on both the sent and the stored rows, before `sameRowsBut` runs. Missing, `null` and `false` therefore compare equal, and only a change to or from `true` counts as a change. The mapping applies only to `allowLive` in show rows; no other field's comparison changes. Leaving out `defaultValue` keeps Payload from writing `false` into old rows on read or save.

`siteGuard` only compares, so on its own a curator's `allowLive: false` on such a row would pass and be saved as a stored `false`. `showsState` closes that: for a person who isn't an editor of the site (or an admin), each kept row's `allowLive` is replaced by the stored row's value, and removed when the stored row has none. `siteGuard` has already refused any change to or from `true`, so this only ever touches `false`, `null` or a missing key, and a curator's write leaves `allowLive` stored exactly as it was. Editors' writes are saved as sent.

### Startup validation

Startup refuses, with a plain message, each of these:

- `live` that isn't a plain object: `live: true`, `live: 'all'`, an array, a number. `live: undefined` (left out) is fine and means off.
- `kinds` that isn't an array of strings: a string such as `kinds: 'stream'`, `null`, or an array with any non-string member (a number, `null`, an object).
- A `kinds` value outside `kinds` or outside `suggestedKinds`, or one in `shownKinds` or `featuredKinds` (already refused for suggested kinds).
- `scope` present and not exactly `'shows'` or `'all'`: `null`, `''`, `'All'`, `true` and anything else.

Left out, `live` changes nothing, and stored rule keys stay what they are.

## Where the check moves

`ruleHide` keeps the live check first. It gains the video's live state and the video's live allowance:

- `liveState` other than `finished`: `Rule: live stream`, as now (or `Rule: live stream (not finished)` for `upcoming` and `live` while `live` is on, see below).
- `finished` with no allowance for this video: `Rule: live stream`, as now.
- `finished` with an allowance: the live check passes, and the rest of the rules run as for any video (Shorts, vertical, comment replies, minimum length, playlists, keywords).

### Where the allowance comes from

Under `scope: 'shows'`, the allowance comes only from this run's read of a show's playlist, and only when that read was complete: `showLists.get(pid)?.complete === true` and `showLists.get(pid).ids.has(id)`, for a show whose row has `allowLive` ticked. It never comes from `showPart`'s stored fallback (`sync.ts` around lines 292-297, which keeps a video's stored playlists when a read failed or was cut short). A show whose playlist couldn't be read this run, or has more videos than the read limit (`SHOW_PAGES * 50`), gives no allowance that run, so its recordings stay `Rule: live stream`. That's a stated limit: a show longer than the read limit can't use `allowLive`.

Under `scope: 'all'`, the allowance is the recording being on the channel being synced, as read this run from the API. `YtVideo` in `src/youtube.ts` has no channel today, so the design adds `channelId: string | null`, read from `snippet.channelId` in the `videos.list` response. The allowance holds only when that value is a non-empty string exactly equal to the synced channel's `ch.channelId`. A missing, empty or different `snippet.channelId`, or a channel row with no `channelId` stored, gives no allowance, and the recording stays `Rule: live stream`. There is no fallback to the playlist the video was found in.

### After the classifier

After the classifier (sync step 5), a video that passed the live check as a recording is judged by one extra rule before `passedRules` is set. This is the one place in the design that decides what happens to a live recording:

- It's never `passedRules: true`, and `ruleShown` is never set for it, whatever the answer.
- A held video stays held. `heldBack` (`sync.ts` around lines 513-514) is checked before this rule, so a recording held for shows gets `hiddenReason: HELD_FOR_SHOWS`, never `Suggested: <kind>`, whatever the classifier said. This matters under `scope: 'all'`, where the allowance doesn't depend on the shows read: the recording stays out of Waiting until a later run reads its shows and re-judges it (step 4 already asks for every `HELD_FOR_SHOWS` video again). Under `scope: 'shows'` a held recording has no allowance anyway.
- The answer must have `relevant === true` exactly (not truthy, not `'true'`) and a kind in `live.kinds` or in `shownKinds`. Then it becomes `hiddenReason: Suggested: <kind>` with the kind stored, and waits, hidden, under Waiting for a curator's yes on that one video (Always show). A shown kind gets no shortcut: it waits exactly like a live kind (owner, 2026-12-01).
- Every other outcome (any other kind, `relevant` anything but `true`, unreadable, no answer, a failed classifier) is `Rule: live stream`, kind null, exactly as today.

On the sync's own path, then, a live video can only end up hidden by rule or waiting. Nothing on that path shows it.

A `Suggested: <kind>` reason naming a shown kind isn't written today: `suggestedKinds` and `shownKinds` can't overlap (startup refuses it), and an ordinary upload the classifier calls a shown kind passes the rules with no reason. That doesn't make every `Suggested: <kind>` outside `suggestedKinds` a live recording, though. When a host drops a kind from `suggestedKinds`, ordinary uploads already waiting under it keep their old reason until step 4 re-judges them within the per-run budget (`sync.ts` lines 391 and 483). So the design never guesses from the reason alone. A recording can only wait under a kind in the creator's live marker (below), and everything that has to treat a waiting video as a live recording goes by the marker's kinds. Ordinary leftovers under a kind that none of the marker's `kinds`, `live.kinds` or `shownKinds` names behave exactly as in 0.9.0.

### The Waiting queue

`waitingWhere` (`src/curation.ts` line 52) lists a suggested kind only when the video's kind is in `suggestedKinds` and its reason is the matching `Suggested: <kind>`. Shown kinds are never in `suggestedKinds`, so without a change a recording waiting as `Suggested: <shownKind>` would be hidden and asked of no curator. The queue therefore gains one more branch, beside the existing suggested one:

- For each creator, the live waiting kinds are the marker's `kinds`, plus `live.kinds` and `shownKinds` while `live` is on. A video of that creator waits when its `kind` is in that list and its `hiddenReason` is `suggestedReason` of a kind in it, with every other condition `waitingWhere` already has (no choice, available, not shown, listed creator, not `doNotFeature`, the site filter).
- `waitingWhere` takes these lists as a new optional third argument. It stays synchronous and exported, and called as today, `waitingWhere(sites, o)`, it builds exactly 0.9.0's query.
- A new public export, `waitingWhereFor(payload, sites): Promise<Where>`, builds the widened query. It reads the creators of the asked sites with a `syncState.live` marker (`depth: 0`, `overrideAccess: true`, selecting only the marker), builds each creator's list, and returns `waitingWhere(sites, o, lists)`. It's exported from `src/index.ts` beside `waitingWhere`. Each branch carries its own `creator` condition, so one creator's marker never widens another creator's queue. A marker that isn't a plain object, or a `kinds` that isn't an array of strings, adds nothing for that creator beyond the current lists; such a video stays hidden and title lifting refuses it, which is the safe side. `sites` takes the same values as in `waitingWhere`, and the helper adds no access check of its own: like `waitingWhere`, the host passes only sites the person may see (from `queueSitesOf`).
- `countWaiting`, `reviewQueueCount` and `sendReviewDigest` all use `waitingWhereFor`, as does the host's own Waiting list, so the count, the dashboard and the digest agree with the queue a curator sees.
- **Hosts that build their own Waiting list.** A host that calls `waitingWhere(sites, o)` itself keeps 0.9.0's query. With `live` off and no marker that's the whole queue. With `live` on, or a marker left over, it leaves out recordings waiting under a shown kind, so the host's list is shorter than the count. Such a host replaces `waitingWhere(sites, o)` with `await waitingWhereFor(payload, sites)`, in an async function, with the same `sites`. Nothing else changes. The README and the release note say this.
- With `live` off and no creator holding a marker, the helper finds nothing, the argument is empty, and the query is exactly 0.9.0's.

While `live` is on, the shown-kind clause can also catch an ordinary upload left as `Suggested: <kind>` after the host moved that kind from `suggestedKinds` to `shownKinds`. It then appears in Waiting until step 4 re-judges it, and title lifting refuses it. That's the safe side and applies only to sites using `live`.

The classifier gets `live: true` on that video's `ClassifyInput` (a new optional key), so it knows it's judging a live recording. Decided by the owner, 2026-12-01. Ordinary uploads don't get the key.

## The rule key

`ruleKeyOf` in `sync.ts` (around line 391) gains, only while `live` is on, one more part: `live.kinds`, the scope, and under `scope: 'shows'` the sorted playlist IDs of this creator's shows with `allowLive` ticked. Ticking or unticking `allowLive`, changing the scope or changing `live.kinds` therefore changes the key, and every unlocked stored video is judged again by step 4's stale-key check (line 467). With `live` left out the key is exactly what 0.9.0 builds.

### Pulling recordings out of the queue

A changed key alone re-judges a video only when that run's budget reaches it, so a recording could keep waiting for a while after its allowance went. Two steps take it out of Waiting sooner.

**The live marker.** Each creator's `syncState` gains `live`: `{ kinds, scope, shows }`. `kinds` is every kind a recording could wait under in that run, the sorted union of `live.kinds` and `shownKinds`; `scope` and `shows` (the sorted `allowLive` show playlist IDs) are what that run used. `kinds` is what tells a later run, and title lifting, which kinds a recording may be waiting under after `live` has been turned off or the kinds have changed.

**Waiting as a live recording.** Below, a video is "waiting as a live recording" when it's unlocked, has no choice, and its `hiddenReason` is `Suggested: <kind>` for a kind in the marker's `kinds`, or in this run's `live.kinds` or `shownKinds`. A recording whose kind was later dropped from `live.kinds` or `shownKinds` is still named by the marker, which keeps the kinds of the run that put it in Waiting until a finished start pull takes it out. All of this applies only while `live` is on or a marker exists, so a site that never turned `live` on behaves as in 0.9.0. A creator that never synced with `live` on has no marker, and nothing in this section ever runs for it.

The marker goes out in the run's last update, which already writes `syncState` (`sync.ts` around line 634). That update runs even after a failed run, because the `catch` at lines 593-608 records the error and carries on, so the marker can't rely on the run's end being reached. Instead the start pull below sets a local flag, `livePulled`, only after its last update has returned without error. The pull is the first thing inside the `try`, before any reads. Only when `livePulled` is true does the run change `state.live`: it sets the new marker while `live` is on, or deletes it when `live` is off. The flag stays false in three cases: the pull threw; there was no marker and `live` is off; or the marker matched what this run uses. Then `state.live` is left as the stored copy taken at the start (line 197), so the last update writes the old marker back unchanged (or none, if there was none). A run with no marker and `live` on sets `livePulled` true, since there's nothing to pull, and writes its first marker. So a site that turns `live` on gets a marker on its first run, and when it turns `live` off later, the next run's pull finds that marker and takes the waiting recordings out.

- **On the save that unticks `allowLive`.** The creator's change hook updates, in the save's own transaction (`req: ownContext(req)`, `context: syncContext`, `overrideAccess: true`, so it shares the save's `req.transactionID`), every video of that creator that has that show's playlist stored and is waiting as a live recording. Each is set to `Rule: live stream`, kind null, `ruleKey` null. If the save fails, these updates roll back with it; if it succeeds, they've left Waiting before it returns. Only unticking is handled on save. Removing a show row, or changing a show row's playlist, isn't handled on save; it's covered at the next sync start, below.
- **At the start of each sync, before any reads, only when a marker exists and differs** from what this run will use (`live.kinds`, scope and `allowLive` show playlists, or nothing at all when `live` is off). If `kinds` or `scope` differ, or `live` is off, every video of that creator that's waiting as a live recording is set to `Rule: live stream`, kind null. If only `shows` differ, the same applies to those of them with a stored playlist that's in the marker's `shows` and no longer in this run's. This covers a scope change, `live` being turned off, a show row removed or its playlist changed. Each keeps its stale `ruleKey`, so step 4 re-judges it. It costs no API units. If the pull itself fails partway, `livePulled` stays false, the old marker is written back, and the next run does the same pull again; videos already pulled are no longer waiting, so it only finishes the rest. If the pull finished and the run fails later (an API error, a cap), the new marker is written, which is right, since nothing waiting under the old marker is left.

Instead of a flag, the pull could sit before the `try` so an error in it skips the last update. That would also skip unlocking and the sync note, so the flag is the chosen design.

### The sync keeps the stored `allowLive`

The sync copies `shows` at its start (`sync.ts` line 195) and writes the whole list back in its last update (line 633). An editor who unticks `allowLive` while a run is going would see the tick come back. Re-reading `shows` in `lastly` before `payload.update` wouldn't be enough: that read is a separate `find`, so when the run has no caller transaction (a cron run), an untick committed between the read and the update would still be overwritten.

Instead, `allowLive` is taken from `originalDoc` inside the sync's own write. `showsState` today returns right after normalizing playlist links when the write is the sync's (`isSync(context)`). Just before that return, it gains one step: for each row in `data.shows`, `allowLive` is set from the row in `originalDoc.shows` with the same `id`, and removed when that stored row has none or there's no stored row with that `id` (a row the sync added, which reads as off). `originalDoc` is read by the same update operation, in the same transaction as the write, so a concurrent untick either commits first and is what the step copies, or races the write and gets a write conflict. The sync never sets `allowLive` from its own copy. Other show fields keep today's behavior.

The run itself still judged with the allowance it read at the start, so a recording it put in Waiting during that run may belong to a show unticked meanwhile. The marker it writes names the shows it used, which then differ from the stored ones, so the next sync's start pull takes those recordings out of Waiting before any reads.

Pulled videos leave Waiting at once, but they aren't all re-judged in one run. Re-judging goes through step 4's stale-key check (`sync.ts` line 467), and the list is cut to the per-run budget (line 483) after new uploads are taken, so a creator with many pulled videos may take several runs. Meanwhile a curator sees each one hidden with the reason `Rule: live stream`, out of Waiting, with no kind. When its turn comes, a recording that still has an allowance and a live-kind or shown-kind answer returns to Waiting; any other video gets whatever the rules and classifier give it then. An ordinary upload the classifier had called a live kind shows `Rule: live stream` until then too, which is the safe side.

A curator's yes already given (Always show) is a choice, and a chosen or locked video is left alone by both steps.

## Live state and what counts as finished

`youtube.ts` keeps `live` and adds `liveState: 'none' | 'upcoming' | 'live' | 'finished' | 'unknown'`, read from `snippet.liveBroadcastContent` and `liveStreamingDetails`. A video is `finished` only when all hold:

- `liveBroadcastContent` is exactly `none`;
- `liveStreamingDetails.actualStartTime` and `actualEndTime` are both present, both parse as dates, and the end is after the start and before the sync's `now`;
- `duration` is above 0 (a recording still processing reads 0).

`none` with no `liveStreamingDetails` is `none` (an ordinary upload). `upcoming` and `live` are themselves. Anything else, including details with a missing or unparseable time, an end in the future, or an unknown `liveBroadcastContent` value, is `unknown` and hidden.

### Streams that haven't finished yet

While `live` is on, an `upcoming` or `live` stream is stored as `Rule: live stream (not finished)`. With `live` left out, that reason is never written; such a stream is `Rule: live stream` as in 0.9.0.

Step 4's re-ask list (`sync.ts` line 482) skips every reason starting with `Rule`, so this reason needs its own clause there: while `live` is on, an unlocked, available video whose reason is exactly `Rule: live stream (not finished)` is asked for again on each run, so a stream that ends is judged as finished on a later run. The cost is 1 unit per 50 such videos per run. With `live` off, the clause does nothing.

## Fail-closed cases

Each stays hidden: upcoming, in progress, `unknown`, a recording whose show membership isn't known from a complete read this run (`HELD_FOR_SHOWS`, a failed read, a read cut short, or only the stored playlists), an episode of a show without `allowLive` under `scope: 'shows'`, a recording under `scope: 'all'` whose `snippet.channelId` is missing or isn't the synced channel's `channelId`, any classifier answer outside `live.kinds` and `shownKinds`, `relevant` anything but exactly `true`, a classifier error, a feed-only video (no live flag to check, as today), and a site with `live` left out.

## Existing decisions and how they meet this

- A curator's Always show or Always hide wins, and a locked video is never re-judged, so the host's Always show records for episodes already shown are left as they are.
- **Title rules.** `ruleShown` needs `passedRules`, which a live video never has, so a saved title rule never shows one by itself. Lifting matches by title pattern is a curator action, and it's narrowed here: `liftProblem` in `src/collections.ts` (used by `showMatches` and by the in-write `titleMatchGuard`) refuses any video whose `hiddenReason` is `Suggested: <kind>` for a kind in `live.kinds`, in `shownKinds`, or in the creator's stored marker (`syncState.live.kinds`), with the message "A live recording needs a yes one at a time." That covers a recording the classifier called a shown kind as well as one it called a live kind. Each one needs a curator's yes on that video alone, through the review queue. A `Rule: live stream` video is refused already ("A channel rule hides it."). The refusal goes by the reason, since the live flag isn't stored: an ordinary upload the classifier called a live kind is refused too, which is the safe side. The marker matters because a kind dropped from `live.kinds` or `shownKinds`, or every kind once `live` is turned off, stays waiting until the next sync's start pull; without it, those recordings could be lifted by title in between. There's no clause for kinds outside `suggestedKinds`: an ordinary upload left as `Suggested: <kind>` after the host dropped that kind from `suggestedKinds`, under a kind none of these lists name, lifts by title as in 0.9.0, since no recording can be waiting under such a kind. `liftProblem` gains a `liveKinds: string[]` on its context, the union of `live.kinds`, `shownKinds` and the marker's `kinds`. `showMatches` reads the creator once (it already loads it for the hidden show list) and passes it for the preview; `titleMatchGuard` (`src/collections.ts` around line 364) is synchronous today and doesn't take `req`. It becomes an async hook that takes the hook's `req` and reads the creator's `syncState` with it (`findByID`, `depth: 0`, `overrideAccess: true`, `req`). Passing that `req` keeps the read inside the write's own transaction. It builds `liveKinds` there, so a marker removed or changed between preview and write is judged as stored at that moment. A marker that isn't a plain object, or a `kinds` that isn't an array of strings, refuses every `Suggested:` video for that creator with the same message, which is the safe side. Topic pages get nothing they don't get today from a hidden video.
- **Saving a live kind in the review queue.** What happens depends on the video's reason (`kindHides` in `src/collections.ts`):
  - A video hidden by a rule, `Rule: live stream` included, keeps its rule reason. The kind is stored, `passedRules` is false, no choice is recorded, and the edit locks it. Its reason isn't `Suggested: <kind>`, so it doesn't appear in Waiting, and being locked, the sync won't re-judge it. It stays hidden until a curator shows it on purpose.
  - A video not hidden by a rule gets `Suggested: <kind>` and waits in Waiting, hidden, as for any suggested kind. Title lifting refuses it, as above.
- Turning `live` off changes the rule key, so unlocked recordings go back to `Rule: live stream` as step 4's budget reaches them, and waiting ones leave the queue at the start of the next sync, by the marker. Curators' choices stay. Until that sync, the marker's kinds keep `liftProblem` refusing them. Once the marker is gone, with `live` off, `liftProblem` refuses nothing new and title lifting is exactly as in 0.9.0. The marker is only removed after a start pull that finished, so no live recording is left waiting by then.

## Migration

None. No stored field changes on a site that leaves `live` out. Turning `live` on adds a part to each channel's rule key, so stored unlocked videos are judged again on the next syncs, at the usual 1 unit per 50 videos and within the per-run budget, and adds the `live` marker to each creator's `syncState`. `allowLive` is a new show row field with no `defaultValue`. Rows saved before it existed keep no stored value, which reads as off. The curator comparison treats missing, `null` and `false` alike, so those rows need no backfill for a curator's `comingSoon` change to save, and `showsState` drops whatever non-`true` value the curator's write sent, so that save leaves the row with no `allowLive`. Only an editor's write or the sync's own write (which copies the stored value) changes a row's stored `allowLive`.

## Tests

Refusals first, then fail-closed cases, then the working path. Signed-out checks run over REST, GraphQL and the Local API.

### Refusals

1. Startup refuses `live: true`, `live: 'all'`, `live: []`, `kinds: 'stream'`, `kinds: null`, `kinds: ['stream', 3]`, `kinds: ['stream', null]`, `scope: null`, `scope: ''`, `scope: 'All'`, a kind outside `kinds`, one outside `suggestedKinds`, and one in `shownKinds` or `featuredKinds`. Left out, `live` starts.
2. An editor of the site can set and clear `allowLive`. A curator of the site can read it, and a curator's write that changes it gets a 403 with nothing in that write saved (the stored row and the curator's other changes in the same write, `comingSoon` included, are unchanged); a curator's write that sends it unchanged with a `comingSoon` change saves. On a show row stored before `allowLive` existed (no key in the stored row), a curator's `comingSoon` change saves whether the write sends `allowLive` as `false`, `null` or leaves it out, and the stored row still has no `allowLive` afterward (`showsState` dropped the sent value); the same curator sending `true` on that row gets a 403. On a row stored with `allowLive: false`, a curator's `comingSoon` change that sends `null` or leaves it out saves and leaves the stored `false`. Reading such a row returns no `true`, and a sync over it treats the show as not allowing live. An editor of another site is refused. A signed-out read of a creator doesn't include `allowLive`.
3. `showMatches` refuses a video waiting as `Suggested: <live kind>`, both in its preview and inside the write (`titleMatchGuard`), and leaves it unchanged; a matching ordinary suggested kind outside `live.kinds` still lifts as today. With a stored marker whose `kinds` include `stream`, and before any sync has run: after `stream` is dropped from `live.kinds`, and separately after `live` is turned off, a video waiting as `Suggested: stream` is refused in the preview and inside the write. A marker added between preview and write is honored by the write. A malformed marker refuses every `Suggested:` video of that creator. After the next sync removes the marker, an ordinary suggested video lifts as today.
3a. A live recording the classifier called a shown kind (`relevant: true`, kind `episode`, `live: true` on its input) is refused by `showMatches` in the preview and inside the write, and stays waiting, unchanged. The same holds after `episode` is dropped from `shownKinds`, before the next sync (the marker names it). An ordinary upload left as `Suggested: <kind>` after the host dropped that kind from `suggestedKinds`, with neither the current lists nor the marker naming it, lifts by title as in 0.9.0, with `live` on and with a marker present.
3b. The widened queue refuses what the old one refuses, through the host's own call `await waitingWhereFor(payload, sites)` (run with `payload.find` over the videos) as well as the plugin's count and digest. A recording waiting as `Suggested: episode` (a shown kind) is left out of the host's list, the queue, the count and the digest when it has a choice, is shown, is unavailable, belongs to an unlisted or `doNotFeature` creator, or to another site than the one asked for; when its kind is null or differs from the kind in its reason; and when its reason is `Rule: live stream`. Creator A's marker kinds don't bring creator B's `Suggested: episode` video into the queue. A malformed marker adds no kinds for that creator. A `sites` of `null`, one site or a list gives the same site filter as `waitingWhere`. With `live` off and no marker anywhere, `waitingWhereFor` and `waitingWhere(sites, o)` both build exactly 0.9.0's query (a snapshot), and an ordinary leftover outside `suggestedKinds` stays out of the queue as in 0.9.0. Then the working path: with `live` on, a recording waiting as `Suggested: episode` is in the host's `waitingWhereFor` list and counted by `countWaiting`, the two agree on the total, and `waitingWhere(sites, o)` called as today still returns 0.9.0's query (without it).
4. A classifier answer with `relevant: 'true'`, `1` or missing, and a live kind or a shown kind, is `Rule: live stream`.
4a. A classifier answer of a shown kind with `relevant: true` on a finished recording that passed the live check is never shown by the sync: `passedRules` is false, `ruleShown` is false even with a matching title rule under a picked creator, `shown` is false, and the public list, topic pages and a signed-out read over REST, GraphQL and the Local API don't return it.

### Fail closed

5. With `live` on, no live video is ever public without a curator's Always show: upcoming, in progress, `unknown`, finished with a shown-kind answer, finished with a live-kind answer, and finished with a title rule matching.
6. Every `unknown` shape: no end time, end before start, end after `now`, unparseable dates, duration 0, an unknown `liveBroadcastContent`.
7. `scope: 'shows'`: an episode of a show without `allowLive`, a video in no show, and a held show all stay hidden. `scope: 'all'`: a recording with `snippet.channelId` missing, empty, or another channel's, and a channel row with no `channelId`, all stay `Rule: live stream`; one whose `snippet.channelId` equals `ch.channelId` passes the live check.
8. A show with `allowLive` whose playlist read fails, or is cut short at the read limit, gives no allowance that run, even when the video's stored playlists name the show.
9. Classifier error, unreadable answer, not relevant: all `Rule: live stream`.
9a. Under `scope: 'all'`, a finished recording on the synced channel that `heldBack` holds, with a relevant live-kind or shown-kind answer, is stored as `HELD_FOR_SHOWS`, never `Suggested: <kind>`, with `passedRules` false and out of Waiting; a later run that reads the shows re-judges it and only then can it wait.
10. Saving a live kind on a `Rule: live stream` video in the review queue leaves it hidden, locked, with its rule reason, and out of Waiting.

### Rule key and the queue

11. Ticking `allowLive`, unticking it, changing `scope` and changing `live.kinds` each change the rule key and re-judge unlocked videos.
12. Unticking `allowLive` takes that show's waiting recordings out of Waiting in the same save; chosen and locked ones are untouched. When the save fails after the hook ran, the videos are unchanged (the updates rolled back with it). Removing a show row or changing its playlist leaves its waiting recordings in Waiting until the next sync, which takes them out before any reads.
13. A sync after a scope change, after a `live.kinds` change, or after `live` is turned off, takes waiting videos in the marker's kinds out of Waiting before any reads, with no API units spent, and leaves their stale `ruleKey`. With a per-run budget smaller than the number pulled, one run re-judges only as many as the budget allows, the rest stay `Rule: live stream` and out of Waiting, and later runs finish them. After `live` is turned off, the marker is gone at the end of the run.
13a. Marker timing. When the start pull throws partway (a video update made to fail), the run still writes its last update, and the stored marker after it is exactly the one before the run; the next run pulls the rest and then writes the new marker. When the pull finishes and a later step fails (an API error after the pull, or the daily cap), the new marker is written. With `live` off and the pull failing, the old marker stays, so title lifting still refuses its kinds.
13b. The sync keeps the stored `allowLive`. During a run (the test unticks `allowLive` through the Local API as an editor between the run's start and its last update, using a stubbed API call as the pause point), the run's last update leaves `allowLive` off. The same holds the other way: a tick made during a run stays ticked. With no caller transaction (as from cron), an untick committed just before the last update's `payload.update` call (a stub wrapping that call as the pause point) still stays off, since the value comes from `originalDoc` inside that write. A show row the sync adds has no `allowLive`. The next sync's start pull takes out any recording that run put in Waiting for the unticked show.
14. With `live` left out on a site that never had it on (no marker), rule keys and every stored field match 0.9.0 (the existing suite, plus one snapshot of the key and of `syncState`), no video is pulled at sync start, `Rule: live stream (not finished)` is never written, and a non-live video waiting as any suggested kind still lifts by title pattern as in 0.9.0.

### Working path

15. A stream stored while live is asked for again on each run (the new re-ask clause) and judged as finished on the run after it ends; with `live` off it isn't asked for again.
16. A finished recording in an `allowLive` show, with a complete read and a relevant live-kind answer, waits as `Suggested: <kind>`, and a curator's yes on it alone shows it.
16a. The same with a relevant shown-kind answer: it's stored with that kind as `Suggested: <kind>`, hidden, appears in the Waiting queue, is counted by `countWaiting` and `reviewQueueCount`, is counted in the digest (daily and urgent), and a single curator's yes (Always show) on that video shows it. Under `scope: 'all'`, a recording on the synced channel with a shown-kind answer does the same.
16b. With a shown kind in the marker, turning `live` off pulls that waiting recording out of Waiting at the next sync start, like a live-kind one. Between turning `live` off and that sync, the recording still appears in the queue, the count and the digest (the marker names its kind); after the pull it's in none of them.
17. Locked videos and Always show records are untouched when `live` is turned on and off.
18. The classifier sees `live: true` only on finished recordings it's sent.

Each one-line break of the new checks should fail a test, recorded in the CHANGELOG as before.

## README and CHANGELOG notes

The release note opens: **This isn't a security release, and there's nothing you have to set. It adds `live`, off by default, for sending finished recorded live streams to your classifier as a suggested kind. Every one waits for a curator's yes, one video at a time.** The entry then names the new `liveState`, the `live: true` classifier key, `allowLive` on show rows (editors only), the extra API reads for streams still live, that a recording the classifier calls a live kind or a shown kind waits for a curator and is counted in the queue, the dashboard count and the digest, that title pattern lifting skips live recordings, the new `waitingWhereFor` export (a host that builds its own Waiting list with `waitingWhere(sites, o)` moves to `await waitingWhereFor(payload, sites)` with the same `sites`, or its list leaves out recordings waiting under a shown kind while the count includes them; `waitingWhere` itself is unchanged), and what was and wasn't tested (no real YouTube live stream, premiere or processing recording).

The README's rules paragraph says live streams are hidden first, unless `live` is on and the stream has finished, in which case the classifier sees it, and a live kind or a shown kind waits for a curator's yes on that video. It states the limits: YouTube's live fields haven't been checked against a real stream, a finished premiere counts as a recording, and a show longer than the read limit can't use `allowLive`. Its curation section says a host that builds its own Waiting list should call `await waitingWhereFor(payload, sites)`; `waitingWhere(sites, o)` still works and gives 0.9.0's query, which leaves out live recordings waiting under a shown kind.

## Decided (owner, 2026-12-01)

1. **Scope.** Both modes stay. `'shows'` is the default: an editor ticks `allowLive` on a show whose streams all serve one clear purpose. `'all'` is per episode, safe because every recording still needs a curator's yes. A per-show filter is written up below as an option only.
2. **The classifier is told.** Finished recordings it's sent carry `live: true` on `ClassifyInput`.
3. **A finished premiere counts as a recording.** It goes through the same live check, classifier and curator's yes. YouTube's API doesn't tell them apart reliably.
4. **A shown-kind answer waits.** When the classifier calls a finished live recording a shown kind, it waits as `Suggested: <kind>` for a curator's yes and is never shown by itself. Title pattern lifting skips it, including kinds named only in the stored marker. This replaces the earlier recommendation to hide it as `Rule: live stream`.

## Option: filter (not chosen for now, not part of the build)

Decided (owner, 2026-12-01, asked in a chat with the tools lead): "Not now, build 2 modes (Recommended)". The filter stays out of the build and can come back later as its own change.

An editor could give an `allowLive` show an optional filter that narrows which of its live recordings are considered at all: a title pattern, or a list of kinds from `live.kinds` and `shownKinds`. A recording that doesn't match stays `Rule: live stream`, as if the show had no `allowLive`. A matching one goes on to the classifier and waits for a curator's yes exactly as above.

What it costs:

- **Pattern matching on titles the creator controls.** A creator can name any stream to match. The filter can only narrow: it removes recordings from consideration and never adds one, so a matching title gets a recording into Waiting at most, never onto the site.
- **It must never become a bulk lift.** Matching the filter isn't a yes. No filter match sets `passedRules`, `ruleShown` or a choice, and `liftProblem` refuses these recordings whatever the filter says.
- **It must stay fail closed.** A filter that's missing, empty, unreadable, an invalid pattern, or one that throws or times out means no recording of that show passes the live check. Patterns would need the same length and safety limits as title rules, and the filter would join the rule key and the marker, so changing it re-judges and pulls like `allowLive` does.
- **More to look after.** It's one more field per show for editors to keep right, for a narrowing the curator's yes already gives.
