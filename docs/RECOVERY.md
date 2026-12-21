# Health and recovery

This page matters only once notifications are switched on (see INSTALL.md). With no cron trigger and no subscription, `/health` answers 200 and there is nothing to recover.

Each install has its own Worker and its own D1 database. Everything the bridge must remember lives in that
database: sign-ins, subscriptions, the queue of wakes, each issue's last seen state and each watched thread's
read position. A new version, a rollback or a restart keeps all of it.

## Seeing that something is wrong

`GET /health` answers 200 `{"status":"ok","problems":[]}` while the bridge is doing its job, and 503 with the
reasons while it is not. `bridge_status` shows the same under `health`. The Worker's log gets one `degraded`
line when a problem starts or changes and one `recovered` line when it ends, and nothing in between.

What sees what:

- **The Worker does not run at all** (deleted, account problem, Cloudflare outage): only something outside can
  see it, as `/health` not answering. Nothing inside the bridge can report this.
- **The Worker answers but is not working**: `/health` answers 503 and names the problem.

So one outside check of each `/health` address, alerting on anything but 200, covers both.

## Problems and what to do

| Problem | Meaning | Recovery |
| --- | --- | --- |
| `subscription_lapsed` | A host task's subscription is missing, expired or disconnected; other subscriptions for that event can still receive wakes. Unmatched records from older versions can warn for up to one hour past their recorded renewal time. | Re-save the task or have the agent subscribe again. If prompted to sign in, approve the code at `/approve`. If the task was retired on purpose, unsubscribe using its original connection if still active; otherwise a new subscription to the same event clears the dead connection's warning. |
| `schedule_stopped` | The scheduled run has not happened for five minutes. | Check the Worker's cron trigger is `* * * * *` and set it again if missing. |
| `capy_unauthorized`, `capy_forbidden` | Capy refuses the agent's key. | Create a new key in Capy as the agent (Settings, API), set it as the Worker secret `CAPY_API_KEY`. Scans resume within ten minutes. |
| `capy_rate_limited`, `capy_unavailable`, `capy_unreachable` | No scan has succeeded for ten minutes because Capy limited, refused or did not answer the calls. | Usually Capy's side; wait. If it persists, read the Worker's log for the `scan` lines. |
| `scan_incomplete`, `scan_out_of_time` | No scan has succeeded for ten minutes. The last pass ran out of its forty seconds or detected a repeated page cursor within that pass. | Check the `scan` log entries. Slow responses, a backlog or an unsettled message can delay progress. Investigate if the same problem persists. |
| `scan_failed` | For ten minutes every scan has stopped for a reason the bridge did not expect. | This is a fault inside the bridge, not Capy's. Read the Worker's log and investigate; waiting is not expected to clear it. |
| `scan_stale` | No scan has succeeded for ten minutes and the last result gives no reason. | Read the Worker's log for the `scan` lines. |
| `deliveries_failing` | The latest wake was not accepted by ChatGPT, or one is on its third attempt or later. | Check the task still exists in ChatGPT. A wake is retried six times over about 85 minutes. Clears when a wake is accepted, or a day after the last refusal. |
| `ownership_operation_pending` on a thread or issue (ownership mode) | A write or create through the bridge timed out or got an unreadable answer, so the bridge cannot tell whether Capy applied it, and that work stays fenced. The answer, and the answer to a replay of the same request, carries `writeMayHaveSucceeded: true`. A replay of a request Capy refused answers `ownership_operation_not_applied` instead. The bridge never retries either by itself. | Ten minutes after it started, it is listed under unsettled writes on `/owner-recovery`, which must sit behind the same Access application as `/approve` ([INSTALL.md, step 6](../INSTALL.md#6-protect-the-approval-page)); without it the page answers **Not available**. Check the thread or issue in Capy, then review it there and record what happened: applied or not applied, and for a create the new item's id, which the bridge reads back from Capy. A write recorded as not applied can still land later. |
| `watch_unreadable` | A watched thread has gone or the agent can no longer read it. | Have the agent remove the watch (`bridge_thread_watch_remove`), or restore its access. |

## What is kept and what is not

- Kept across restarts, deploys and rollbacks: read positions, issue states, queued wakes and their attempt
  counts. A run that died mid-send is picked up after two minutes.
- Usually found late rather than lost: the saved positions do not move while Capy is unreachable, the schedule
  is stopped or the subscription has lapsed, so later scans pick up from them. This is not a promise that the
  first scan catches up or that nothing is ever missed. A scan reads at most eight issues and eight threads and
  stops after forty seconds, so a backlog takes several scans, and how fairly a large backlog is worked through
  has not been established.
- `last_ok_scan` records a successful bounded pass. A thread can still have pages left to read, and another
  pass may check different watches. Cursor checks cover pages read together within a pass. A cycle that
  spans several runs can go undetected even while health reports success.
- Kept for a day: a wake still waiting to be sent when its subscription lapses is held, and sent when the task
  subscribes again with the same callback. After a day it is dropped.
- Not kept: a wake still waiting when the task unsubscribes is cancelled.

## Rolling back

1. Cloudflare dashboard, the Worker, Deployments: choose the previous version and deploy it at 100%. Settings and the database are not touched.
2. Check `/health` answers 200.

A previous version must be one made for the same database schema; see [MIGRATIONS.md](MIGRATIONS.md). After any upload, the version before it can keep answering requests for about a minute.

Rolling back to v0.1.2 is safe: it ignores the new `renew_sub:` records, so it cannot report lapses known only to those records. After rolling forward, a subscription deliberately removed during rollback may show `subscription_lapsed`; unsubscribe again using its original connection to clear it.
