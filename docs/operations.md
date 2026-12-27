# Operate Hitch MCP

Use this page once Hitch is deployed: to see what it is doing, fix a problem, upgrade a database or roll back. To set it up, see [INSTALL.md](../INSTALL.md).

Each install has its own Worker and its own D1 database. Everything Hitch must remember lives in that database: sign-ins, subscriptions, the queue of wakes, each issue's last seen state and each watched thread's read position. A new version, a rollback or a restart keeps all of it.

## Is it working?

Ask your client for `tools/list`, then call `bridge_doctor` if it appears. The tool makes one Capy project-list read and reports a count, access mode and server version. It checks storage and encryption when configured. It returns no project names, credentials or upstream error bodies. A readable first page does not establish access to every thread or billing record.

To check a stale connection, pass `expectedVersion` and the actual names from the client's `tools/list` as `clientTools`. Review `missingFromClient` and `fixes`. An omitted client list leaves the comparison unknown. Refresh the tools or reconnect if needed. A read-only connection always has Doctor. A write-enabled connection gets it with reports or work overview. Older builds may have only `bridge_status`.

`GET /health` answers 200 with `"status":"ok"` while Hitch is working, and 503 with the reasons under `problems` while it is not. The answer is kept for 30 seconds. The `bridge_status` tool shows the same under `health`.

Two kinds of failure look different from outside:

- **The Worker does not run at all** (deleted, account problem, Cloudflare outage). Only an outside check can see this, as `/health` not answering.
- **The Worker answers but is not working.** `/health` answers 503 and names the problem.

One outside monitor on `/health` that alerts on anything but 200 covers both.

Without a cron trigger and a subscription there is nothing to scan or send, so the scan and wake problems below cannot occur.

## Owner pages

Three pages sit behind your Cloudflare Access application and admit only `OWNER_EMAIL`. A navigation in each page’s header links directly to Connections, Logs and Recovery (Recovery appears when ownership is enabled), with the current page marked. On a phone the links sit in a full-width row under the mark.

### Connections (`/approve`)

Approve a sign-in, see what is connected and revoke a connection. Check the access label for each connection. **Writes paused** means that turning off the read-only setting restores this connection's write access. **Read-only** stays read-only. Revoke any connection you no longer recognize.

**Approving takes two steps.** Enter the pairing code from the client's sign-in page, or press that page's button. The review then shows the request behind the code: the app, the ChatGPT connector id or callback address, when it started and how many other sign-ins are waiting. The full callback address, client id and start time are under Technical details. Choose the profile if there are several, then confirm. Nothing is approved until you confirm.

The review also says whether the sign-in started in the browser you are using. The button opens the review directly only in that browser. Anywhere else it only fills in the code, and the review warns you. Check the details against the sign-in you started.

**Connections.** Below the code box the page lists every enabled profile with its kind (member or service user) and reach, and under each one the connections that still hold a live token, with app and dates. **Revoke…** shows the connection again and asks you to confirm. Revoking deletes that connection's tokens, and the client then needs a new approval.

To disconnect everything at once you can still delete the rows of the `oauth_tokens` table by hand.

**The picture.** The capybara at the top of the page carries one rider for each live connection. There are ten riders: a bird, a robot under an umbrella, a frog under a leaf, a heron, a straw-hatted pilgrim, a turtle, a cat, an owl, a rabbit and an octopus. Its profile and app choose a connection’s rider, so a profile through the same app is the same rider whenever it connects, and no two connections in the picture share one. Each connection in the list shows its rider. The first three stand along the back with the longest-approved in front, the fourth stands on the capybara’s brow, and the rest climb onto the others, so the band grows taller. The picture carries the ten newest and counts the rest as “+N”. A connection approved in the last minute drops into its place, and the picture stays still if your system asks for reduced motion. A connection is a different rider only when one approved earlier already has its rider, and it becomes that rider once the earlier one is revoked or expires.

### Logs (`/owner/logs`)

Use **Write logging** to control successful receipts. A missing key links to **Key setup** on Connections. This lists secret names and whether each is present, not whether Capy accepts it. Enter keys only in the Cloudflare Worker secret editor. The page shows:

- **Profiles and scans:** health, last run, checks, wakes, thread pages read and any Capy pause. **Caught up** means a successful bounded pass with no known pending work. **Catching up** means work remains or the pass made progress within its budget. Pending counts unsettled issues and threads still reading their initial history, not messages. **Stalled** means no progress on the latest pass, a repeated cursor or a stopped schedule. **Error** shows a failed scan or unreadable watch.
- **Uncertain and stuck writes:** writes whose answer was lost (uncertain) or that got no answer within two minutes (stuck).
- **Events:** wakes (delivered, retrying, refused, failed, held, dropped), scans that woke something or went wrong, Capy errors and pauses, sign-in approvals, refusals and revokes, owner decisions on uncertain writes, health changes, and activity: thread messages and issue comments a profile sends, recorded with the profile as actor, the action, the thread or issue id as destination, and the outcome (sent, commented, failed, refused or uncertain).

Filter events by profile, kind, status and time. They list newest first, 50 to a page, in UTC. Entries hold fixed labels, profile ids, counts and Capy thread or issue ids. They never hold a key, token, pairing code, callback address, email, message or comment text.

New scan events distinguish `catching up` (advancing work), `stalled` (blocked progress or a repeated cursor) and `failed` (an error). Older `incomplete` entries do not establish whether work advanced.

Thread message and issue comment activity is optional and on by default. The owner can switch it off on the Logs page: optional `sent` and `commented` entries then stop, while `failed`, `refused` and `uncertain` activity and every other event above keep being recorded. The setting is stored in the bridge's database and applies to every profile.

Entries are deleted after 14 days and at most 20,000 are kept, activity rows included. The Worker prunes the log every hundredth entry it writes, and on each scheduled run if the cron trigger is set, so retention does not need the cron trigger. Scans and wakes are recorded only while the cron trigger runs. A database created before the log existed needs `migrations/0007-gateway-log.sql`; until then the page says no log exists yet.

### Owner recovery (`/owner-recovery`)

Only with `OWNERSHIP_ENABLED`. Here you record what happened to an uncertain write and recover work from a paused owner. See `ownership_operation_pending` below. With ownership off the page answers **Not available**.

## Problems and what to do

