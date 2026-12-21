# Compatibility notes

## Capy 0.12 and the API description fetched 2026-12-19

Bridge / Capy uses the [pinned public API](../contracts/PROVENANCE.md). This table lists the parts of [Capy 0.12](https://capy.ai/changelog/0.12.0) you can use for conversations and handoffs.

| Action | Bridge behavior |
| --- | --- |
| Read or reply to a Captain | Use the Captain's `id` as `threadId` in `capy_messages_list` or `capy_message_send`. Conversations go through the existing thread API. Replies default to `queue`. |
| Start a crew thread | Pass `captainId` to `capy_thread_create` for a Captain in the same project. The new thread reports to that Captain and inherits its visibility. This option is unavailable when `OWNERSHIP_ENABLED` is on. |
| Choose a model or machine size | If the operator opts in, `capy_thread_create` accepts an optional `model` (`modelId`, `reasoningMode`, and the `fast`, `pro` or `ultrafast` modes) and `machineSize`. The model is checked against `capy_models_list` for the same key before the thread is created. A model, reasoning mode or mode that the list does not include is refused, and nothing is created. Both fields are offered only when the operator sets [`CAPY_THREAD_CHOICE_ENABLED`](../INSTALL.md#choosing-a-model-and-machine-size), for every profile or for named profiles. Dock and device selection are unchanged. |
| List docks | With machine selection enabled on an unrestricted connection, `capy_docks_list` returns organization docks and pools. It cannot discover paired devices. |
| Choose a machine | With [machine selection enabled](../INSTALL.md#choosing-where-work-runs), a new thread can target a `dock` or `device`. Connections the bridge limits to specific projects cannot call `capy_docks_list` or choose targets. A permitted thread or Captain read may still include a dock ID. Seeing that ID grants no access to the dock and does not allow using it as a target. |
| Change where an automation runs | With machine selection enabled, `capy_automation_get` includes the automation's saved `dock` when it has one. Set `dock` on `capy_automation_update` to change future runs; this also requires the optional write. The write is unavailable when `OWNERSHIP_ENABLED` is on. |

`capy_threads_list` and `capy_thread_create` both still require `projectId`. To react to a message, answer an inline decision, grant device access or move an existing thread, use Capy itself. See [Verification](VERIFICATION.md) for what was tested.

If Capy holds a message while device access is pending, the bridge marks the write as uncertain. Do not retry it or send a replacement. Check the original message in Capy to see what happened. When `OWNERSHIP_ENABLED` is on, the uncertain write also blocks later owned writes to that thread. The bridge has no automatic way to reconcile or unlock a held send, and resolving device access in Capy does not clear that state in the bridge. Stop and report the original receipt to the operator.

This uncertainty rule covers Capy API writes. An HTTP refusal of a direct storage `PUT` during an upload still returns `storage_upload_failed`.

The updated API also lets `capy_issues_list` sort by `order` (`priority`, `status`, `updated`, `created`, `due` or `title`) and `direction` (`asc` or `desc`). The default is still ascending priority. For the next page, pass the returned cursor unchanged with the same sort choices.

## Earlier API descriptions

The 2026-12-11 build recognized three dock error tags but did not expose dock discovery, target selection or `captainId` on thread creation. Its tools and required fields matched the 2026-12-09 build.

The 2026-12-09 build (v0.1.0) changed message and event IDs from exactly 26 characters to 13–26. In `capy_issue_update`, `dueAt` and `parent` now accept strings only. The tool rejects `null`, so it cannot clear those fields.

A build pinned to either older description needs a matching local copy. `--fetch` stops when the published description differs from the build's pin.

## Clients

| Client | Sign-in | Status |
|---|---|---|
| ChatGPT custom MCP connectors | built in | Live reads verified through an existing approved connection on public revision `1f1d2ee` on 13 December 2026. A fresh sign-in to that revision is still unverified. |
| Claude (`claude.ai` custom connectors) | built in, off unless `OAUTH_CLIENTS` names it | Connected to the author's own deployment of an earlier private build on 10 December 2026. With v0.1.0 of this package, sign-in, approval and token issue were verified on a test deployment the same day, with no Capy read. |
| Any other remote MCP client | only at addresses listed in `OAUTH_REDIRECT_URIS` | Exercised by the test suite with stand-in clients only. No real client has been tried. |

**Upgrading.** The Worker's own default has not changed. With no `OAUTH_CLIENTS` setting, only ChatGPT may sign in. Claude and other clients are admitted only by the settings above, on new and existing installs alike. Two things are narrower than before: a client other than ChatGPT can no longer add or remove thread watches, and removing a client from the settings now also stops its pending sign-ins and token refreshes as well as its tool calls.

Event subscriptions, notifications and changes to the thread watch list are offered to ChatGPT only. See [Claude and other MCP clients](../INSTALL.md#claude-and-other-mcp-clients) in INSTALL.md.
