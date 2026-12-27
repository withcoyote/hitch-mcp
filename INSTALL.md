# Install Hitch MCP

For the [offline demo or a local report](docs/reports.md), skip the Worker setup. In a checkout, run `node bin/hitch.mjs doctor` for a local check or `node bin/hitch.mjs report --demo` for a fictional week. Both work before `npm ci` without an API description or an account.

This page takes you from a clone to an approved ChatGPT connection. After the steps it lists every setting and the optional features.

You need:

- Node.js 22.13 or newer (tested with 22.23.4).
- A Cloudflare account with Workers, D1 and Zero Trust.
- A Capy API key.
- ChatGPT, Claude or another remote MCP client.

Four words recur. The **owner** is you: the one login that may approve. A **profile** is a named Capy identity, made of an API key, a user id and a project list. A **connection** is one client's approved sign-in to one profile. A **pairing code** is the eight characters a sign-in shows until you approve it.

Examples use `hitch.example` as your Worker's address. Yours is the `workers.dev` address that `deploy` prints, or your own domain.

Reference, after the steps: [Settings](#settings) · [Several profiles on one Worker](#several-profiles-on-one-worker) · [Claude and other MCP clients](#claude-and-other-mcp-clients) · [Choosing where work runs](#choosing-where-work-runs) · [Choosing a model and machine size](#choosing-a-model-and-machine-size) · [Code reviews](#code-reviews) · [Wakes](#wakes-optional)

Steps 1 to 3 run on your own machine. D1, secrets, Access and `/health` were checked on a v0.1.0 test deployment. Step 4 and Capy calls from a fresh install have not been checked. See [what has been verified](docs/operations.md#what-has-been-verified).

## 1. Get the tools

Run Wrangler, Cloudflare's command-line tool, at the pinned version through `npx`. Nothing is installed globally.

```sh
npx --yes wrangler@4.172.1 --version
```

Every Wrangler command below is written as `npx wrangler@4.172.1 ...`.

## 2. Build and test

```sh
git clone https://github.com/withcoyote/hitch-mcp.git
cd hitch-mcp
npm ci --ignore-scripts
npm run verify -- --fetch
```

`--ignore-scripts` skips the install scripts of dependencies such as esbuild. `verify` checks the tracked source manifest, generates and checks the API contract, runs the tests, builds `dist/worker.js` and sends that bundle synthetic requests. It stops at the first stage that fails. It runs on your machine and needs no CI runner and no provider credentials.

Choose the form that matches what you have:

| You have | Run |
|---|---|
| Nothing yet | `npm run verify -- --fetch` |
| A copy of the pinned API description, kept outside the checkout | `npm run verify -- --openapi /private/reviewed.json` |
| `contracts/contract.json` from an earlier run | `npm run verify` |

Only `--fetch` contacts Capy. After a build, `npm run smoke` repeats the check of the compiled bundle alone and prints its size and SHA-256.

### The contract step

The Worker builds its Capy tools from Capy's published API description. The description belongs to Capy, so it is not in this repository. You get it yourself, and `contracts/contract.json` is generated from it on your machine.

- `npm run contract -- --fetch` downloads the description from `https://docs.capy.ai/openapi.json`. It is one request that sends no key or cookie, follows no redirect and stops at 4 MB or 30 seconds. It runs only when you type it: none of this project's install, test or build scripts fetch anything. Read Capy's terms first. This project gives you no rights in that document.
- `npm run contract -- --openapi <file>` reads a copy you already have. It must be a regular file. Keep it outside this folder; `.gitignore` covers `openapi*.json` in case one lands here.
- Either way, the description's SHA-256 is checked against the one this release was qualified with before it is parsed, and the generated contract is checked too. The contract stays on your machine, readable only by your user, and Git ignores it.
- **If the check fails**, Capy has published a newer description than this release knows. Nothing is written, and `npm test` and `npm run build` refuse to run, so a mismatch never produces a Worker. Do not edit the hash. Use a copy of the pinned description if you have one, or wait for a release qualified against the new one. See [contracts/PROVENANCE.md](contracts/PROVENANCE.md).

To rebuild offline later, save the verified download in an existing private folder outside the checkout:

```sh
npm run contract -- --fetch --save-openapi /private/build-inputs/capy-2026-12-27.json
# Later, verify and build this same Git revision:
npm run verify -- --openapi /private/build-inputs/capy-2026-12-27.json
```

Use your own path. Saving makes no extra network request, and a build from the copy does not contact Capy. The copy is written only after both fingerprints pass. It gets owner-only permissions where the system supports them and never overwrites an existing file. The destination must be outside this checkout, also when a parent folder is a symbolic link, and its folder must already exist. Back the copy up with the Git revision and lockfile. Do not commit or publish it. It keeps your own ability to rebuild; it does not give later installers a permanent public source.

## 3. Create your configuration file

```sh
cp wrangler.example.jsonc wrangler.jsonc
```

Every later Wrangler command reads `wrangler.jsonc`, so this step is required. Git ignores it, along with `wrangler.json`, `.dev.vars` and `.dev.vars.<env>`. You replace its example values in steps 5 to 7.

To try it locally first (optional):

```sh
npx wrangler@4.172.1 deploy --dry-run --outdir .wrangler/dry-run
npx wrangler@4.172.1 d1 execute coyote-bridge-capy-example --local --file=schema.sql
```

The first command bundles the Worker without contacting Cloudflare. The second creates the whole schema in a local database under `.wrangler/`, using the example database name still in your `wrangler.jsonc`. Git ignores both outputs.

## 4. Find the Capy user id (not yet verified on a live account)

`ACTOR_ID` is the Capy user id of the account the API key belongs to. List the users the key can see and take that account's `id`:

```sh
curl -sS -H "Authorization: Bearer $CAPY_API_KEY" https://api.capy.ai/api/v1/users
```

Keep the key in an environment variable for this one command. Do not paste it into a file. A service user is not in this list; see [Service users](#service-users).

## 5. Create the database

```sh
npx wrangler@4.172.1 login
npx wrangler@4.172.1 d1 create hitch
```

If you have more than one Cloudflare account, Wrangler asks which to use. Pick the same one every time. After creating the database, Wrangler offers to add it to your configuration file. **Answer no.** Its snippet names the binding after the database, and the Worker needs the binding to stay `DB`, as in the example.

In `wrangler.jsonc`, set `name` to your Worker's name, `database_name` to `hitch` and `database_id` to the id Wrangler printed. Then create the schema:

```sh
npx wrangler@4.172.1 d1 execute hitch --remote --file=schema.sql
```

`schema.sql` is the whole schema for a new install. The other `.sql` files and `migrations/` are for databases made by earlier builds and for features that are off. Do not apply them to a new database. To upgrade an existing one, see [Upgrading](docs/operations.md#upgrading).

## 6. Protect the owner pages

The owner pages are `/approve`, `/owner/logs` and `/owner-recovery`. One Cloudflare Access application covers all three and admits only you.

In the Cloudflare dashboard, open **Zero Trust**, then **Access controls**, then **Applications**. Older dashboards call this Zero Trust, Access, Applications.

1. Choose **Create new application**, then **Self-hosted and private**, and continue.
2. Under Public hostnames, add `hitch.example/approve`. The form has separate subdomain, domain and path fields. If your `workers.dev` domain is hard to pick there, choose **Switch to custom input** and type the whole address in one field, without `https://`.
3. Choose **Add public hostname** and add `hitch.example/owner/logs`, then `hitch.example/owner-recovery`, the same way. `/owner-recovery` only does anything with `OWNERSHIP_ENABLED`, but it must be under Access before you turn that on. Add no other path.
4. Under Access policies, choose **Create new policy**. Name it, leave the action as **Allow**, set the selector to **Emails** and enter your own email address. Add nothing else and save.
5. Name the application and choose **Create**.
6. Open the application again. On its **Additional settings** tab, choose **AUD tag** and copy the Application Audience (AUD) Tag.

Put that tag in `ACCESS_AUD`, your team address `https://<team>.cloudflareaccess.com` in `ACCESS_TEAM_DOMAIN`, and the email from the policy in `OWNER_EMAIL`. Without these three settings the Worker refuses every approval.

`/mcp`, `/register`, `/authorize`, `/token` and `/health` must stay outside Access. Clients and monitors call them directly.

You can create the application before the Worker is deployed; you only need its address. After step 8, opening `https://hitch.example/approve` in a browser should send you to your Access login, while `/health` still answers directly. The other two owner pages should behave the same way. If one shows a refusal with "No Access sign-in reached the bridge", that path is missing from the application.

Creating this application has been tested on a live account. Owner sign-in through it was tested once, on a v0.1.0 test deployment with Claude as the client.

## 7. Fill in the settings and secrets

Replace every example value in `wrangler.jsonc`; [Settings](#settings) explains each one. Leave `CALLBACK_HOSTS` empty. Then set the two secrets. Each command prompts for the value.

```sh
npx wrangler@4.172.1 secret put CAPY_API_KEY
openssl rand -base64 32      # copy the output
npx wrangler@4.172.1 secret put SUBSCRIPTION_ENCRYPTION_KEY
```

The Worker does not exist yet, so the first command asks whether to create one with that name and add the secret to it. Answer yes. Step 8 deploys the code to it.

Check that both were stored: `npx wrangler@4.172.1 secret list` should name both. In one test run these commands failed with a Cloudflare error before the first deploy and stored nothing. If either is missing, or `/health` in step 8 answers 503 with `no_enabled_identity`, run the two `secret put` commands again after deploying.

Never put a secret in a configuration file.

## 8. Deploy and check

```sh
npx wrangler@4.172.1 deploy
curl -sS https://hitch.example/health
```

`deploy` prints your Worker's address. `/health` answers `{"service":"capy-wake-bridge","status":"ok","problems":[]}`. The service name is an internal identifier and is the same for every install.

The example configuration sets `"preview_urls": false`, which turns off Cloudflare's preview addresses. With them on, every uploaded version stays reachable at its own address, including versions from before a security fix. A `wrangler.jsonc` made from an earlier example lacks the line: add it and deploy again. The example does not set `workers_dev`, so Wrangler warns that it is on by default and serves the Worker at its `workers.dev` address.

The example has no cron trigger, so the Worker never scans Capy and sends no wake. A tool call from an approved connection still calls Capy with the profile's key.

## 9. Publish a privacy notice

Do this before you add the connector to any client. Adding it stores the client's registration and a pending sign-in before any page appears, so a notice shown only on the sign-in page comes too late.

1. Fill in [PRIVACY-NOTICE-TEMPLATE.md](PRIVACY-NOTICE-TEMPLATE.md) and publish it at an https address.
2. Set `PRIVACY_NOTICE_URL` to that address and `OPERATOR_CONTACT` to the name or address people should use to reach you, then deploy again.
3. Read [ACCEPTABLE-USE.md](ACCEPTABLE-USE.md).

The sign-in page and the approval page then link your notice before anything is approved. Without the setting they say no notice was published.

## 10. Connect ChatGPT

1. In ChatGPT, add a connector with the address `https://hitch.example/mcp`.
2. ChatGPT opens the Worker's sign-in page. It shows a pairing code and a button, **I'm the owner, review and approve**.
3. Press the button and sign in through Access as `OWNER_EMAIL` if asked. Check the app and connector on the review page. With [several profiles](#several-profiles-on-one-worker), choose one under **Connect as**. Then approve, and the page takes you back to ChatGPT.
4. Ask the assistant to list your Capy projects.

To approve from another device, open `https://hitch.example/approve` there and enter the pairing code. A code stops working after ten minutes. Approve only a sign-in you started yourself.

Check the access and profile on the review page. The example configuration grants read-only access. Ask the assistant to call `bridge_doctor` and confirm `access: "read_only"`. If the client lists no such tool, refresh its tools and check the server version. [Security](SECURITY.md) explains what the review page checks.

Live reads have been checked through an existing approved connection on a reviewed public build. The current two-step approval is covered by local tests; a fresh ChatGPT sign-in still needs a hosted check.

Next: [run it day to day](docs/operations.md), or [start using it](docs/guide.md).

### Connection permissions

Keep `"HITCH_READ_ONLY": "true"` in `vars` for a reporting setup. It blocks Capy writes, subscriptions and scheduled work. It still allows Hitch to record sign-ins, diagnostics and enabled read positions. Restrict the underlying key and project list to the data this client should see.

For a connection that can send messages, create issues or start and interrupt work, set `"HITCH_READ_ONLY": "false"`, deploy, and approve a **new sign-in**. A read-only approval stays read-only after refresh or a settings change. Revoke unused connections on `/approve`. If the mode changed while a sign-in was pending, start again.

An upgrade that leaves this setting absent keeps the old behavior, which permits writes. Other values besides the exact string `"false"` restrict the install to reads. Turning on read-only mode pauses existing write access and scheduled delivery. Turning it off restores previous write grants. Revoke those first if they should stay disabled. Read [rollback guidance](docs/operations.md#rolling-back) before running older code.

## Settings

Text settings go under `vars` in `wrangler.jsonc`. Secrets are set with `wrangler secret put` and never written to a file. After changing a setting, deploy again and refresh the client's tool list.

### Required

| Name | Kind | Value |
|---|---|---|
| `DB` | D1 binding | This install's own database. |
| `TARGET` | text | The profile's name in event subscriptions: a lowercase letter first, then lowercase letters, digits, `_` or `-`, at most 32 characters. Choose it once. |
| `ACTOR_ID` | text | The Capy user id of the account the key belongs to. |
| `CALLBACK_HOSTS` | text | Comma-separated hosts that may receive wakes. Empty accepts none. |
| `ACCESS_TEAM_DOMAIN` | text | Your Access address, `https://<team>.cloudflareaccess.com`. |
| `ACCESS_AUD` | text | The audience tag of the Access application that covers the owner pages. |
| `OWNER_EMAIL` | text | The only login that may approve a connection or open an owner page. |
| `CAPY_API_KEY` | secret | The Worker uses this Capy key for approved connections. On a single-key install, all projects the key can reach are in scope. Limit the key itself. |
| `SUBSCRIPTION_ENCRYPTION_KEY` | secret | 32 random bytes, base64 (`openssl rand -base64 32`). |

**Do not rename `TARGET` on a running install.** It is part of the identity of every wake the Worker sends, and the Worker uses it to recognise wakes it has already sent. After a rename it would treat past events as new. A value outside the pattern disables the Worker (`/health` answers 503); it never falls back to another name.

With `BRIDGE_IDENTITIES_JSON`, each profile carries its own `target`, `actor_id`, `actor_kind` and key, and the top-level `TARGET`, `ACTOR_ID`, `ACTOR_KIND` and `CAPY_API_KEY` are not used.

### Optional

All are off or empty unless set.

| Name | Effect |
|---|---|
| `ACTOR_KIND` | `user` (the default) when the key belongs to a Capy member, `service` when it belongs to a Capy [service user](#service-users). |
| `PRIVACY_NOTICE_URL` | The https address of your privacy notice, linked from the sign-in page and the approval page. Unset, those pages say no notice was published. |
| `OPERATOR_CONTACT` | A name or address shown on those pages as the operator, at most 200 characters. |
| `BRIDGE_PROFILE_NAME` | The profile's name, shown on the sign-in and approval pages and used in its `[Wren · assistant]` label when labels are on. Default is `TARGET` with a capital letter. It may not contain `]`. |
| `BRIDGE_PROFILE_LABEL` | `"true"` prefixes the profile's thread messages and new-thread messages with `[Name · assistant]`. Off by default: Capy already shows the key's own member or service user as the author, so messages go as written. With `BRIDGE_IDENTITIES_JSON` it is the default for every profile that does not set its own `label`. Either way, a message that opens with another name's label is refused (`assistant_identity_conflict`). |
| `BRIDGE_PROFILE_NICKNAME` | A short name shown after that name on the sign-in and approval pages and in `bridge_profile`. Anyone who starts a sign-in sees it, so put nothing private in it. Single-key installs only; with `BRIDGE_IDENTITIES_JSON` each profile's `nickname` is used. |
| `BRIDGE_IDENTITIES_JSON` | [Several profiles on one Worker](#several-profiles-on-one-worker), each with its own key. |
| `OAUTH_CLIENTS` | Which built-in clients may sign in: `chatgpt`, `claude` or both, comma-separated. Unset or blank means ChatGPT only. An unknown name switches sign-in off for everyone. See [Claude and other MCP clients](#claude-and-other-mcp-clients). |
| `OAUTH_REDIRECT_URIS` | Extra sign-in redirect addresses you admit for another MCP client. Default none. |
| `HITCH_READ_ONLY` | The example sets `"true"`. See [connection permissions](#connection-permissions) before changing an existing install. |
| `CAPY_OPTIONAL_WRITES` | With write access, a comma-separated list of newer Capy tools to offer, including `capy_automation_update`, `capy_automation_run_cancel`, `capy_captain_crew_add`, `capy_captain_crew_remove`, `capy_review_update_finding_statuses`. Default none. A name that is not one of the five switches all five off. |
| `CAPY_WORK_OVERVIEW_ENABLED` | `"true"` adds four read tools for pending requests, recent messages, a single run and preflight. Also shows reported Flex support and schedule timing. See [read settings](#optional-read-tools). |
| `CAPY_CATCH_UP_ENABLED` | With work overview on, `"true"` enables the [catch-up view](docs/guide.md#what-needs-me) and saves read positions in D1. Apply migration 0010 on an existing database first. |
| `CAPY_REPORTS_ENABLED` | `"true"` adds `bridge_work_report`, `bridge_doctor` and a fictional public demo at `/demo`. See [Work reports](docs/reports.md). Defaults to off. |
| `CAPY_REPORT_CACHE_ENABLED` | `"true"` lets callers request 14-day encrypted report progress with `resume: true`. Requires reports, `SUBSCRIPTION_ENCRYPTION_KEY` and the read positions table. Defaults to off. |
| `CAPY_DOCK_READS_ENABLED` | `"true"` adds organization Dock discovery for unrestricted profiles. It grants no placement control. |
| `CAPY_EXECUTION_TARGETS_ENABLED` | The string `"true"` lets approved clients [choose where work runs](#choosing-where-work-runs). |
| `CAPY_THREAD_CHOICE_ENABLED` | Lets `capy_thread_create` [choose a model and machine size](#choosing-a-model-and-machine-size). `"true"` for every profile, or a JSON array of profile ids. |
| `CAPY_USAGE_ENABLED` | `"true"` adds the read-only usage tools `capy_usage_overview` and `capy_usage_series`. They appear only when `CAPY_USAGE_SCOPE_JSON` is also valid. |
| `CAPY_USAGE_SCOPE_JSON` | What the usage tools may report. `{"mode":"fleet"}` applies no project filter, so the tools report whatever the key can see, and adds `capy_usage_balance`. `{"mode":"projects","projectIds":["project_EXAMPLE"]}` limits them to up to 16 projects. A project-limited profile always gets its own project list instead. |
| `RESOURCE_PLANNING_ENABLED` | `"true"` adds `bridge_workload_estimate`, a read-only estimate of cloud machine minutes. |
| `BRIDGE_PROFILE_ENABLED` | `"true"` adds `bridge_profile`, a read-only tool that returns an opaque id for the connection's profile, with its name and nickname. |

### Outside v0.1

`DOT_ROUTING_ENABLED`, `OWNERSHIP_ENABLED`, `CONTINUITY_ENABLED`, `CONTINUITY_V2_WRITES_ENABLED`, `CREW_CONNECTION_DELEGATION_ENABLED` and `WORKSPACE_AGENTS_JSON` turn on features that are not part of v0.1. Leave them unset. `OWNERSHIP_NAMESPACE` and `WORKSPACE_AGENT_TOKEN` are read only by those features.

With `DOT_ROUTING_ENABLED` on, setting `CREW_RENEW_ON_SUBSCRIBE` to `"true"` also extends a crew worker's registration to a full worker lifetime each time it subscribes to wakes. Unset, a subscription never outlives the worker's current registration.

### Keep the defaults

The D1 database stays private. Secrets exist only as Worker secrets. The three owner pages sit behind Access. There is no schedule and no callback host until you [turn on wakes](#wakes-optional). `/owner/logs` is the only log page; do not add a public one.

`POST /register` and `GET /authorize` are public. They are capped but not rate-limited. If you serve the Worker from your own Cloudflare zone, consider a rate limiting rule for those two paths; see [SECURITY.md](SECURITY.md). This is optional and untested here.

## Several profiles on one Worker

One Worker can serve up to eight profiles, each with its own Capy API key, so every client connects to one address and you choose the profile when you approve. This is opt-in and was not part of v0.1. Local tests with synthetic data cover it. It has not been deployed or used with a live Capy account or client.

### Define the profiles

Set `BRIDGE_IDENTITIES_JSON` to one entry per profile. Every value below is an example.

```json
{
  "wren": { "name": "Wren", "credential_binding": "WREN_CAPY_API_KEY", "actor_id": "user_EXAMPLE_WREN", "target": "wren", "project_ids": "*", "enabled": true },
  "bolt": { "name": "Bolt", "nickname": "B", "credential_binding": "BOLT_CAPY_API_KEY", "actor_id": "user_EXAMPLE_BOLT", "target": "bolt",
            "project_ids": ["project_EXAMPLE_ONE", "project_EXAMPLE_TWO"], "enabled": true },
  "moss": { "name": "Moss", "credential_binding": "MOSS_CAPY_API_KEY", "actor_id": "service_EXAMPLE_MOSS", "actor_kind": "service", "target": "moss",
            "project_ids": ["project_EXAMPLE_ONE"], "enabled": true }
}
```

The setting is one JSON string. In `wrangler.jsonc` that means one line, with each `"` inside it written `\"`:

```jsonc
"BRIDGE_IDENTITIES_JSON": "{\"wren\":{\"name\":\"Wren\",\"credential_binding\":\"WREN_CAPY_API_KEY\",\"actor_id\":\"user_EXAMPLE_WREN\",\"target\":\"wren\",\"project_ids\":\"*\",\"enabled\":true}}"
```

Store each key as its own secret, never in the file:

```sh
npx wrangler@4.172.1 secret put WREN_CAPY_API_KEY
npx wrangler@4.172.1 secret put BOLT_CAPY_API_KEY
npx wrangler@4.172.1 secret put MOSS_CAPY_API_KEY
```

| Field | Value |
|---|---|
| key (`wren`) | The profile id: a lowercase letter first, then lowercase letters, digits or `_`, at most 48 characters. It is stored with every approved connection, so do not rename it once connections exist. |
| `name` | Shown on the sign-in and approval pages and, when the profile labels its messages, in the `[Name · assistant]` label. At most 100 characters, and no `]`. Anyone who starts a sign-in sees it. |
| `label` | Optional, `true` or `false`. `true` prefixes the profile's thread messages with `[Name · assistant]`. Unset follows `BRIDGE_PROFILE_LABEL`, which is off unless `"true"`. Any other value is a configuration error. |
| `nickname` | Optional short name shown after `name`. Also public. |
| `credential_binding` | The name of the Worker secret that holds this profile's Capy API key: an uppercase letter first, then uppercase letters, digits and `_`, at most 64 characters. It cannot be the name of a setting listed under [Settings](#settings), apart from `CAPY_API_KEY`, and it cannot be `IDENTITY_ID`, `CAPY_PROJECT_IDS`, `OWNERSHIP_IDENTITY_ID` or `BRIDGE_PROFILE_NAMESPACE`, which the Worker keeps for itself. |
| `actor_id` | The Capy user id behind the key, as for `ACTOR_ID`. |
| `actor_kind` | Optional. `"user"` (the default) for a Capy member, `"service"` for a [service user](#service-users). |
| `target` | The profile's name in event subscriptions, with the same rules as `TARGET`. |
| `project_ids` | `"*"` for every project the key can reach, or a list of up to 16 project ids the profile's connections are limited to. |
| `enabled` | Required, `true` or `false`. `false` hides the profile from both pages and pauses its connections. |

A connection only ever receives its own profile's key. A profile whose secret is missing cannot be chosen or used, and `/health` reports it. A misspelled field, a bad value or a malformed setting switches **every** profile off and `/health` answers 503; the Worker does not guess. `SUBSCRIPTION_ENCRYPTION_KEY` and the Access settings are shared by every profile.

When you move a profile from its own Worker, reuse that Worker's `TARGET` and `ACTOR_ID`.

### Approving with several profiles

The owner chooses the profile. The person signing in does not. The sign-in page shows the pairing code straight away, whatever profiles are configured. The review page on `/approve` has a **Connect as** list of every enabled profile with its reach: all projects, or how many approved projects. With several profiles nothing is preselected, and you must pick one to approve.

A client may ask for a profile with a `profile` parameter on `/authorize`. If it names an enabled profile, that profile is shown on the waiting page ("You asked to connect as Wren"), preselected in your list and marked *(requested)*, with a note that the sign-in chose it. A name that matches no enabled profile is ignored. Keys never appear on any page.

### Service users

A profile can run on a Capy service user's key instead of a member's. A service user has no login or email, so several assistants can each have their own name in Capy without a new paid account. Local tests with synthetic data cover this. It has not been tried with a live service user.

1. In Capy, under **Settings > API**, create one service user per profile, with role `read_write`, only the projects it needs, and a monthly spend cap if you want one. Two keys on the same service user act as the same identity, so make a separate service user for each profile you want to tell apart.
2. Create a key for it in the same place and store it as the profile's Worker secret.
3. If the profile should run models that Capy bills per seat, such as Claude or Codex, give the service user a member's subscription in Capy.
4. Add the profile with `"actor_kind": "service"` and the service user's id as `actor_id`. Capy's user list shows members only. Capy reports a service user's issue activity with the kind `user` and an id that starts with `service_`, so read the id from the author of an issue comment its key posted.

How a service-user profile differs:

- It sees only threads that are shared with it.
- Capy assigns issues to members and threads, and tracks mentions of members only. A service-user profile therefore does not scan for issues assigned to it or mentioning it, and gets no issue wakes of its own. To hand it an issue, assign the issue to a member and add a label the profile checks, or have it start a thread for the work.
- The Worker recognises the profile's own issue comments and changes by the configured id, which Capy reports with the kind `user`. A `service` kind is accepted too, for a service-user profile only. A member profile never matches it.
- Sign-in and approval work the same way as for any other profile.

### Moving from one Worker per profile

Keep the old Workers running until the last step.

1. Create a new D1 database for the new Worker and run `schema.sql` on it (step 5). Do not copy the old databases into it.
2. Fill in its `wrangler.jsonc` as in step 7, with `BRIDGE_IDENTITIES_JSON` holding one profile per old Worker (its `TARGET`, `ACTOR_ID` and Capy key). Set each key as its own secret, and a new `SUBSCRIPTION_ENCRYPTION_KEY`.
3. Put the new Worker's owner pages behind Access (step 6). Deploy and check `/health`.
4. In each client, add a connector with the new Worker's `/mcp` address. Press the sign-in page's button, choose the profile under **Connect as** and approve. Repeat for each profile you use from that client.
5. Check reads through each new connection, for example by listing Capy projects. A profile limited by `project_ids` should see only its own projects.
6. Only after you have confirmed every connection works, remove the old connectors from the clients. Then delete the old Workers and, when no longer needed, their D1 databases and secrets.

Connections, thread watches, event subscriptions and waiting wakes live in each old Worker's own database. They are not copied, and they stop when that Worker is deleted. Set up watches and subscriptions again through the new connections.

If the old Workers had cron triggers, add one trigger to the new Worker, not one per profile. The old schedules end with the old Workers, and nothing they had queued is carried over.

## Claude and other MCP clients

The Worker accepts sign-ins only from clients whose redirect address it recognises. As shipped, only ChatGPT may sign in.

To admit Claude (`claude.ai`) as well, uncomment the `OAUTH_CLIENTS` line in your `wrangler.jsonc` so it reads `"OAUTH_CLIENTS": "chatgpt,claude"`, add the comma the line before it then needs, and deploy again. A Worker with no `OAUTH_CLIENTS` setting admits ChatGPT alone, so upgrading an existing install changes nothing until you add it.

To admit another standards-following remote MCP client, list its exact OAuth redirect address in `OAUTH_REDIRECT_URIS`, comma-separated, at most eight:

- **A hosted client:** its full `https://` address on a named host, with no port, query or fragment (not even a trailing `?` or `#`). Only that exact address is accepted. There are no wildcards.
- **A desktop client that listens on your own machine:** `http://127.0.0.1/<path>` or `http://[::1]/<path>`, written without a port. Any port except 0 is then accepted on that address and path, because these clients pick a port when they start. The name `localhost` is not accepted. No desktop client has been tried, so treat this as untested.

Take the address from the client's documentation, or from the error it shows when sign-in is refused. An entry the Worker cannot accept, or one on a built-in client's host, switches sign-in off for every client until you fix it. A typing mistake therefore cannot widen access.

Each client needs a pairing code and an approval behind Access. Its grant and profile control what it can do. Only a write-enabled ChatGPT connection can subscribe to events, receive wakes or change the thread watch list.

Any program on the same computer can claim a loopback address, so approve a pairing code only for a sign-in you started yourself.

**Pausing a client.** Removing a client from `OAUTH_CLIENTS`, or an address from `OAUTH_REDIRECT_URIS`, stops its sign-ins, codes, new tokens and tool calls while it is off. Put the setting back and connections approved earlier work again without a new approval.

**Ending a connection.** Open `/approve` and use **Revoke…** next to the connection. See [Connections](docs/operations.md#connections-approve).

## Optional read tools

Leave the settings unset to keep the existing catalog. Each setting accepts the lowercase string `"true"`. Refresh the client's tool list after deployment. These reads need no new credentials. On older installations, catch-up and resumable reports need the read positions table.

- `CAPY_WORK_OVERVIEW_ENABLED` adds `bridge_attention_inbox`, `bridge_recent_messages`, `bridge_thread_progress` and `bridge_work_preflight` to both clients. A progress request opens one short Capy stream. It does not subscribe to events or turn on notifications.
- `CAPY_REPORTS_ENABLED` works independently. Reports use the existing usage scope when available. Leave usage off to omit charges. Review the [GitHub disclosure](docs/reports.md#check-delivery) and your privacy notice before enabling reports. No GitHub secret or database migration is needed.
- `CAPY_REPORT_CACHE_ENABLED` lets a report caller opt in to encrypted progress. Apply `migrations/0010-read-positions.sql` if the existing database lacks that table. Confirm the encryption key and update the privacy notice first. Without `resume: true` the report does not use the store.
- `bridge_doctor` is available to read-only connections and when work overview or reports are on. It checks the effective tool list, version, project access and configured storage. See [operations](docs/operations.md#is-it-working).
- `CAPY_CATCH_UP_ENABLED` adds `since` and `includeEvidence` to the inbox. With reports enabled, `includeReport` adds a weekly sample to the inbox. On an existing database, follow [Upgrading](docs/operations.md#upgrading) and apply `migrations/0010-read-positions.sql` before turning this on. A fresh `schema.sql` already includes it. Review the [storage limits](SECURITY.md) and update the privacy notice. The inbox uses the existing usage scope and never enables billing access.
- `RESOURCE_PLANNING_ENABLED` adds the cloud workload input to preflight and enables the standalone planner. Preflight can only read included minutes when this same connection already has `capy_usage_balance`. Leave usage and fleet scope unchanged if the profile should not see them.
- `CAPY_DOCK_READS_ENABLED` makes `capy_docks_list` available by itself. It also adds the Dock input to preflight when both tools are enabled. A profile limited to named projects gets neither Dock lookup. A Dock and a cloud plan are separate alternatives. Compare them with separate calls.

See the [guide](docs/guide.md#optional-read-tools) for examples and [operations](docs/operations.md#read-limits) for budgets and partial results.

## Choosing where work runs

By default Capy chooses where a new thread runs. To let approved clients choose, set `"CAPY_EXECUTION_TARGETS_ENABLED": "true"`, deploy again and refresh the client's tool list.

An unrestricted connection can list organization docks, their availability and pools with either machine selection or Dock reads enabled. With both settings off, `capy_docks_list` is unavailable. It cannot discover paired devices. Project-limited connections cannot list docks or choose a target, even if a permitted read includes a dock id. Capy's own access checks still apply.

For a new thread, add **one** of these fields to `capy_thread_create`, or leave both out to let Capy choose.

| Destination | Example field |
|---|---|
| Dock or pool from `capy_docks_list` | `"dock": "dock_example"` |
| Paired device with a known id | `"device": {"deviceId": "device_example", "workspace": {"kind": "worktree"}}` |

Replace the example id with the one you chose. For a linked workspace, use `"kind": "linked"` and supply `root`. Work on a paired device can use the local account's files and credentials, so confirm the destination and workspace before starting.

Changing an existing automation's `dock` also requires `capy_automation_update` in `CAPY_OPTIONAL_WRITES`. Leave that write off unless you want clients to change future runs.

## Choosing a model and machine size

By default `capy_thread_create` has no `model` or `machineSize` field. A new thread runs on the key's default model and the project's machine size. Both choices can cost more (a model billed to Capy credits, or a larger machine up to `bigguy`), so they are offered only when you set `CAPY_THREAD_CHOICE_ENABLED`:

- `"true"` offers both fields to every profile, including project-limited profiles and service users.
- A JSON array of profile ids, such as `["wren", "bolt"]`, offers them only to those profiles. A single-key install without `BRIDGE_IDENTITIES_JSON` is the profile `legacy`.

Any other value, including `"TRUE"`, a JSON object or invalid JSON, leaves the choice off. With the choice on, a requested model is checked against `capy_models_list` for the same key before anything is created. This setting is separate from `CAPY_EXECUTION_TARGETS_ENABLED`. Capy's own plan limits still apply.

## Code reviews

Hitch does not start Capy code reviews. Start a review in Capy itself, from the pull request. Hitch can read a pull request's existing review rounds, and can triage findings if you add `capy_review_update_finding_statuses` to `CAPY_OPTIONAL_WRITES`.

A review can use your plan's review allowance or credits, so approve each one yourself for that exact pull request and commit when it runs. A Worker setting does not count as that approval. Whether an MCP client asks for confirmation is up to the client; Hitch cannot require it.

## Wakes (optional)

Wakes require a write-enabled Worker and a write-enabled ChatGPT connection. Read-only mode pauses the scheduled handler.

A wake is a signed notification that prompts a subscribed host to re-read Capy. It is never an instruction. With wakes on, the Worker scans Capy once a minute and posts a wake when an issue the profile is involved in changes, or when the profile is tagged in a watched thread.

This is a separate decision from everything above, and it is unverified in ordinary chats. A compatible host has been seen accepting the signed request with HTTP 2xx. An ordinary ChatGPT chat has not been seen taking a turn because of one. Do not rely on it.

1. Set `CALLBACK_HOSTS` to the exact host that should receive wakes. For ChatGPT that is `connectors.api.openai.com`, the address its connector events call back from. It is the value used on the author's own deployments of earlier builds and has not been run with this package. Every other destination stays refused. Once the setting is in place, accepting a subscription posts a signed verification request to that host.
2. Add the cron trigger to `wrangler.jsonc` and deploy again:

   ```jsonc
   "triggers": { "crons": ["* * * * *"] }
   ```

3. Check `/health` and read [Operations](docs/operations.md).

Each run of the trigger starts one pass per enabled profile whose key is set, all in the same invocation. A pass:

- prunes that profile's expired subscriptions and old finished wakes,
- scans Capy with that profile's own key, but only while the profile has a live subscription and Capy has not asked it to pause,
- sends that profile's due wakes,
- records its last run and health.

The first profile's pass also deletes expired sign-ins, tokens and spent refresh tokens for the whole database. `DOT_ROUTING_ENABLED` and `OWNERSHIP_ENABLED` apply to the whole Worker; when set, every profile's pass also runs those passes. One profile's failure is logged and does not stop the others. Running several profiles in one invocation has not been measured against Cloudflare's per-invocation limits.

To turn wakes off again, remove the cron trigger and empty `CALLBACK_HOSTS`.
