# Hitch MCP

**What did my Capy agents ship this week? What did it cost? What still needs me?**

Hitch puts the evidence in one report. Follow a [Capy](https://capy.ai) thread to its pull request, see which checks passed and spot two agents editing the same file. Compare billed dollars with last week and see where slow tools used the most time.

## Try it in 30 seconds

**[Download the interactive demo](https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.1/hitch-demo.html)** and open the file in your browser. Try **Delivery** and expand a row. Then open **Overlap** to see what the checkout changes have in common. The sample is fictional. It works offline without an account.

[![A 30-second tour of Hitch. A weekly review leads to pull request evidence, billed costs, slow tool calls and two pull requests that change checkout/summary.ts.](docs/images/hitch-report.gif)](https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.1/hitch-demo.html)

With Node.js 22.13 or later, you can also make the demo yourself. This downloads the command from the [GitHub release](https://github.com/withcoyote/hitch-mcp/releases/tag/v0.2.1).

```sh
npx --yes https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.1/hitch-mcp-0.2.1.tgz report --demo --html hitch-demo.html
```

**[Run it on your work](docs/reports.md)** with a Capy key or a list of GitHub pull requests. The local command needs no Worker. Keep reports with real data private.

## Use Hitch in ChatGPT or Claude

Hitch also lets an MCP client you approve work in [Capy](https://capy.ai). Read a Captain's conversation, reply in its thread and hand off work. You run the connector as one Cloudflare Worker with a D1 database.

> Read the Mobile Captain’s conversation. Who’s waiting on me, and what do they need?

<p align="center"><img src="docs/images/hitch-hero.gif" alt="A pixel-art capybara swims across a rainy river. A red bird, a robot with a red umbrella and a frog under a lotus leaf arrive one at a time and ride on its back." width="600"></p>

### What the connector does

- **Gives each assistant its own seat.** Each one connects as a profile with a name, its own Capy API key and a project list. One Worker serves up to eight profiles. Each profile posts as its own Capy member or service user, so its thread messages go out as written; a profile can still prefix them with a label such as `[Wren · assistant]`.
- **Keeps the owner in charge.** Every sign-in waits until you approve its pairing code on a page behind Cloudflare Access and choose its profile. You see every live connection and can revoke any of them.
- **Can wake an assistant when work arrives.** Hitch scans Capy once a minute and sends a signed wake when an issue the profile is involved in changes, or when it is tagged in a watched thread. This is off by default and experimental.

## Quick start

You need Node.js 22.13 or newer, a Cloudflare account, a Capy API key and ChatGPT. Examples use `hitch.example` as your Worker's address.

1. **Build and check it.**

   ```sh
   git clone https://github.com/withcoyote/hitch-mcp.git && cd hitch-mcp
   npm ci --ignore-scripts
   npm run verify -- --fetch
   ```

2. **Create the configuration and the database.** Answer no when Wrangler offers to edit your configuration. Put the printed `database_id`, the database name `hitch`, your Worker's name, `TARGET` and `ACTOR_ID` in `wrangler.jsonc` yourself, then run the last command.

   ```sh
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler@4.172.1 login
   npx wrangler@4.172.1 d1 create hitch
   npx wrangler@4.172.1 d1 execute hitch --remote --file=schema.sql
   ```

3. **Put the owner pages behind Cloudflare Access.** Create one Access application for `/approve`, `/owner/logs` and `/owner-recovery`, with one policy that allows only your email. Set `ACCESS_AUD`, `ACCESS_TEAM_DOMAIN` and `OWNER_EMAIL` in `wrangler.jsonc`.

4. **Set the secrets and deploy.** The second secret is the output of `openssl rand -base64 32`.

   ```sh
   npx wrangler@4.172.1 secret put CAPY_API_KEY
   npx wrangler@4.172.1 secret put SUBSCRIPTION_ENCRYPTION_KEY
   npx wrangler@4.172.1 deploy
   curl -sS https://hitch.example/health
   ```

5. **Connect ChatGPT.** Add a connector at `https://hitch.example/mcp`. The sign-in page shows a pairing code. Press **I'm the owner, review and approve**, check the details and approve. Then ask the assistant to list your Capy projects.

[INSTALL.md](INSTALL.md) has every step in full, including the privacy notice to publish before you connect anyone.

| Review a sign-in | Connections | Approved | Logs |
|---|---|---|---|
| <img src="docs/images/approve.png" alt="The owner page asks “Approve ChatGPT?” and shows the app, its connector, when the sign-in started and the profile it will connect as." width="200"> | <img src="docs/images/connections.png" alt="The connections page. A heron, a turtle and a frog under a leaf ride the capybara, one for each live connection, and each connection in the list has a Revoke button." width="200"> | <img src="docs/images/approved.png" alt="The page says “Approved. This connection uses Moss.” The newest rider, the frog, stands on the capybara’s back with the other two." width="200"> | <img src="docs/images/logs.png" alt="The Logs page lists the profiles Wren, Bolt and Moss, each with its last run and an “ok” mark." width="200"> |

## Permissions

An approved connection can read **and write** in every project its profile's Capy key can reach, including starting and interrupting work. Use a key limited to the projects you need, or give the profile a project list. Review consequential writes before they are sent. Ordinary chats do not wake on their own.

ChatGPT is admitted by default and Claude is opt-in. Other clients are untested. [What has been verified](docs/operations.md#what-has-been-verified) lists what was checked on a live deployment and what was not.

## Docs

- [Install](INSTALL.md): the full setup, every setting, several profiles, Claude and other clients, wakes.
- [Operate](docs/operations.md): owner pages, health, problems, upgrades, rollback.
- [Use](docs/guide.md): workflows for Captains and notes on the tools. There are optional [skills](skills/README.md).
- [Work reports](docs/reports.md) · [Release notes](CHANGELOG.md)
- [Security](SECURITY.md) · [Privacy notice template](PRIVACY-NOTICE-TEMPLATE.md) · [Acceptable use](ACCEPTABLE-USE.md)
- [Contributing](CONTRIBUTING.md) · [For agents](AGENTS.md)
- [MIT license for original code](LICENSE) · [Dependency notices](THIRD-PARTY-NOTICES.md) · [API provenance](contracts/PROVENANCE.md)

See also [Bridge / Devin](https://github.com/withcoyote/devin-mcp-bridge).

This is an independent community project. It is not affiliated with or endorsed by Capy, OpenAI, Anthropic or Cloudflare.

Made by Miles Dahmann · [Coyote Labs](https://withcoyote.com)
