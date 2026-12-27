# Changelog

## 0.3.1 · 27 December 2026

- Expand a row under **To review** in the [weekly report](docs/reports.md) to see the charges, tool times or pull requests behind it.
- See separate counts for merged, deployed and verified pull requests. Hitch leaves out the breakdown when it has shortened the list.
- Use the report in light or dark mode. The [interactive sample](https://withcoyote.github.io/hitch-mcp/) and the offline export follow your device settings.

## 0.3.0 · 27 December 2026

- Start with a read-only connection. The approval page shows whether an existing connection is read-only, has writes enabled or has writes paused. See [permissions and upgrades](INSTALL.md#connection-permissions).
- Run `node bin/hitch.mjs doctor` locally or ask `bridge_doctor` to check a connection. Check public pull requests with `report --public-pr` without a login.
- [Resume reports](docs/reports.md#resume-a-weekly-report) with optional encrypted progress. Check the coverage before comparing tool time across weeks. Match more charges to archived work in both periods.
- Add failed checks, conflicts, dependent reviews, overlapping work and spending increases to [What needs me?](docs/guide.md#what-needs-me).
- Build an interactive homepage from fictional data. The release CLI contains no deployment configuration.
- [Qualify the December 27 Capy API description](contracts/PROVENANCE.md#2026-12-27-qualification). The new permission refusal reason changes no requests or permissions. Both source and generated hashes remain required.

## 0.2.1 · 26 December 2026

- Compare active threads, billed usage, tool time and slow calls by project in the [weekly report](docs/reports.md). Projects with the same name now show a short ID.
- Use the five report views on a phone or switch between them with the arrow keys. Expand a row to see the underlying records.
- Fix a report failure when Capy returns more than 50 records to keep a tool group together. Hitch counts the full group and still rejects repeated message IDs.

## 0.2.0 · 26 December 2026

### Work reports

- [Try the offline demo](https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.0/hitch-demo.html) or run `node bin/hitch.mjs report --demo` in a checkout before installing dependencies.
- Follow assignments to pull requests and check the evidence for a merge, deployment and later production test. Compare billed usage, find slow tool calls, review possible duplicate work and see what changed in a week.
- Run a [local report](docs/reports.md) or enable `CAPY_REPORTS_ENABLED` on the Worker. The public `/demo` shows the same fictional data as the download. Real reports require a connection.
- Refresh the pinned Capy description for a new install. See [API provenance](contracts/PROVENANCE.md#2026-12-26-qualification). The build still stops on a mismatch.

### Work in Capy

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

### Other tools included since v0.1.2

Four new read-only tools help answer everyday questions before starting or retrying work:

- **Can I select this model through this connection?** Check the exact model, reported payer, supported reasoning mode and whether the new-thread selector is exposed. A visible model isn't approval to use it or a promise of project-level eligibility.
- **Where is that automation?** Find it by exact name within one project's bounded page. Continue explicitly when a cursor is returned. No prompts or trigger payloads are returned.
- **What happened to that run?** Inspect the run and, when verified, the linked thread in the same project. Reported status is not proof that code, tests or a deployment succeeded.
- **Did that uncertain message appear?** Check the original event or one anchored page without resending, releasing a hold or making any other change.

If Capy lists the same model ID more than once, Hitch reports it as ambiguous and refuses to create a thread with that ID rather than guessing which payer or settings apply.

Existing tool names, write permissions, ownership fences and approval settings are unchanged. These features do not enable a billing connection, alter an existing thread's model, or create side chats. No new environment variables, credentials or database migration are required **by these four tools**. Install any migrations your existing main-branch revision requires before a separately approved deployment.

See [Upgrading](docs/operations.md#upgrading) before deploying. On older installations, catch-up needs migration `0010`. Reports alone need no migration.
