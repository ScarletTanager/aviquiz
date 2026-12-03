# Packaging and deploying AviQuiz

Updated November 28, 2026. This is the procedure for updating the existing staging
and production installations. It also defines the inputs, outputs, and failure
handling needed to implement a deployment script for either target. Commands are
examples for an authorized operator; writing this document does not authorize or
perform a deployment.

Run local commands from this repository's root, not the parent birding workspace.
Remote commands are explicitly identified. `$AVIQUIZ_*` values are operator-supplied
paths or nonsecret release metadata. Never substitute secret values into examples.

## 1. Targets and boundaries

| Property | Staging | Production |
| --- | --- | --- |
| Host | Existing ChatGPT Sites project | Existing DigitalOcean Ubuntu Droplet |
| URL | Use the deployment tool's literal returned URL; existing reference: `https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site` | `https://aviquiz.org` |
| Project / host | `.openai/hosting.json`: `appgprj_6ade5e114ee881919dad878f0f62fb49` | Reserved IPv4 `104.248.108.210`; SSH host-key verification required |
| Runtime | Worker ES module | Node 24, bundled Worker, systemd, Caddy |
| Application database | Sites-managed D1 binding `DB` | Managed PostgreSQL via existing private VPC endpoint |
| Seasonal objects | Sites-managed R2 binding `EBD_BUCKET` | Private Spaces `aviquiz-data` through the VPC-local resolver (since alpha.4); older releases retain filesystem objects |
| Code selection | Frozen, pushed `dev` candidate | Approved candidate promoted to pushed `main` and tagged |
| Activation | Saved Site version, then deployment | Atomic `current` symlink replacement, then service restart |
| Audience | Preserve the existing hosting access control | Public guest quizzes; account APIs enforce application identity |

These hosts use different deployment containers. The staging archive and production
archive will **not** be byte-identical. Preserve the tested application source,
package revisions, species/photo metadata, and seasonal chunk hashes across promotion.
Runtime adapters, environment configuration, and dependency packaging differ by target.

Staging and production have separate application databases and browser origins.
Sharing the sign-in pool does not share account rows, statistics, permissions, or
browser data. Never copy the staging database over production as a routine release.

Production serving now requires the verified immutable objects in Spaces. Do not
upload original EBD archives, analytical databases, or private regional partitions
during an application release. Archive retention is a separate operation.

## 2. Release controls

The normal sequence is:

1. Develop on `dev` and finish the intended data/photo package set.
2. Before initial packaging/tagging, set `releaseDate` in `data/releases.json`
   to that day's America/New_York calendar date (YYYY-MM-DD). Regenerate localized
   pages, commit and push the finalized candidate. This is not a deployment date.
3. Test the frozen candidate locally and check applicable GitHub results.
4. Create/push the annotated immutable release tag on that exact commit, verify
   its date with `node scripts/check-release-tag.mjs`, then package/deploy staging
   when authorized. Keep its hosting access controls.
5. Upload/verify all referenced objects and perform staging checks.
6. Record the owner's explicit staging approval against the code/data hashes.
7. Fast-forward `main` to the same tagged candidate and push it. Do not change
   release notes, their date or the tag during production promotion.
8. Package and deploy production from that approved revision.
9. Verify the footer, release date, notes and runtime; record the actual deployment
   timestamp separately in the deployment receipt.

There is no separate staging branch requirement. Do not silently advance a frozen
candidate to a newer `dev` HEAD. A new application, schema, catalog, or registry change
invalidates the approval for that changed content and needs staging verification.
Never move a published version tag. Use an operator-selected semver tag such as
`vX.Y.Z-alpha.N`; do not guess the next release number.

Only one deployment per target may modify source/publication state at a time. A
deployment script should hold a local lock and, for production activation, a remote
lock. Store a resumable receipt outside the source tree. A failed command must stop
the phase; never continue using missing IDs, a partial archive, or stale build output.

When an assistant operates AWS, project rules require confirmation for each account
action. Routine AviQuiz deployment requires no AWS configuration changes. Preserve
existing sign-in callbacks, sender configuration, and certificate authentication.
Testing the invitation page must not send an invitation as an automatic smoke test.

## 3. Prerequisites and release inputs

Use Node 24 and locked npm dependencies, Python 3.10+ (`python3.13` on the current
Mac), Git, SSH/SCP, tar, SHA-256 tooling, and the installed Sites plugin for staging.
`jq` is convenient for the examples. Record actual versions in the release receipt.
Build outside the 1 GiB production Droplet.

Required nonsecret inputs:

| Input | Meaning |
| --- | --- |
| `candidate_sha` | Full GitHub commit SHA selected for staging |
| `source_tree` | Git tree SHA for that candidate |
| `packages[]` | Arbitrary frozen assembled geography packages, selected by a pinned deployment plan; IDs, revisions and `package.json` hashes |
| `common_objects_dir` | Content-addressed objects produced by `prepare-seasonal.mjs` |
| `legacy_nc_dir` | Compatibility chunks referenced by `worker/nc-index.json`; local sources needed only for filesystem packaging or missing remote hashes |
| `migration_plan` | Pending migration IDs/checksums, grants, backup and compatibility plan |
| `staging_project_id` | Existing project ID from the manifest |
| `production_host` | Existing verified SSH destination |
| `release_tag` | Required before production packaging |

Authentication is supplied separately: GitHub access through the existing credential
helper, Sites access through the supported provider credential flow, SSH through the
agent, and production secrets through existing root-owned environment files. Do not
put credentials into a release plan, Git remote URL, archive, command argument, shell
trace, or log. Avoid `set -x` around deployment operations. Do not print environment
files, account records, authorization headers, or token-bearing callback URLs.

The documented production paths are `/srv/aviquiz/releases`, `/srv/aviquiz/current`,
`/etc/aviquiz/aviquiz.env`, `/etc/aviquiz/migration.env`, and `/etc/aviquiz/db-ca.crt`.
Confirm the actual service/unit/drop-ins before changing anything. Files in this
repository are templates and historical records, not evidence of current live state.
Do not rerun fresh-host provisioning or `deploy/install-service.sh` for an update;
the latter intentionally disables Caddy during initial setup.

## 4. Freeze seasonal data and photos

Deployment is geography-independent. Select exact country, state, department or
other supported geography package IDs; no country is hardcoded as a required
seasonal package. NC and Colombia occur later as historical migration/regression
examples. The original Colombia itinerary and legacy NC endpoint are compatibility
features, not templates for the package inventory.

Follow [the geography deployment workflow](docs/geography-deployments.md) for the
complete manifest/CLI contract and examples. The normal workflow is:

