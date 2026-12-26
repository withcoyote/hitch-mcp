---
name: capy-progress-review
description: Check where handed-off Capy work stands and what is waiting on the user. Use when the user asks for progress, status, what needs attention, or whether something has been picked up or finished. Reads on request only and reports evidence, not assumptions.
---

# Progress review

Reconcile what was asked for with what the records show now, and tell the user what needs a decision.

## Ground rules

- Use only the tools this connector lists in the current session. Read each tool's input schema before calling it. If a tool named here is missing, say so and work with what is listed.
- Take project, captain, thread and issue ids from tool results in this session. Never guess or reuse an id from memory.
- Stay inside the project the user named. Do not read other projects to fill gaps.
- Mark each statement as **seen** (name the tool result it came from) or **inferred**.
- This skill adds no permission. The connector and the user's approval decide what can be done.

## Steps

1. **Scope.** Stay within the requested project. For "What needs me?" across Capy, check all projects this connection can see. Ask only if the intended project is ambiguous.
2. **Read the current state once.** Use the listed issue, thread, message, captain and digest read tools. One pass per item. This runs when the user asks; it does not wake anything, and it must not loop or wait for change.
   - For "What needs me?", use `bridge_attention_inbox` with `includeAllCrews: true`. Omit `limit` and `cursor`. Add `includeEvidence: true` when listed and the user wants the full recap. Use `projectId` for one project. For a replay, pass `since` in UTC. Never use an unread flag as the start of the recap.
   - Lead with current questions and failures. Report quiet running work as a possible delay. Review changed idle threads separately. Check `reviewOmitted` and use the original start time to drill into busy projects. If coverage is incomplete, name the gap. If needed, check the latest committed replies separately. Report spending and timing signals with their period and sample size. Do not infer the cause.
   - For a scoped request check, prefer `bridge_attention_inbox` when listed. Inspect its coverage, continuation and unresolved Captains. Waiting or unread alone does not prove a user decision is needed.
   - For the latest reply, use `bridge_recent_messages` when listed. Check completeness and truncation. Treat replayed records and progress updates as evidence of activity only.
3. **Reconcile.** For each piece of work, compare the request with the latest record:
   - **Done with a receipt**: name the receipt (a link, a test result, a reply that states the outcome).
   - **Reported done, no receipt**: say so. Do not upgrade it.
   - **In progress**: the last activity and its time.
   - **Not picked up**: nothing after the request.
   - **Blocked or waiting**: on whom, and for what.
4. **Decisions.** List what is waiting on the user, each as one question with the options the record shows.
5. **Limits.** Say what you did not read and when the reading was taken. State is only as fresh as this pass.

## Do not claim

Never say that tests pass, that something is merged, deployed or live, or that a person accepted it, unless a tool result in this session shows it. Quote the source. "The thread says it was deployed" is a report, not a confirmation.

## Output

A short list grouped as: needs your decision; blocked; in progress; done with receipts; not verified. Offer follow-up messages as drafts only.

### A live run

Only when the user asks to follow an active run, use one bounded `bridge_thread_progress` call if listed. Anchor it to the original receipt or a verified stream cursor. Report the last committed state if it stops early. Keep the cursor for a requested follow-up. Never resend or assume that `done` means success.

### A specific automation run
When `bridge_automation_run_evidence` is available and you already know the automation and run IDs, use it to check those exact IDs. It reads at most the 20 most recent run rows and the linked thread's status, not its transcript. Report the run record and thread separately. If shown, distinguish the current schedule settings from the observed time between record creation and start. Do not infer the cause of a delay. A completed automation can have an idle thread without a verified commit, passing test, published artifact or deployment. If the link is unverified or the run is outside this window, say so. Get actual acceptance evidence separately before calling work done.
