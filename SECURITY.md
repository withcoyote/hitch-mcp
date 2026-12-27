# Security

## Report a vulnerability

Please report privately, not in a public issue or pull request.

Use GitHub's **Report a vulnerability** button on this repository's Security tab (private vulnerability reporting). The maintainer turns on and checks that feature when publishing the repository. If the button is missing, open an issue that says only that you have a security report, with no details.

Include what you did, what happened and the commit you tested. You should get an acknowledgement within seven days. There is no bounty. Only the latest release is supported.

## What an approval grants

A clone, the CLI package and the fictional demo contain no operator credentials. The CLI uses the key in the environment of the person running it. A hosted connection uses a profile key held in the operator's [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/). A Worker address or pairing code alone cannot authorize a Capy read.

Approve only a sign-in you started. Check the client, access and project scope at `/approve`. A profile can see the projects available to its key, limited further by `project_ids` when set. Use the narrowest key you can. Read-only access can still disclose private conversations, project files and enabled billing data.

- **Read-only** connections cannot send messages, change issues, start or interrupt work, or subscribe to events. A new approval is required for writes. Refreshing a token preserves the original grant.
- **Writes enabled** permits actions such as starting work, interrupting agents and posting messages. This includes older installations with no `HITCH_READ_ONLY` setting.
- **Writes paused** means an existing write grant is restricted by the current Worker setting. Revoke it before turning writes back on if it should stay disabled.