1. Discover each selected job's `completed.export.package` with `process-ebd
   status GEOGRAPHY`. Failed/running jobs are not release inputs.
2. Freeze the collector database consistently with SQLite's backup API (or stop
   and checkpoint it). Assemble and validate **each selected package** against the
   same frozen photo snapshot; never copy only an active WAL database's main file.
3. Generate a nonsecret, pinned update plan from the currently approved serving
   manifest and explicit assembled-package paths. Paths in the plan are relative
   to the plan file. Repeated `--package` arguments select any list of geographies:

   ```sh
   node scripts/plan-geographies.mjs \
     --base-registry "$AVIQUIZ_BASE_REGISTRY" \
     --base-objects "$AVIQUIZ_BASE_OBJECTS" \
     --package "$AVIQUIZ_ASSEMBLED_PACKAGE" \
     --output "$AVIQUIZ_GEOGRAPHY_PLAN"
   ```

4. Compile the full successor inventory, replacing/adding only selected IDs:

   ```sh
   AVIQUIZ_PYTHON=python3.13 node scripts/prepare-seasonal.mjs \
     --manifest "$AVIQUIZ_GEOGRAPHY_PLAN" \
     --objects "$AVIQUIZ_COMMON_OBJECTS_DIR" \
     --registry worker/seasonal-packages.json \
     --receipt "$AVIQUIZ_PREPARATION_RECEIPT"
   ```

Unselected packages retain their approved revisions, facts and media. The plan pins
both the base serving revision and each replacement's `package.json` SHA-256; stale
bases, duplicate IDs and package/ID mismatches stop preparation. Shared navigation,
species shards, families and coverage totals are regenerated for the **complete**
resulting inventory. No running application is changed by these commands. Commit
the public generated serving manifest with the reviewed source. Keep input plans,
receipts, binaries, collector databases and private processing outputs outside Git.

The legacy repeated `prepare-seasonal --package` interface still means **replace
the entire inventory**; never use it for a partial refresh. Normal updates use
`--manifest`. A first-ever plan without a base requires a new destination registry;
it cannot silently replace an existing one. Removal of supported geographies is a
separate explicit full-inventory change, not an omission from an update plan.

Freeze this manifest, its objects, package revisions and test cases for staging.
Promote exactly that selection to production; do not reassemble or substitute newer
collector results after approval. `process-ebd activate` only changes a local
processing-inventory pointer; it does not publish or deploy the application.

## 5. Validate and freeze source

Install dependencies and verify any generated authentication assets before selecting
the candidate SHA. If generation changes tracked assets, review/commit them first.

```sh
npm ci --ignore-scripts
npm run build:auth
git diff --exit-code -- dist/oidc-client-ts.mjs dist/jwt-decode.mjs
node scripts/build-worker.mjs
node test.mjs
node test-audio.mjs
node test-app-audio.mjs
AUDIO_CATALOG_FAIL=1 node test-app-audio.mjs
node test-context.mjs
node test-auth.mjs
node test-accounts.mjs
node test-account-api.mjs
node test-review.mjs
node test-review-permissions.mjs
node test-invitations.mjs
node test-http.mjs
node test-geography.mjs
node test-diagnostics.mjs
AVIQUIZ_PYTHON=python3.13 node test-geography-deployment.mjs
node test-seasonal.mjs
node test-ebd-files.mjs
node test-statistics-api.mjs
node test-statistics-client.mjs
node test-statistics-ui.mjs
python3.13 -B scripts/test-seasonal-package.py
node scripts/test-local-postgres.mjs
git diff --check
```

The geographic checks require the frozen local objects. Include arbitrary-region
selection/retention checks with `node test-geography-deployment.mjs`. For each selected
package, freeze representative API cases (package root where facts exist, a nested
region and a hotspot where available), season boundaries and exact photo credits.
The optional `scripts/test-seasonal-daily.mjs` independent daily-comparison script
is an NC/Colombia regression
fixture requiring those private analytical databases, not a universal deployment
requirement or a source of geography selection. Supply
`EBD_COMMON_OBJECTS_DIR` where supported if using a different object directory.
The older NC tests still need legacy artifacts in their documented directory.
The PostgreSQL check uses a disposable loopback cluster; it does not touch production.
Record explicitly if an optional/environment-dependent check cannot run; do not
report it as passed. Also run the repository's secret/security checks described in
[SECURITY.md](SECURITY.md). Review findings, not only green workflow badges.

Once code and data preparation are committed and pushed:

```sh
git status --porcelain
git rev-parse HEAD
git rev-parse 'HEAD^{tree}'
git ls-remote --exit-code origin refs/heads/dev
```

Require a clean tree and the selected SHA at remote `dev`. Tests/builds may create
ignored output; never hand-edit that output. `.github/workflows/security.yml`
currently runs on main pushes, PRs, schedules and manual dispatch, not every dev
push. Open a PR or deliberately dispatch applicable checks when a candidate needs
GitHub verification. A dev push by itself is not a CI success record.

## 6. Staging source and archive handoff

Staging uses the supported Sites connector and installed source helper. Native
operations below are **not shell commands** and this repository supplies no
general-purpose standalone Sites publishing CLI. A deployment script must have a
supported connector/tool adapter, or pause for an operator to perform those steps.
Do not invent REST endpoints, extract browser cookies, or invoke private APIs.

1. Call `get_site` for the existing project. Confirm identity, audience, currently
   deployed version and URL. Record the previous saved version for rollback.
2. Obtain `create_source_repository_write_credential` for the same project. Keep
   the returned object in memory. In `work_proxy` mode there is no token to extract;
   use its supported helper/remote transport unchanged.
3. Discover the installed plugin root (`scripts/site-workflow.mjs`); its versioned
   absolute path is machine-specific. Open from the intended checkout:

   ```text
   node <sites-plugin-root>/scripts/site-workflow.mjs --project-id <existing-project-id>
   ```

   Use a PTY. After `Ready for Site workflow JSON on stdin (input is hidden).`,
   send one newline-terminated JSON object containing `credential`. For opening,
   omit `archivePath`. Retain the complete returned opening object and use its
   `checkout_path`. It is not the same as the credential object.
4. Compare the opened source to the frozen candidate. The Sites source remote and
   GitHub origin can differ. The helper can fast-forward or refuse divergent
   history; it must not be bypassed by a force push or destructive reset. Resolve
   differences deliberately and repeat candidate verification if runtime content
   changed. Ensure the source intended for deployment is committed on GitHub.
5. Build in that returned checkout using `node scripts/build-worker.mjs`. Its output
   is `dist/server/index.js`; the copied hosting manifest is
   `dist/.openai/hosting.json`. The source manifest must keep `project_id`, `d1: DB`
   and `r2: EBD_BUCKET`, and must omit `static` for this Worker application.
6. Run the helper again with a new absolute archive destination outside the checkout.
   The newline-delimited stdin object contains `credential`, the **complete** opening
   result as `source`, remaining ordered argument-array `commands`, and `archivePath`.
   Use `commands: []` if those checks/builds already passed on unchanged inputs.
   The helper commits/pushes source and creates the archive. Any newly created source
   commit must also be on GitHub and have the approved candidate's runtime/data tree.
7. Retain its exact `project_id`, `commit_sha`, and `archive` result. Verify exit
   status, archive readability and SHA-256. Inspect archive members without changing
   them: Worker output, manifest, and `dist/.openai/drizzle/` must be present. The
   plugin packages the Drizzle migrations and journal from the source checkout.

The credentials must never be written into the stdin transcript, a JSON file, shell
history, or release receipt. The helper's source/opening results can be retained
without the credential. An expired credential requires a fresh supported credential,
not a patched helper. Never replace the produced archive before the save completes.

## 7. Save and deploy staging

1. Call `save_site_version` using the exact helper-returned project, commit and
   archive fields. Persist the returned saved-version ID. A source-only saved
   version does not substitute for an archive-backed version.
2. Preserve the observed audience. The existing shared staging site uses
   `deploy_site_version(project_id, saved-version-id)` through its tool schema.
   If the audience genuinely changes to owner-private, use the skill's matching
   private-deployment operation; do not change audience merely to deploy.
3. Persist the actual deployment ID, status and literal URL. Sites applies pending
   D1 migrations **before uploading the Worker**. A failed deployment can therefore
   leave new schema with the previous app still active. Read actual migration state
   before retrying or rolling back; never edit an applied migration or journal entry.
4. A nonterminal publish result is not success. Retain the IDs and resume status
   inspection through the supported provider operation instead of issuing another
   deploy. When operating through the current Sites skill, follow its asynchronous
   handoff/status rules rather than an unbounded polling loop. Record a terminal
   succeeded result before moving to data/readiness verification.

This task's dev source includes additive migration `0004_user_statistics`; staging
must apply it before serving the statistics API. No production database data is
copied into D1. Protect pre-release D1/review data with the provider's supported
backup/export procedure. No universal D1 backup/restore CLI is checked into this repo;
an external script must supply that provider integration and record its receipt.

## 8. Load staging seasonal objects

The Sites archive contains application metadata, not the content-addressed seasonal
objects. After the matching Worker is deployed, upload each unique common chunk to:

```text
POST <staging-url>/api/geography/import?sha=<chunk.sha256>
Content-Type: application/octet-stream
Body: exact compressed chunk bytes, unmodified
```

Iterate `packages[].index.chunks` from the frozen registry, deduplicated by SHA-256.
Read the source bytes from `common_objects_dir/<sha256>` and verify length/hash before
sending. The endpoint accepts only hashes/sizes compiled into that Worker and
returns `stored: true`; `unchanged: true` is an idempotent success. Stop on other
statuses or an unexpected body. Do not treat a hosting login redirect/HTML page as
an upload success. Use an authorized browser or supported Sites service-access
transport with transient credentials outside logs. The reviewed repository has no
standalone common-object uploader that supplies this hosting authentication.

If retaining the legacy NC API, also ensure its `worker/nc-index.json` objects exist.
Their compatible endpoint is `POST /api/nc/import?chunk=N`, reading the exact bytes
from the selected legacy NC directory and checking that index's size/hash first.

The current common upload endpoint knows only the **currently deployed** registry.
It cannot preload hashes absent from that registry. The first deployment of a new
data revision can therefore briefly return 503 for new places until upload finishes.
Track `code_published` and `data_ready` separately and do not announce the release
as ready before both are true. A future zero-gap staging flow needs an authorized
preload mechanism or separate preauthorization/activation design; it is not currently
implemented. Keep prior content-addressed objects so older saved versions can read
their original data after rollback.

## 9. Staging verification and approval

Use the existing hosting gate. An unauthenticated redirect is not proof of an app
failure; do not make staging public as a workaround. Verify:

- `/`, `/explore`, `/quiz`, `/statistics`, `/review` and direct route reloads.
- `/api/geography/catalog` lists exactly the preparation receipt’s full package inventory/revisions and
  year ranges; country, department/county and hotspot queries return usable pools.
- Seasonal species and eligible-photo counts match local API receipts from the
  frozen packages. Check a leap day, New Year window, family filter, all-species
  sizing, original Colombia itinerary, audio quiz, and photo credits/season fallback.
- Public annotations match a fresh pre-release snapshot; guest review mutations
  remain denied. Do not hardcode historical annotation counts as perpetual truth.
- Consent/details work; a dedicated test account can change historical storage,
  sync cumulative statistics, and import a **copy** of legacy data. No quiz archive
  should be created. Guests retain ordinary quiz access and do not see account import.
- Sign-in/out use the staging return URLs. Merely opening `/review` or `/invite`
  does not establish authorization or justify sending an invitation.

Record the owner's approval with source SHA/tree, package revisions, registry hash,
Site saved version/deployment IDs and date. Staging imports do not populate the
production database. Never clear Luis Miguel's or the owner's original browser
statistics because a staging test import succeeded.

## 10. Promote the approved candidate

After approval, promote from a clean checkout. The simplest case is a fast-forward:

```sh
git switch main
git pull --ff-only origin main
git merge --ff-only "$AVIQUIZ_APPROVED_SHA"
git push origin main
# The immutable tag was already created before staging packaging.
node scripts/check-release-tag.mjs
```

Do not force this if histories diverged. Resolve the promotion, compare its tree to
the approved candidate, and restage any runtime/data/schema changes. If only release
documentation differs, record the explicit tree/content comparison; do not assert
that different commits are identical without evidence. Check applicable GitHub
security/CodeQL results on the promoted SHA and review findings before production.

The production packager requires a clean tree, branch `main`, exact HEAD equality
with remote `main`, and the annotated release tag/date verified by
`scripts/check-release-tag.mjs`. The tag must resolve to the approved staging SHA.

## 11. Package production

Use the same frozen registry and objects tested in staging. On a compatible build
host, install locked development dependencies and run:

```sh
EBD_SERVING_DIR="$AVIQUIZ_LEGACY_NC_DIR" \
EBD_COMMON_OBJECTS_DIR="$AVIQUIZ_COMMON_OBJECTS_DIR" \
node scripts/package-do.mjs
```

The final JSON is `{release, folder}`. Current implementation writes
`/private/tmp/aviquiz-<16-hex-digest>`; retain and validate that returned absolute path
rather than constructing an assumed name. The directory contains:

- `server/http.mjs`, the built Worker and standalone database/storage modules.
- Public auth defaults; production's HTTP adapter generates public callbacks from
  protected runtime configuration and `PUBLIC_ORIGIN`, without editing source.
- SQL migrations and the statistics runtime-grants file.
- Legacy and common objects at `ebd/<sha256>`, each checked against its index.
- `release.json` recording commit, branch, optional version, timestamp and file list.

The packager verifies objects but does not install production dependencies, create
the transport archive, upload, back up/migrate a database, switch services, or verify
the deployed app. It creates/reuses its digest directory; a wrapper should use a
fresh build workspace and reject unexpected pre-existing content, not assume that
an old directory is pristine. Do not rebuild or modify an approved archive in place.

Install production-only dependencies into the returned folder using a build platform
compatible with Ubuntu x86_64 / Node 24, outside the Droplet:

```sh
npm ci --omit=dev --ignore-scripts --prefix "$AVIQUIZ_RELEASE_DIR"
```

Review dependency changes that require native modules or lifecycle scripts. Do not
copy macOS-native binaries onto Linux. An already approved production `node_modules`
can be reused only after `package.json` and `package-lock.json` both compare
byte-for-byte and runtime/platform compatibility is confirmed; record its provenance.
The release digest is calculated before installing dependencies, so also record
the final archive hash and lockfile hash, not only the digest directory name.

Create a transport archive containing the directory's contents, not its absolute
parent path. On macOS, suppress AppleDouble/extended attributes:

```sh
COPYFILE_DISABLE=1 tar -C "$AVIQUIZ_RELEASE_DIR" -czf "$AVIQUIZ_ARCHIVE_PATH" .
shasum -a 256 "$AVIQUIZ_ARCHIVE_PATH"
```

Use a fresh archive path, inspect its members, and record its byte size and SHA-256.
Linux operators can use `sha256sum`. Reject absolute paths, `..` traversal, and
symlinks escaping the release directory; ordinary internal npm symlinks are expected.
No `.env`, private keys, databases, source `.git`, raw EBD, or browser profile belongs
in this archive. Include `node_modules`; it is installed after `release.json` is
created and is not individually enumerated in that file.

## 12. Transfer and verify production files

Use the existing SSH agent and verified host key. Never disable host-key checking.
Upload as `deploy`, for example:

```sh
scp "$AVIQUIZ_ARCHIVE_PATH" deploy@104.248.108.210:/srv/aviquiz/releases/
```

Remote deployment logic, running as `deploy`, must:

1. Hold `flock` on `/srv/aviquiz/.deployment.lock` for the deployment critical section.
2. Record `readlink -f /srv/aviquiz/current` and that release's `release.json`. Preserve
   the previous release and objects; historical names in DO-PRODUCTION.md are not
   necessarily today's rollback target.
3. Check free space for the archive, extracted release/dependencies, backups, and
   one retained rollback release. Do not copy EBD analytical datasets onto this host.
4. Run `sha256sum` on the uploaded archive and compare the local receipt exactly.
5. Inspect members before extracting into a **new** `/srv/aviquiz/releases/<release>`
   directory. Reject existing/different content rather than overwrite a live release.
6. Use service-readable permissions, e.g. group `aviquiz` and no world access. Do
   not follow unsafe archive links or restore arbitrary ownership from the builder.
   The release owner should be `deploy`; service code is immutable by release policy.
7. Compare `release.json` commit/tag to the approval receipt and verify all `ebd/`
   bytes against the approved registry/legacy index. The archive hash covers the
   packaged code and dependencies; `release.json` is metadata, not a signature.
8. Check environment compatibility without printing secrets: `PUBLIC_ORIGIN` must
   be `https://aviquiz.org`, `DB_DRIVER=postgres`, TLS verification/CA must be retained,
   and `EBD_DATA_DIR` must be unset (release-local default) or point at the approved
   complete object set. An override pointing at an old folder can cause data 503s.

