# Your week in Capy

[Open the sample offline](https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.0/hitch-demo.html) by downloading the file and opening it in a browser. Try **Delivery** for a production check and **Overlap** for two changes to the same file. All seven threads are fictional. The page has no scripts or remote resources.

## Run a report

In a fresh checkout with Node.js 22.13 or later, run these before installing anything.

```sh
node bin/hitch.mjs report --demo
node bin/hitch.mjs report --demo --html sample.html
```

Without a checkout, use the [release](https://github.com/withcoyote/hitch-mcp/releases/tag/v0.2.0). This command downloads the CLI from GitHub. The demo itself makes no network requests.

```sh
npx --yes https://github.com/withcoyote/hitch-mcp/releases/download/v0.2.0/hitch-mcp-0.2.0.tgz report --demo --html sample.html
```

For a live report, use the checkout commands below or replace `node bin/hitch.mjs` with the same `npx` prefix. Supply `CAPY_API_KEY` through your local environment. Keep it out of commands, chat and Git. The local command reads what that key permits, independently of any Hitch connection. Start with one project.

```sh
node bin/hitch.mjs report --project project_EXAMPLE --since 7d --html week.html
node bin/hitch.mjs report --all --since 3d --json
```

Pick a new filename each time. Hitch refuses to overwrite a file. The default is a terminal report. `--json` writes to standard output. Real reports can contain project names, thread titles and IDs, costs, repository links and filenames. Store them outside a public checkout.

## Read the five views

| View | What to look for |
| --- | --- |
| Weekly review | Current requests and failures, a pull request to review, possible overlap, a charge increase and slow calls. The comparison counts new threads still visible in the active directory. |
| Delivery | Expand a row for commit IDs, deployment evidence and the threads that mentioned the pull request. An assignment without a link may have a result elsewhere. |
| Costs | Compare billed USD with the preceding period. The total includes unmatched charges. An archived thread can still have a bill. Subscription and BYOK reference prices are excluded. Recent amounts can change. |
| Performance | Check missing timings first. Combined time adds timed calls. Grouped time sums the longest timed call per group. Calls over ten seconds count as slow. The first timed shell or file read in a sample can point to a slow start. It cannot establish the cause. Agents can overlap, so personal wait time is unknown. |
| Overlap | Compare matching issue keys or normalized titles in one project, repeated pull request links and files changed by multiple open pull requests. A match is a reason to check the assignments. It never stops a run. |

## Check delivery

For a GitHub-only report, give Hitch a pull request URL. Repeat `--pr` to compare several. This uses the GitHub CLI (`gh`) signed in on your machine. It needs no Capy key. Replace the example URL with your own.

```sh
node bin/hitch.mjs report --pr https://github.com/example/shop/pull/42
```

When reading Capy, Hitch looks for GitHub pull request URLs in assistant messages in the current sample. By default it leaves those links unverified. Use `--github OWNER/REPO` once per repository you want it to check. `--pr` authorizes only the exact pull request you supply. The CLI can check up to 40 pull requests. It makes GitHub reads through `gh api` and removes `CAPY_API_KEY` from that process.

```sh
node bin/hitch.mjs report --project project_EXAMPLE --github example/shop \
  --verify-check 'github-actions/Production smoke test' --html review.html
```

- **Open** and **Draft** show the checks and commit statuses GitHub reports for the current head. Missing checks stay separate from passing checks. Hitch rechecks the pull request after reading files and checks. This does not establish that all branch rules are satisfied.
- **Merged** needs a merge commit from GitHub. **Closed** without a merge is separate.
- **Deployed** needs the latest GitHub deployment in the `production` environment to match that merge commit and its latest status to say success.
- **Verified** also needs one matching successful check on that commit, started after deployment success. Supply the exact `app-slug/check name` only when you trust that check to test production. Hitch does not run the check. Without that setting the strongest result is **Deployed**.

A deployment outside GitHub, an older deployment, a different commit, missing permissions or a rate limit can leave evidence incomplete. Check the source system before acting. Checks, statuses and changed files each have a 100-row limit. GitHub evidence reflects the time of the lookup, even when you choose an earlier report window.

## Ask in ChatGPT or Claude

Set `CAPY_REPORTS_ENABLED` to `"true"` in the Worker's `vars`, deploy and refresh the client's tool list. See [Install](../INSTALL.md#optional-read-tools). The public `/demo` always shows fictional data when enabled. Real reports run through the approved connection. They do not mark messages read, save a position, start work or subscribe you to updates.

> Review the last week in Capy. Start with decisions I owe and failures. Check what shipped, which charges grew, which tools took the longest and where two agents might be doing the same job. Show the limits of your sample. Read only.

`bridge_work_report` uses the profile's project restrictions. Charges require the existing usage setting and scope. The tool accepts `projectId`, `threadId`, `days`, `to`, `limit`, `pages` and `after`. For GitHub evidence, the caller can also set `publicGitHubRepos` and `verifyCheck`. Leave the repository list empty unless you agree to send those public repository names and linked pull request numbers to GitHub. The Worker uses anonymous requests to GitHub, with up to five named repositories and three pull requests per report. Use the local CLI for private repositories.

## Check coverage

The default compares the last seven days with the preceding seven. Choose one to 14 days. `to` is an exclusive UTC end time ending in `Z`. The directory, current requests and GitHub checks are live observations. Archived threads are absent from the directory. Hitch can look up the ten largest unmatched billed thread IDs to recover costs. Combined private charges stay unattributed. If a billing window hits the 800-row limit, Hitch can split it once at a UTC day boundary. If either part is incomplete the amount stays unknown.

Hitch checks up to 24 projects, 200 active-directory rows per project and one page of 50 Captains. It samples recently active non-Captain threads first. The tool reads up to six threads and three pages each by default, with a maximum of eight threads, 12 pages per thread and 24 pages in all. Hitch requests 50 messages per page. Capy can return more to keep a group together.

The local defaults are 12 threads and ten pages. Use `--limit` (1–500) and `--pages` (1–100) to adjust them. More pages mean more API calls. The first page starts at the oldest messages. On a busy thread, the sample can end before you reach this week.

Read `coverage.gaps` in the JSON result. For a `page_limit`, use the same thread, end time and returned `nextCursor`. Replace the sample values below.

```sh
node bin/hitch.mjs report --project project_EXAMPLE --thread thread_EXAMPLE \
  --to 2026-11-16T00:00:00Z --after event_0000000001 --pages 20 --json
```

A continuation covers only the additional transcript pages. The project directory and costs keep their original scope. Never add the billing totals together. Narrow the project or the date range for a new comparison. Reports cap pull request links at 12 per thread and display up to 40 pull requests, 25 threads per ranking, 25 tools, 25 overlap candidates and 12 actions. Look for omitted counts in JSON.