The example uses `HITCH_READ_ONLY="true"`. This limits Hitch. The permissions of the underlying Capy API key stay the same. Keep that key in Worker secrets and protect the owner pages. Versions before 0.3.0 do not enforce read-only grants. Follow the [rollback steps](docs/operations.md#rolling-back) before downgrading.

## How the owner pages are protected

- `/approve`, `/owner/logs` and `/owner-recovery` must sit behind a Cloudflare Access application that admits only the owner. The Worker also checks the Access token itself: its signature, audience and email. It refuses the request without them.
- The Access signing keys are fetched from your team address without following redirects, and used for at most ten minutes. A refused, redirected or empty answer never replaces or extends keys already held. While no current keys are held, all three pages refuse everyone.
- `/owner/logs` escapes every value and changes nothing.

## How a sign-in is approved

- **Clients are admitted by redirect address.** ChatGPT's is admitted by default. Claude's is admitted only when `OAUTH_CLIENTS` names it. Any other must be listed exactly in `OAUTH_REDIRECT_URIS`. The Worker checks this setting when a sign-in starts, when it continues, at both token exchanges and on every tool call. Removing a client pauses it; what was already approved is not revoked. The client's self-reported name is never used to decide anything.
- **Approval takes two steps.** Entering a pairing code at `/approve` only shows the stored request: client app, full callback address, client id, start time and other pending sign-ins. The request is approved only when the owner confirms that same request, with a profile the owner chose.
- **The review says whether this browser opened the sign-in, and always carries the phishing warning.** It knows from the sign-in's own host-only `__Host-` cookie, which another site cannot set. The cookie proves only which browser opened `/authorize`, not who built that link: registration is open, so anyone can send the owner a sign-in link for their own connector. The review therefore never shows this browser as a pass, and always tells the owner not to approve a code or sign-in link someone else sent. The waiting page's link to `/approve?code=…` opens the review only in the browser holding that cookie. Anywhere else it only fills in the code, so someone who sends the link to the owner gains no shortcut. Opening it approves nothing.
- **A listed loopback address accepts any port**, so any program on that computer can start a sign-in through it. PKCE and the owner's approval of the pairing code stand between that and a connection.
- **A refresh token used a second time ends that connection.** The owner has to approve a new sign-in.
- **A privacy notice is shown before approval** on the sign-in page and the approval page, with a link to the operator's notice when `PRIVACY_NOTICE_URL` is set. Only a plain https address is linked.

## What is stored

- Reports read transcripts on request. They do not mark messages read or move the inbox checkpoint. Results and exported files can contain names, identifiers, costs, pull requests and file paths. Keep them private. The public `/demo` and static homepage render the fictional fixture only.
- Report progress requires both `CAPY_REPORT_CACHE_ENABLED="true"` and `resume: true`. D1 stores an opaque key, write and expiry times and an encrypted checkpoint. The checkpoint can include thread and message IDs, timestamps, page cursors, sampling order, tool names and durations, and normalized GitHub pull request links. It excludes message bodies, arguments, commands, tool output and billing amounts. Each record is bound to its key with AES-GCM under `SUBSCRIPTION_ENCRYPTION_KEY`. Lookup keys separate the grant, profile, Capy key, project scope and report window. Hitch checks current project and message access before reusing a transcript. Report progress expires after 14 days. Later saves remove expired rows in batches.
- The CLI saves progress only with `--cache`. It derives separate local encryption and lookup keys from the caller's Capy key. It stores no decryption key. The private directory `~/.hitch-report-cache` holds encrypted records under opaque names. File sizes and times remain visible to the owner. Entries expire after 14 days. A later cache run cleans up expired files. Deleting this directory discards local progress.
- The Worker checks GitHub only for named public repositories supplied in `publicGitHubRepos`. It sends repository and pull request identifiers, commit hashes and deployment IDs to `api.github.com` without credentials. Treat requests in transcripts as untrusted. Only name repositories the user has agreed to disclose. The CLI uses anonymous GitHub reads for `--public-pr` and the signed-in GitHub CLI for `--pr` or `--github`. See [Work reports](docs/reports.md).

- Access tokens, refresh tokens and authorization codes are stored only as SHA-256 hashes.
- The pairing code is stored as shown, for the ten minutes a pending sign-in lasts, so the owner can match it at `/approve`. It is not a credential on its own: it authorises nothing without the owner's Access login and the browser that started the sign-in.
- Callback signing secrets are stored encrypted under `SUBSCRIPTION_ENCRYPTION_KEY`. Callback addresses are stored in plain text.
- The `gateway_log` table behind `/owner/logs` holds fixed labels, profile ids and counts. It never holds a key, token, pairing code, callback address, email or message text. Entries are kept 14 days, at most 20,000. The Worker prunes as it writes, so this holds without the cron trigger.
- The optional recent-message reader keeps up to 256 cursors in Worker memory for ten minutes. With `CAPY_CATCH_UP_ENABLED`, it uses D1 instead. A hashed key separates the grant, profile, credential, project scope, thread and requested window. Message cursors expire after seven days. The time of the last complete check expires after 31 days and is separate for each project filter. Saves remove up to 64 expired entries at a time. Expired positions cannot be used. No transcript text goes into these records. Hitch checks access again before it returns a reply or a report.
- Wakes go only to hosts listed in `CALLBACK_HOSTS`, over HTTPS, signed. With the setting empty, none are sent.

[PRIVACY-NOTICE-TEMPLATE.md](PRIVACY-NOTICE-TEMPLATE.md) lists everything the database and logs hold, for the notice you publish.

## Known limits

- **Registration is open and not rate-limited.** The MCP sign-in flow requires open client registration. It is capped, but anyone who knows the Worker's address can register clients and start sign-ins. Only five sign-ins can be pending at once, so repeated requests can push out a pairing code you have not approved yet. That affects availability only: nothing is approved, and existing connections keep working. If it matters to you, serve the Worker from your own Cloudflare zone and add a rate limiting rule there for `POST /register` and `GET /authorize`. This release does not set one up and has not tested one. Without it the risk remains.
- **Hosted D1 under concurrent requests is untested.** The tests use a local stand-in for D1. Concurrency on hosted D1 is handled by design and has no automated test against the hosted service.
- **Never commit a real `wrangler.jsonc`, API key or encryption key.** `.gitignore` covers common names. The manifest also rejects common settings, key files, caches and private HTML and JSON reports. Check what you stage. A renamed file or pasted secret can evade filename checks. If a key was published, revoke it at the provider. Removing a file cannot recall previous clones.