Do not overwrite systemd/Caddy configuration or protected environments merely to
deploy application code. Preserve existing Roles Anywhere supplementary-group and
certificate configuration; repository service templates may omit installed drop-ins.

## 13. Production backup, migration and grants

This is a separate root-authorized phase. The `deploy` user can manage the app service
but cannot read migration credentials or perform arbitrary privileged operations.
Use `/etc/aviquiz/migration.env` with systemd `EnvironmentFile` loading; do not shell
`source` it or place the database URL/password on a process command line.

Required algorithm for the privileged deployment adapter:

1. Make a native PostgreSQL custom-format dump under `/root/aviquiz-backups/`, with
   mode 0600 and a unique name. Use matching PostgreSQL 18 `pg_dump`/`pg_restore` tools.
   Existing one-off `deploy/upgrade-invitations.mjs` and `upgrade-geography.mjs` show
   the protected-environment backup pattern, but are not generic update commands:
   their imports and grant filenames depend on a prepared support-directory layout.
2. Parse the loaded `DATABASE_URL` in memory. Pass host, port, user, password and
   database to `pg_dump` through its child environment (`PGHOST`, `PGPORT`, `PGUSER`,
   `PGPASSWORD`, `PGDATABASE`); retain `PGSSLMODE=verify-full` and `PGSSLROOTCERT`.
   Arguments contain only `--format=custom --no-owner --no-acl --file <backup-path>`.
   Never print the URL, child environment or raw driver errors.
3. Require a successful dump and readable `pg_restore --list`; record backup size,
   SHA-256 and protected path. Listing verifies readability, not a full restore test.
4. Compare applied migration IDs/checksums to the release migration plan. Unknown
   applied migrations, edited history, or an incompatible schema must halt activation.
5. Run the new release's migration CLI as schema owner. For example, on the server
   as root (use a unique, validated unit name):

   ```sh
   systemd-run --wait --collect --pipe \
     --unit="$AVIQUIZ_MIGRATION_UNIT" \
     --property="WorkingDirectory=$AVIQUIZ_RELEASE_DIR" \
     --property=EnvironmentFile=/etc/aviquiz/migration.env \
     /opt/node24/bin/node server/database/migrate.mjs
   ```

   The CLI applies all pending files under `migrations/postgres/` in a transaction
   with checksummed migration history and a PostgreSQL advisory lock. It does not
   back up, seed accounts, import data, or grant runtime permissions.
6. Apply applicable runtime grants using the schema-owner connection with verified
   TLS. Current feature files are `deploy/invitations-runtime-grants.sql`,
   `deploy/geography-runtime-grants.sql`, and `deploy/statistics-runtime-grants.sql`.
   Apply only reviewed grants for installed features. The production packager now
   includes the statistics grant file; older grant files must be supplied separately
   from the exact approved checkout if needed and hash-checked on transfer.
   A privileged Node wrapper can use `resolveDatabaseConfig(process.env)`,
   `postgresPoolOptions(config)`, `new pg.Client(...)`, and `client.query(sql)` to
   execute these files without printing connection values. Close the client even
   on failure. No generic root backup/migrate/grant wrapper exists for all features.
7. Probe using the **runtime** environment and role: `createDatabase(process.env)`
   plus read-only queries should confirm connectivity, TLS, and SELECT access to
   required tables, including both statistics tables. Confirm required INSERT/UPDATE
   privileges without granting schema creation, superuser, or audit mutation rights.

For statistics, `0004_user_statistics` adds preference and aggregate-summary tables.
No user's browser history is imported during deployment. Users explicitly import
their own old snapshot after sign-in; preserve the browser copy until success.

The additive migrations currently in source are intended to coexist with the old
application during transition. For any future incompatible migration, explicitly
plan a maintenance window or expand/contract release; do not infer compatibility.
Coordinate application write access during backup/restore planning. A backup file
is not permission to restore it over new user activity automatically.

## 14. Activate production and check readiness

Only after files, dependencies, database and grants pass, atomically change the
symlink on the same filesystem. Example remote Linux commands as `deploy`:

```sh
ln -s "$AVIQUIZ_RELEASE_DIR" /srv/aviquiz/.current-next
mv -Tf /srv/aviquiz/.current-next /srv/aviquiz/current
sudo /usr/bin/systemctl restart aviquiz.service
sudo /usr/bin/systemctl is-active aviquiz.service
curl --fail --silent --show-error http://127.0.0.1:3000/healthz
```

Validate the release path under `/srv/aviquiz/releases` before this step. If the
temporary symlink already exists, inspect it and resolve the interrupted operation;
do not blindly remove an unrelated path. These commands belong inside the remote
deployment lock. This is an atomic path switch plus a service restart, not a
zero-downtime multi-process rollout.

Other loopback requests need `Host: aviquiz.org` because canonical-host checks are
intentional. Verify externally from the operator machine:

