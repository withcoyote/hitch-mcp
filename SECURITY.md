# Security

## Reporting a vulnerability

Please report privately, not in a public issue or pull request.

Use GitHub's **Report a vulnerability** button on this repository's Security tab (private vulnerability reporting). The maintainer turns on and checks that feature when publishing the repository. If the button is missing, open an issue that says only that you have a security report, with no details. Include what you did, what happened and the commit you tested. You should get an acknowledgement within seven days. There is no bounty.

Only the latest release is supported.

## Before you run it

- An approved connection makes the Worker call Capy with the agent's API key whenever the client calls a tool. That includes ordinary writes (sending messages, creating and changing issues, starting and interrupting work) in every project the key can reach. Treat it as a write grant, whatever the client's sign-in screen calls it. Your approval at `/approve` is what stands between a caller and that access. Approve only a pairing code you started yourself.
- `/approve` and `/owner/logs`, and `/owner-recovery` when ownership is on, must sit behind a Cloudflare Access application that admits only the owner. The Worker checks the Access token's signature, audience and email, and refuses the request without them.
- The `gateway_log` table behind `/owner/logs` holds fixed labels, profile ids and counts. It never holds a key, token, pairing code, callback address, email or message text. The page escapes every value and changes nothing. Entries are kept 14 days, at most 20,000.
- Client apps are admitted by redirect address. ChatGPT's is admitted by default. Claude's is admitted only when `OAUTH_CLIENTS` names it. Any other must be listed exactly by the operator in `OAUTH_REDIRECT_URIS`. The Worker checks this setting when a sign-in starts, when it continues, at both token exchanges and on every tool call. Removing a client pauses it; what was already approved is not revoked.
- Approval takes two steps. Entering a pairing code at `/approve` only shows the stored request (client app, full callback address, client id, start time, other pending sign-ins). The request is approved only when the owner confirms that same request, with a profile the owner chose.
- The review says whether this browser started the sign-in, based on the sign-in's own host-only `__Host-` cookie, which another site cannot set. In any other browser it shows a phishing warning. The waiting page's link to `/approve?code=…` opens the review only in the browser holding that cookie. Anywhere else it only fills in the code, so someone who sends the link to the owner gains no shortcut. Opening it approves nothing.
- A listed loopback address accepts any port, so any program on that computer can start a sign-in through it. PKCE and the owner's approval of the pairing code stand between that and a connection. The client's self-reported name is never used to decide anything.
- Client registration is open to anyone, as the MCP sign-in flow requires. It is capped but not rate-limited. Anyone who knows the Worker's address can register clients and start sign-ins. Only five sign-ins can be pending at once, so repeated requests can push out a pairing code you have not approved yet. That affects availability only: nothing is approved, and existing connections keep working. If it matters to you, serve the Worker from your own Cloudflare zone and add a rate limiting rule there for `POST /register` and `GET /authorize`. This release does not set one up and has not tested one. Without it the risk remains.
- The Access signing keys are fetched from your team address without following redirects, and used for at most ten minutes. A refused, redirected or empty answer never replaces or extends keys already held. While no current keys are held, `/approve`, `/owner/logs` and `/owner-recovery` refuse everyone.
- Access tokens, refresh tokens and authorization codes are stored only as SHA-256 hashes. The pairing code shown on the sign-in page is stored as shown, for the ten minutes a pending sign-in lasts, so the owner can match it at `/approve`. It is not a credential on its own: it authorises nothing without the owner's Access login and the browser that started the sign-in. Callback signing secrets are stored encrypted under `SUBSCRIPTION_ENCRYPTION_KEY`. Callback addresses are stored in plain text.
- A refresh token used a second time ends that sign-in, and the owner has to approve a new one.
- Notifications go only to hosts listed in `CALLBACK_HOSTS`, over HTTPS, signed. With the setting empty, none are sent.
- The sign-in page and approval form show a notice before approval, with a link to the operator's privacy notice when `PRIVACY_NOTICE_URL` is set. Only a plain https address is linked.
- Never commit a real `wrangler.jsonc`, API key or encryption key. `.gitignore` covers the usual names, but check what you stage anyway.
- The tests use a local stand-in for D1. Behaviour on hosted D1 under concurrent requests is handled by design and has no automated test against the hosted service.
