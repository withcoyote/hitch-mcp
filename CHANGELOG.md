# Changelog

## Under review

- Ask "What needs me?" after working in Capy. Check current requests and failures across visible projects. Replay activity since the last complete check or a supplied UTC time.
- Recover a broken progress stream from committed messages. Save scoped page positions across Worker restarts when catch-up is on.
- Flag uncertain subscription coverage and show the default model's billing route separately.

- Find requests, replies owed and failures across a permitted Captain page. Check flagged crews first.
- Read the latest reply or a recent transcript window. Follow a single run with bounded progress and resume from the last committed event.
- Check model payer, machine minutes, concurrent RAM and any reported allowance before a handoff. Hyper and Big Guy are included in the planner.
- Look up organization Docks without enabling placement. Check a specific Dock or pool for an intended source.
- Read optional Flex and schedule timing flags, and distinguish missing permissions, paid features and mirrored crew refusals. The Capy API input is pinned to 26 December.
- Skip unchanged watch writes and avoid scanning the activity log when it is below its row limit.

The [new read settings](INSTALL.md#optional-read-tools) default to off. No new write or background subscription is enabled.

## 0.2.0-rc.1 · Unreleased local candidate

Four new read-only tools help answer everyday questions before starting or retrying work:

- **Can I select this model through this connection?** Check the exact model, reported payer, supported reasoning mode and whether the new-thread selector is exposed. A visible model isn't approval to use it or a promise of project-level eligibility.
- **Where is that automation?** Find it by exact name within one project's bounded page. Continue explicitly when a cursor is returned. No prompts or trigger payloads are returned.
- **What happened to that run?** Inspect the run and, when verified, the linked thread in the same project. Reported status is not proof that code, tests or a deployment succeeded.
- **Did that uncertain message appear?** Check the original event or one anchored page without resending, releasing a hold or making any other change.

If Capy lists the same model ID more than once, Hitch reports it as ambiguous and refuses to create a thread with that ID rather than guessing which payer or settings apply.

Existing tool names, write permissions, ownership fences and approval settings are unchanged. These features do not enable a billing connection, alter an existing thread's model, or create side chats. No new environment variables, credentials or database migration are required **by these four tools**. Install any migrations your existing main-branch revision requires before a separately approved deployment.

This is not a published release. The package and MCP server report the candidate version for local testing. A final release should be reviewed, tested and tagged from the same commit; don't mistake a source tag for a live Worker. The latest preceding public tag checked was `v0.1.2`.