```sh
curl --fail --silent --show-error https://aviquiz.org/healthz
curl --fail --silent --show-error https://aviquiz.org/api/geography/catalog
curl --fail --silent --show-error \
  "https://aviquiz.org/api/geography/quiz?place=$AVIQUIZ_CHECK_PLACE&from=2000-09-01&to=2000-09-30"
```

Repeat the quiz probe for every selected package using its frozen test-case list,
including geographically diverse retained-package checks. Do not infer country-wide
facts from the existence of state packages. Compare returned revisions/counts to
the frozen local and approved staging receipts,
not old hardcoded example counts. Repeat the staging functional/security checklist
for the production environment. `/healthz` checks basic DB access, not package
coverage, new table grants, login, or every feature. Production uses packaged files;
do not POST data to the staging import route on the read-only filesystem adapter.

Record actual `current`, release commit/tag, health result, package revisions,
annotation parity, access denials and manual sign-in outcome. Root can inspect
`systemctl status aviquiz caddy` and redacted journald output if checks fail.
Never log request credentials or protected process environments.

## 15. Rollback and failure recovery

| Failure point | Required behavior |
| --- | --- |
| Candidate/data validation | Stop; no publication. Retain reports and fix inputs. |
| Source-helper or archive save | Keep local source and result IDs. Reconcile/renew access; do not deploy a different archive under the old commit. |
| Sites migration/deployment | Determine which migrations actually applied. Preserve the old saved version and database; don't edit applied SQL. |
| Staging object upload | Retry exact missing hashes idempotently. Report code published/data incomplete; don't approve the release yet. |
| Production archive verification | Reject it before extraction/activation. Do not overwrite the previous release. |
| Backup/migration/grants | Keep `current` unchanged. Inspect actual schema before retrying; restore is a separate reviewed operation. |
| New app fails after activation | Restore the recorded prior symlink, restart and recheck, if its code is schema-compatible. |

Staging code rollback redeploys a known-good **saved version from the same project**,
retaining audience. Its original content-addressed objects must remain available.
Production code rollback uses the recorded prior release path and the same atomic
symlink/restart procedure. Do not infer a rollback path from a dated document.

Neither rollback reverses database migrations, account/statistics writes, published
annotations, credentials, browser storage, or external media changes. Keep additive
tables and user data. An old app may stop saving account statistics during rollback;
record that limitation instead of deleting data or replaying unverified browser
snapshots. Incompatible schema rollback requires its own recovery plan and approval.

## 16. State contract for a deployment script

The following is a proposed orchestration contract, **not** the output of an existing
all-in-one command. Persist nonsecret state atomically after each successful phase:

| Phase | Required outputs / evidence |
| --- | --- |
| `candidate_frozen` | GitHub candidate SHA/tree, branch, lockfile/tool versions, tests/security receipts |
| `data_frozen` | Package paths/revisions/manifest hashes, registry hash, common and legacy object hashes/sizes |
| `staging_packaged` | Source-helper project/commit/archive, archive hash, migration journal/file hashes |
| `staging_published` | Saved version, deployment ID, literal URL, succeeded status |
| `staging_data_ready` | Each common/legacy object upload acknowledgement and successful representative reads |
| `staging_approved` | Owner approval tied to the above code/data/verification evidence |
| `production_packaged` | Main commit/tag, returned release ID/folder, final archive hash/size, dependency provenance |
| `production_prepared` | Verified upload/extraction, previous release, private backup receipt, migration/grant results |
| `production_active` | Actual current symlink, service/HTTPS checks, observed package revisions |

Suggested functions are `freezeData`, `verifyCandidate`, `packageStaging`,
`publishStaging`, `loadStagingObjects`, `verifyStaging`, `promoteApprovedCandidate`,
`packageProduction`, `prepareProduction`, `activateProduction`, and target-specific
`rollback`. Require an explicit target and approval input; never choose production
from a missing/unknown argument. Resume from recorded IDs and hashes, not the latest
available artifact or whichever branch happens to be checked out.

Existing tooling covers data assembly/validation/preparation, Worker builds, the
Sites source/archive helper, production file packaging, database migrations and
individual runtime grant SQL. Remaining orchestration work includes provider tool
transport, hosting-authenticated staging data upload, a generic privileged backup/
migrate/grant adapter, production transfer/activation, release receipts and rollback
automation. Implementing those adapters is separate from this documented procedure.

For operating details see [RUNBOOK.md](RUNBOOK.md), [DO-PRODUCTION.md](DO-PRODUCTION.md),
[STATISTICS.md](STATISTICS.md), [SECURITY.md](SECURITY.md), and the
[geography CLI workflow](docs/ebd-geography-cli.md). Where historical release notes
conflict with this procedure, inspect current source/live state and record the
resolution; don't execute obsolete one-off commands simply because they appear
in an earlier deployment record.

## Language message assets

Application wording is authored in `locales/{en,es-CO}/*.json`; page structure is
authored in `pages/*.html`. See [I18N.md](I18N.md). Before either staging or
production packaging, run `npm run test:i18n`; `node scripts/build-worker.mjs`
automatically generates the message resources and both language variants. Commit the
generated assets together with their canonical sources before release-source
verification. Do not edit generated `dist/*.html` directly.

The Worker contains the browser message resources and its own server runtime.
The standalone DigitalOcean package additionally includes `dist/i18n.mjs`,
`dist/messages-en.mjs`, `dist/messages-es-CO.mjs`, `dist/locale-preference.mjs`,
`dist/i18next.mjs`, and `dist/i18next-LICENSE.txt` for
server adapter imports. `scripts/package-do.mjs` adds these files to the release
manifest and digest. Deployment scripts must retain them. No extra runtime service is required. English is the default; the header selector
sets a host-specific language preference cookie. The Worker embeds both generated
HTML variants and message bundles. Run `npm run test:language` before promotion
and have native speakers review the Spanish interface in staging.

## Public release notes and footer version

`data/releases.json` is the canonical footer version and release history. The
version link targets `/releases#release-<tag>`; the general link targets
`/releases`. Both languages are generated with the normal message/page build.
Descriptions live in `locales/{en,es-CO}/releases.json`. A release contains a
brief introduction and key-item bullets. Sections are ordered by descending
semantic version, regardless of date, staging status or deployment order. A newer
release includes earlier capabilities unless its notes explicitly say otherwise.
`includedIn` can link a historical candidate to the later release carrying all its
changes. It must name a newer existing version. Alpha.2 explicitly includes alpha.1.

`releaseDate` is the initial packaging/tagging date (America/New_York), finalized
before the immutable tag and first staging package. A null date means an unpackaged
and untagged development candidate; it says nothing about production availability.
The same tagged source and date travel through staging and production. Promotion,
redeployment and target-specific packaging do not redate the release. Operational
receipts retain the actual deployment date/timestamp separately.

Before initial packaging: update the date, regenerate pages, commit/push, create
and push the annotated tag, and run `node scripts/check-release-tag.mjs`. The
checker verifies the tag points to HEAD, matches the manifest and has the same
New York calendar date. The production packager runs the same verification. Never
move or recreate an existing tag; source corrections require a later release.

Historical migration: v0.1.0-alpha.1 was packaged/tagged November 24, and
v0.2.0-alpha.2 November 28. Alpha.1's November 27 date comes from its documented
staging package; it was never given a Git tag and is retained as a historical
candidate included in alpha.2. Do not invent a production deployment or a retroactive
Git tag for it. The former `productionDeployedAt` field has been replaced by
`releaseDate`; old deployment receipts below describe the previous policy.

For each subsequent release, add an entry and localized wording, update
`currentTag`, and retain older entries and anchors. Run
`node scripts/build-worker.mjs`, `node test-release-notes.mjs`,
`node test-i18n.mjs`, and the normal release checks. Published notes are part of
the immutable application artifact and change through the usual reviewed release
workflow. No database or external release-notes service is involved.

## Staging receipt - November 27, 2026

Staging version **57** is published at
https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site from frozen GitHub
commit `e4986df1fd93a3c273393f75ebe205471bf9c163`. Deployment ID:
`appgdep_6b0a20c712e48191ae9cc458a02e7e3e`. The saved version is
`appgprj_6ade5e114ee881919dad878f0f62fb49~appgver_07ed89729e348191a6605bc767b57fb7`.
The archive SHA-256 is
`ec162b7fc47d902ce306ecf4b6fac314cc38f895209b310bc3a1cd70c9939ae4`.
The custom staging audience remains unchanged (access-policy revision 1).
Previous saved version 56 remains the code rollback reference; old objects were
retained. The additive statistics migration created `user_statistics_settings`
and `user_statistics_summary`; rolling code back does not remove those tables.

Both common packages were assembled from the same consistent SQLite backup of
the finished collector. NC has 457/457 species with photo references; Colombia
has 1,964/1,964. The shared queue has dated photos for all 2,171 unique species.
Quarter coverage is not complete: 8,630 of 8,684 slots reached the two-photo
target, with 39 needs-review slots and 15 partial slots remaining. Those gaps
were preserved, not retried or hidden. Package revisions:

- US-NC: `fc9668667dfa94abd20a0a8f87b3611e9c22f263548c3debd4f226031a7b02d9`.
- CO: `c473cdc3e4ca6a1da755cbddc18d9d5eb228144ca3525441b8624ef0f9eac1a5`.

