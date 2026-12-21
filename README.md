<p align="center"><img src="docs/images/hitch-hero.gif" alt="A pixel-art capybara swims across a rainy river. A red bird, a robot with a red umbrella and a frog under a lotus leaf arrive one at a time and ride on its back." width="960"></p>

# Hitch

**MCP gives an assistant a plug. Hitch gives it a seat.**

Hitch is an MCP connector that lets ChatGPT, or another MCP client you allow, work with Capy: read Captain conversations, reply in a thread and hand off work. You run it yourself as a Cloudflare Worker with a D1 database.

| Review a sign-in | Connections | Approved | Logs |
|---|---|---|---|
| <img src="docs/images/approve.png" alt="The owner page asks “Approve ChatGPT?” and shows the app, its connector, when the sign-in started and the profile it will connect as." width="200"> | <img src="docs/images/connections.png" alt="The connections page. A bird, a robot and a frog ride the capybara, one for each live connection, and each connection in the list has a Revoke button." width="200"> | <img src="docs/images/approved.png" alt="The page says “Approved. This connection uses Moss.” The newest rider, the frog, sits on the capybara’s back with the other two." width="200"> | <img src="docs/images/logs.png" alt="The Logs page lists the profiles Wren, Bolt and Moss, each with its last run and an “ok” mark." width="200"> |

See also [Bridge / Devin](https://github.com/withcoyote/devin-mcp-bridge).

![ChatGPT and opt-in Claude connect through a self-hosted MCP bridge to Capy projects, issues and captain threads. Other clients are unverified; Dot notifications are experimental.](docs/images/overview.svg)

## What you can ask

| Goal | Example |
| --- | --- |
| Catch up | “Read the Mobile Captain’s conversation. Who’s waiting on me, and what do they need?” |
| Reply in the same thread | “Draft a reply with the agreed release date. Let me review it before sending.” |
| Start a crew thread | “Prepare a test run for the Mobile Captain’s crew. List available docks and show me the brief before starting.” |
| Review agent work | “Evaluate my captain’s last 20 tasks. Which outcomes were actually verified, what keeps going wrong, and what small changes should we test? Read-only.” |

A new crew thread reports back to its Captain. Capy picks where it runs unless you [enable machine selection](INSTALL.md#choosing-where-work-runs), which lets you name a dock, pool or known paired device.

More examples are in the [Captain guide](docs/guide-run-captains-from-chatgpt.md) (issues, thread notes, second opinions, progress checks) and the [agent evaluation workflow](docs/agent-evals.md), which compares outcomes against evidence and has an optional offline tool for summarizing matched tests. A personal Dot can use its own Capy account. Event notifications are experimental and off by default.

## Quickstart

You need Node.js 22.13 or newer. Hosting also needs a Cloudflare account, a Capy API key and a remote MCP client.

```sh
npm ci --ignore-scripts
npm run verify -- --fetch
```

`verify` checks the source manifest, the API contract, the tests and the built Worker on your machine. No CI runner is involved. With a copy of the API description you already reviewed, run `npm run verify -- --openapi /private/reviewed.json`; once the contract is generated, `npm run verify` is enough. Stop if the API description differs from the [pinned version](contracts/PROVENANCE.md).

Then follow [INSTALL.md](INSTALL.md) to create the Worker, the D1 database, the Cloudflare Access application and the client connection. The default settings cover reading, replying and handing work to a Captain. Turn on machine selection or notifications only if you need them.

## Owner pages

Three pages sit behind your Cloudflare Access login and admit only `OWNER_EMAIL`:

- `/approve`: approve or revoke a connection and choose which profile it uses.
- `/owner/logs`: profile health, uncertain or stuck writes, and a filterable log of wakes, scans, Capy errors and pauses, sign-ins and revokes.
- `/owner-recovery`: resolve uncertain writes and paused owners, when ownership is on.

## Permissions

An approved client can read **and write** in every project the installed Capy key can reach, including starting and interrupting work. Use a key limited to the projects you need, and review consequential writes before they are sent. Ordinary chats do not wake on their own.

## Compatibility

ChatGPT is enabled by default. A reviewed public build has served live reads through an approved ChatGPT connection. Claude is opt-in; the v0.1.0 hosted test covered its sign-in without a Capy key. The current approval flow is tested locally with both clients. Other clients are untested. The [verification record](docs/VERIFICATION.md) lists the exact revisions and limits.

## For agents

Start with [AGENTS.md](AGENTS.md). The [optional skills](skills/README.md) cover reviews, handoffs, progress checks and evaluations. They grant no extra permissions.

## More

[Capy 0.12 compatibility](docs/COMPATIBILITY.md) · [Security](SECURITY.md) · [Recovery](docs/RECOVERY.md) · [Privacy](PRIVACY-NOTICE-TEMPLATE.md) · [Acceptable use](ACCEPTABLE-USE.md) · [Contributing](CONTRIBUTING.md)

[MIT license for original code](LICENSE) · [Dependency notices](THIRD-PARTY-NOTICES.md) · [API provenance](contracts/PROVENANCE.md)

This is an independent community project. It is not affiliated with or endorsed by Capy, OpenAI, Anthropic or Cloudflare.

Made by Miles Dahmann · [Coyote Labs](https://withcoyote.com)
