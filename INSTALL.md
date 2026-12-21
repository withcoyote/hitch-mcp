# Installing Bridge / Capy

Steps 1 to 3 run on your own machine. Earlier checks covered a Wrangler dry run and a local D1 database. A v0.1.0 test deployment on `workers.dev` with Wrangler 4.172.1 covered D1, secrets, Access, health checks and Claude sign-in through the earlier one-step approval page. That Worker had no Capy key, and the test did not cover step 4, live Capy calls, ChatGPT or the current two-step approval. [Verification](docs/VERIFICATION.md) lists the evidence by revision.

## 1. Get the tools

- Node.js 22.13 or newer (tested with 22.23.4).
- Wrangler, Cloudflare's command-line tool. Run the pinned version through `npx` so nothing is installed globally:

```sh
npx --yes wrangler@4.172.1 --version
```

Every Wrangler command below is written as `npx wrangler@4.172.1 ...`.

## 2. Build and test

```sh
npm ci --ignore-scripts
npm run verify -- --fetch          # or: npm run verify -- --openapi /path/to/openapi.json
```

This checks the tracked source manifest, qualifies the contract, runs the tests, builds `dist/worker.js` and sends that bundle synthetic requests. It runs locally or in a development workspace, with no GitHub Actions runner or provider credentials. Once the contract exists, `npm run verify` reuses it without downloading anything. [Verification](docs/VERIFICATION.md) describes the scope and runtime requirements.

To rebuild offline later, keep the verified download in an existing private folder outside the checkout:

```sh
npm run contract -- --fetch --save-openapi /private/build-inputs/capy-2026-12-19.json
# Later, verify and build this same Git revision:
npm run verify -- --openapi /private/build-inputs/capy-2026-12-19.json
```

Use your own path. The copy is written only after both fingerprints pass. It gets owner-only permissions where the system supports them, and it never overwrites an existing file. Saving it makes no extra network request, and a build from it does not contact Capy. Back it up together with the Git revision and lockfile. Do not commit or publish it.

### The contract step

The Worker's Capy tools are built from Capy's published API description. The description belongs to Capy, so it is not in this repository; you get it yourself.

- `npm run contract -- --fetch` downloads it from `https://docs.capy.ai/openapi.json`. It runs only when you type it. None of this project's own install, test or build scripts fetch the description. Dependencies such as esbuild have their own install scripts, which `npm ci --ignore-scripts` skips. The download is one request to that address. It sends no key or cookie, follows no redirect, and stops at 4 MB or 30 seconds. Read Capy's terms first; this project gives you no rights in that document.
- `npm run contract -- --openapi <file>` reads a copy you already have. It must be a regular file. Keep it outside this folder. `.gitignore` also covers `openapi*.json` in case one lands here.
- Add `--save-openapi <file>` to `--fetch` to keep the exact verified source for later builds. The destination must be outside this checkout, also when a parent folder is a symbolic link, and its folder must already exist. This keeps your own ability to rebuild. It does not give future new installers a permanent public source.
- Either way, the description's SHA-256 is checked against the one this release was qualified with before it is parsed, and the generated `contracts/contract.json` is checked too. The file stays on your machine, readable only by your user, and git ignores it.
- **If the check fails**, Capy has published a newer description than this release knows. Nothing is written, and `npm test` and `npm run build` refuse to run, so a mismatch never produces a Worker. Do not edit the hash. Use a copy of the pinned description if you have one, or wait for a release qualified against the new one. See [contracts/PROVENANCE.md](contracts/PROVENANCE.md).

## 3. Create your configuration file

```sh
cp wrangler.example.jsonc wrangler.jsonc
```

Every later Wrangler command reads `wrangler.jsonc`, so this step is required. Git ignores it, along with `wrangler.json`, `.dev.vars` and `.dev.vars.<env>`. You replace its example values in steps 5 to 7.

### Try it locally (optional)

```sh
npx wrangler@4.172.1 deploy --dry-run --outdir .wrangler/dry-run
npx wrangler@4.172.1 d1 execute coyote-bridge-capy-example --local --file=schema.sql
```

The first command bundles the Worker without contacting Cloudflare. The second creates the whole schema in a local database under `.wrangler/`, using the example database name still in your `wrangler.jsonc`. Git ignores both outputs.