All 11 unique common objects (41,619,824 bytes) passed local and upload digest
checks. Eighteen live API comparisons matched frozen local species/pool counts,
sampled seasons, and photo/date/credit signatures: NC, Chatham, Jordan Lake,
Colombia, Meta and a Caldas hotspot across autumn, New Year and leap-day windows.
Spanish country-level API output also passed. English/Spanish page routes,
month/day controls, footer/version notes, 126 unchanged approved annotations,
and guest review/statistics denial were checked. The installed statistics tables
were observed through the supported Sites database reader. Local application,
metadata, geography, release-notes, consent/history, authorization, standalone
HTTP, SQLite/PostgreSQL, and independent daily-data comparison checks passed.

Private photo snapshot, paginated logical backups of the eight non-cache staging
user/review tables, public-annotation baseline, gap list, package receipts,
archive, upload receipt and API comparisons are retained under
`outputs/releases/alpha02-staging-20261127/` at the workspace root, outside Git.
The logical backup is a paginated read, not a provider transaction/PITR image;
regenerable location cache rows were excluded.

Production is unchanged. `v0.2.0-alpha.1` is still a preview: no production date
or Git release tag was assigned. Native-speaker Spanish review, interactive
signed-in statistics/import testing, and owner staging approval remain required
before production promotion. Use a copy of browser statistics for import tests.

## Production receipt - November 28, 2026

Owner-approved staging version 58 (`1a27491cfc399d180373512feec6187a43dac7a0`)
was promoted as **v0.2.0-alpha.2**. The only candidate content changes before
promotion finalized `productionDeployedAt` to November 28 and regenerated its
localized pages. Main and the immutable tag point to
`41f8c2203fed72b9f481d0fa5df0cfe6200b3a10`.

Active production directory: `/srv/aviquiz/releases/aviquiz-1fdeeb1269406285`.
Archive SHA-256: `91fc344819b19f425001a085b5e3c7df9581ba4a5c8a861b225ff793d2e23808`.
Previous release `/srv/aviquiz/releases/aviquiz-1d80e9838caf2fa6` remains available
for code rollback. Both serving package revisions match staging version 58.
A verified readable native PostgreSQL backup was retained at
`/root/aviquiz-backups/pre-alpha02-2026-11-28T11-01-32.555Z.dump` (55,891 bytes);
this was a backup-readability check, not a restore exercise. Migration
`0004_user_statistics.sql` and its runtime grants succeeded before activation.
The running service configuration and certificate authentication were preserved.

Public HTTPS health, release/date, all main page navigation targets, photo credits,
and 18 NC/Colombia seasonal quiz count comparisons passed after activation. The
collection contains 2,171 unique species, 34 first-level geographies and 8,872 sites.
Signed-in browser-statistics import still requires the user's own interactive test.
Luis Miguel's supplied Cognito subject was matched to the active production account
and expected email; only `users.invite` was granted, with an application audit row.
No AWS account call or invitation email was required by this operation.

GitHub CodeQL, Gitleaks, dependency audit and PostgreSQL 17/18 integration passed.
The regression job failed at `test-geography.mjs` because the private common-object
directory is absent on GitHub runners; that complete test passed locally against
the frozen data. The follow-up development work supplies self-contained fixtures
for CI and keeps full local data comparisons. This failure was not recorded as a
successful CI workflow. Staging remains version 58, with its existing access controls.

## Follow-up development: external catalogs

The development serving format is specified in [docs/serving-format.md](docs/serving-format.md).
Its registry no longer embeds `catalog`, full `nodes`, or a full place index.
Before packaging either target, run `scripts/verify-seasonal.mjs` against the
selected manifest and object directory. Enumerate objects with `servingObjects()`
from `scripts/serving-release.mjs`: this includes navigation shards, species shards,
per-package bird indexes and fact chunks. The older chunk-only instructions in
sections 4/8 describe alpha.2's embedded format and are insufficient for the new
format. Never mix an old manifest or upload list with the external-catalog reader.

Use `scripts/upload-seasonal.mjs` for private Spaces preload and digest verification
before activation; credentials are read only from the protected runtime file.
The manifest is still committed/code-pinned. Retain objects for previous releases;
rollback switches code and its matching manifest together. No external-catalog
code, storage-driver change or new R2 objects have been deployed by the alpha.2
production promotion. The first staging transition needs a compatible preload
bootstrap or a documented controlled data-loading interval because its old import
endpoint cannot accept hashes absent from the active registry. Preserve staging
access controls throughout; an HTTP login page is not an import acknowledgement.


## Public and technical release notes

Website message bundles contain only user-visible changes and relevant limitations.
Exclude CLI commands, processing/collector internals, schemas, package formats,
deployment procedures and internal permission machinery from the public notes.
Keep technical notes in `docs/releases/<tag>.md`, committed with the release, and
publish that document as the matching GitHub release's notes. GitHub notes are
engineering-oriented but still public in this repository: exclude credentials,
private identities and sensitive infrastructure details. Never imply a development
change shipped in an earlier tagged binary. GitHub release publication must use
an existing immutable tag; publishing notes is not an application deployment.


## Production receipt - alpha.4, November 28, 2026

Owner-approved staging version 60 was promoted unchanged to main:
`e19efb375e4d71909e8e033f2a33b27a0348cfc3`, tag **v0.2.0-alpha.4**. Its November 28
packaging date was retained. PR #7 is merged. Active directory:
`/srv/aviquiz/releases/aviquiz-28f0911786bd6851`. Archive SHA-256:
`c2974d25b3d9f34375995a468db1e1259fe0cf8645e6513bfe19f2ef2229296d`.

Production now uses `EBD_STORAGE=spaces` and a Spaces-only package backed by the
verified receipt for all 525 common and four legacy objects. The private-only
adapter resolves through `10.116.15.254`; TLS verification is retained. The secret
stays in `/etc/aviquiz/spaces-secret`, root-owned and readable only by the dedicated
service group. Do not copy it into source or a release. Existing authentication
certificate configuration/drop-ins were preserved. No AWS account call was needed.

The PostgreSQL backup is
`/root/aviquiz-backups/pre-alpha04-2026-11-28T13-07-01.571Z.dump` (74,106 bytes),
verified readable with pg_restore's listing. Migration validation applied no new
migrations. Before switching traffic, an isolated loopback service under the runtime
user passed 18 exact photo/date/credit comparisons through private Spaces plus
bilingual launch/release checks. The isolated service was then stopped. Production
health, 18 seasonal comparisons, credits, protected guest API denials and bilingual
browser checks passed after the atomic path switch/restart. Observed main-service
memory peak during verification was approximately 313 MiB.

Rollback retains `/srv/aviquiz/releases/aviquiz-1fdeeb1269406285` and the protected
environment backup `/root/aviquiz-backups/env-pre-alpha04-20261128T130702Z`.
Restore BOTH the old environment and old symlink before restarting if rolling back
to alpha.2: it uses the filesystem adapter. Do not remove Spaces objects, user data,
or additive schema during code rollback. No database restore was performed.
Private detailed receipts are in `outputs/releases/alpha04-production-20261128/`
at the workspace root. Staging remains version 60 with its existing access controls.
The owner's geography-menu observations will be investigated separately.

## Persistent sign-in activation (separate from deploying code)

Server sessions are opt-in: `AUTH_SESSION_ENABLED=true`. Until activated, the
existing browser OIDC flow remains in use. Activate in staging and verify there
before production. No new AWS IAM principal, access key, or Cognito app-client
secret is required. The existing public app client uses authorization code + PKCE
and the OAuth token endpoint with refresh-token rotation.

1. Confirm the app client has refresh validity **365 days**, access and ID validity
   **1 hour**, refresh rotation enabled with **30-second** grace, and revocation
   enabled. `ALLOW_REFRESH_TOKEN_AUTH` must be disabled. These account changes
   require the operator's authorization; deployment does not perform them.
2. Create **separate 256-bit encryption key rings for staging and production**.
   The following local preparation writes protected files without printing keys:

   ```sh
   mkdir -m 700 -p "$HOME/.config/aviquiz"
   node scripts/create-session-key.mjs --output "$HOME/.config/aviquiz/staging-session-keys.json"
   node scripts/create-session-key.mjs --output "$HOME/.config/aviquiz/production-session-keys.json"
   ```

   Paths must be absolute and outside the source repository. Existing output files
   are never overwritten. Do not paste the contents into chat, commit them, or put
   them in shell arguments or release artifacts. Securely back them up separately.
3. Apply database migration `0005_auth_sessions` with the existing migration
   workflow. For PostgreSQL, apply `deploy/session-runtime-grants.sql` as schema
   owner after migration; the runtime role needs CRUD on the two new tables.
4. Provision each ring as protected **runtime configuration**, independently of
   the code release. Standalone: install at `/etc/aviquiz/session-keys.json`, owned
   by the service user (or root with a service-only group), mode `0600` or `0640`,
   then set `AUTH_SESSION_KEYS_FILE` to that path. Sites: set `AUTH_SESSION_KEYS`
   as a platform runtime **secret**, not a variable in the hosting manifest.
   Configure one source only. Neither key files nor resolved values are packaged.
5. Set `AUTH_ENABLED=true`, `AUTH_SESSION_ENABLED=true`, `AUTH_SESSION_DAYS=365`,
   and the correct `PUBLIC_ORIGIN` for that deployment. Preserve the existing
   issuer, public client ID, domain and `/auth/callback` plus `/` logout URLs.
   HTTPS is required. Standalone startup rejects missing or unprotected keys.
