# Where the contracts come from

## contract.json: not in this repository

The Worker builds its Capy tools from `contracts/contract.json`. That file is derived from Capy's published API description, which is Capy's material, so it is **not shipped here**: not the description, not the derived file, not a built Worker. You generate it on your own machine from a copy of the description that you obtain yourself.

- The description fetched from [Capy's API reference](https://docs.capy.ai/openapi.json) on 2026-12-27 (UTC) contains 122 operations in 362989 bytes. Its SHA-256 is `561f4f647f7412d7e156dbacef4d4e36b4c98f33cb90a36c320c5b364c19f820`.
- The generator must produce a 200036-byte contract with SHA-256 `d3f928dba450a0eeda1b8892b290cc621d1d677530a73f10d5270e86b338adc0`.
- `tools/contract/generate.mjs` accepts only that description and writes only that contract. Anything else stops with an explanation and writes nothing; tests and builds refuse to run without the pinned contract in place.
- **Capy updates its description from time to time.** When it does, a copy fetched that day no longer matches the pin and is refused. A changed description requires a new qualification; it is never accepted automatically. Use `--fetch --save-openapi /private/path/reviewed.json` to retain the verified input outside this checkout, then rebuild with `--openapi` without a download. Both pins are checked before the archive is written, and existing files are never replaced. Back up the input privately alongside the matching Git revision. This does not guarantee future fresh installs from public sources: no immutable upstream download has been established, and this project does not distribute the description.
- Whether you may obtain and use Capy's API description is between you and Capy's terms. This project grants no rights in it.

## 2026-12-27 qualification

Separate downloads matched. The only changes from the December 26 description were one additional reason for a permission refusal (`org_integrations`) and the explanation of that field. The projected contract has the same 122 operations, request schemas, field restrictions and 26 error tags. Only its source digest and review date changed. Both checks remain mandatory.

The previous source hash was `b7df3d38ccf17d3d73e82eea5e61798c0cfb50bf9b396b9377f856ef8223af34`. Its generated hash was `2f7f78364f57c6a6ec5595b476e208e0f1511ce7ec24507748e02233a5fa73bc`.

## 2026-12-26 qualification

The earlier source was `333ec6cf2dde1204fa25ff5e40dfaa79f288fd63088248e108fb0b92f7f0abbe`. It produced `3ef8e297902dc503c7f61597e79709104a1ed49f086c9d27f0231ffc45bc2353`. Separate downloads of the December 26 source matched. Both sources were available for comparison.

The 122 routes, policy rows and 26 error tags stayed the same. The generated request differences were limited to schedule timing in automation creation and updates and Flex in two model selection schemas. The bridge still excludes schedule and model edits from automation updates. The new description also changes model and schedule responses, crew refusals, review configuration rights and Dock permission errors. A read of those fields grants no new write access. The qualified source and derived file stay private.

## 2026-12-19 qualification

The public description changed again after the 2026-12-18 qualification (358092 to 358101 bytes), so a fresh checkout could no longer complete the contract step. The new input was fetched twice, about ten minutes apart, with the same fingerprint. It still has 122 operations, and every operation ID has an existing policy row; no operation or field-policy rule was added, and generation needed no policy change. Against the new contract, the unchanged 2026-12-18 source passes its full suite with the same tool catalog fingerprints, and the build and compiled smoke test run on it. See [Verification](../docs/operations.md#what-has-been-verified).

The 2026-12-18 raw input was not available to this qualification, so it does **not** claim an exact old/new schema diff. The prior pins were source `74d810b178fc0d8026166027b7e90615e454ae7729d171b1f9a3b2ee71099f82` and contract `53c1a1c6d1fe406ca213a3673b1115701b85a6f9ae9c4daf1a8e819978652e03` (198572 bytes). Neither pin check was removed or relaxed.

## Previous qualification: 2026-12-18

The public description changed after the 2026-12-13 qualification, so a fresh checkout could no longer complete the contract step. The new input was fetched twice, a few seconds apart, with the same fingerprint. It still has 122 operations, and every operation ID has an existing policy row; no operation or field-policy rule was added, and generation needed no policy change. The tool catalog fingerprints in `tests/current-description.test.mjs` (with and without the optional writes and execution targets), the required-field and project-scope checks and the rest of the source suite pass unchanged against the new contract, and the build and compiled smoke test run on it. See [Verification](../docs/operations.md#what-has-been-verified).

The 2026-12-13 raw input was not available to this qualification, so it does **not** claim an exact old/new schema diff. The prior pins were source `104ffdaabad112fa1faae36f9b2dbe56d9b699caec7dd40046925128c4f77780` and contract `af4e49f2b34fa6cc172165049dad124bafc5d2310658cbb4fd5ec36f61202d12` (197915 bytes). Neither pin check was removed or relaxed.

One fact from the new description is relied on by the bridge: an issue actor's id that starts with `service_` names the service user whose API key wrote it, reported with the kind `user` (`IssueActorEncoded`). Service-user profiles are matched that way.

## Previous qualification: 2026-12-13

The public description changed after the previous qualification, so a fresh checkout could no longer complete the documented contract step. The new input was fetched independently twice with the same fingerprint. All 122 operation IDs have existing policy rows; no operation or field-policy rule was added. The existing catalog fingerprints, required-field checks, project-scope restrictions and execution-target gates pass unchanged against the new contract. The full source suite and build also run against this input; see [Verification](../docs/operations.md#what-has-been-verified) for the final integrated results.

The previous raw input was unavailable, and an attempted reconstruction did not reproduce the previous contract hash. This qualification therefore does **not** claim an exact old/new schema diff or unchanged upstream response schemas. The prior pins were source `4d118cf932eb8da55b10c64e81b6811e3a304c7b8fc5d3cb41a0126b41a2ee94` and contract `8ff72e6cb26d67f6f34457452e751827c6e0b98d8d9ea5670cc98452e2ca96b8`. The current request contract is explicitly requalified against the repository's existing policy and behavioral tests. Neither pin check was removed or relaxed.

## Previous qualification: 2026-12-11 to 2026-12-12

We reconstructed the prior generated contract for comparison and verified its full 196004 bytes against the previous SHA-256 pin, `a5ab7d14d96b0a1beb4e5853228e792663353a6c43138a3986736a3a016b34da`. We used the previous policy, date and source fingerprint, removed the two issue sort parameters and restored the prior issue cursor pattern. The original upstream file was unavailable, so this comparison cannot establish whether response schemas changed.

Under the previous policy, only `issues.list` changed. It accepts optional `order` and `direction` parameters and more cursor formats. All 122 operation IDs and routes, the other request schemas and all 26 error tags matched. The additional changes below come from the bridge's own policy.

## This project's own policy, applied on top

The description decides nothing about what is offered. Three original files do:

- `contracts/policy.csv` gives every operation a tool name, a category and a scope. An operation with no row stops generation. The scope is descriptive only: the generator copies it into the contract, but the Worker never reads it. Project access is decided in `src/capy-access.mjs`.
- The Worker offers only operations on its own allowlist and the tools it defines explicitly in `src/capytools.mjs`. Publishing an endpoint does not enable it.
- `contracts/field-policy.csv` keeps `projectId` mandatory when listing or creating threads and removes `dock` from automation creation. The generated contract now retains `captainId` and `dock` on thread creation, and `dock` on automation updates.

The Worker checks access to the selected Captain. Choosing a `dock` or a paired `device` requires an unrestricted project scope and `CAPY_EXECUTION_TARGETS_ENABLED=true`. Changing an automation's Dock also requires `capy_automation_update` in `CAPY_OPTIONAL_WRITES`. See the [tool notes](../docs/guide.md#tool-notes) for client-visible behavior.

What in this repository is original work, under the project licence:

- `tools/contract/generate.mjs`, the generator.
- `contracts/policy.csv` and `contracts/field-policy.csv`. The identifiers and field names in them are the names Capy's API uses; they are needed to refer to them. The files contain no description or schema text.
- `tools/contract-audit`, which compares a generated contract with a newer description.

## capy-activity-summary.schema.json

- SHA-256: 19571fb52bfa9023d7bd8cb29df153ed4afc193af6009836bd30c4a53c8397b8
- Size: 4587 bytes
- Origin: written for this project. It is the payload schema of the `capy.issue.activity` event.
- Used by: `src/issues.mjs`.
- Rights: covered by the project licence.
