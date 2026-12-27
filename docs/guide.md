# Run Capy Captains from ChatGPT or Claude

**Independent community project, not affiliated with or endorsed by Capy.**

This guide is for people who already run Capy Captains and do their thinking and planning in ChatGPT or Claude. It assumes you have deployed Hitch with [INSTALL.md](../INSTALL.md) and approved a connection.

The example installation starts read-only. Use `bridge_doctor` to check your connection. Replies, handoffs and changes require an owner-approved write connection. The reporting tools run when you ask and do not start background work.

![ChatGPT and opt-in Claude connect to Capy projects, issues and Captain threads through Hitch, a self-hosted MCP connector. Other clients are unverified. Dot notifications are experimental and off by default.](images/overview.svg)

The examples are written by hand, and the images are diagrams, not screenshots. They are not recordings of a live session. [What has been verified](operations.md#what-has-been-verified) says what was tested.

## 1. Review a Captain's recent work

> Review my captain's recent work and tell me how to improve its workflow.

For a tighter, repeatable structure, paste the body of [skills/capy-captain-review/SKILL.md](../skills/capy-captain-review/SKILL.md) into the conversation before asking.

What should happen:

1. The assistant asks Hitch for your projects and Captains and confirms which Captain and time window (for example, the last seven days) to inspect.
2. It reads a bounded sample of recent threads, issues and messages for that Captain.
3. It reports what it saw in the records, separates what it saw from what it inferred, names what it did not read, and proposes one to three small changes to try.

The shape of a good answer, with every name and number made up:

```text
Scope: Captain A in the Example project, last 7 days (sampled 14 threads, 9 issues).

Findings:
- [seen] Three handed-off tasks sat idle for over a day with no named next owner.
- [seen] Two completed items were reported done without a link or test result, then reopened.
- [inferred] Briefs without an explicit acceptance check are driving the extra back-and-forth.

Not examined:
- Threads older than 7 days, and anything outside the 14 sampled threads.

Experiments to try (1 to 3):
1. Add a one-line acceptance check to every brief. Owner: you. Signal: fewer reopened issues over the next 10 handoffs.
2. Require a link or command output before closing an issue. Owner: Captain A's instructions. Signal: no "done without a link" closures this week.

Drafts awaiting your approval:
- None sent. Say if you want a draft message to Captain A about experiment 2.
```

Treat a review as a sample of recent records, not a full audit. If the assistant drafts a message to your Captain or an issue edit, read the exact text before approving it.

## 2. Read or reply to a Captain's conversation

> Read the Mobile Captain’s conversation and the linked issue. What’s blocking the release? Give me a second opinion and draft a reply. Don’t send anything.

The assistant finds the Captain in `capy_captains_list` and uses its `id` as the `threadId` for `capy_messages_list`. It can check `needsYou` and `ask` on the Captain when present. For a crew conversation, find its thread id in `capy_captain_crew`. For other project conversations, use `capy_threads_list`.

If `bridge_recent_messages` is listed, use it for the [latest reply or a short history](#optional-read-tools). Otherwise message history starts with the oldest page. Follow `cursor` as `after` until it is null. If the cursor repeats or you reach the agreed reading limit, say where you stopped. A partial transcript can miss a later decision.

After you approve a reply, `capy_message_send` posts it to the same thread. Hitch queues it by default so current work can finish. Drafting happens in the assistant. Sending a message can start billable Capy work.

## 3. Hand off a plan without switching tabs

![Shape the plan, see the draft brief, say okay, it is sent once, the Captain works it in Capy](images/handoff.svg)

To give the Captain a new piece of work with its own history, ask for a crew thread.

> Prepare a new crew thread under the Mobile Captain to test the release. Check whether the Build dock is available. Show me the project, Captain, dock and brief, then wait for my approval.

Once approved, `capy_thread_create` sends the brief as the first message with the project's `projectId` and the Captain's `captainId`. Keep the returned thread id to check progress. The [handoff skill](../skills/capy-work-handoff/SKILL.md) covers drafting, approval and checking an uncertain send.

Capy picks where the thread runs unless you have [enabled machine selection](../INSTALL.md#choosing-where-work-runs). Then the assistant can use a dock or pool id from `capy_docks_list`, or a paired device if you supply its id and workspace. If the target is missing or unavailable, the assistant should ask before switching machines.

### Planning parallel builds

If the optional `bridge_workload_estimate` is listed, ask what a group of machines would use before approving the handoff. For example, six Medium machines awake for 30 minutes each with one sleep each take 384 machine minutes and need 48 GB together. Two groups of three, with the first fully asleep before the second starts, need at most 24 GB for this work. Both plans use 384 minutes if each machine stays awake just as long. The second takes longer.

The estimate reports `capacity.ram_gb_if_all_awake` for the proposed machines only. Compare with current capacity if you have it. Remaining minutes alone cannot tell you whether a new machine will start. To save minutes, avoid duplicate builds or use a smaller machine when it can finish the same work efficiently.

## 4. Check what is waiting on you

When you come back later in the same conversation:

> Has the work I handed off this morning been picked up, and is anything waiting on me?

For a compact status check across handed-off items, use [skills/capy-progress-review/SKILL.md](../skills/capy-progress-review/SKILL.md).

## 5. Review from Claude

If you have [admitted Claude](../INSTALL.md#claude-and-other-mcp-clients), it signs in to the same Worker. Its approval and profile control which tools it can use. Claude cannot add or remove thread watches or receive wakes.

> Review the five most recently updated issues in the Mobile project. Which ones need a decision from me?

The assistant can ask `capy_issues_list` for `order: "updated"` and `direction: "desc"` to see recent changes first.

## 6. Evaluate outcomes and learn from failures

> Evaluate up to 20 recent tasks in my named captain’s project. Which objectives are verified, blocked or unverified? Show evidence and propose at most three experiments. Read-only.

Use [capy-agent-evals](../skills/capy-agent-evals/SKILL.md) for bounded sampling and an explicit rubric, and [capy-learning-loop](../skills/capy-learning-loop/SKILL.md) for reviewed, reversible improvements. A task marked done is not necessarily successful. A historical review is not a causal model comparison. New work and writes still require explicit approval.

## What needs me?

> What needs me across Capy? I worked in Capy directly for a few days. Show decisions first, then quiet work, reported results and any unusual charges or slow starts.

Use `bridge_attention_inbox` with these inputs when the connection lists both fields.

```json
{ "includeAllCrews": true, "includeEvidence": true }
```

Hitch reads the current threads in each visible project, including work started outside Hitch. An outstanding question stays on the list even if it is old or already read. When Capy clears a request, it drops off the decision list. Reading a thread never marks it handled here.

The first recap covers seven days. Later checks start five minutes before the previous complete check to cover activity that arrived during the scan. The saved time is separate for each connection and project filter. A new connection starts fresh. Pass `since` as a UTC timestamp within the past 31 days to replay a period without changing the saved time. For example, to check one busy project again, pass its `projectId` and the prior report's `catchUp.window.since`.

- Read `items` for current requests and failures. A working thread with no activity for 30 minutes appears under `silent`. It may still be running.
- Review the project counts, `reviewOmitted` and `unresolved`. An incomplete check leaves the previous time in place. Use a project filter or the thread list to see the rest.
- An idle thread is a candidate for review. Hitch samples replies from up to three of the newest idle work threads with activity in the window. It skips standing Captain conversations for this sample. A long read can resume on the next check. The timing comparison uses six measured shell or file read groups from one project. Check the result before calling the work complete.
- The spending comparison uses billed dollars for two equal periods in the connection's usage scope. It flags new charges after a zero period or a doubling. The latest figures can change. A project filter skips the comparison.

For a metadata check, omit `includeEvidence` and `includeReport`. Omit `includeAllCrews` as well for a quick check of Captain flags. The inbox never marks a Capy thread read, sends a message or starts a job.

If reports are enabled, ask for a review queue too.

```json
{ "includeAllCrews": true, "includeReport": true }
```

Check `catchUp.followUps` separately. It samples up to three work threads and two pages each over seven days, even when your last inbox check was yesterday. It flags possible overlap and looks for the largest matched cost increase of at least $1 that doubled or rose from zero. Check the sample coverage before drawing conclusions.

To check public pull requests, add `publicGitHubRepos` only for repositories the user agrees to disclose to GitHub. Hitch puts failed checks and merge conflicts first. It orders reviews by how many other changes depend on them. A passing check cannot establish approval or production status. A failed requested read can leave the inbox checkpoint unchanged.

## Review a week of work

> Compare the last seven days in Capy with the previous seven. Which assignments have a pull request? What still needs a review? Show billed costs, slow calls and possible duplicate work. Tell me what you could not check. Keep GitHub lookups off.

Use `bridge_work_report` when it appears in the tool list. Ask for `fullCosts: true` if billed threads are missing. Use `resume: true` only when you want the Worker to save encrypted progress. Check `coverage` before drawing conclusions. Ask for a single project to narrow the report. The weekly review leaves your “What needs me?” position alone. A transcript link by itself counts as unverified. See [Work reports](reports.md) for the offline demo, GitHub checks and how to continue a long thread.

## Optional read tools

Check the connection’s tool list first. Use project and thread IDs from the active connection. The IDs below are examples.

| Question | Read |
|---|---|
| Who needs an answer? | Call `bridge_attention_inbox` with a project ID. It checks Captain requests, replies owed and failures, then looks at crews with positive or missing request counts. Waiting or unread alone does not require an answer. For unflagged crew failures use `includeAllCrews: true`. Check every page and unresolved Captain before reporting coverage. |
| What did the agent say last? | Call `bridge_recent_messages` with `threadId`. It returns the latest nonblank assistant reply. Set `mode: "recent"` and `limit: 10` for the last ten records, oldest first. Only `state: "complete"` reached the end. The text may be shortened. A progress note can be the latest reply. |
| Is this run still going? | Pass the original receipt or a stream cursor to `bridge_thread_progress`. A `snapshot` comes from committed records after that position. A stream that closed can still have failed. Check the result separately. |
| What would a run use? | Call `bridge_work_preflight` with the project and model. Check `billingWarning` and the separate `defaultBilling` if you plan to omit the model. A connected route does not tell you how much subscription quota remains. Check a cloud workload or a Dock separately. |

For example, check a proposed model and two Medium machines with one sleep each.

```json
{
  "projectId": "project_example",
  "modelId": "example/model",
  "requiredPayer": "connected_subscription",
  "workload": {
    "machine_size": "medium",
    "machine_count": 2,
    "awake_minutes_per_machine": 30
  }
}
```

This example needs 16 GB if the machines run together and uses 128 weighted machine minutes. The list price is the price before included minutes. The estimated credit use assumes no other usage. Unknown allowance, free RAM, model quota or charges stay unknown. A supported Flex flag does not enable Flex selection or guarantee a price.

For an organization Dock, replace `workload` with `"dock": {"id": "dock_example", "source": "api"}`. Use the source for the intended work. Availability depends on the listed state, verification and allowed sources. A pool needs at least one available member for that source. The catalog cannot prove project access or reserve a machine. Stop if the requested target is unavailable.

To investigate a late run, compare the current `schedules[].exactTime` in `capy_automation_get` with `bridge_automation_run_evidence`. False allows Capy’s [schedule offset](https://docs.capy.ai/automations). Null means the setting was absent or unknown. `createdToStartMs` measures the interval from record creation to start. Neither field proves which trigger fired or why an earlier run started late. Prompts, raw triggers and failure text stay out of these results.

## Tool notes

`tools/list` is the source of truth for what a connection can call. The read-only example offers 42 tools. A legacy ChatGPT setup without the new settings has 74. Features, the client and project scope can change the list.

| To | Do this |
|---|---|
| Read or reply to a Captain | Use the Captain's `id` as `threadId` in `capy_messages_list` or `capy_message_send`. Replies default to `queue`, which waits for the thread's current work. `steer` lands at its next step. |
| Upload and attach a file | `capy_file_upload` sends one file up to 1 MiB inline; `capy_files_prepare_upload` prepares larger files for the client to PUT. Pass the returned `fileId` in `files` on `capy_message_send`, `capy_issue_create`, `capy_issue_update` or `capy_issue_comment`. A project-limited connection must also pass `projectId` on the upload, matching the issue or thread's project; the file can be attached only to that project. |
| Start a crew thread | Pass `captainId` to `capy_thread_create` for a Captain in the same project. The new thread reports to that Captain and inherits its visibility. Unavailable when `OWNERSHIP_ENABLED` is on. |
| List threads or create one | `capy_threads_list` and `capy_thread_create` both require `projectId`. |
| Check one model without starting work | `bridge_model_readiness`: pass the exact project and model IDs and optionally the required payer or reasoning mode. A readable project and an eligible connection catalog do **not** prove project-level execution, a subscription balance, or approval to spend. Unknown modes and unknown payers stay unknown. |
| Find an automation | `bridge_find_automations`: pass one permitted project; optionally match an exact name (case-insensitive). It examines at most 20 rows per page, sends no name search upstream, returns no prompts/triggers, and does not fan out. Follow `nextCursor` even if the current page has no matches. |
| Check whether a run finished | `bridge_automation_run_evidence` reads the run and its verified same-project thread. This can show reported lifecycle state, not working output, deployment or a successful test. |
| Reconcile an uncertain send | `bridge_message_receipt_check` needs the original thread plus either the event ID or the original client key and pre-send cursor. It checks one bounded page or exact event, never replays a send or changes a fence. No match does not prove the message failed. |
| Choose a model or machine size | Offered only when [`CAPY_THREAD_CHOICE_ENABLED`](../INSTALL.md#choosing-a-model-and-machine-size) is set. `capy_thread_create` then accepts `model` (`modelId`, `reasoningMode`, and the `fast`, `pro` or `ultrafast` modes) and `machineSize`. A model, reasoning mode or mode that `capy_models_list` does not include for the same key is refused, and nothing is created. |
| List docks | With Dock reads or machine selection on, an unrestricted connection to `capy_docks_list` returns organization docks and pools. It cannot discover paired devices. |
| Choose a machine | With machine selection on, a new thread can name a `dock` or a `device`. Project-limited connections cannot call `capy_docks_list` or choose a target. A dock id seen in a permitted read grants no access to that dock. |
| Change where an automation runs | With machine selection on, `capy_automation_get` includes the automation's saved `dock`. Set `dock` on `capy_automation_update` to change future runs. That write must also be in `CAPY_OPTIONAL_WRITES`, and it is unavailable when `OWNERSHIP_ENABLED` is on. |
| Sort issues | `capy_issues_list` takes `order` (`priority`, `status`, `updated`, `created`, `due` or `title`) and `direction` (`asc` or `desc`). The default is ascending priority. For the next page, pass the returned cursor unchanged with the same sort. |
| Clear an issue's due date or parent | Not possible. `capy_issue_update` accepts only strings for `dueAt` and `parent` and rejects `null`. |
| React to a message, answer an inline decision, grant device access, move a thread, start a code review | Use Capy itself. |

**If a send comes back uncertain, stop.** Capy may be holding the message while device access is pending. Do not retry it or send a replacement. Check the original message in Capy and report the original receipt. See [Operations](operations.md#problems-and-what-to-do).

## Limits

- **Ordinary chats** run when you ask. [Wakes](../INSTALL.md#wakes-optional) are a separate, opt-in setup, and unverified in ordinary chats. A personal Dot can use its own Capy account.
- **Write access** requires a write-enabled approval. Its reach depends on the profile's key and project list. See [Permissions](../README.md#permissions).
- **Claude's sign-in** has been checked on a test deployment of v0.1.0. A Capy read through it has not.
- **Coverage** depends on the tools your connection offers and on what has been [verified](operations.md#what-has-been-verified).