6. Start/restart using the normal deployment workflow. Verify `/auth-config.mjs`
   exposes `sessionMode: "server"` and **no encryption keys**. Sign in freshly;
   existing legacy browser tokens are not imported. Verify close/reopen, another
   tab, renewal after an hour, sign-out across tabs, and uninterrupted guest quizzes
   with the actual provider. This provider acceptance test is still required before
   enabling in production; offline tests do not change Cognito settings.
7. Run session maintenance every minute under the same protected runtime
   environment. On standalone, the command is
   `node server/session-maintenance.mjs`; use a systemd timer with the service's
   existing EnvironmentFile, user and working directory. Never source an untrusted
   environment file in a shell. Sites exposes a `scheduled` Worker handler. Where the hosting connector cannot
   configure cron, set `AUTH_SESSION_ACTIVITY_MAINTENANCE=true`: session requests
   schedule bounded background cleanup at most once per minute per isolate, with
   at most two provider revocations per run. There is no idle timer; queued retries
   resume with traffic. This is the staging fallback, not a guaranteed one-minute
   schedule. Standalone production retains its systemd timer requirement. The code deployment alone
   does not create a timer or cron trigger. Maintenance retries up to 20 pending
   provider revocations and removes up to 100 expired rows of each kind per run.

Persistent sessions are deployment-local. The logical account/statistics snapshot
import/export deliberately excludes `auth_sessions` and `auth_login_transactions`.
Moving data between staging and production must not move signed-in sessions.
Database backups may contain encrypted sessions; protect these and the separate
key backups. Restore sessions only to the same trusted environment.

To roll back activation, set `AUTH_SESSION_ENABLED=false` and restart. The legacy
flow requires fresh sign-in. Keep the new tables and keys; do not roll back an
applied migration. Rollback disables cookie authentication but does not revoke
already-issued provider credentials; maintenance/revocation should be addressed
explicitly rather than deleting pending rows.

For encryption-key rotation, create a new ring with retained old keys:

```sh
node scripts/create-session-key.mjs --output /protected/new-session-keys.json --previous /protected/current-session-keys.json
```

Provision the new ring through the same secure runtime path and restart. New writes
use its active key; existing sessions decrypt using retained key IDs and are
re-encrypted on renewal. Retain prior keys for the maximum remaining session
lifetime, including backups. Removing a key forces affected users to sign in again
and prevents queued credentials encrypted with it from being revoked. Never reuse
keys across environments.


## Production handoff - November 29, 2026: alpha.7

Approved staging version 63 was promoted as `v0.2.0-alpha.7`, unchanged source
`2246f78072a3b2e23efa331a03efb2ac2ce93a76`; its November 29 packaging date
was retained. Production is `/srv/aviquiz/releases/aviquiz-50164aca9ab18e7e`,
with `/srv/aviquiz/releases/aviquiz-28f0911786bd6851` retained for rollback.
No environment changes or new migrations were needed; restore the old symlink
and restart to roll back code, without restoring the database or changing Spaces.
Archive SHA-256: `10f397093f785f3d5d37a06fa73aac1c950a8cde6d9272d443c6471393363fcc`.
Runtime dependencies were reused only after both package manifests compared equal.

The verified native backup is
`/root/aviquiz-backups/pre-alpha07-2026-11-29T14-28-03.987Z.dump` (77,508 bytes).
All GitHub checks, isolated smoke checks, 18 exact seasonal API comparisons,
annotation parity and guest restrictions passed. English/Spanish mobile navigation
passed after canceled requests; fresh logs showed zero request-failure events.
Serving revision remains `a0cfe40c46fc0ae4a808e2c09c277700bb5d11da77039bfecba45c81fea558cd`,
using private Spaces. Persistent-session changes and keys remain undeployed.
Detailed private receipts: `outputs/releases/alpha07-production-20261129/` at the
workspace root. Staging remains version 63 with its existing access controls.


## Diagnostic release verification

The TD-001 change introduces `shared/diagnostics.mjs`, the runtime `AQ-*` contract
and a read-only standalone `server/diagnose-serving.mjs` object probe. Both source
files must be in the production artifact; the packager includes and hashes them.
No schema migration, geography-data replacement, session activation or credential
change is required by diagnostics alone. Do not activate unrelated dev features
merely to deploy logging improvements.

Run `node test-diagnostics.mjs`, geography/serving/Spaces tests, bilingual checks,
HTTP and cross-provider regressions before staging. Fault injection belongs in
local fixtures or an explicitly authorized isolated test environment, never by
deleting production objects, revoking live credentials or triggering invitations.
Verify staged request IDs, start/completion events, code/readable-message pairs,
localized references and selection-preserving retry controls. Follow the new
RUNBOOK procedure as an operator before closing TD-001; retain the tested commit
and sanitized verification receipt for production approval.


## Cross-tab sign-in acceptance (TD-002)

The implementation is committed on dev; deployment alone does not switch off the
legacy per-tab flow. Use the persistent-session activation procedure above:
migration 0005, runtime grants, the already prepared **environment-specific** key
ring, `AUTH_SESSION_ENABLED=true`, correct origin and maintenance schedule. No new
AWS key, IAM user, app-client secret or additional Cognito setting is required by
the cross-tab changes. Actual provider acceptance remains necessary; fake-provider
tests do not verify the live account configuration.

Activate in staging first. Reload existing tabs once so they load the new client.
Old already-open legacy clients retain their previous JavaScript until reloaded.
Confirm `/auth-config.mjs` says `sessionMode: "server"`, without exposing keys.
Then verify in English and Spanish, using one origin and browser profile:

1. Open anonymous tab A and start a guest quiz. Sign in in tab B: A updates without
   losing its question/answers. Reload A: it remains signed in.
2. Open a new tab C: it restores the same account without another password prompt.
3. Close/reopen the browser: the persistent cookie restores the unexpired session.
4. Sign out in B: A/C update to guest, and protected APIs deny further access.
5. Switch to another account: invitation controls and statistics reflect that
   account; stale expected-account operations return 409 and trigger rechecking.
   Complete no real invitation as a smoke test.
6. Verify an in-progress quiz is preserved, but its statistics are not assigned
   to a different account after a switch. Existing pending records keep their
   owner and are neither deleted nor reassigned.
7. Check focus/reload recovery with notifications unavailable and recovery after
   a temporary connection failure. Check renewal after token expiry and sign-out
   while another tab is checking/renewing the session.

Local automated coverage: `node test-session-client.mjs`, `node test-sessions.mjs`,
`node test-statistics-client.mjs`, and the cross-provider database suite. For real
browser cookies/DOM (Node 24, OpenSSL, and Python/Playwright with Chromium), run `scripts/test-session-browser.py` with the installed
Playwright Python environment and `AVIQUIZ_NODE` pointing to Node 24. It starts only
loopback HTTP/HTTPS fixtures, generates a temporary test certificate/key, and uses
a local fake provider with ephemeral signing/encryption keys. Only this synthetic
browser context trusts its self-signed localhost certificate; production TLS
verification is unchanged. No screenshots, real credentials, external media, AWS
account operations or live provider requests are involved.

Record the tested commit and sanitized results. Obtain staging approval before
production activation; preserve the existing source/tag promotion policy.

## Staging receipt - November 30, 2026 (alpha.8)

Published **v0.2.0-alpha.8**, staging version **64**, from immutable tag/source
`29da06ec653794f8ea2ebd59060ed6ce6fd6f3e1` at the existing staging URL.
Deployment `appgdep_6b0d643a338c8191ba8fa738abb456d6` succeeded with runtime
configuration revision 4. The custom audience/access-policy revision 1 is unchanged.
Local archive SHA-256:
`7014ffa71417019520d5c79cbf0dc106f930cbb2f1b83601497c1d60e6042d1f`.
Previous version 63 is the rollback reference. Rollback also requires deliberately
restoring legacy session configuration; additive migration 0005 remains applied.

Both session tables were observed after publication. Server-session mode is active
with the prepared staging key ring stored as a platform runtime secret, 365-day
absolute lifetime and the exact staging origin/callback. Activity-driven session
maintenance is enabled; there is no idle cron guarantee. Production is unchanged.
No AWS account call, provider configuration change or invitation email was made.

Pages, release/version, guest session, encrypted login-transaction creation,
protected guest API denials, correlated geography responses and all 18 frozen
NC/Colombia seasonal species/pool/photo-date/credit comparisons passed. Existing
catalog/photo objects were retained. Local English/Spanish real HTTPS browser
fixtures, diagnostics, SQLite/PostgreSQL session/account/statistics integration,
localization, release notes and redacted credential scan passed. Returned live log
samples had outcome `ok`; this limited sample is not an exhaustive error audit.

Sandy confirmed fresh sign-in and cross-tab session sharing work in staging.
Renewal after real provider access-token expiry and longer browser-restart testing
remain acceptance checks. Receipts and sanitized HTTP checks are retained outside
Git in `outputs/releases/alpha08-staging-20261130/`. Production promotion still
requires explicit approval; do not treat the sign-in report as that approval.

## Essential adoption metrics (dev, not yet deployed)

See [docs/site-metrics.md](docs/site-metrics.md) and the approved design. Preserve
separate staging/production databases and consent/recognition by hostname. No
metrics tables are included in account/personal-statistics snapshot transfers.

1. Apply additive migration **0006_site_metrics** using the normal environment's
   migration workflow. SQLite rebuilds the constrained app_grants table while
   preserving every existing grant; PostgreSQL extends its CHECK constraint.
   Do not edit prior migrations. D1 receives the new journal entry with packaging.
2. PostgreSQL schema owner applies `deploy/metrics-runtime-grants.sql` after the
   migration, under the existing protected connection configuration. This grants
   the runtime role table access, not a user permission. No additional human
   metrics.view grants are to be made initially. Existing admins inherit access.
