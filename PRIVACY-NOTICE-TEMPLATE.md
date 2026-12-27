# Privacy notice template

A template for the person who runs a deployment (the operator). Fill in the bracketed parts, publish it at an https address **before you connect anything**, and set that address as `PRIVACY_NOTICE_URL` so the sign-in page and approval form link to it before anyone approves a connection. Those pages are not the first moment data is handled: the client app registers itself and starts a sign-in before the page appears, and that setup data is stored at once (see below). So give people the link to your notice before they add the connector, not only on the page. Set `OPERATOR_CONTACT` to the name or address people should use to reach you. Until you do, those pages say that no notice has been published.

This template is not legal advice. You are responsible for a notice that fits your situation and the law that applies to you. The section "What the software does" below is checked against this release's code; change it if you change the code or switch on optional features.

---

## Privacy notice for [name of your deployment]

**Operator and contact:** [your name or organisation], [contact address].

**What this is.** A connector that I run on my own Cloudflare account. An assistant I approve can read data in the Capy projects available to its profile. [If writes are enabled, explain which connections can send messages, change issues or start and interrupt work.] It is not run by Capy, OpenAI or Cloudflare.

**Who can use it.** Only connections I approve, signed in through Cloudflare Access as [owner address].

**What it stores**, in a private Cloudflare D1 database:

- Before any approval, as soon as a client app starts connecting: the app's registration (its redirect addresses, kept while in use and dropped when unused), and a pending sign-in request (pairing code, a hash of a browser cookie, the app's redirect address, its state value and sign-in challenge). A pending request expires after ten minutes; the row is deleted at the next clean-up, which is a later sign-in or the scheduled run if one is configured. No Capy content is read or stored at this stage, and the Capy key is not used.
- After I approve a connection: Capy content is fetched for tool calls that read Capy and passed to the client app; see below for what is kept.
- Sign-in records: the client app's registration (its redirect address), which connection profile each approved sign-in uses, pending sign-in requests (a pairing code and request details, which expire after ten minutes and are deleted during cleanup), and SHA-256 hashes of authorization codes, access tokens and refresh tokens. Access tokens last one hour and refresh tokens thirty days; a spent refresh token's hash is remembered until it would have expired.
- Not the content of ordinary Capy tool calls: the bodies of those requests and of Capy's answers pass through and are not written to the database.
- Local settings made through the connector's own tools, which do not all call Capy. Adding a thread watch stores that thread's identifier, its project identifier, the connection profile, an enrolment identifier and the time it was added, and later its read position. This is stored whether or not notifications are switched on, until the watch is removed.
- For each thread message sent through the connector's message tool: the message's identifier, its thread identifier, the connection profile and the time, so the connector can recognise its own posts. No message text. The scheduled run deletes these after thirty days.
- For each file uploaded through the connector by a project-limited connection: the file's identifier, the project identifier it was uploaded for, the connection profile and the time, so the connector can keep attachments inside that project. No file names or contents. The scheduled run deletes these after thirty days.
- An activity log that only I can read, behind my Cloudflare Access login: fixed labels, connection profile identifiers, counts and times for sign-in approvals, refusals and revokes, notifications, scans, Capy errors and health changes, and thread messages and issue comments sent through the connector (the connection profile, the action, the target thread or issue identifier and the outcome). It holds no key, token, pairing code, address, email or message or comment text. I can switch optional thread message and issue comment activity off on the Logs page; failures stay recorded. The scheduled run deletes entries after 14 days and keeps at most 20,000.
- Only if I switch notifications on: the callback address and an encrypted signing secret for each subscription; for each issue the connector follows, its identifiers, code, project identifier, timestamps and the identifiers of comments already seen; and queued notifications, which contain identifiers, codes, timestamps and the identifiers of the people involved, not message or comment text. A finished notification becomes eligible for deletion after seven days and is deleted when the scheduled clean-up next runs.

[Delete only the notifications item if notifications are off, which is the default. Keep the thread-watch item: it applies either way.]

**Optional recent messages and progress.** The connector can remember a message page position in memory for ten minutes. With catch-up enabled, D1 stores a page position for up to seven days and the time of the last complete check for up to 31 days. Later saves remove expired entries in batches. Each key is specific to the approved connection and scope. These records contain no message text. The connector can send progress labels, recorded replies, timing samples and reported usage to the client that requested them. These reads create no background subscription.

**Optional work reports.** On request, the connector can read visible threads and usage. It returns thread names and IDs, timings, billed amounts, pull request links and possible overlaps to the requesting client. If the request names public GitHub repositories for a check, the connector sends repository names, pull request numbers, commit hashes and deployment IDs to GitHub. Results can include shared file paths. The connector does not send Capy credentials or transcript text to GitHub. It does not store the full report in D1. [Remove this item if work reports are off.]

**Optional report progress.** If enabled and requested, D1 keeps encrypted progress for an approved connection and project scope. It can include timestamps, identifiers, page positions, tool names and durations, pull request links and which threads were sampled. It excludes message bodies, commands, tool output and billing amounts. The database also holds an opaque lookup key and write and expiry times. These entries expire after 14 days. Later saves remove expired entries in batches. [Remove this item if report progress is off.]

**What it logs.** Cloudflare's Worker logs can include the tool name, its success or a fixed error label, the MCP method category, response type and status codes. Background steps can also record the connection profile's label, counts, notification identifiers and delivery state. The connector excludes MCP request and response identifiers, arguments, results, tokens and keys from its logs. Cloudflare may record its own platform logs, such as addresses and request metadata, under its terms. [State your log retention and whether you use Logpush or tail consumers.]

**Where data goes.** To Capy's API, using my Capy API key, for every tool call that reads or changes Capy; the connector's own status and watch-list tools use only the database. When a file is uploaded, its bytes go to the storage Capy designates, through a signed upload address Capy issues for that file; the Capy key is not sent there. For a larger file the connector only obtains that address, and the client app may upload the bytes to that storage directly, without passing through this deployment. To Cloudflare, which hosts the Worker, database and Access login. To the client app I connected, which receives the answers. If notifications are on, to the callback host I listed. The software sends nothing to its authors or to any analytics service.

**Secrets.** The Capy API key and the encryption key are Cloudflare secret bindings. They are not stored in the database or logged.

**Retention and deletion.** Expired sign-in records stop working at once. They are deleted by a clean-up, not at the moment they expire: the scheduled run when a schedule is configured, which the default install does not have, and partly by later sign-ins. The thirty-day and 14-day deletions above are done by the scheduled run only. [Without a schedule, say how often you clear these records yourself.] To end a connection, I delete its tokens. Deleting the D1 database erases what this deployment stored in it, and nothing else: Cloudflare's logs and backups, records in Capy, and the client app's own history are outside it and follow their own rules. [Say how someone asks you to do this.]

**What I do not put through it.** Health information, payment card data, or credentials and data I have no right to share.

**Changes.** [How you will tell people if this notice changes.] Last updated [date].
