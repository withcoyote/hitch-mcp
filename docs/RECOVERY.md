# Health and recovery

You only need this page once notifications are on (see INSTALL.md). With no cron trigger and no subscription, `/health` answers 200 and there is nothing to recover.

Each install has its own Worker and its own D1 database. Everything the bridge must remember lives in that database: sign-ins, subscriptions, the queue of wakes, each issue's last seen state and each watched thread's read position. A new version, a rollback or a restart keeps all of it.

## Spotting a problem

`GET /health` answers 200 `{"status":"ok","problems":[]}` while the bridge is working, and 503 with the reasons while it is not. `bridge_status` shows the same under `health`. The Worker's log gets one `degraded` line when a problem starts or changes and one `recovered` line when it ends, and nothing in between.

The owner page `/owner/logs` (behind Access, see [INSTALL.md](../INSTALL.md#owner-logs)) shows the same health per profile, along with recent scans, wakes, Capy errors and pauses, and writes waiting for a decision. Use it before opening the Cloudflare dashboard's Worker logs.

Two kinds of failure look different from outside:

- **The Worker does not run at all** (deleted, account problem, Cloudflare outage). Only an outside check can see this, as `/health` not answering. Nothing inside the bridge can report it.
- **The Worker answers but is not working.** `/health` answers 503 and names the problem.

One outside check of each `/health` address that alerts on anything but 200 covers both.

## Problems and what to do

| Problem | Meaning | Recovery |
| --- | --- | --- |
| `subscription_lapsed` | A host task's subscription is missing, expired or disconnected. Other subscriptions for that event can still receive wakes. Unmatched records from older versions can warn for up to one hour past their recorded renewal time. | Re-save the task or have the agent subscribe again. If asked to sign in, approve the code at `/approve`. If you retired the task on purpose, unsubscribe through its original connection if that is still active. Otherwise a new subscription to the same event clears the dead connection's warning. |
| `schedule_stopped` | The scheduled run has not happened for five minutes. | Check that the Worker's cron trigger is `* * * * *`, and set it again if it is missing. |
| `capy_unauthorized`, `capy_forbidden` | Capy refuses the agent's key. | Create a new key in Capy as the agent (Settings, API) and set it as the Worker secret `CAPY_API_KEY`. Scans resume within ten minutes. |
| `capy_rate_limited`, `capy_unavailable`, `capy_unreachable` | No scan has succeeded for ten minutes because Capy limited, refused or did not answer the calls. | Usually on Capy's side, so wait. If it persists, read the `scan` lines in the Worker's log. |
| `scan_incomplete`, `scan_out_of_time` | No scan has succeeded for ten minutes. The last pass ran out of its forty seconds or found a repeated page cursor within that pass. | Check the `scan` log entries. Slow responses, a backlog or an unsettled message can delay progress. Investigate if the same problem persists. |
| `scan_failed` | For ten minutes every scan has stopped for a reason the bridge did not expect. | The fault is inside the bridge. Read the Worker's log and investigate; waiting is not expected to clear it. |
| `scan_stale` | No scan has succeeded for ten minutes and the last result gives no reason. | Read the `scan` lines in the Worker's log. |
| `deliveries_failing` | ChatGPT did not accept the latest wake, or a wake is on its third attempt or later. | Check that the task still exists in ChatGPT. A wake is retried six times over about 85 minutes. The problem clears when a wake is accepted, or a day after the last refusal. |
| `ownership_operation_pending` on a thread or issue (ownership mode) | A write or create through the bridge timed out or got an unreadable answer. The bridge cannot tell whether Capy applied it, so that work stays fenced. The answer, and the answer to a replay of the same request, carries `writeMayHaveSucceeded: true`. A replay of a request Capy refused answers `ownership_operation_not_applied` instead. The bridge never retries either on its own. | Ten minutes after it started, it appears under unsettled writes on `/owner-recovery`. That page must sit behind the same Access application as `/approve` ([INSTALL.md, step 6](../INSTALL.md#6-protect-the-approval-page)); otherwise it answers **Not available**. Check the thread or issue in Capy, then review it on that page and record what happened: applied or not applied, and for a create, the new item's id, which the bridge reads back from Capy. A write recorded as not applied can still land later. |
| `watch_unreadable` | A watched thread is gone, or the agent can no longer read it. | Have the agent remove the watch (`bridge_thread_watch_remove`), or restore its access. |

## What is kept

- **Kept across restarts, deploys and rollbacks:** read positions, issue states, queued wakes and their attempt counts. A run that died mid-send is picked up after two minutes.
- **Usually found late rather than lost:** the saved positions do not move while Capy is unreachable, the schedule is stopped or the subscription has lapsed, so later scans start from them. There is no guarantee that the first scan catches up or that nothing is ever missed. A scan reads at most eight issues and eight threads and stops after forty seconds, so a backlog takes several scans. How fairly a large backlog is worked through has not been established.
- `last_ok_scan` records a successful bounded pass. A thread can still have pages left to read, and another pass may check different watches. Cursor checks cover pages read together within one pass. A cycle that spans several runs can go undetected even while health reports success.
- **Kept for a day:** a wake still waiting to be sent when its subscription lapses is held, and sent when the task subscribes again with the same callback. After a day it is dropped.
- **Not kept:** a wake still waiting when the task unsubscribes is cancelled.

## Rolling back

1. In the Cloudflare dashboard, open the Worker, then Deployments. Choose the previous version and deploy it at 100%. Settings and the database are not touched.
2. Check that `/health` answers 200.

The previous version must be one built for the same database schema; see [MIGRATIONS.md](MIGRATIONS.md). After any upload, the version before it can keep answering requests for about a minute.

Rolling back to v0.1.2 is safe. It ignores the new `renew_sub:` records, so it cannot report lapses that only those records know about. After rolling forward, a subscription you removed on purpose during the rollback may show `subscription_lapsed`. Unsubscribe again through its original connection to clear it.