3. Keep `METRICS_ENABLED=false` until scheduled cleanup and the new consent UI are
   verified. The code defaults to disabled when unset. Charts load only on the
   separate `/metrics` page; Chart.js is pinned, locally bundled and packaged with
   the Worker. No analytics vendor account is required. The remote cleanup path
   described below uses a separate cleanup-only secret.
4. Configure a minute-level maintenance job under the normal protected runtime:
   `node server/metrics-maintenance.mjs`. Use the existing service account,
   EnvironmentFile and WorkingDirectory as with session maintenance. The runner
   uses only the database configuration and prints no identifiers. Install the
   script/grants from the release. Keep cleanup running when collection is disabled.
   On Sites, the Worker scheduled handler includes metrics cleanup. A deployment
   must supply a supported native cron trigger or an approved equivalent before
   enabling collection. The current connector has no native cron setting: do not
   imply that exporting a handler or opportunistic traffic cleanup creates one.
5. After the schedule, grants and migrated tables are verified, set only that
   target's `METRICS_ENABLED=true` in its protected runtime config and deploy/restart
   through the normal workflow. Do not change the auth/provider configuration.
   `/api/metrics/config` reports activation without identifiers or secrets.
6. Exercise new-visitor and returning-v1 consent on a direct `/explore` or `/review`
   entry; previous statistics consent must not authorize tracking. Check all four
   consent combinations, browser restrictions and cross-tab opt-out. Do not generate
   fake production events. Metrics begin from actual activation; old personal quiz
   histories are never scanned or backfilled.
7. Verify the admin dashboard and ordinary/guest denial, direct API/page URLs,
   7/30/90 complete-UTC-day boundaries, exact period distincts and accessible tables.
   Today's activity is intentionally absent until the next complete UTC day.
   Collection failure must not block quizzes or personal statistics.
8. Verify maintenance receipts and table retention through authorized operational
   access. Record the first real collection date and tested source/environment.
   Collection rollback is `METRICS_ENABLED=false`; preserve tables/grants and keep
   cleanup scheduled. Previously collected aggregates remain; do not roll back an
   applied schema migration or copy staging analytics into production.

The current milestone implements metrics 1–2 only. Retention/cohort, funnel,
completion-rate, frequency, failure/recovery and geography-demand views are later
milestones. They are not available merely because short-lived quiz context exists.

## Staging receipt - November 30, 2026 (alpha.9)

Published **v0.2.0-alpha.9**, staging version **65**, from immutable tag/source
`cb7c5d9316494c6596abb1c0bc830209ee7aeba8` at the existing staging URL.
Deployment `appgdep_6b0dc9acbb9c819194fa2e83fa06b3b2` succeeded with environment
revision 4. The custom audience/access-policy revision 1 and alpha.8 server-session
configuration are unchanged. Local archive SHA-256:
`e9101902a9824c7bc6c41fc6807af6aa1f91514d42389e4cf24166c1774e8035`.
Previous version 64 is the rollback reference; retain applied migration 0006.

The six metrics tables were observed after deployment, and all existing app_grants
rows compared equal before/after migration. No additional metrics.view grants were
installed. /api/metrics/config explicitly returns enabled=false: scheduled retention
cleanup is not configured through the current Sites connector. The UI/report access
and consent can be tested, but no live tracking is activated and metrics_totals was
empty. Configure a supported cleanup schedule before enabling collection.

Home/map, disabled-empty-answer markup, releases, shared server-session config,
guest metrics page/report denial, geography request references, and all 18 frozen
NC/Colombia seasonal species/pool/photo-date/credit comparisons passed over HTTPS.
No geography/photo object upload was needed. Source/archive, sanitized HTTP checks
and release receipt are in outputs/releases/alpha09-staging-20261130 outside Git.
No AWS account action, provider setting change or production deployment was made.

The publisher credential has a ten-minute lifetime. The first attempts expired
while the hidden-input approval was delayed; no helper clock/expiry validation was
bypassed. With the operator available, source synchronization and publication
succeeded. Issue the credential only after the publisher is ready and approvals
can proceed promptly. Do not store credentials in receipt files or command lines.

## Metrics retention timers (alpha.10)

Both timers run on the DigitalOcean droplet, but operate on separate environments.
Commit/push the exact source, test, tag and package staging normally. Apply migration
0006 before enabling collection; preserve existing access policies and session keys.

Production: install `deploy/aviquiz-metrics-cleanup.service` and `.timer` into
`/etc/systemd/system/`. It uses the existing protected production EnvironmentFile
and runtime DB role, never a remote endpoint. `ConditionPathExists` skips alpha.7,
which has no runner. During a future approved promotion, deploy the runner, migrate
and apply `deploy/metrics-runtime-grants.sql` before activating collection. It can
then run even while collection is disabled. SQLite deployments require an explicit
ReadWritePaths override for their database directory under ProtectSystem=strict.

Staging: install `server/remote-metrics-maintenance.mjs` into a root-owned versioned
`/opt/aviquiz-maintenance/<commit>/` directory and atomically point `current` there.
Install `deploy/aviquiz-staging-metrics-cleanup.service` and `.timer`. Provision a
new random 32-byte base64url `METRICS_MAINTENANCE_KEY` as a Sites runtime secret;
never reuse session, review or AWS credentials. Deploy the saved version to apply
that environment revision with collection still false. The protected, root-owned
0600 `/etc/aviquiz/staging-metrics-cleanup.json` contains `origin` (the exact staging
HTTPS origin), `maintenanceKey` (same secret) and `siteServiceToken` (Sites service
access token). Provision through protected stdin, never command arguments or Git.
Systemd LoadCredential makes that file available only to the staging oneshot.
The runner has a fixed staging origin allowlist, TLS verification, no redirects,
20-second request timeout and bounded response; it cannot target production.

After installing the committed files and protected credentials:

```sh
systemd-analyze verify /etc/systemd/system/aviquiz-metrics-cleanup.service /etc/systemd/system/aviquiz-metrics-cleanup.timer /etc/systemd/system/aviquiz-staging-metrics-cleanup.service /etc/systemd/system/aviquiz-staging-metrics-cleanup.timer
systemctl daemon-reload
systemctl enable --now aviquiz-metrics-cleanup.timer aviquiz-staging-metrics-cleanup.timer
systemctl start aviquiz-metrics-cleanup.service aviquiz-staging-metrics-cleanup.service
systemctl list-timers --all 'aviquiz*metrics*'
journalctl -u aviquiz-staging-metrics-cleanup.service -n 10 --no-pager
```

Require a staging `metrics_cleanup_completed` receipt and exit status zero before
setting staging-only `METRICS_ENABLED=true` and redeploying that saved version.
No migration or grant changes are needed for staging alpha.9 -> alpha.10. Verify
`/api/metrics/config` activation via private service access, and guest report denial.
Do not send synthetic adoption events. Production remains unchanged and its timer
is expected to report a skipped condition until its next approved app deployment.
Timers run each minute, staggered by 20 seconds, with at most 5 seconds jitter;
systemd prevents overlap of each service and catches up once after downtime.

### Timer installation receipt - November 30, 2026

Staging alpha.10 is saved version **66**, application source/tag
`45ade86b513eaa289e9d632d083f0e1d3ec6865c`, archive SHA-256
`edbfdc7af6fe39b37cf1e1c3ae6d6d9754ce95d32b7d6d381166d9a8f85030be`.
Environment revision 5 installed the cleanup-only secret with collection disabled.
The separately committed maintenance payload is
`ba5e41ac9ab36db94c5b0e88ef16cfb6263b0d25`, installed under
`/opt/aviquiz-maintenance/` on the production droplet. This includes the symlink
entry-point and systemd private-credential mount fixes verified on the live host.
It does not change the deployed application source or immutable alpha.10 tag.

At **2026-11-30 21:47:18 UTC**, the staging service logged
`metrics_cleanup_completed`, environment staging, deleted 0, Result success and
ExecMainStatus 0. Both minute timers are enabled. Production's service has
ConditionResult no because alpha.7 lacks the runner; its application symlink stays
`/srv/aviquiz/releases/aviquiz-50164aca9ab18e7e`. No production schema, auth,
collection setting or application release changed. Source credentials, protected
JSON and runtime secrets are excluded from this receipt and Git.

Activation completed with staging deployment
`appgdep_6b0df33d6eb881918111666f56c7bc98` succeeded at
**2026-11-30 22:05:57 UTC**, environment revision **6**. Staging-only
METRICS_ENABLED is true. HTTP checks verified enabled config, alpha.10 notes,
401 for guest dashboard/report and 403 for maintenance without its dedicated key.
No synthetic analytics events were emitted. At **22:07:23 UTC**, an automatic
staging timer run logged success with deleted 0; both timers were enabled/active,
and production still reported its expected missing-runner condition. The protected
staging configuration remains root-owned 0600. Consent is still required before
client emission; dashboard time ranges exclude the current incomplete UTC day.

## Production promotion - December 1, 2026: alpha.10

