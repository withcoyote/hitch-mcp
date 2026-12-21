# Database schema

## New installs

Run `schema.sql` once on an empty D1 database. It is the complete schema for this version, including the sign-in column below. Nothing else needs applying.

## Existing installations and retained SQL paths

| Files | Role |
|---|---|
| `migrations/0001-dot2.sql` | Historical upgrade for the pre-Dot 2 schema. Skip this if the database already has the Dot 2 changes. |
| `migrations/single-endpoint.json` | Ordered upgrade for the specific Dot 2 starting state described in the plan. It selects `identities-schema.sql`, `migrations/0002-legacy-identities.sql`, `ownership-schema.sql`, `owned-creation-schema.sql`, `work-feedback-schema.sql`, `migrations/0004-requested-identity.sql`, `migrations/0005-indexes.sql`, `migrations/0006-bridge-posts.sql` and, last, `migrations/0007-gateway-log.sql`. |
| `migrations/0002-ownership.sql`, `migrations/0003-owned-creation.sql` | Compatibility copies of the two root ownership and creation fragments. The plan selects the root paths. Never apply both copies. |
| `legacy-identities-schema.sql`, `oauth-hardening-schema.sql`, `chat-routing-schema.sql`, `crew-schema.sql`, `crew-events-schema.sql` | Historical fragments kept for installations that may reference those names. They are outside the ordered plan. |
| `crew-connection-delegation-schema.sql` | Optional feature outside v0.1. Leave it unapplied on a standard installation. |
| `migrations/0004-requested-identity.sql` | **Required** for this version on every database created before it, whatever its starting state, legacy single-key installs included. Adds the nullable `oauth_requests.requested_identity_id` column, which stores the connection a sign-in asked for on the sign-in page. Without it, both `/authorize` and `/approve` fail on every install, with one profile or several and with no profile configuration at all: no sign-in can start and no pending sign-in can be approved. It is the step before `0005-indexes.sql` in the ordered plan above. A database that already went through the plan, or that never needed it, applies this file alone, once, before deploying this version. The previous Worker keeps working with the column added. A second run fails with "duplicate column name" and changes nothing. |
| `migrations/0005-indexes.sql` | Optional for a database created before this version. Adds two read indexes that `schema.sql` creates for new installs: one for looking a grant's live tokens up, and one for the hourly per-source wake cap. The Worker answers the same without them, reading more rows. Safe to apply before or after deploying, once 0002 has run (one index uses its `deliveries.identity_id` column), and safe to run again: each statement does nothing when its index already exists. It is the step before `0006-bridge-posts.sql` in the ordered plan above. |
| `migrations/0006-bridge-posts.sql` | Recommended for every database created before this version. Adds the `bridge_posts` table, where the Worker records the id of each thread message a profile posts with `capy_message_send`, so the deployment's own posts do not wake a thread watch or come back to an owner as work feedback (Capy's thread messages carry no author). Until it is applied, sends still succeed (each logs `bridge_post_unrecorded`) and every thread message wakes as in earlier versions. Apply it before or after deploying, and safe to run again: each statement does nothing when its table or index already exists. Records are deleted after thirty days by the scheduled run. It is the step before `0007-gateway-log.sql` in the ordered plan above. |
| `migrations/0007-gateway-log.sql` | Recommended for every database created before this version. Adds the `gateway_log` table behind the owner's `/owner/logs` page: wakes, scans, Capy errors and pauses, sign-in approvals and revokes, owner decisions on uncertain writes and health changes, as fixed labels and counts. Until it is applied the Worker records nothing there and the page says so; nothing else changes. Apply it before or after deploying; safe to run again. Entries are deleted after fourteen days, and beyond 20,000 rows, by the scheduled run. It is the last step of the ordered plan above. |

The [migration test](../tests/dot2-migration.test.mjs) applies the historical Dot 2 migration and the ordered plan, which ends with `0007-gateway-log.sql`, to a synthetic database, checks retained records, compares table columns with a fresh install and checks that every fresh-install index exists. [Legacy identity tests](../tests/legacy-identity-isolation.test.mjs) also check retained ciphertext. These checks cover specific upgrade sequences. They do not establish that every standalone fragment has been exercised or can be applied in arbitrary order.

## Upgrading an older database

There is no version number in the database; read the actual tables and columns first. Take a D1 Time Travel bookmark before any change. The upgrades change primary keys, so the Worker version from before an upgrade cannot run against the upgraded database: restoring the bookmark is the only way back, and it discards whatever was written after it. Stop the cron trigger and wait for running requests to finish before applying anything.

## Rolling back a Worker version

A Worker built from this release needs the schema of this release. Roll back only to a version made for the same schema.
