# Contributing

Thanks for looking. Hitch is a small project with one maintainer, so please open an issue before a large change.

## Working on it

Use Node 22.13 or newer and a Git checkout. Follow [INSTALL.md](INSTALL.md#the-contract-step) to obtain the pinned API description, then run the checks locally.

```sh
npm ci --ignore-scripts
npm run verify -- --openapi /private/reviewed.json
```

`npm run verify` runs, in order, and stops at the first failure:

1. The source manifest: the tracked file list and each file's SHA-256. It also refuses any untracked file the Worker build would read, and any tracked file that is an API description or generated contract, whatever its name.
2. The contract check. `--fetch` downloads the description and `--openapi <file>` uses a copy you kept. With neither, the contract already generated is checked and reused.
3. `npm test`, which includes the [contract audit](tools/contract-audit/README.md) tests.
4. The Worker build.
5. `npm run smoke`, which tests the compiled bundle.

Everything runs on your computer or development workspace. No GitHub Actions workflow is required. Tests and builds require the verified local contract and never fetch it.

After changing, adding, moving or deleting a file: review the diff, stage new files and deletions, run `npm run manifest`, inspect and stage `MANIFEST.sha256`, then run `npm run verify` again. The manifest hashes the working files named by Git's index, including tracked dotfiles. It cannot authenticate the publisher.

Other commands:

- `npm run test:serial` runs the same tests one file at a time.
- `npm run test:audit` runs only the contract audit, with synthetic fixtures and no contract.

From a source archive without Git metadata, check `shasum -a 256 -c MANIFEST.sha256` before installing. After generating the contract, run `npm test`, `npm run build` and `npm run smoke`. The two Git-specific provenance tests are skipped in an archive.

## What a change needs

- A test that fails without it.
- No new runtime dependency without discussion. The Worker bundles three packages and two fonts; each addition changes `THIRD-PARTY-NOTICES.md`.
- No third-party logos, artwork, mascots, screenshots or look-alike design, and nothing that suggests a partnership. Other products are named only to say what Hitch works with.
- Nothing of Capy's in the repository: no API description, no generated contract, no schema or description text copied into code, tests or fixtures, no built Worker. Fixtures use made-up operations.
- No real names, account ids, addresses, keys or tokens in code, tests, fixtures or commit messages. Use obviously synthetic values such as `user_agent`, `project_1`, `owner@example.com`.
- Features outside v0.1 stay off unless a setting turns them on.
- `TARGET` values and event identities must not change for an install that already runs; `tests/generic-target.test.mjs` pins this.
- Every setting the Worker reads is named in INSTALL.md, SECURITY.md, README.md, `wrangler.example.jsonc` or a file in `docs/`; `tests/settings-and-exports.test.mjs` pins this.

## Security problems

Do not open a public issue. See [SECURITY.md](SECURITY.md).

## Licence

By contributing you agree that your contribution is licensed under the MIT licence in [LICENSE](LICENSE).