Owner-approved staging version **66** was promoted to main unchanged at
`45ade86b513eaa289e9d632d083f0e1d3ec6865c`, **v0.2.0-alpha.10**. The original
November 30 packaging date remains unchanged. Production is now
`/srv/aviquiz/releases/aviquiz-5fc643d92b06ff53`; rollback code remains
`/srv/aviquiz/releases/aviquiz-50164aca9ab18e7e` (alpha.7). Staging is unchanged.
The rebuilt Worker exactly matches the staged Worker bytes (SHA-256
`24f0aef7b38da3c4f468b89b91b6cda371a7dbc2429968b517f4da2e0c42b607`).
Transport archive SHA-256:
`29b3d0379db467a75227ae80a91d624440b39adf222cc4b70c125f6e26c3aef9`
(6,576,171 bytes). Locked production dependencies were installed separately;
npm reported no vulnerabilities. Serving remains the existing private Spaces
revision `a0cfe40c46fc0ae4a808e2c09c277700bb5d11da77039bfecba45c81fea558cd`.
No geography/photo catalog update or new Spaces upload was required.

Packaging exception: the earlier alpha.10 staging preparation mistakenly created
a lightweight tag. The existing tag was preserved. An isolated operational
packaging adapter explicitly verified its exact approved commit, pushed main,
currentTag, November 30 date and byte-identical staged Worker, while recording
this exception instead of misreporting an annotated-tag check. No application
source changed during packaging. Future releases must use annotated tags and the
normal unmodified guard; do not generalize or silently repeat this exception.

Native backup before migrations:
`/root/aviquiz-backups/pre-alpha10-2026-12-01T10-22-58.221Z.dump`, 117,116 bytes,
SHA-256 `cf38e625d141e90c13b0c212a53bac52ec355e77cf855e95dbfac3ed62d8ea74`.
The dump is readable by pg_restore --list. Additive migrations 0005/0006 and
session/metrics runtime grants succeeded; existing human grants were compared
before/after and preserved exactly. No new metrics.view grants were added.
Production sessions use their independently generated key at the protected
runtime path, with 365-day maximum lifetime; legacy tokens are not imported.
Production-only METRICS_ENABLED=true was activated after a successful cleanup
check. Consent is still required, with no automatic historical backfill.

Session cleanup uses the committed `deploy/aviquiz-session-cleanup.service` and
`.timer`, every minute at second 40 plus jitter. It requires the same
`SupplementaryGroups=aviquiz-auth` as the application because its environment
initialization reads protected runtime configuration. Support commits
`37be44baa37d00c9de9cb71773e0409d3ccf7df8` and
`46c957e` install this infrastructure and the checked-file-handle staging helper;
they do not change the approved application commit. All three timers (production
metrics, production sessions, staging metrics) passed their oneshots and remained
active. Production uses guaranteed systemd scheduling, not activity-only cleanup.

The historical PR CodeQL annotations concerned the separate staging helper:
intentional credential-file data sent only to its fixed staging origin, and a
stat/read race corrected by opening once, fstat/read on the same handle. That
helper is outside the production application package. Main CodeQL and Security
checks completed successfully. General code-scanning alert enumeration was not
available to this token (HTTP 403); this receipt does not assert account-wide
absence of alerts.

Verified isolated smoke server, 18 exact seasonal comparisons, 126 unchanged
public annotations, bilingual pages/release ordering, guest restrictions,
server-session public configuration and encrypted local login transaction (no
provider contact), runtime Spaces access and mobile consent/navigation. Browser
checks declined analytics, sent no synthetic adoption events and took no captures.
No error-priority app journal entries appeared in the final activation window.
Private receipts are in `outputs/releases/alpha10-production-20261201/` outside Git.

Rollback: under the deployment lock restore the alpha.7 symlink and the protected
`/etc/aviquiz/aviquiz.env.pre-alpha10` copy, restart, then verify health. Keep the
additive schema, key backup and native dump; do not restore the database over
subsequent user activity. Old-code cleanup services skip their missing-runner
conditions; retain staging cleanup. Existing server sessions require a separate
revocation/retention decision if reverting to legacy authentication.

## Version the EBD source separately from application semver

`data/data-provenance.json` identifies known EBD source releases and their release
months. The current source is **relSep2026 / 2026-09**. This is the EBD release,
not a photo date, selected quiz season or a guarantee of the latest split names.
Source-native taxonomy is used for aggregation; exported names are mapped through
the reference taxonomy. Later splits can lack matching source/media coverage and
are deferred to a future EBD refresh rather than assigned by guesswork.

Newly compiled serving registries retain each package's `package.release` from
the common package manifest. The two existing CO/US-NC registries predate that
field: explicit immutable package-revision mappings recover their relSep2026
provenance. Do not infer a source date from geography, app version or filesystem
timestamps. Unknown package/source metadata stops page building/packaging rather
than displaying a stale date. Mixed-source releases are supported and show each
installed EBD source month; individual geography/source associations are recorded.

For a new EBD dump, add its source ID/month to the provenance configuration,
process/rebuild packages under their actual source release, then prepare the
serving registry normally. Retain older source entries and pinned legacy mappings
while installed packages still depend on them. Do not just replace September with
a new global month while older-source geographies remain installed. Existing
package formats retain their original release fields; this is compatible optional
metadata in serving-release v1, not an app semver suffix or a format migration.

The page builder produces `dist/data-provenance.json`, rendered English/Spanish
footer notes, and the public `/data-provenance.json` resource. The DigitalOcean
packager includes the same JSON and records its resolved contents under
`release.json.dataProvenance`. That includes EBD release IDs/months, geography
associations and the serving revision, separately from version/gitCommit. Check
these identities and footer dates alongside the normal source/tag checks when
packaging, staging and promoting. Record the source versions in internal release
receipts. Keep the packaging/tagging date policy unchanged.

Validation: `node test-data-provenance.mjs`, `node test-release-notes.mjs`, serving
and geography-deployment checks, and `npm run check:i18n`. The geography integration
fixture needs the supported Python: `AVIQUIZ_PYTHON=/opt/homebrew/bin/python3.13`
on this development machine. This change does not alter the active serving
registry, upload objects, rewrite taxonomy records, or touch the running collector.

## Saved trips migration (0007)

Any candidate including the saved-trip feature must apply `0007_saved_trips` and,
for PostgreSQL, `deploy/trips-runtime-grants.sql` before activation. Both are
included by the production packager. Staging applies the Drizzle migration and
journal through the normal publisher. No new secret or AWS action is needed.
Back up user-created trips as application data; retain the additive table on a
code-only rollback. See [docs/trips.md](docs/trips.md#deployment-checklist) for the
complete target-specific checklist, runtime-role smoke checks and recovery.

The shared-geography trip update requires no additional SQL migration: version-2
itineraries fit the existing saved document column. Deploy the updated Worker,
English/Spanish pages and client modules together. Before promotion, test trip
creation and public browsing on phone and desktop: pick a country, subregion and
hotspot through the shared `/explore` dialog, edit dates, save, launch whole-trip
and single-stop quizzes, and verify table/dialog overflow and touch controls.
Existing v1 browser/link data converts on read; preserve the generated compatibility
map. See [docs/trips.md](docs/trips.md) and [MOBILE.md](MOBILE.md).

Release classification: new user-facing features, including mobile support, require
a minor-version bump during pre-1.0 development. Fixes/refinements may advance the
existing alpha prerelease number. Preserve immutable historical tags; do not
retroactively retag earlier mobile-capable releases.

## Mandatory GitHub security release gate

For every release, push candidate source to dev, dispatch `security.yml` against
that exact commit, and require a successful conclusion **before publishing the
release tag, GitHub release or staging deployment**. Running this workflow is
mandatory and authorized without another conversational permission question.
Record the run URL, head SHA and conclusion in the release receipt. Any source
change invalidates that result; test the changed source again. Production
promotion additionally requires user approval of staging and the same tested
source. Local tests or a merely queued/running workflow do not satisfy this gate.

## Production promotion - December 3, 2026: v0.3.0-alpha.5

Owner-approved staging version 70 was promoted unchanged to main/tag commit
`20af8b7c5e79123a436c10955674440518e4c3f4`. The exact candidate passed Security
checks run 47135968318 before staging; main Security checks 47151253794 and CodeQL
47151253848 also passed. Production Worker bytes matched the staged archive.

Active path: `/srv/aviquiz/releases/aviquiz-d353880b30c8d651`. Prior/rollback path:
`/srv/aviquiz/releases/aviquiz-5fc643d92b06ff53` (v0.2.0-alpha.10). Archive SHA-256:
`068f344f537986d7d6a28407f9620743632152a08e5a7ecf70073757537ba7ed`. Package/lock
files matched the prior release and its previously deployed dependencies were
reused. Geography registry and protected environment/service drop-ins were retained.

Before activation, a readable PostgreSQL 18 custom dump was taken under the
protected `/root/aviquiz-backups/` directory; migration `0007_saved_trips.sql` and
trips runtime grants were applied. Runtime-role checks verified TLS and all four
saved_trips CRUD privileges. An initial full-environment transient-unit probe
failed without activating the app; direct runtime DB checks passed, followed by
successful startup using the actual installed service configuration. The probe’s
full-environment failure was not classified as an application failure.

Post-activation checks: HTTPS health; bilingual home/explore/quiz/release pages;
alpha.5 footer; corrected six-country coming-soon legend; catalog 2,171 species /
34 geographies / 8,872 sites; September quizzes CO 1,709 and NC 318 species; guest
trips 401 and review 403. Service had zero unexpected restarts. All three cleanup
timers were active; Spaces DNS resolved privately. No user trips were created by
verification, and interactive sign-in was not tested. Staging was unchanged.

Detailed local receipt: workspace `outputs/releases/v0.3.0-alpha.5-production-receipt.json`.
Code rollback restores the recorded prior symlink and restarts the service; retain
the additive trips table and do not restore the pre-release database over user writes.