| Problem | Meaning | What to do |
|---|---|---|
| `no_enabled_identity` | No profile is usable. A key secret is missing, or `TARGET`, `ACTOR_ID`, `ACTOR_KIND` or `BRIDGE_IDENTITIES_JSON` is invalid. | Check `npx wrangler@4.172.1 secret list` and the settings in [INSTALL.md](../INSTALL.md#settings), then deploy again. |
| `identity_unavailable` | An enabled profile cannot be used, usually because its key secret is missing. Other profiles keep working. | Set that profile's secret, or set the profile to `"enabled": false`. |
| `identity_health_unavailable` | A profile's health could not be read from the database. | Check the D1 binding and the database, then the Worker's log. |
| `subscription_lapsed` | A host task's subscription is missing, expired or disconnected. Other subscriptions for that event can still receive wakes. Unmatched records from older versions can warn for up to one hour past their recorded renewal time. | Re-save the task or have the assistant subscribe again. If asked to sign in, approve the code at `/approve`. If you retired the task on purpose, unsubscribe through its original connection if that is still active. Otherwise a new subscription to the same event clears the dead connection's warning. |
| `schedule_stopped` | The scheduled run has not happened for five minutes. | Check that the Worker's cron trigger is `* * * * *`, and set it again if it is missing. |
| `capy_unauthorized`, `capy_forbidden` | Capy refuses the profile's key. | Create a new key in Capy for that account (Settings, API) and set it as the profile's Worker secret (`CAPY_API_KEY` on a single-key install). Scans resume within ten minutes. |
| `capy_rate_limited`, `capy_unavailable`, `capy_unreachable` | No scan has succeeded for ten minutes because Capy limited, refused or did not answer the calls. | Usually on Capy's side, so wait. If it persists, read the `scan` lines in the Worker's log. |
| `scan_stalled` | Ten minutes without a successful pass or sustained progress on incomplete work. | Check `last_scan.stop`, `last_progress_at` and `backlog` in `bridge_status`. A repeated cursor or exhausted budget may block work even when other watches still wake. |
| `scan_failed` | For ten minutes every scan has stopped for a reason Hitch did not expect. | The fault is inside Hitch. Read the Worker's log and investigate; waiting is not expected to clear it. |
| `scan_stale` | No scan has succeeded for ten minutes and the last result gives no reason. | Read the `scan` lines in the Worker's log. |
| `deliveries_failing` | ChatGPT did not accept the latest wake, or a wake is on its third attempt or later. | Check that the task still exists in ChatGPT. A wake gets six attempts over about 85 minutes. The problem clears when a wake is accepted, or a day after the last refusal. |
| `watch_unreadable` | A watched thread is gone, or the profile can no longer read it. | Have the assistant remove the watch (`bridge_thread_watch_remove`), or restore its access. |
| `ownership_operation_pending` on a thread or issue (ownership only) | A write or create through Hitch timed out or got an unreadable answer. Hitch cannot tell whether Capy applied it, so that work stays fenced. The answer, and the answer to a replay of the same request, carries `writeMayHaveSucceeded: true`. A replay of a request Capy refused answers `ownership_operation_not_applied` instead. Hitch never retries either on its own. | Ten minutes after it started, it appears under Unresolved writes on `/owner-recovery`. Check the thread or issue in Capy, then record on that page what happened: applied or not applied, and for a create, the new item's id, which Hitch reads back from Capy. A write recorded as not applied can still land later. |

The Worker's log gets one `degraded` line when a problem starts or changes and one `recovered` line when it ends, and nothing in between.

If Capy holds a message while device access is pending, Hitch marks the write as uncertain. Do not retry it or send a replacement. Check the original message in Capy. With `OWNERSHIP_ENABLED`, the uncertain write also blocks later owned writes to that thread. Hitch has no automatic way to reconcile or unlock a held send, and resolving device access in Capy does not clear that state in Hitch. An assistant should stop and report the original receipt to you; see `ownership_operation_pending` above. This rule covers Capy API writes. An HTTP refusal of a direct storage `PUT` during an upload still returns `storage_upload_failed`.

## Read limits

- **Work reports.** `CAPY_REPORTS_ENABLED` adds `bridge_work_report` and the public, fictional `/demo`. The default report requires no D1 change or schedule. With reports on, `bridge_status` lists the tool and server version under `reports`. If the client still has an old list, refresh its tools and start a new chat. A status response shows configuration. To test a read, request one project with `limit: 1` and `pages: 1`, then check the returned window and coverage. See [limits and continuation](reports.md#check-coverage).

- **Report progress.** Enable `CAPY_REPORT_CACHE_ENABLED` only with reports, the private encryption key and the table in `0010-read-positions.sql`. The table is already in `schema.sql`. A caller must request `resume: true`. Encrypted checkpoints expire after 14 days. Inspect `coverage.cache` for rejected, unavailable or oversized entries. Disabled caching leaves existing rows to expire. Read the [storage details](../SECURITY.md#what-is-stored).
- **Billing and request limits.** `fullCosts: true` raises the missing-thread lookup limit from ten to 64. A large report can exceed the [Worker subrequest limit](https://developers.cloudflare.com/workers/platform/limits/) on the Free plan. Start with one project and low `limit` and `pages` values. Run a deep scan locally when you need more coverage.

The [optional tools](../INSTALL.md#optional-read-tools) run on request. They do not change the watch list or start a background task.

- **Inbox.** Read up to 50 Captains on a page. Keep the filters and pass `nextCursor` unchanged until it is null. The default checks reported Captain flags and at most eight flagged or uncertain rosters, three at once. With catch-up off, `includeAllCrews` checks unflagged rosters within this budget too. The result stops at 100 items. Use `captainId` without a cursor for one unresolved Captain. Inspect the roster directly if the item limit persists. A complete page covers only the requested scope and mode.
- **Catch-up.** With both overview and catch-up on, set `includeAllCrews: true` and omit `captainId`, `limit` and `cursor`. Check up to 24 projects, four pages of 50 threads per project and one page of 50 Captains. The time budget is 25 seconds. The response lists up to 100 requests or failures, 40 quiet threads and the 12 most recent idle threads for review (50 with a project filter). It includes per-project counts. Inspect `unresolved` for gaps and `reviewOmitted` for the rest of the review list. A successful check advances the saved time to the start of that check. Explicit `since` reads never advance it.
- **Evidence.** `includeEvidence: true` checks up to three idle work threads with activity in the window, newest by creation time first. It skips standing Captain transcripts. Excerpts stop at 400 characters. For timing, Hitch examines up to 12 recent work threads from one active project. It uses the first six with a timed shell or file read on the first page. Each measurement is the longest shell or file read in the first such group. Hitch flags a recent median at least twice the previous median and at least ten seconds slower. Each group has three threads. Missing samples stay unknown. The measurement includes command time.
- **Transcript.** Without a saved position, Hitch starts at the oldest page. A warm Worker can reuse a cursor for ten minutes. With catch-up on, D1 makes the position available across Workers for seven days. An unavailable table forces a fresh read. Each call also verifies the same thread and project before and after the read. Each page requests 50 events. The call reads at most 16 pages in 25 seconds, including any backward fill. A reply may contain 8,000 characters. A recent window contains at most 50 records of 1,600 characters each. Check `truncated`.
- **Continuation.** After `incomplete`, pass `nextCursor` as `after` if available. With catch-up on, an automatic forward read can also save that cursor and resume the next time. This leaves the recap time unchanged. When no continuation is present, the window could not be verified within the budget. For `unsettled`, wait for messages to settle. For `refresh_required`, use `refresh: true` without a cursor. A partial read cannot establish the latest reply.
- **One run.** The progress tool uses [Capy streaming](https://docs.capy.ai/api-reference/streaming) with `until=run`. It opens one stream for 8 seconds by default, up to 18 seconds, 256 events or 1 MB. Use an actual event ID. The recent reader’s `lastPageAfter` can replay the final page, including an old reply. Explicit `fromStart: true` can replay all history. Do not use a tool call ID. A client with a progress token can receive up to eight progress messages. Verify the final result using committed records.
- **Recovery.** If the stream is unreadable or unavailable, Hitch can read up to four transcript pages starting at the same cursor. It never goes back before a send receipt. `state: "snapshot"` shows committed records only. A snapshot can replay a page. Authorization errors, cancellation, a mismatched thread and rate limits stop the read. Never resend a message to check its status.
- **Interruption.** Preserve `lastEventId` and respect `retryAfterMs` on a dropped stream or `retryAfterSeconds` on a rate limit. The Worker does not reconnect or resend. `done` ends observation. It does not establish task success. If the original send is uncertain, check its receipt before considering another action.
- **Preflight.** Plan cloud use with the [published sizes and rates](https://docs.capy.ai/machines). Hyper uses 16 weighted minutes per awake minute. Big Guy uses 32. Included minutes use the existing fleet balance reader and its 60-second cache. An unavailable or missing allowance, or a known reset within the proposed window, leaves projected credit use unknown. Size eligibility, spending authority, free RAM and project access to a Dock require separate evidence.
- **Refusals.** For ordinary tools, check `capy/Forbidden` and its reported `required` permission separately from `capy/PaidFeatureUnavailable` and its `feature`. A `mirrored` crew refusal is a reported reason to stop. Do not infer a permission from billing ownership. Review configuration remains outside this connector.

To remove the optional reads, disable their settings and refresh the client catalog after the approved deployment. If machine selection was already on, it still exposes the Dock list. No database rollback is needed for the read settings.

## What is kept

- **Kept across restarts, deploys and rollbacks:** read positions, issue states, queued wakes and their attempt counts. A run that died mid-send is picked up after two minutes.
- **Usually found late, not lost:** a scan checks at most eight issues and eight threads within forty seconds. Issues get the first half when both event types are active. The scanner rotates through watches, reserves time for recent tags and saves each history page alongside its wakes. Later passes resume from saved positions. A synthetic ten-watch backlog finished without missed or repeated mentions; this is not a guarantee for every backlog.
- **Kept for a day:** a wake still waiting when its subscription lapses is held, and sent when the task subscribes again with the same callback. After a day it is dropped.
- **Not kept:** a wake still waiting when the task unsubscribes is cancelled.

`last_ok_scan` records a successful bounded pass. A thread can still have pages left to read, and another pass may check different watches. Cursor checks cover pages read together within one pass, so a cycle that spans several runs can go undetected even while health reports success.

## Upgrading

A new install runs `schema.sql` once and needs nothing else. This section is for a database created by an earlier build.

The database has no version number. Read its actual tables and columns first. Before any change:

1. Take a D1 Time Travel bookmark.
2. Stop the cron trigger and wait for running requests to finish.

Apply a file with:

```sh
npx wrangler@4.172.1 d1 execute <database> --remote --file=migrations/0004-requested-identity.sql
```

### Migrations for this version

| File | Needed | What it does |
|---|---|---|
| `migrations/0004-requested-identity.sql` | **Required, before you deploy.** Every database created before this version, single-key installs included. | Adds the nullable `oauth_requests.requested_identity_id` column, which stores the profile a sign-in asked for. Without it both `/authorize` and `/approve` fail, so no sign-in can start or be approved. The previous Worker keeps working with the column added. A second run fails with "duplicate column name" and changes nothing. |
| `migrations/0005-indexes.sql` | Optional. | Adds two read indexes that `schema.sql` gives new installs: one for looking up a connection's live tokens, one for the hourly per-source wake cap. The Worker answers the same without them, reading more rows. Apply before or after deploying, once 0002 has run (one index uses its `deliveries.identity_id` column). Safe to run again. |
| `migrations/0006-bridge-posts.sql` | Recommended. | Adds the `bridge_posts` table, where the Worker records the id of each thread message a profile posts with `capy_message_send`. Capy's thread messages carry no author, so this is how Hitch keeps its own posts from waking a thread watch or coming back to an owner as work feedback. Until it is applied, sends still succeed (each logs `bridge_post_unrecorded`) and every thread message wakes as before. Apply before or after deploying. Safe to run again. The scheduled run deletes records after thirty days. |
| `migrations/0007-gateway-log.sql` | Recommended. | Adds the `gateway_log` table behind `/owner/logs`. Until it is applied the Worker records nothing there and the page says so; nothing else changes. Apply before or after deploying. Safe to run again. |
| `migrations/0008-client-used.sql` | **Required, before you deploy.** Every database created before this version. | Adds the `oauth_client_use` table and records clients that hold tokens as used. A client app that has completed a sign-in then stays registered after its connections are revoked or expire, so ChatGPT or Claude can sign in again with the client id it kept instead of showing "Sign-in request not recognised". Only never-used clients expire after ten minutes. Without the table, `/register` and the token endpoint fail. The previous Worker keeps working with the table added. Safe to run again. |
| `migrations/0009-file-scopes.sql` | **Required for project-limited profiles, before you deploy.** Databases created before this version. | Adds the `bridge_file_scopes` table, where a project-limited connection records the project each file it uploads belongs to. Capy's file ids carry no project, so without this table a project-limited connection cannot upload or attach files (`files_not_project_scoped`); connections without a project list and all other tools are unchanged. Apply before or after deploying. Safe to run again. The scheduled run deletes records after thirty days. |
| `migrations/0010-read-positions.sql` | Required only for catch-up on older installations. | Creates `hitch_read_positions` and its expiry index. Safe to run again. No existing table changes. To roll back, turn off catch-up or deploy the previous Worker. It ignores this table. |

### Older databases

| Files | Role |
|---|---|
| `migrations/0001-dot2.sql` | Historical upgrade for the schema from before Dot 2. Skip it if the database already has the Dot 2 changes. |
| `migrations/single-endpoint.json` | The ordered plan for one specific Dot 2 starting state, named in the file. Apply once, in order: `identities-schema.sql`, `migrations/0002-legacy-identities.sql`, `ownership-schema.sql`, `owned-creation-schema.sql`, `work-feedback-schema.sql`, then `migrations/0004` to `0010`. Do not reapply `0001-dot2.sql` or rerun the legacy grant backfill after several profiles are in use. |
| `crew-connection-delegation-schema.sql` | An optional feature outside v0.1. Leave it unapplied on a standard install. |

These upgrades change primary keys, so the Worker version from before an upgrade cannot run against the upgraded database. Restoring the bookmark is the only way back, and it discards whatever was written after it.

The [migration test](../tests/dot2-migration.test.mjs) applies the historical Dot 2 migration and the ordered plan to a synthetic database, checks retained records, compares table columns with a fresh install and checks that every fresh-install index exists. The [legacy identity tests](../tests/legacy-identity-isolation.test.mjs) also check retained ciphertext. These cover specific upgrade sequences. They do not establish that every standalone fragment has been exercised or can be applied in any order.

## Rolling back

**Before moving to any version earlier than 0.3.0**, stop new sign-ins and revoke read-only connections. Account for pending sign-ins, authorization codes and paused write grants. Older code does not recognize `HITCH_READ_ONLY` or read-only approvals. Keep the old version offline if you cannot enforce the same permissions. A restricted key at Capy provides an independent limit.

1. In the Cloudflare dashboard, open the Worker, then Deployments. Choose the previous version and deploy it at 100%. Settings and the database are not touched.
2. Check that `/health` answers 200.

Roll back only to a version built for the same database schema. After any upload, the version before it can keep answering requests for about a minute.

Version 0.1.2 also ignores the newer `renew_sub:` records, so it cannot report lapses that only those records know about. After rolling forward, a subscription you removed on purpose during the rollback may show `subscription_lapsed`. Unsubscribe again through its original connection to clear it.

## Compatibility

**Capy.** This version is pinned to the Capy API description fetched on 2026-12-27 and covers the parts of [Capy 0.14](https://capy.ai/changelog/0.14.0) used for conversations and handoffs. [contracts/PROVENANCE.md](../contracts/PROVENANCE.md) has the pins. When Capy publishes a newer description, `--fetch` stops until a release is qualified against it. A build pinned to an older description needs a matching local copy.

**Clients.**

| Client | Sign-in | Status |
|---|---|---|
| ChatGPT custom MCP connectors | Built in. | Live reads verified through an existing approved connection on public revision `1f1d2ee` on 13 December 2026. A fresh sign-in is still unverified. |
| Claude (`claude.ai` custom connectors) | Built in, off unless `OAUTH_CLIENTS` names it. | Connected to the author's own deployment of an earlier private build on 10 December 2026. With v0.1.0, sign-in, approval and token issue were verified on a test deployment the same day, with no Capy read. |
| Any other remote MCP client | Only at addresses listed in `OAUTH_REDIRECT_URIS`. | Exercised by the test suite with stand-in clients only. No real client has been tried. |

Event subscriptions, wakes and changes to the thread watch list are offered to ChatGPT only. Two things are narrower than in early builds: a client other than ChatGPT can no longer add or remove thread watches, and removing a client from the settings now stops its pending sign-ins and token refreshes as well as its tool calls.

## What has been verified

The 0.3.0 compiled Worker tests exercise read-only sign-in, tool lists, refused writes, Doctor and report resumption through both ChatGPT and Claude request formats. These are local tests with synthetic accounts. Live results below apply only to the listed builds.

`npm run verify` checks the code against stand-ins. The tests use synthetic Capy responses and a local stand-in for D1. The smoke test runs the compiled `dist/worker.js` in Node with in-memory SQLite, an ephemeral signing key and a mock for Cloudflare Access. It checks anonymous denial, two-step approval and PKCE, ChatGPT JSON and Claude event-stream responses, tool visibility, an idle scheduler tick and client suspension. A pass does not establish hosted behaviour, live Capy access or wake delivery.

| Date (2026) | What was checked | What it did not cover |
|---|---|---|
| 26 December | Node 22.20.0 with the 26 December API description. The compiled Worker served the opt-in work report over both test transports. The offline demo worked in Chrome at widths from 320 to 1240 pixels, including keyboard navigation. | A new hosted account, a new sign-in or a live production check for a customer project. |
| 19 December | Full local verify against the 2026-12-19 description on Node 24.22.3. | Node 22.13, and anything hosted or live. |
| 13 December | Full local verify at revision `1f1d2ee` on Node 22.13.0 and 24.24.0. | Anything hosted or live. |
| 13 December | Hosted read check: revision `1f1d2ee508d0f47e7d13733fcd9b9be930b3175a` deployed to the author's existing Worker. The active module matched its reviewed build. Health and OAuth metadata answered, anonymous MCP requests were refused, the existing approved ChatGPT connection read `bridge_status` and the live Capy model catalog, and a later scheduled scan reported success. No migration was needed. | A fresh ChatGPT sign-in, any write, a new subscription, and whether a chat woke. |
| 10 December | v0.1.0 on a test Worker at `workers.dev`, deployed with Wrangler 4.172.1, with D1, secrets and Access: health and approval routes, then Claude sign-in, owner approval, token issue and a status call. The test infrastructure was removed afterwards. | Capy calls (no key was installed), ChatGPT, and the current two-step approval; v0.1.0 approved in one step. |
| Before v0.1.0 | Earlier private builds: daily ChatGPT use, live Capy reads and writes, and wakes with ChatGPT only. | The public package. None of this was repeated on a fresh install. |

Not yet tried anywhere:

- several profiles on a hosted Worker, and a live Capy service user;
- a fresh ChatGPT sign-in through the current two-step approval;
- wakes on a fresh install, and an ordinary ChatGPT chat taking a turn because of one;
- a real third client, a desktop client, or any client's skill loading;
- hosted D1 under concurrent requests (handled by design, with no automated test against the hosted service);
- several profiles in one scheduled invocation against Cloudflare's limits;
- the user-id lookup in INSTALL.md step 4 on a live account.

When you check something new, record the exact revision, environment and scope, without private data. Releases are listed at <https://github.com/withcoyote/hitch-mcp/releases>.