## 4. Find the agent's Capy user id (not yet verified on a live account)

`ACTOR_ID` is the Capy user id of the account the API key belongs to. List the users the key can see and take that account's `id`:

```sh
curl -sS -H "Authorization: Bearer $CAPY_API_KEY" https://api.capy.ai/api/v1/users
```

Keep the key in an environment variable for this one command. Do not paste it into a file.

## 5. Create the database

```sh
npx wrangler@4.172.1 login
npx wrangler@4.172.1 d1 create coyote-bridge-capy
```

If you have more than one Cloudflare account, Wrangler asks which to use. Pick the same one every time. After creating the database, Wrangler offers to add it to your configuration file. **Answer no.** Its snippet names the binding after the database, and this Worker needs the binding to stay `DB`, as in the example.

Copy only the printed `database_id` into `wrangler.jsonc`, along with your own names for the Worker and database. Then create the schema:

```sh
npx wrangler@4.172.1 d1 execute coyote-bridge-capy --remote --file=schema.sql
```

`schema.sql` is the whole schema for a new install. The other `.sql` files and `migrations/` are for databases made by earlier builds and for features that are off. Do not apply them.

## 6. Protect the approval page

Creating this application has been tested on a live account. Owner sign-in through it was tested once, on a v0.1.0 test deployment with Claude as the client.

In the Cloudflare dashboard, open **Zero Trust**, then **Access controls**, then **Applications**. (Older dashboards call this Zero Trust, Access, Applications.)

1. Choose **Create new application**, then **Self-hosted and private**, and continue.
2. Under Public hostnames, the form has separate subdomain, domain and path fields. If your `workers.dev` domain is hard to pick there, choose **Switch to custom input** and type the whole address in one field: `<your worker address>/approve`, without `https://`. Choose **Add public hostname** and add `<your worker address>/owner/logs` the same way. If you will use `OWNERSHIP_ENABLED`, add `<your worker address>/owner-recovery` too. One application, one policy and one AUD tag then cover every owner page. Add no other path. `/mcp`, `/register`, `/authorize`, `/token` and `/health` must stay outside Access.
3. Under Access policies, choose **Create new policy**. Name it, leave the action as **Allow**, set the selector to **Emails** and enter your own email address. Add nothing else and save. The policy is attached to the application.
4. Name the application and choose **Create**.
5. Open the application again. On its **Additional settings** tab, choose **AUD tag** and copy the Application Audience (AUD) Tag.

Put that tag in `ACCESS_AUD`, your team address `https://<team>.cloudflareaccess.com` in `ACCESS_TEAM_DOMAIN`, and the email from the policy in `OWNER_EMAIL`. Once the application exists, opening `/approve` sends the browser to your team address. Without these three settings the Worker refuses every approval.

You can create the application before the Worker is deployed; you only need its address. After step 8, opening `https://<your worker address>/approve` in a browser should send you to your Access login, while `/health` still answers directly. `/owner/logs` should behave the same way, and so should `/owner-recovery` with ownership on. If either shows a refusal with "No Access sign-in reached the bridge", that path is missing from the application.

## 7. Fill in the settings and secrets

Replace every example value in `wrangler.jsonc` (see Settings below). Leave `CALLBACK_HOSTS` empty. Then set the two secrets; each command prompts for the value. The Worker does not exist yet, so the first command asks whether to create one with that name and add the secret to it. Answer yes. Step 8 deploys the code to it.

Check that both were stored before you go on: `npx wrangler@4.172.1 secret list` should name both. In one test run these commands failed with a Cloudflare error before the first deploy and stored nothing. If either is missing, or `/health` in step 8 answers 503 with `no_enabled_identity`, run the two `secret put` commands again after deploying.

```sh
npx wrangler@4.172.1 secret put CAPY_API_KEY
openssl rand -base64 32      # copy the output
npx wrangler@4.172.1 secret put SUBSCRIPTION_ENCRYPTION_KEY
```

## 8. Deploy and check

```sh
npx wrangler@4.172.1 deploy
curl -sS https://<your worker address>/health
```

`deploy` prints your Worker's address. The example configuration sets `"preview_urls": false`, which turns off Cloudflare's preview addresses for the Worker's versions. With them on, every uploaded version stays reachable at its own address, including versions from before a security fix. The example does not set `workers_dev`, so Wrangler warns that it is on by default and serves the Worker at its `workers.dev` address. A `wrangler.jsonc` made from an earlier example lacks `preview_urls`. Add `"preview_urls": false` to it and deploy again.

`/health` answers `{"service":"capy-wake-bridge","status":"ok","problems":[]}`. The service name is an internal identifier and is the same for every install. With no cron trigger nothing is scanned or sent, but a tool call from an approved connection still calls Capy with the agent's key.

## Settings

| Name | Kind | Value |
|---|---|---|
| `DB` | D1 database | this agent's own database |
| `TARGET` | text | the agent's name in event subscriptions: a lowercase letter first, then lowercase letters, digits, `_` or `-`, at most 32 characters. Choose it once; see below |
| `ACTOR_ID` | text | the agent's Capy user id |
| `ACTOR_KIND` | text, optional | `user` (the default) when the key belongs to a Capy member, `service` when it belongs to a Capy service user. See [Service users](#service-users) |
| `CALLBACK_HOSTS` | text | comma-separated hosts that may receive notifications; empty accepts none |
| `ACCESS_TEAM_DOMAIN` | text | your Access address, `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | text | the audience tag of the Access application that covers `/approve` and `/owner/logs` (and `/owner-recovery` when ownership is on) |
| `OWNER_EMAIL` | text | the only login that may approve a connection |
| `CAPY_API_KEY` | secret | the agent's Capy API key. Every approved connection reads and writes with it, in **every project it can reach**. The default install has no narrower project limit |
| `SUBSCRIPTION_ENCRYPTION_KEY` | secret | 32 random bytes, base64 (`openssl rand -base64 32`) |

Never put the two secrets in a configuration file.

### Choosing `TARGET`

`TARGET` is part of the identity of every notification the Worker sends, and the Worker uses it to recognise notifications it has already sent. **Do not rename it on a running install.** The Worker would treat past events as new. A value outside the pattern disables the Worker (`/health` answers 503); it never falls back to another name.

## Before you connect anyone

Publish a privacy notice **first**. Set `PRIVACY_NOTICE_URL` and `OPERATOR_CONTACT` before you add the connector to any client. The sign-in page and the approval form show a short notice before anything is approved, with your link once it is set. Adding the connector already stores the client app's registration and a pending sign-in request before that page appears, so the notice has to be published beforehand. The template lists what this release stores and logs. Read [ACCEPTABLE-USE.md](ACCEPTABLE-USE.md).

`POST /register` and `GET /authorize` are public. They are capped but not rate-limited. If you serve the Worker from your own Cloudflare zone, consider a rate limiting rule for those two paths; see [SECURITY.md](SECURITY.md). This is optional and untested here.

Keep the defaults: the D1 database private, secrets only as Worker secrets, `/approve` and `/owner/logs` (and `/owner-recovery`, with ownership on) behind Access, no schedule and no callback host. The only log page is `/owner/logs`, behind Access. Do not add a public one.

## Connecting ChatGPT

Live reads have been checked through an existing approved connection on a reviewed public build. The current two-step sign-in is covered by local tests; a fresh ChatGPT sign-in still needs a hosted check. See [Verification](docs/VERIFICATION.md).

1. In ChatGPT, add a connector with the address `https://<your worker>/mcp`.
2. ChatGPT opens the Worker's sign-in page. It shows a pairing code and a button, **I'm the owner, review and approve**.
3. Press the button and sign in through Access as `OWNER_EMAIL` if asked. Check the app and connector on the review page. On a Worker with [several agents](#one-gateway-for-several-agents), choose which connection it gets. Then approve, and the page takes you back to ChatGPT. To approve from another device, open `https://<your worker>/approve` there and enter the code. Approve only a sign-in you just started yourself.
4. Ask the assistant to list your Capy projects.

Approving gives that connection ordinary Capy writes as well as reads, with the installed key's reach. Treat it as a write grant, whatever label the client shows.

## Owner logs

`/owner/logs` is a read-only page for the owner, behind the same Access application as `/approve`. It shows:

- each profile's health, last scan, waiting wakes and any Capy pause;
- writes whose answer was lost (uncertain) or that got no answer within two minutes (stuck);
- a log of wakes (delivered, retrying, refused, failed, held, dropped), scans that woke something or failed, Capy errors and pauses, sign-in approvals and revokes, owner decisions on uncertain writes, and health changes.

Filter the log by profile, kind, status and time. It lists newest first, 50 to a page. Entries hold fixed labels, profile ids and counts. They never hold a key, token, pairing code, callback address or message text. The scheduled run deletes entries after 14 days and keeps at most 20,000. A database created before this version needs `migrations/0007-gateway-log.sql`. Scans and wakes are recorded only while the cron trigger runs.

## Optional settings, all off unless set

| Setting | Effect |
|---|---|
| `PRIVACY_NOTICE_URL` | the https address of your privacy notice, linked from the sign-in page and the approval form. Unset, those pages say no notice was published. See [PRIVACY-NOTICE-TEMPLATE.md](PRIVACY-NOTICE-TEMPLATE.md) |
| `OPERATOR_CONTACT` | a name or address shown on those pages as the operator, at most 200 characters |
| `BRIDGE_PROFILE_NAME` | the name the agent's messages are labelled with; default is `TARGET` with a capital letter |
| `BRIDGE_PROFILE_NICKNAME` | a short name shown after that name on the sign-in and approval pages and in `bridge_profile`. Anyone who starts a sign-in sees it, so put nothing private in it. Single-key Workers only; with `BRIDGE_IDENTITIES_JSON`, each profile's `nickname` is used instead |
| `CAPY_OPTIONAL_WRITES` | names of newer Capy write tools to list; default none |
| `CAPY_EXECUTION_TARGETS_ENABLED` | set to the string `"true"` to let approved clients [choose where work runs](#choosing-where-work-runs). Off by default |
| `CAPY_THREAD_CHOICE_ENABLED` | lets `capy_thread_create` [choose a model and cloud machine size](#choosing-a-model-and-machine-size). `"true"` allows every profile; a JSON array of profile IDs, such as `["legacy", "kiwi_crew"]`, allows only those. Off by default |
| `CAPY_USAGE_ENABLED`, `RESOURCE_PLANNING_ENABLED`, `BRIDGE_PROFILE_ENABLED` | extra read-only tools; default off |
| `OAUTH_CLIENTS` | which built-in client apps may sign in: `chatgpt`, `claude` or both, comma-separated. Unset or blank means ChatGPT only, which is how the example ships; set `chatgpt,claude` to admit Claude. An unknown name switches sign-in off for everyone |
| `OAUTH_REDIRECT_URIS` | extra sign-in redirect addresses you admit for another MCP client; default none. See Claude and other MCP clients below |

`BRIDGE_IDENTITIES_JSON` is opt-in and was not part of v0.1. It serves several agents from one Worker, and you pick the agent for each connection when you approve it. See [One gateway for several agents](#one-gateway-for-several-agents).

`DOT_ROUTING_ENABLED`, `OWNERSHIP_ENABLED`, `CONTINUITY_ENABLED`, `CONTINUITY_V2_WRITES_ENABLED`, `CREW_CONNECTION_DELEGATION_ENABLED` and `WORKSPACE_AGENTS_JSON` turn on features that are not part of v0.1. Leave them unset. With `DOT_ROUTING_ENABLED` on, setting `CREW_RENEW_ON_SUBSCRIBE` to `"true"` also extends a crew worker's registration to a full worker lifetime each time it subscribes to wakes. If it is unset, a subscription never outlives the worker's current registration.

## Choosing where work runs

By default Capy chooses where a new thread runs. When execution targets are explicitly enabled on an unrestricted connection, `capy_docks_list` shows organization docks, their availability and any pools. Otherwise the tool is not offered and cannot be called. It cannot discover paired devices. Project-limited connections cannot list docks or select targets, even if a permitted read includes a dock ID.

To allow selection, set `"CAPY_EXECUTION_TARGETS_ENABLED": "true"` under `vars` in `wrangler.jsonc`, redeploy and refresh the client's tool list. Work on a paired device can use the local account's files and credentials, so confirm the destination and workspace before starting.

For a new thread, add **one** of these fields to `capy_thread_create`, or leave both out to let Capy choose.

| Destination | Example field |
| --- | --- |
| Dock or pool from `capy_docks_list` | `"dock": "dock_example"` |
| Paired device with a known ID | `"device": {"deviceId": "device_example", "workspace": {"kind": "worktree"}}` |

Replace the example ID with the one you chose. For a linked workspace, use `"kind": "linked"` and supply `root`. Connections the bridge limits to specific projects cannot select a machine. Capy's own access checks still apply.

Changing an existing automation's `dock` also requires `capy_automation_update` in `CAPY_OPTIONAL_WRITES`. Leave that write off unless you want clients to change future runs.

## Choosing a model and machine size

By default `capy_thread_create` has no `model` or `machineSize` field. A new thread runs on the key's default model and the project's machine size. Both choices can cost more (a model billed to Capy credits, or a larger machine up to `bigguy`), so they are offered only when you set `CAPY_THREAD_CHOICE_ENABLED`:

- `"true"` offers both fields to every profile, including project-limited profiles and Capy service users.
- A JSON array of profile IDs from `BRIDGE_IDENTITIES_JSON` offers them only to those profiles. A single-key install without `BRIDGE_IDENTITIES_JSON` is the profile `legacy`.

Any other value, including `"TRUE"`, a JSON object or invalid JSON, leaves the choice off. With the choice on, a requested model is checked against `capy_models_list` for the same key before anything is created. Redeploy and refresh the client's tool list after changing the setting. This setting is separate from `CAPY_EXECUTION_TARGETS_ENABLED`, which picks a dock or paired device. Capy's own plan limits still apply.

## Code reviews

The bridge does not start Capy code reviews. Start a review in Capy itself, from the pull request. The bridge can read a pull request's existing review rounds, and can triage findings if you allow that in `CAPY_OPTIONAL_WRITES`.

A review can use your plan's review allowance or credits, so approve each one yourself for that exact pull request and commit when it runs. A Worker setting does not count as that approval. Whether an MCP client asks for confirmation is up to the client; the bridge cannot require it.

## Claude and other MCP clients

The Worker accepts sign-ins only from client apps whose redirect address it recognises. As shipped, only ChatGPT may sign in. To admit Claude (`claude.ai`) as well, uncomment the `OAUTH_CLIENTS` line in your `wrangler.jsonc` so it reads `"OAUTH_CLIENTS": "chatgpt,claude"`, add the comma the line before it then needs, and deploy again. A Worker with no `OAUTH_CLIENTS` setting admits ChatGPT alone, so upgrading an existing install changes nothing until you add it.

ChatGPT, and Claude since 10 December 2026, have been used with the author's own deployment of an earlier build of this code. Claude sign-in was also verified on a v0.1.0 test deployment; a Capy read was not tested. See [Verification](docs/VERIFICATION.md).

To admit another standards-following remote MCP client, list its exact OAuth redirect address in `OAUTH_REDIRECT_URIS`, comma-separated, at most eight:

- A hosted client: its full `https://` address on a named host, with no port, query or fragment (not even a trailing `?` or `#`). Only that exact address is accepted. There are no wildcards.
- A desktop client that listens on your own machine: `http://127.0.0.1/<path>` or `http://[::1]/<path>`, written without a port. Any port except 0 is then accepted on that address and path, because these clients pick a port when they start. The name `localhost` is not accepted; use the address. No desktop client has been tried, so treat this as untested.

Take the address from the client's documentation, or from the error it shows when sign-in is refused. An entry the Worker cannot accept, or one on a built-in app's host, switches sign-in off for every client until you fix it. A typing mistake therefore cannot widen access.

Removing an app from `OAUTH_CLIENTS`, or an address from `OAUTH_REDIRECT_URIS`, stops its sign-ins, codes, new tokens and tool calls while it is off. This only pauses it. Put the setting back and connections approved earlier work again without a new approval.

To end a connection for good, open `/approve`. Below the approval form it lists every connection that still holds a live token, with its profile, app and dates. Each has a Revoke button with a confirmation step. Revoking deletes that connection's tokens, and the app then needs a new approval. You can still delete rows from the `oauth_tokens` table by hand to disconnect everything at once.

You still approve every connection, from any client, with a pairing code behind Access, and each gets the same Capy access as any other. Claude and clients admitted by address get the Capy tools only. Event subscriptions, notifications and changes to the thread watch list stay with ChatGPT.

When you enter a pairing code, or follow the waiting page's button, the approval page shows the request behind it: client app, ChatGPT connector id or callback address, start time and how many other sign-ins are waiting, with the full callback address and client id under Technical details. Nothing is approved until you confirm there. The page also says whether the sign-in started in the browser you are using. The button opens the review directly only in that browser; anywhere else it only fills in the code. Check the details against the sign-in you started. Any program on the same computer can claim a loopback address, so approve a pairing code only for a sign-in you started yourself.

## One gateway for several agents

One Worker can serve several Capy agents, each with its own Capy API key, so every client connects to one address instead of one per agent. This is opt-in. Local tests with synthetic data cover it. It has not been deployed or used with a live Capy account or client.

### Settings

Set `BRIDGE_IDENTITIES_JSON` under `vars` to one profile per agent. Every value below is an example. Write the object as one JSON string. In `wrangler.jsonc` that means one line, with each `"` inside it written `\"`.

```json
{
  "juno":   { "name": "Juno",   "credential_binding": "JUNO_CAPY_API_KEY",   "actor_id": "user_EXAMPLE_JUNO",   "target": "juno",   "project_ids": "*", "enabled": true },
  "willow": { "name": "Willow", "nickname": "Wil", "credential_binding": "WILLOW_CAPY_API_KEY", "actor_id": "user_EXAMPLE_WILLOW", "target": "willow",
              "project_ids": ["project_EXAMPLE_ONE", "project_EXAMPLE_TWO"], "enabled": true }
}
```

- The key (`juno`, `willow`) is the profile id: a lowercase letter first, then lowercase letters, digits or `_`, at most 48 characters in all. It is stored with every approved connection, so do not rename it once connections exist.
- `name`, and the optional `nickname`, are what the sign-in page and the approval page show. Anyone who starts a sign-in sees them, so put nothing private in them. A `name` (and `BRIDGE_PROFILE_NAME` on a single-agent install) may not contain `]`, because it goes into the `[Name · assistant]` label on the agent's messages. Such a name makes the whole setting invalid.
- `credential_binding` names the Worker secret that holds that agent's Capy API key: an uppercase letter first, then uppercase letters, digits and `_`, at most 64 characters. It cannot be one of the Worker's own setting names: `DB`, `TARGET`, `ACTOR_ID`, `ACTOR_KIND`, `IDENTITY_ID`, `BRIDGE_IDENTITIES_JSON`, `CAPY_PROJECT_IDS`, `OWNERSHIP_IDENTITY_ID`, `OWNERSHIP_NAMESPACE`, `CAPY_USAGE_SCOPE_JSON`, `SUBSCRIPTION_ENCRYPTION_KEY`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OWNER_EMAIL`, `CALLBACK_HOSTS`, `WORKSPACE_AGENT_TOKEN`, `WORKSPACE_AGENTS_JSON`, `BRIDGE_PROFILE_ENABLED`, `BRIDGE_PROFILE_NAME`, `BRIDGE_PROFILE_NAMESPACE`, `BRIDGE_PROFILE_NICKNAME`, `CAPY_EXECUTION_TARGETS_ENABLED`, `CAPY_OPTIONAL_WRITES`, `CAPY_THREAD_CHOICE_ENABLED`, `CAPY_USAGE_ENABLED`, `CONTINUITY_ENABLED`, `CONTINUITY_V2_WRITES_ENABLED`, `CREW_CONNECTION_DELEGATION_ENABLED`, `CREW_RENEW_ON_SUBSCRIBE`, `DOT_ROUTING_ENABLED`, `OAUTH_CLIENTS`, `OAUTH_REDIRECT_URIS`, `OPERATOR_CONTACT`, `OWNERSHIP_ENABLED`, `PRIVACY_NOTICE_URL` or `RESOURCE_PLANNING_ENABLED`. Such a name makes the whole setting invalid. Store each key as its own secret, never in the file: `npx wrangler@4.172.1 secret put JUNO_CAPY_API_KEY`, then the same for `WILLOW_CAPY_API_KEY`. A connection only ever receives its own profile's key.
- `actor_id` is that agent's Capy user id and `target` its name in event subscriptions, with the same rules as `ACTOR_ID` and `TARGET` above. When you move an agent from its own Worker, reuse that Worker's values.
- `actor_kind` is optional: `"user"` (the default) when the key belongs to a Capy member, or `"service"` when it belongs to a Capy service user. Any other value switches every profile off. See [Service users](#service-users).
- `project_ids` is `"*"` for every project the key can reach, or a list of up to 16 project ids that this agent's connections are limited to.
- `enabled: false` hides a profile from both pages and pauses its connections. A profile whose secret is missing cannot be chosen or used either, and `/health` reports it.

You can have at most eight profiles. A profile with a misspelled field, or a malformed setting, switches every profile off (`/health` answers 503); the Worker does not guess. `SUBSCRIPTION_ENCRYPTION_KEY` and the Access settings are shared by every profile.

### Signing in

You choose the connection when you approve. The person signing in does not. The sign-in page shows the pairing code straight away, whatever profiles are configured. The review page on `/approve` has a **Connect as** list of every enabled profile with its reach (all projects, or how many approved projects). With several profiles nothing is preselected, and you must pick one to approve.

A client may ask for a profile with a `profile` parameter on `/authorize`. If it names an enabled profile, that profile is stored with the sign-in and shown on its waiting page ("You asked to connect as Willow"). In your list it is preselected and marked *(requested)*, with a note that the sign-in chose it, not you. A name that matches no enabled profile is ignored. Keys never appear on any page. Nothing is connected until you approve.

The owner page at `/approve` lists every enabled profile with its kind (member or service user) and reach, and under each one the connections that can still use the bridge. Each connection has a **Revoke…** button that shows it again before revoking.

This version adds a column to the database. A new install gets it from `schema.sql`. Every existing database, including a legacy install with no `BRIDGE_IDENTITIES_JSON`, needs `migrations/0004-requested-identity.sql` once, **before** you deploy this version. Without it both `/authorize` and `/approve` fail, so no sign-in can start or be approved. `migrations/0005-indexes.sql` is optional. It adds two read indexes that a new install already has, and it is safe to apply at any time and to run again. See [docs/MIGRATIONS.md](docs/MIGRATIONS.md).

Apply `migrations/0006-bridge-posts.sql` once as well (`npx wrangler@4.172.1 d1 execute <DB> --remote --file migrations/0006-bridge-posts.sql`), before or after deploying. It adds the `bridge_posts` table, where the Worker records the thread messages its profiles post. With it, the bridge's own posts no longer wake a watched thread or come back to an owner as work feedback. Until you apply it, sends still work (each logs `bridge_post_unrecorded`) and every thread message wakes as before. It is safe to run again. New installs get the table from `schema.sql`.

Apply `migrations/0007-gateway-log.sql` once too (`npx wrangler@4.172.1 d1 execute <DB> --remote --file migrations/0007-gateway-log.sql`), before or after deploying. It adds the `gateway_log` table behind [Owner logs](#owner-logs). Until it is applied the bridge works as before and `/owner/logs` says no log exists yet. It is safe to run again. New installs get the table from `schema.sql`.

### Service users

A profile can run on a Capy service user's key instead of a member's. A service user has no login or email, so several agents (for example one for Claude in Duet and one for Claude chat) can each have their own name in Capy without a new paid account. Local tests with synthetic data cover this. It has not been tried with a live service user.

1. In Capy, under **Settings > API**, create one service user per agent, with role `read_write`, only the projects it needs, and a monthly spend cap if you want one. Each service user is one identity. Two keys on the same service user act as the same agent, so make a separate service user for each agent you want to tell apart.
2. Create a key for it in the same place and store it as the profile's Worker secret, never in a file.
3. If the agent should run models that Capy bills per seat, such as Claude or Codex, give the service user a member's subscription in Capy.
4. Add the profile with `"actor_kind": "service"` and the service user's id as `actor_id`. Capy's user list shows members only. Capy reports a service user's issue activity with the kind `user` and an id that starts with `service_`, so read the id from the author of an issue comment its key posted.

How a service-user profile differs:

- The bridge recognises its own issue comments and changes by the configured id, which Capy reports with the kind `user`. A `service` kind is accepted too, for a service-user profile only. A member profile never matches it.
- It sees only threads that are shared with it.
- Capy assigns issues to members and threads, and tracks mentions of members only. A service-user profile therefore does not scan for issues assigned to it or mentioning it, and gets no issue notifications of its own. To hand it an issue, assign the issue to a member and add a label the agent checks, or have the agent start a thread for the work.
- The sign-in page and `/approve` work the same way as for any other profile.

### Moving from one Worker per agent to one Worker

Keep the old Workers running until the last step.

1. Create a new D1 database for the new Worker and run `schema.sql` on it (steps 4 and 5). Do not copy the old databases into it.
2. Fill in its `wrangler.jsonc` as in step 7, with `BRIDGE_IDENTITIES_JSON` holding one profile per old Worker (its `TARGET`, `ACTOR_ID` and Capy key). Set each agent's key as its own secret, and a new `SUBSCRIPTION_ENCRYPTION_KEY`.
3. Put the new Worker's `/approve` and `/owner/logs`, and `/owner-recovery` if ownership is on, behind Access (step 6). Deploy and check `/health`.
4. In each client (ChatGPT, Claude), add a connector with the new Worker's `/mcp` address. Press the sign-in page's button, choose the agent under **Connect as** on the new `/approve` and approve it. Repeat for each agent you use from that client.
5. Check reads through each new connection, for example by listing Capy projects. An agent limited by `project_ids` should see only its own projects.
6. Only after the owner confirms every connection works, remove the old connectors from the clients. Then delete the old Workers and, when no longer needed, their D1 databases and secrets.

Connections, thread watches, event subscriptions and pending notifications live in each old Worker's own database. They are not copied, and they stop when that Worker is deleted. Set up watches and subscriptions again through the new connections.

**Schedule.** This repository's example has no cron trigger, so nothing is scanned or sent. If you add one (see Notifications below), each run of the single trigger starts one pass per enabled profile whose key secret is set, all at once in the same invocation. A disabled or keyless profile gets no pass. Each pass:

- prunes that profile's expired subscriptions and old finished notifications,
- scans Capy with that profile's own key, but only when the profile has live subscriptions and Capy has not asked it to pause,
- sends that profile's due notifications,
- records its last run and health.

The first profile's pass also deletes expired sign-ins, tokens and spent refresh tokens for the whole database. `DOT_ROUTING_ENABLED` and `OWNERSHIP_ENABLED` apply to the whole Worker. When set, every profile's pass also runs those passes for that profile and shares the database-wide clean-up. One profile's failure is logged and does not stop the others. Add one trigger to the new Worker, not one per agent. If the old Workers had their own per-minute triggers, their schedules end with them, and nothing they had queued is carried over. Running several agents in one invocation has not been measured against Cloudflare's per-invocation limits.

## Notifications (optional, and unverified in ordinary chats)

This is a separate decision. The Worker can scan Capy once a minute and post a signed notification to a subscribed host when an issue the agent is involved in changes, or when the agent is tagged in a watched thread. A notification only prompts the host to re-read Capy. It is never an instruction.

A compatible host has been seen accepting the signed request with HTTP 2xx. An ordinary ChatGPT chat has not been seen taking a turn because of one. Do not rely on it.

1. Set `CALLBACK_HOSTS` to the exact host that should receive notifications. For ChatGPT that is `connectors.api.openai.com`, the address its connector events call back from. It is the value used on the author's own deployments of earlier builds and has not been run with this package. Every other destination stays refused, and with the setting empty nothing is sent. Once it is set, accepting a subscription posts a signed verification request to that host.
2. Add the cron trigger `* * * * *`.
3. Check `/health` and read [docs/RECOVERY.md](docs/RECOVERY.md).

To turn notifications off again, remove the cron trigger and empty `CALLBACK_HOSTS`.
