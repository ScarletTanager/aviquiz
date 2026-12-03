# AviQuiz runbook

For the current end-to-end staging and production release procedure, use
[DEPLOYMENT.md](DEPLOYMENT.md). It consolidates packaging, data publication,
migrations, approval gates, verification and rollback. Older deployment examples
below remain operational context; prefer the consolidated procedure and the
current Sites skill when their workflow details differ.

Updated November 29, 2026. Production runs at https://aviquiz.org on DigitalOcean with PostgreSQL; ChatGPT staging remains on Sites/D1 behind its existing access control. Commands below run from the repository root unless stated otherwise.

## Identify the system before changing it

| Item | Current value / source of truth |
| --- | --- |
| Repository | <https://github.com/ScarletTanager/aviquiz> |
| Hosted quiz | <https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site> |
| Shared review workspace | <https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site/review> |
| Project ID | Read `.openai/hosting.json`; currently `appgprj_6ade5e114ee881919dad878f0f62fb49`. Reuse it; do not create a replacement Site. |
| Backend source | `worker/index.mjs` |
| Generated deployment entrypoint | `dist/server/index.js` |
| Shared database | Production PostgreSQL; staging D1 binding `DB`. Includes reviews, accounts, permissions, statistics and public directory cache. |
| Runtime configuration | `REVIEW_OWNER_EMAIL`; secret `REVIEW_AGENT_KEY` |

Use `git status --short` and `git log -1 --oneline` to identify local changes and the source revision. Use Sites `get_site` and saved-version/deployment tools for current live revision, audience, and status; local HEAD is not proof of deployment. Never change audience as a workaround for a failed operation.

See [ARCHITECTIURE.md](ARCHITECTIURE.md) for boundaries, components, and future plans.

The dev statistics MVP is documented in [STATISTICS.md](STATISTICS.md). It is not
deployed: apply migration 0004 and the explicit PostgreSQL runtime grants before
deploying compatible code. The feature stores cumulative personal totals and latest
comparisons, with no quiz archive. Existing browser history is kept until explicit
account import succeeds; do not clear testers' browser data as a deployment step.

## Page navigation checks

After deployment, check `/` (landing), `/quiz` (configuration), `/statistics` (accuracy), and `/review` (shared review). Refresh `/quiz/` and `/statistics/` directly to verify Worker aliases; assets use absolute paths. A plain static-file server previews navigation from `/`, but cannot resolve these extensionless paths on refresh. Use the built Worker for route checks (`test-review.mjs`). Check that browser Back/Forward works and existing photo/audio history remains present. Never rename storage keys as part of a display-brand change.

## Prerequisites and credential handling

See [SECURITY.md](SECURITY.md) for GitHub scans, pinned tools, local audit commands, and repository settings. Workflow changes do not deploy the site. Review CodeQL alerts as well as job conclusions; successful scanning does not mean no findings. Keep built-in secret scanning/push protection distinct from the post-push Gitleaks CI check.

- Node 24+ for ES-module tooling, `import.meta.dirname`, and SQLite-backed tests; Python 3 for the optional static preview. Run npm ci for build and authentication/database dependencies.
- Git and authorized source-repository access for publishing. GitHub `origin` and the source repository returned by Sites may differ; verify both rather than assuming a push to one updates the other.
- Access to the Sites tools and installed Sites workflow helper for hosted deployment. The helper is supplied by the plugin, not checked into this repository.
- Owner sign-in for browser review operations, or the local ignored `.review-agent.json` plus runtime-matching agent key and supported Site service access for batch operations.

Keep tokens and secret values out of command arguments, Git, manifests, batch documents, screenshots, and logs. Pass transient credentials through protected stdin/session memory. Do not print `get_site` or credential responses wholesale. Keep `.review-agent.json` readable only by its operator (mode 0600); do not rotate its runtime counterpart merely to inspect state. No production credential is needed for the automated tests.

## Start and stop a local quiz preview

For browser-only development:

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open <http://127.0.0.1:8000/>. Stop it with Ctrl-C in the terminal that launched it. If the port is occupied, identify the existing process or select another port; do not terminate unrelated processes.

This serves quiz assets only. `/api/annotations` is absent, so the browser reports shared reviews unavailable and falls back to built-in guidance. `/review` is not an equivalent local API-backed workspace; even opening `/review.html` does not provide a backend. This preview does not emulate Sites identities, D1, hosted access checks, or deployment behavior. Localhost also has a different browser-storage origin from the hosted site.

For a local API-backed server, build the Worker, then run `DB_DRIVER=sqlite SQLITE_PATH=/absolute/local.sqlite PUBLIC_ORIGIN=http://localhost:3000 AUTH_ENABLED=false node server/http.mjs` after applying migrations. No complete local Worker/D1 emulator command is maintained. `test-review.mjs` exercises the API against in-memory SQLite; it is a test, not a running development server. Do not expose a development server that accepts untrusted identity headers as production.

Browser/screen-capture automation is not part of this runbook. It has been disabled at the owner's request; use automated logic/API checks and voluntary manual browser checks.

## Validate and build a code change

```sh
node test.mjs
node test-audio.mjs
node test-app-audio.mjs
node test-accounts.mjs
node test-context.mjs
AUDIO_CATALOG_FAIL=1 node test-app-audio.mjs
node scripts/build-worker.mjs
node test-review.mjs
git diff --check
```

Stop on the first failed check and resolve it before publishing. The build must run before `test-review.mjs`, which imports the generated Worker. The build embeds current top-level supported assets in `dist/`; do not edit `dist/server/index.js` directly. When adding a new asset type, check `scripts/build-worker.mjs` because its extension allowlist determines what is embedded.

Checks cover selection/filters and matching, history/statistics, audio geography, DOM/media-event integration, experimental-statistics exclusion, personal annotation review, and the review API with real SQLite. They do not establish audible clip clarity, native-player appearance, or every arrow's visual accuracy.

Documentation-only edits do not require a Worker deployment. Changes to catalogs or application assets do; ordinary shared annotation saves do not.

## Deploy code or catalog changes

This is the current supported Sites workflow. Native tool names below are operations in the Sites connector, not shell executables.

1. Read `.openai/hosting.json`. Call `get_site` for that exact project ID and retain its audience. Record the current live saved version and take a shared-review export before a database-affecting release.
2. Call `create_source_repository_write_credential` for the same project. Keep the returned credential in session memory. Do not request automatic private publication for the currently shared Site.
3. Open/synchronize source using the plugin helper from this checkout:

   ```text
   node <sites-plugin-root>/scripts/site-workflow.mjs --project-id <project-id-from-manifest>
   ```

   The angle-bracket values are placeholders. Launch through a PTY; after the helper says stdin is hidden, send a newline-terminated JSON object containing `credential`. For opening, omit `archivePath`. Read the returned `checkout_path` and use that checkout. Retain the full opening result as `source` for packaging. Do not force-reset a dirty checkout to resolve synchronization trouble.
4. Implement the change, run the checks/build above, and review the diff. Preserve hosting bindings and secrets. Migration files under `drizzle/` must be schema-only; add a new migration rather than editing an applied one.
5. Run the same helper again with protected stdin containing `credential`, the full opening `source`, `commands` for any remaining ordered checks/builds, and an absolute `archivePath` outside the repository. Use `commands: []` when checks/build already passed on unchanged inputs. The helper commits/pushes and packages the exact source. Retain its returned `project_id`, `commit_sha`, and `archive` unchanged. Renew an expired credential before retrying; do not bypass expiration checks.
6. Call `save_site_version` with those exact returned values. Include the archive. Keep it unchanged until saving succeeds. Retain the saved version's exact `id`.
7. For the current shared audience, call `deploy_site_version` with the project ID and saved version ID. Preserve audience. If the initial status is `pending`, `building`, or `publishing`, call `get_deployment_status` using the returned deployment ID until terminal. A `failed` result is not a completed release; record the failure, project, version, and deployment IDs.
8. If `origin` is a separate GitHub mirror, push the reviewed source commit there using the configured authenticated Git workflow and verify the resulting SHA. Do not embed credentials in the remote URL. Keep release records of source SHA, saved version, deployment ID, and verification result.
9. Perform post-deployment verification below.

The provider applies declared D1 migrations during deployment. A source push alone is not proof of a running release. Never substitute an unsaved build, project ID, or deployment ID for a saved version ID.

## Verify a release

Use a signed-in authorized browser, or approved HTTP probes with the Site service credential passed through protected stdin. An unauthenticated HTTP redirect/access denial may be the hosting gate, not a Worker failure.

- Confirm deployment status `succeeded` and its literal URL.
- Confirm `/`, `/app.mjs`, `/data.json`, `/audio.json`, and `/annotation-review.mjs` return the expected content. Confirm `/review` serves the workspace shell.
- Confirm `GET /api/annotations` returns JSON and the expected coverage. Coverage was 126 approved photos / 123 species after the October 31 batch; compare against a fresh pre-release export rather than hardcoding that forever.
- Confirm an ordinary non-owner cannot fetch `/api/reviews` (403), while the owner/agent can. Loading the workspace shell alone does not prove edit authorization.
- Check the three corrected original photos remain corrected if the release affects annotations: ML433956961, ML205367721, ML279526541.
- When doing manual QA, try one photo session and one audio session, an unscored media skip, separate statistics, and an experimental session that leaves history unchanged. For personal review, mark a photo and confirm it is excluded next time while a skipped photo remains eligible.

A media HEAD request can establish availability/content type but cannot establish that a recording is clear, local, or correctly foregrounded. Do not download/rehost media to work around a remote access restriction.

## Start, stop, restrict, or roll back the hosted system

**Start/update:** deploy a saved version successfully. The managed Worker runs on requests; there is no repository daemon, `npm start`, SSH service, or process to restart.

**Stop:** there is no implemented application shutdown or maintenance switch. Use a verified provider-supported suspension/unpublish facility if one is available to the operator; this repository does not supply a shutdown command. Restricting the Site audience can limit visitor access during an incident but is not a shutdown and can affect users. Make such an access change only when explicitly authorized, record the original policy, and restore it deliberately. Do not delete the Site or database to stop traffic.

**Roll back code:** identify a known-good saved version from the same project, assess migration compatibility with the current database, and redeploy that version through the appropriate deployment tool. Check terminal status and run the smoke checks. Reconcile source history afterward so the next release does not inadvertently reintroduce the problem.

Code rollback does not roll back D1 contents, secrets, provider access settings, Cornell media, or browser-local histories. There is no automated migration downgrade. A code rollback must not be assumed safe after an incompatible schema change.

**Withdraw a bad annotation:** use `unpublish` for that exact review document, or correct and reapprove it. Saving a draft leaves the previous approved annotation live. New quizzes reload approved snapshots; already-running quizzes may retain loaded tips. No deployment is required.

## Update shared photo annotations

### Owner workspace

Open `/review` while signed in as the owner. Refresh shared state, choose a species/photo, inspect the original and eBird/Merlin account, edit the document, inspect the rendered preview, and save a draft or approve. Review visible features only; do not put an arrow on an absent feature or infer visibility from metadata. Keep original media and source attribution.

Work breadth-first: one approved photo per uncovered species before another round. Revising an already approved photo is allowed. A 409 requires refreshing and reconciling with the current revision, not forcing an overwrite. Refresh before exporting.

### Agent batches

`node scripts/review-agent.mjs` reads a JSON instruction from stdin **until EOF**, unlike the workflow helper's single newline-terminated instruction. Use a protected, echo-disabled input channel. Supported fields are:

| Field | Purpose |
| --- | --- |
| `serviceToken` | Transient Site service credential; never put this in a file. |
| `exportPath` | Absolute path for a pre-batch review-state export. |
| `batchPath` | Absolute path to a credential-free JSON array of `{action, document}`. |
| `skipApproved` | Defaults to skipping already approved photos. Set `false` only for intentional edits to them. |
| `seed` | Idempotent original six-photo import; not a normal batch operation. |

The client currently targets the hosted URL explicitly in its source; update/review that target when creating another environment. It reads `.review-agent.json` automatically, loads current revisions, saves sequentially, stops on failure, and reports coverage. A batch is not atomic: earlier successful items remain saved if a later item fails. Export/reconcile server state before retrying. Default skipping helps an interrupted approval batch resume, but must not conceal an intended correction.

Documents contain actual image dimensions, normalized arrow points, paraphrased source tips, source URL, private notes, and actual source/photo verification flags. Approval requires at least one visible-feature callout and inspected proof; setting flags in a file is not a substitute for inspection. See [REVIEW.md](REVIEW.md) for schema/limits.

After a batch, export fresh state and verify every intended photo's published features, distinct species count, and preservation of existing corrections. Shared approval and a visitor's personal “Mark reviewed & next” are separate operations; neither substitutes for the other.

## Backup and recovery

Before bulk edits, export current review state through the owner workspace or `exportPath`. Keep the export and its timestamp, source SHA, environment, and coverage in durable private storage outside Git. Exports may contain draft notes. A file left in `/private/tmp` is temporary staging, not a durable backup. The batch client creates exports with mode 0600; protect copies as well.

Git backs up application source and prepared catalogs, not D1 records or browser history. The application has no automatic export/restore scheduler. Verify provider-native database backup/recovery availability separately before relying on it; this runbook does not claim a configured backup service or recovery-time guarantee.

There is no exact database-restore command in the app. To repair selected content, compare an export to current rows and submit reviewed corrections using current revisions. The export is a `{schema, rows, coverage}` object, not a directly importable batch. Replaying it would require deliberate conversion and approval-order handling and would not preserve original revisions/timestamps. For full loss/corruption, preserve evidence, confirm provider recovery options, and plan restoration before writing new data. The seed endpoint restores only six original pilot photos.

Browser-local histories and personal review marks have no implemented backup/import UI. Do not clear site storage as a routine troubleshooting step; it removes that browser's learning history. Preserve any needed data first. A hosting-origin migration needs a separate explicit history-transfer design.

## Diagnose runtime problems

For geography/seasonal incidents, start with [Code-based incident diagnosis](#code-based-incident-diagnosis) and the [error-code catalog](docs/error-codes.md). Older symptom notes below describe earlier behavior; they do not replace code-specific diagnosis.

Record the URL/route, time with timezone, source/deployment version, user access category, browser, media asset ID if relevant, HTTP status, and reproduction steps. Redact credentials and private draft content. Browser Network/Console tools can be used manually; no screen recording is required. The app has no dedicated log viewer; standalone production provides `/healthz`. Use deployment status for release failures and any supported provider runtime diagnostics available to the operator; do not assume deployment logs explain a request-time fault.

| Symptom | Checks and response |
| --- | --- |
| Entire site inaccessible | Check Sites status, current audience, sign-in, and deployment status first. Distinguish a hosting redirect/403 from a Worker response. Preserve access policy. |
| Page loads but stale behavior | Verify live saved version/SHA; inspect `/app.mjs` and catalog responses. Reload the page. Assets use `no-cache`; do not erase localStorage. A long-lived open session may retain old state. |
| Shared tips unavailable / API 503 | Check `DB` binding, migration/deployment status, and `/api/annotations`. Missing DB explicitly returns 503; SQLite/D1 errors are sanitized. Ordinary quizzes can fall back while shared review writes remain unavailable. |
| Review API 403 for owner | Confirm authenticated identity reaches the Worker and owner ID or `REVIEW_OWNER_EMAIL` matches the provider identity. For an agent, verify both hosting service access and matching review key without printing either. Do not make the API public. |
| Save 409 | Reload current review state. Resolve a stale revision or breadth-first approval conflict, then resubmit deliberately. |
| Save 400 / 413 / 415 | Check document validation/length limits, JSON syntax, body size, action, and `application/json` content type. Cross-origin POSTs with an Origin header are rejected. |
| Photo/audio unavailable | Inspect the asset URL/status and content type. Try another candidate or skip without scoring. A Cornell outage/403 cannot be repaired by redeploying unchanged AviQuiz code. |
| Audio selector disabled | Check `/audio.json` load/validation and console errors. Photo practice should remain usable. Subspecies/locality uncertainty is a catalog limitation, not necessarily a playback defect. |
| Audio cannot be answered yet | Press Play; the app gates scoring on the playback event. Check native-player support and loading errors; retry or skip unclear/unavailable media. |
| Unexpected statistics or review birds | Check selected medium, site membership, retained last-20 attempts, strict >25% threshold, reveals, and experimental exclusion. Earlier experimental attempts were not tagged and remain in old history. Local histories differ across origins/devices. |
| Site-only rate empty or different from general rate | Check the display switch. Only answers after context tracking from this exact site with All families selected count; family/all-sites sessions cannot enter or evict this independent window. No backfill of older history is possible. Linked site lists carry `/site-only` when appropriate. |
| Site clue missing or unexpected | It is offered for family or all-sites regular/mistake-review quizzes, defaults off on page load, and uses checklist occurrence, not media locality. No named site may be assigned. It stays fixed within a question and carries visibility between questions until disabled. |
| Photo repeats in personal review | Confirm “Mark reviewed & next” was used, storage is writable, and browser/origin is unchanged. Merely opening or skipping does not mark reviewed. The original 26 require the explicit one-click mark if reviewed before tracking existed. |
| Annotation correction not visible | Verify approved snapshot, not only draft. Check exact photo ID and start a new quiz to reload tips. General fallback text is not an arrow-reviewed photo. |
| CLI succeeds partly then fails | Batch writes are sequential and partial. Export fresh state, identify the last successful item, and resume deliberately. A source credential expiry requires renewal, not changing Git URLs to contain a token. |

## Catalog and source-data maintenance

Do not rerun preparation during a routine deployment. `prepare_data.py` depends on the parent workspace's workbook/life-list outputs and `/private/tmp/ebird-taxonomy.csv`; it rebuilds checklist output and resets photo attachments. `finalize_photos.py` reattaches saved metadata from `photo-metadata.json`. These are workspace-specific utilities, not a clean-checkout ingestion pipeline. Preserve inputs, inspect the output diff, reconcile names/IDs and live annotations, then run the complete checks before publishing regenerated data.

Audio preparation is `python3 scripts/prepare-audio-catalog.py /absolute/path/to/metadata-cache`. Its cache consists of public Cornell metadata described in [AUDIO.md](AUDIO.md). It rewrites `dist/audio.json`; inspect provenance, exclusions, coverage changes, and geographic selection before building/deploying. Do not bypass source access challenges or silently substitute another media provider.

Annotation records reference catalog species/photo IDs. Removing or changing IDs can orphan published content or make it impossible to edit with current validation. Plan reconciliation before publishing a catalog replacement.

## Dormant identity/route foundation

See [AAA.md](AAA.md). `node test-accounts.mjs` validates the server libraries and staged SQL using isolated in-memory SQLite. It requires no provider or secrets. The staged `schema/identity-routes.sql` is intentionally outside `drizzle/`; do not apply it to the live database. No new account/route endpoints, bootstrap workflow, or feature enforcement is active. Existing `worker/index.mjs` remains the live owner/agent boundary. Provider selection, session verification, administrative recovery, production migration, and controller integration must precede activation. Do not deploy a simulated-identity adapter or treat the library's actor-ID arguments as safe request parameters.

## When hosting or identity changes

Update this runbook alongside the change. Establish separate environment IDs, databases, secrets, authentication clients/callbacks, and access policies. Document the new runtime build/launch/shutdown, schema migration, logs, backups/restoration, guest access, rollback, and provider identity validation. The current trusted-header owner check cannot simply be exposed on a generic Azure endpoint. Independent managed authentication, per-user/per-route permissions, public guest hosting, and eBird ingestion are not implemented by these documents.

## Moving browser progress to a new hostname

In Statistics, use Export progress to download an AviQuiz JSON backup. The file carries visual and audio history, independent site-only attempts, latest completed quiz results, and personal annotation review marks. Each browser/device has its own history and needs its own export.

On the destination hostname, open Statistics, select the JSON backup, check the preview, and choose Replace saved progress with this file. Import restores the snapshot and replaces existing browser progress. Export any destination history to keep before importing. Repeated imports restore the same snapshot. Close other AviQuiz tabs during import. History has no unique attempt IDs or timestamps suitable for a reliable merge.

Import validates the entire file before writing. A temporary recovery record retains the previous values until all writes succeed. Failed writes roll back. If browser storage prevents rollback, reload to retry recovery before practicing.

Shared photo-review drafts and approvals live in the backend database and require a separate database migration. Browser backups contain personal quiz progress and review marks.


## Cognito-backed account setup

After deployment, reload AviQuiz while signed in with the owner's Cognito
account and the existing Sites owner session. The status line should show
“AviQuiz administrator”. This first request links the stable provider identity
to a permanent app account and performs the one-time audited administrator
bootstrap. No AWS-console role or Cognito group becomes an AviQuiz role.

If the browser reports Cognito sign-in succeeded but account setup failed,
inspect `/api/account/enroll` in browser network tools WITHOUT copying its
Authorization header or any tokens. 401 means the assertion could not be
verified (check expiry, deployed issuer/audience and public-key availability);
403 means an unverified email, disabled app account, or rejected origin; 503
means account storage is unavailable. Check migration/deployment status before
changing SQL. If enrollment succeeds but admin status is absent, check that
Sites authenticated the owner, REVIEW_OWNER_EMAIL matches the verified Cognito
email, and whether app_bootstrap was already consumed. Do not delete that
record or grant privileges by email to work around a failure. Recovery must be
reviewed separately. Existing browser statistics are not migrated by login.

Local backend builds now require `npm ci` first, then
`node scripts/build-worker.mjs`. Run `node test-account-api.mjs` for local
signature, bootstrap and database tests; it makes no AWS requests. Cognito
runtime verifies public keys via fixed issuer JWKS, without AWS management
credentials. Each agent AWS action still requires separate user confirmation.


Account API routing: both the exported `api` handler and default Worker `fetch`
must dispatch `/api/account` and its children to accountApi before the review
controller. A 404 with “Unknown review route” means the wrong API controller
handled the account request, rather than a Cognito login failure. Regression
test-review.mjs checks both entry points. The account status identifies the
registration or administrator-setup phase in user-facing language. Technical
HTTP status is available as data-account-setup-status on #account-status and in
browser network tools, without displaying the provider name or tokens.

## Offline bounded EBD benchmark

Use `python3 -B scripts/ebd-benchmark.py --output /absolute/new/output/directory`
with the existing paired sample and source archives. Outputs must remain outside
the source/deployment checkout. The default local run caps new output at 500 MiB,
monitors a 256 MiB worker RSS ceiling, and streams each worldwide archive for
only 10 seconds. Use `--skip-scans` to run just the small sample. It makes no
network calls or production changes. Read EBD-BENCHMARK.md for exact input paths,
limits, caveats, tests and restart procedure. Never substitute the in-memory
pilot as evidence that a worldwide ingestion fits those resource limits.

## Standalone database selection and migrations

See [DATABASES.md](DATABASES.md) for the implemented local PostgreSQL/SQLite
adapters. Sites keeps its platform D1 binding and existing migration flow.
Standalone startup requires `DB_DRIVER=postgres` plus secure `DATABASE_URL`, or
`DB_DRIVER=sqlite` plus `SQLITE_PATH`; it does not fall back on connection failure.
PostgreSQL defaults to verified TLS and a five-connection pool.

Run `npm ci`, load private deployment settings, then run `npm run db:migrate`
explicitly before standalone startup. This command creates schema only; it does
not transfer current D1 records or bootstrap a new administrator. Migration
history is transactional and checksum-checked. Keep existing migration files
immutable and back up the destination before applying future changes.

Run `npm run test:database` for temporary local PostgreSQL plus SQLite tests.
The wrapper starts and stops its own loopback-only PostgreSQL cluster and cleans
up test data. It does not start the Homebrew default cluster or a permanent
service. Production uses the PostgreSQL adapter; see DO-PRODUCTION.md for the completed deployment and migration.

## DigitalOcean host preparation

See [DO-PRODUCTION.md](DO-PRODUCTION.md) for the prepared NYC1 host, reserved IP,
service accounts, systemd/Caddy templates, firewall, validation, and remaining
launch requirements. Server setup is complete but the app/proxy are inactive;
protected PostgreSQL credentials and the empty application schema are now
installed, but staging application data has not been transferred. OS updates
require a pre-launch reboot, which has not been performed. The supplied database
private hostname now resolves and its TLS endpoint is reachable; installing the
DO project CA certificate is complete, and a TLS 1.3 handshake with certificate
and hostname verification passed. Dedicated runtime authentication is now verified through systemd as the service
user. See DO-PRODUCTION.md for role permissions and credential file paths.


The production PostgreSQL schema is owned by aviquiz_migrator; runtime grants
are narrower and do not include audit mutation or schema changes. The applied
PostgreSQL migration file must remain immutable. `/etc/aviquiz/aviquiz.env` and
`/etc/aviquiz/migration.env` are root-only 0600 files; never display them in logs
or chat. The temporary doadmin handoff file was removed after successful setup.
The read-only service-user health probe is `/srv/aviquiz/support/db-check.cjs`.
Run it via a transient systemd unit with User/Group=aviquiz and the application
EnvironmentFile; do not make the environment file world/group readable to run it.

## DigitalOcean production operations

See [DO-PRODUCTION.md](DO-PRODUCTION.md) for inventory, protected paths, release
identity, and migration evidence. Production and staging share one managed
identity pool/client for now, but have separate app databases. Do not change
staging access controls or publish a staging update as part of a DO deployment.

Build on a development machine, not the 1 GiB Droplet:

```sh
npm ci --ignore-scripts
node scripts/build-worker.mjs
node test-http.mjs
node test-review-permissions.mjs
node scripts/package-do.mjs
```

The packager prints a `/private/tmp/aviquiz-<digest>` directory. Install locked
production-only dependencies there with `npm ci --omit=dev --ignore-scripts`,
archive its contents without macOS extended attributes, and record the archive
SHA-256. Upload as `deploy` to `/srv/aviquiz/releases`, verify the checksum,
extract to a new immutable release directory, and atomically replace `current`
with a symlink to that release. Never upload source exports, secrets, or EBD
archives. For schema changes, back up first, then run the migration CLI with
`/etc/aviquiz/migration.env` as root before switching compatible code. Do not
run migrations with runtime credentials or edit an applied migration.

The deploy account may run exactly:

```sh
sudo /usr/bin/systemctl restart aviquiz.service
sudo /usr/bin/systemctl stop aviquiz.service
sudo /usr/bin/systemctl start aviquiz.service
sudo /usr/bin/systemctl is-active aviquiz.service
```

Verify `curl -f http://127.0.0.1:3000/healthz` on the Droplet, then
`curl -f https://aviquiz.org/healthz` externally. Other loopback requests must
include `Host: aviquiz.org`; a 421 otherwise is intentional. Check `/`, `/quiz`,
`/statistics`, `/review`, public `/api/annotations`, and private API denial to
guests. The review HTML is public; its data and mutations require authorization.
Use a normal browser for sign-in/sign-out and review permission verification;
never copy tokens or token-bearing callback URLs into logs or chat.

Root diagnosis: `systemctl status aviquiz caddy`,
`journalctl -u aviquiz.service -n 100`, and `journalctl -u caddy -n 100`.
A 502 suggests the app is not listening; check app startup/DB connectivity.
A 503 health response suggests DB failure. A 401/403 on account APIs calls for
checking the configured issuer/client, account status, and app grants. Runtime
logs deliberately omit request credentials and query strings. Do not print
protected environment files. Root can run the bundled database health probe
through a transient systemd service using the runtime EnvironmentFile.

For code rollback, atomically point `current` at the previous compatible release
and restart; schema/data rollback is separate and must not overwrite post-launch
changes. Root controls Caddy start/stop/reload; stopping it removes public access.
Caddy renews HTTPS certificates automatically. Both services are enabled at boot.
Protect and test managed PostgreSQL backups: redeploying a Droplet restores code,
not user data. The initial import receipt is not a continuing backup policy.

## Single-recipient invitations (production)

See [INVITATIONS.md](INVITATIONS.md) for the locally implemented invitation
screen, audited account creation, permission boundary, quotas, partial-failure
recovery, and activation checklist. Production release aviquiz-513b4f8eb3a4e29d now includes this feature with
certificate-based sender authentication and migration 0002 applied. Staging is unchanged.

Certificate-based sender preparation now lives in [deploy/roles-anywhere/README.md](deploy/roles-anywhere/README.md). It includes the offline CA/CSR/signing workflow, a disabled-by-default CloudFormation stack, SDK credential-process configuration, expiry checks, and recovery instructions. The deployed resource state and authentication probe are recorded there.

## Geography launcher and directory cache

See [GEOGRAPHY.md](GEOGRAPHY.md) for `/explore`, persistent region/hotspot
metadata, administrator refresh behavior, season selection, pilot coverage
limits, and preservation of the original Colombia quiz through December 18.

## Required source checkpoint before production

Commit and push the exact source to GitHub before production packaging.
`package-do.mjs` refuses dirty trees or a local HEAD that differs from the
current branch on origin, builds the Worker only after that check, and records
Git SHA/branch in release.json. Deploy the artifact from that revision only.
Never copy a dirty working tree to production. Run the redacted secret scan
and verify private files are ignored before committing. Public client IDs and
resource ARNs may be tracked; actual API keys and private keys must not be.

Release promotion uses dev -> staging deployment -> Sandy verification -> main
-> production deployment. A staging branch is optional and is not used by default.
Production packaging rejects branches other than main. A GitHub push alone does
not authorize production deployment; obtain the user staging sign-off first.

## Prepare regional EBD work

See [EBD-PROCESSING.md](EBD-PROCESSING.md) for `ebd-partition.py partition` and
`plan`. Run outside the repository with an explicit release/year range and a new
output directory. Incomplete manifests are blocked; `partitioned` still requires
aggregation and validation before serving. Do not run a full worldwide preparation
on the 1 GiB application Droplet or treat the local 500 MiB cap as cloud sizing.

## NC analytical aggregation

See [EBD-NC.md](EBD-NC.md) for the regional aggregation command, resource limits,
source-native taxonomy mapping, audit rules, completed NC results, and artifact
paths. These daily facts are local analytical output, not a production database
migration or a new live quiz list. Keep the reconciliation database private.

### NC seasonal data build and staging upload

The dev branch now has a shared NC/Colombia package reader and launcher integration.
It has not been deployed. For new packages use [the common geography CLI workflow](docs/ebd-geography-cli.md),
including photo assembly, validation, and preparation. The instructions below describe
the legacy NC publication path still retained for compatibility. The shared import
route is `/api/geography/import?sha=<compiled chunk hash>`; it accepts only exact
registry-approved bytes. Preparing or activating a local package is not deployment.

Run `scripts/ebd-export-quiz.py` with `--database` pointing to the validated
`daily.sqlite`, `--taxonomy` to the public eBird species taxonomy JSON, `--regions`
and `--hotspots` to cached NC geography API responses, and `--output` to a private
artifact directory outside Git. Review the photo coverage report and queue before
publication. Commit the generated NC metadata and content-hash index with the
application source; never commit the analytical database or binary data packs.

Sites provisions `EBD_BUCKET` through the hosting manifest. After deploying the
exact pushed/tested commit, POST each binary pack to `/api/nc/import?chunk=N`.
This is an immutable content publication endpoint: the compiled index fixes the
only accepted bytes, SHA-256, and object name. It accepts neither arbitrary data
nor object paths nor remote URLs, and an existing object is never overwritten.
There is no general-purpose storage upload capability or new upload credential.
A new data release requires a reviewed source commit with new approved hashes.
The bucket has no public read endpoint. Quiz reads fetch only one bounded place
range, verify its digest, and decompress it. Keep hosting access controls intact.

Run `node test-nc.mjs` against the exported artifacts, plus geography, app-session,
and shared-review regression tests. Test Chatham with/without single-season
species, a county/hotspot cold reload, a family filter, leap day, and a window
crossing New Year. NC quizzes currently leave saved statistics unchanged.

### Background photo metadata queue

`scripts/photo-metadata-worker.py` uses a durable local SQLite queue at
`outputs/photo_metadata/queue.sqlite` under the project workspace root (outside
Git). It currently requests eBird species-page metadata and accepts only a
Cornell image URL with an exact species match and an explicit photographer
credit. A challenge page is rejected even if it includes image metadata. No
photographs are downloaded. A separate adapter queries Macaulay catalog metadata with its own queue under
`outputs/photo_metadata/macaulay/`, selected with `--host search.macaulaylibrary.org`
and an explicit `--db` path. Its access state is independent of eBird's.
Catalog JSON is accepted only when it explicitly supplies photo type, exact
species identity, asset ID, and contributor; unknown schemas need review.

Feed catalogs with `python3 scripts/photo-metadata-worker.py --enqueue
/path/to/catalog.json`; repeated enqueue calls are idempotent. EBD quiz exports
feed the queue automatically and reuse verified references on their next build.
The worker never edits source catalogs or publishes a release while running.

Run `python3 scripts/photo-metadata-worker.py --run --hours 24 --interval 90
--max-requests 100` in a supervised process. One worker per queue is enforced by
an OS lock. The queue survives process restarts. Use SIGTERM to stop the worker.
It waits at least 90 seconds between requests, caps response size at 2 MiB, rejects
redirects, and backs off 30 minutes on challenges or rate/server errors (honoring
longer numeric/date Retry-After values). After a second challenge, that host is
persistently blocked; adding species or restarting never clears the block.
`--fresh-attempt` requires explicit owner authorization. Never run it as part of
an automated import. The owner's November 21 fresh attempt was to eBird, not
Macaulay, and returned an HTTP 200 challenge.

`status.json`, `access-log.tsv`, and `verified-photos.json` next to the queue
provide progress, lookup failures, and validated references. `needs_review` means
missing/unrecognized metadata or a non-success response, not a verified photo.
Check the status timestamp as well as the PID to confirm the worker is alive.
Local work pauses during sleep/offline periods; this is not yet an always-on
DigitalOcean service. A verified-metadata build still follows dev, staging,
owner review, then production.

The November 21 separate Macaulay fresh probe also returned an HTTP 200
challenge. Its worker is on its own 30-minute cooldown and one-retry policy.
EBD exports feed both queues and merge verified references on the next build.

### Browser metadata pilot

The November 22 browser pilot collected one verified photo reference for each of
10 previously uncovered NC species, with one tab and roughly 20 seconds between
navigations. All 10 loaded without a visible challenge. Results and the batch
manifest are under `outputs/photo_metadata/browser-batch-10*.json` outside Git.
Prepared NC coverage is 96/457; this does not update a deployed catalog.

Use `scripts/import-browser-photos.py --db /path/to/queue.sqlite --input
/path/to/results.json` for observed browser results with page URL, title, species
heading, OG image URL, and OG attribution. It validates the complete batch before
writing, checks scientific/common identity and Cornell URL/credit, deduplicates
assets, and preserves direct-access host blocks. Browser access is a separate
observed success, not permission to copy session credentials into HTTP clients.
The original browser pilot ran through the interactive browser tool. The
standalone seasonal collector below can now run independently of Codex.

Future concurrency should separate retrieval from validation and publication.
Use one durable species queue, atomic leases, retry-safe result writes, and a
shared Cornell request budget across all tabs/workers and domains. Imports can
queue species while a browser retrieves and local validators prepare results.
Do not multiply retrieval traffic by launching several browser sessions. Test a
larger serial batch before considering bounded concurrent retrieval. Preserve the
30-minute challenge backoff and stop after the permitted retry.

### Publish verified references without rerunning EBD aggregation

Run `python3 scripts/reconcile-photo-catalog.py --catalog dist/nc-birds.json
--verified /path/to/verified-photos.json --report /private/path/coverage.json
--require-complete`. It validates numeric asset IDs, Cornell origin URLs,
matching common-name attribution (including explicit parenthesized forms), and
credits before atomically replacing the catalog. It preserves existing references.
The NC production gate is complete coverage of the current serving catalog.

Commit and push the resulting source to dev, run the metadata importer/worker,
NC seasonal, geography, application-session, and shared-review checks, then
package/deploy that exact revision to staging. A reference-only change does not
require re-uploading unchanged seasonal data packs. Verify live scope/photo
counts and preserve review annotations and hosting access. Wait for owner
approval before production promotion.

Earlier flat photo-count guideline (November 22, 2026): four per species.
This has been superseded by the seasonal two-per-quarter target below.

### Seasonal photo metadata MVP

The current target is **two dated photos per species per calendar quarter**:
January–March, April–June, July–September, and October–December (eight photos per
species when fully covered). This supersedes the flat four-photo guideline.
Location matching, subspecies targeting, and finer month/day selection are
separate future work; a quarter is calendar context, not a verified plumage label.

`scripts/seasonal-photo-metadata.py` owns two additional tables in the private
local metadata queue database: `photo_assets` stores unique species/asset pairs,
exact `observed_on` dates, derived quarters, full reference metadata and evidence;
`photo_quarter_jobs` tracks each species/quarter toward a target of two. This is
the metadata-processing database, not the production accounts/trips PostgreSQL
schema. Existing undated references remain stored with null date/quarter and do
not count as seasonal coverage.

The working public source is the Macaulay/eBird media catalog in list view. Its
visible per-photo `<time datetime>` gives the observation date; retain the exact
calendar date as `observationDate`, its original value as `observationDateRaw`,
and `observationDateSource: cornell-catalog-observation`. This is not upload date
or an assertion about EXIF capture time. Store the canonical asset/checklist
links and photographer credit. Discard browser tracking query parameters. Do
not extract browser credentials or bypass challenges. The inspected featured
Northern Cardinal asset ML297087301 resolved to a non-public asset after the
browser challenge cleared; its observation date remains unknown.

Seed jobs with `--seed dist/nc-birds.json`, import an observed catalog payload with
`--import-file /private/path/payload.json`, and write reports/exports with
`--output /private/path/seasonal`. `--plan N` yields one next-quarter job per
species in breadth-first order, prioritizing species with fewer covered quarters.
Run `scripts/test-seasonal-photo-metadata.py` before using a changed importer.
All four quarter jobs are recorded for every NC species, and checkpoints survive
browser interruptions. The standalone collector below consumes this queue.

Payloads contain the observed catalog URL and rows with species name/scientific
name, species URL, asset URL, image URL, photographer, exact `observedAt`, and a
checklist URL. Imports reject wrong identity, missing/invalid dates, stale results
outside the requested quarter, inconsistent asset IDs, and conflicting dates.
Empty results require explicit visible no-results confirmation. Distinct assets
are counted; duplicate imports are idempotent. Independent checklists are preferred
when available. Location fields are intentionally omitted from this MVP pass.

`coverage.json` reports dated/undated totals, completed species-quarter slots,
and fully covered species. `dated-photos.json` preserves the reference metadata
for later publication. `scripts/reconcile-photo-catalog.py --merge` can attach
that verified export to an existing catalog while retaining references and dates;
normal dev/staging review still applies. These collection changes do not activate
quarter-based selection in the deployed quiz.

### Standalone browser collection

`scripts/collect-photos` controls a local Playwright Chromium worker without
Codex, ChatGPT, or an AI API. It uses the existing private NC queue by default:
`/Users/sandy/col_birding/outputs/photo_metadata/queue.sqlite`. Completed quarter
jobs are skipped; restarting continues breadth-first from the saved queue. The
November 23 paused checkpoint contains 279 species / 558 dated references; its
next target is Yellow-bellied Flycatcher, quarter 1. This is one dated quarter
per covered species, not complete four-quarter coverage.

From the repository directory:

```sh
scripts/collect-photos status
scripts/collect-photos start
scripts/collect-photos stop
```

`start` detaches the worker from Terminal; closing Terminal or Codex does not
stop it. `stop` asks the worker to finish its current bounded browser operation,
save progress, and close the browser. `status` remains responsive during browser
operations and cooldowns, and reports checkpoint counts/next job even when no
worker is running. A second `start` reports the existing worker. The queue lock
also prevents overlap with the older HTTP worker. Do not run interactive imports
against this queue while the standalone collector is running.

For foreground operation or a bounded batch:

```sh
scripts/collect-photos run --max-requests 5
scripts/collect-photos start --max-requests 20
```

`--max-requests 0` (default) continues until no pending jobs remain, a persistent
challenge blocks access, or the process is stopped. `--interval 35` is the default;
values below 30 seconds are rejected. `--visible` opens a dedicated browser window;
headless is the default. The collector uses its own profile, never your personal
browser profile or cookies. It does not solve CAPTCHAs, modify its user-agent,
use proxies, or attempt challenge evasion. Headless browser acceptance by Cornell
is not guaranteed even when the interactive browser works.

A first challenge sets a durable 30-minute cooldown, followed by one retry.
A second challenge persistently blocks the browser collector; restarting does
not clear it. Review that blocker with the owner before any fresh attempt. HTTP
429 / server errors wait at least 30 minutes and honor a longer Retry-After.
Transient job failures are tried at most three times, then marked `needs_review`;
confirmed empty results are `no_results`, and a single valid photo is `partial`.
Other pending jobs continue. No pending work therefore does not imply complete
coverage. Review `coverage.json` and the log for gaps. Browser crashes get at most
two automatic relaunches with a one-minute pause. Unhandled errors stop safely
with an error status rather than looping forever.

Private files are under `outputs/photo_metadata/seasonal/` outside Git:

- `collector.log`: timestamped progress, failures, and challenge URLs.
- `collector-status.json`: latest phase, request count and collection result.
- `coverage.json`, `dated-photos.json`: cumulative metadata and coverage.
- `<species>-q<quarter>.json`: validated observed metadata evidence.
- `browser-profile/`: dedicated local browser state; do not upload or commit it.

```sh
tail -f /Users/sandy/col_birding/outputs/photo_metadata/seasonal/collector.log
```

The Mac must remain awake and connected. Sleep suspends progress; the persistent
queue/cooldown lets a later start resume safely. This is not a login-start service:
restart it explicitly after a reboot. It never uploads metadata or deploys AviQuiz.
Image, media, and font requests are blocked; only DOM reference metadata is saved.
Normal browser resources/cache can still use disk. No full-resolution photo
collection is created.

The isolated Python environment and Chromium binaries have been installed in
`outputs/photo_metadata/browser-venv` and `outputs/photo_metadata/browser-binaries`.
To recreate them on this checkout layout (Python 3.13 recommended):

```sh
python3 -m venv ../../outputs/photo_metadata/browser-venv
../../outputs/photo_metadata/browser-venv/bin/pip install -r scripts/browser-photo-requirements.txt
PLAYWRIGHT_BROWSERS_PATH="$(cd ../.. && pwd)/outputs/photo_metadata/browser-binaries" ../../outputs/photo_metadata/browser-venv/bin/python -m playwright install chromium
```

For another workspace layout, invoke `scripts/browser-photo-collector.py` using
that environment's Python with explicit `--db` and `--output` paths, and set
`PLAYWRIGHT_BROWSERS_PATH` to the browser install directory. For a new queue only,
add `--seed dist/nc-birds.json`; the current NC queue needs no reseeding.

Validation:

```sh
python3 scripts/test-browser-photo-collector.py
AVIQUIZ_BROWSER_TESTS=1 PLAYWRIGHT_BROWSERS_PATH="$(cd ../.. && pwd)/outputs/photo_metadata/browser-binaries" ../../outputs/photo_metadata/browser-venv/bin/python scripts/test-browser-photo-collector.py
```

The opt-in tests use local fixture HTML and a future cooldown for CLI lifecycle
checks; they make no Cornell requests. The production source remains the public
catalog's rendered DOM, subject to markup changes and access restrictions.

The November 23 bounded live standalone test received an automated-access
challenge on the next NC target (Yellow-bellied Flycatcher). It saved no new
photos, persisted the first challenge and 30-minute cooldown, and exited after
its one-request limit. Collection is stopped. The next `start` honors that saved
cooldown and consumes the one allowed retry; a repeated challenge blocks further
requests. Offline extraction/CLI tests passed, but unattended Cornell access has
not been established for this separate Chromium profile. No cookies were copied
from the interactive browser and no bypass was attempted.

#### Audit coverage and retry gaps

The ordinary collector processes only pending species/quarter jobs; terminal
`no_results`, `partial` and `needs_review` gaps are not retried just by restarting.
Use the local audit CLI to inspect actual dated-photo coverage against each
quarter job's target (normally two). It counts canonical photo_assets records,
not undated legacy references, and also detects species missing quarter jobs.

```sh
scripts/collect-photos audit
scripts/collect-photos audit --show 0
scripts/collect-photos audit --species lesrhe2 --quarter 1
scripts/collect-photos audit --states no_results --checked-since '2026-12-01T00:00:00-05:00'
```

Default audit is a read-only SQLite snapshot: it makes no Cornell requests,
starts no browser, changes no jobs and is permitted while collection is running.
The report includes total/covered/gap quarters, species_with_gaps, gaps_by_state,
selected_gap_quarters and retry_candidates. `gaps` shows the first 20 selected
rows; `--show N` changes displayed detail only, not retry scope. Each row includes
species code/name, quarter, dated-photo count/target, state, prior failures and
last_checked. Counts are per species/quarter, not unique species. No query can
reliably tell whether an old verified zero result was a genuine gap or a server
incident if that distinction was not recorded; treat incident-era gaps as retry
candidates, not proof that Cornell had photos then.

To prepare retries, first stop collection and close any login helper, then:

```sh
scripts/collect-photos stop
scripts/collect-photos audit --retry-gaps
# Or requeue just suspected empty results from an incident window:
scripts/collect-photos audit --retry-gaps --states no_results --checked-since '2026-12-01T00:00:00-05:00'
# Or a bounded batch of selected terminal gaps:
scripts/collect-photos audit --retry-gaps --states no_results,partial,needs_review --limit 25
scripts/collect-photos start --manual-verification
```

Choose ONE retry-preparation command, not all three unless deliberately intended.
Retry preparation only requeues; the normal collector performs the network work
at its existing serial pace. --species and --quarter are repeatable. --states is
a comma-separated selection. --checked-since is inclusive, accepts ISO dates or
times, and assumes UTC when no offset is given. It filters the last successful
metadata check, not the time of an unrecorded failed request: failed pending or
review jobs with null/older last_checked will not match an incident-date filter.
--limit limits the retry batch; --show does not. Retry candidates are ordered by
taxonomy, species code and quarter. A default audit's candidate count previews
what the corresponding retry call would prepare, unless the queue changes.

Explicit retry uses the same exclusive queue lock as collection/login and one
SQLite write transaction. It resets selected underfilled terminal jobs to pending
and clears their per-quarter failed-attempt counters; already-pending failed jobs
can have their exhausted attempt history reset too. Fresh pending jobs need no
reset. Missing quarter rows are inserted. Covered quarters are never requeued,
even when their state label is stale. Existing assets, exact dates, credits,
species photo arrays, last_checked/source evidence, access cooldowns, host blocks
and challenge counts are preserved. A retry failure rolls back the whole batch.
A private photo_audit_requeues table records run_id, previous state/failures and
coverage, with matching events entries. This local schema addition requires no
application migration or deployment. Repeating a retry preparation before any
new failures does not repeatedly reset the same already-pending jobs.

Do not schedule repeated audit/retry loops against known genuine no-results gaps.
A completed retry can still legitimately yield no_results or partial. Re-audit
when upstream service health improves or new photos may be available. A blocked
host still requires the normal manual-verification policy: audit does not bypass
it. True HTTP 429/5xx, failed first-party catalog XHR/fetch responses, and visible
service-error messages are rejected rather than saved as empty metadata. They
retain/establish the normal minimum 30-minute backoff and bounded attempt budget;
Retry-After can extend it. A catalog can return a successful HTML page while its
background search API is failing. A previously undiagnosed frontend/provider
failure without those observable signals may still require human review.

`AQ-COLLECT-002` identifies audit/requeue failure. Read its safe reason/error_kind
and optional SQLite code, check the absolute DB path/schema and selections, and
ensure collection/login has released the lock before write mode. `AQ-COLLECT-003`
identifies catalog service/data failure; wait for the cooldown and inspect known
provider health. No page bodies, OAuth URLs or headers are logged for either.
No staging/production deployment is required for this CLI workflow.

#### Sign in to the dedicated collection browser

The date-filtered catalog can require Cornell/eBird sign-in. A normal Chrome
window and this tool use different profiles: signing in to regular Chrome does
not sign in the collector. Use the new foreground command (no collection runs):

```sh
scripts/collect-photos stop     # if running; wait for status to show stopped
scripts/collect-photos login
```

Sign in manually using your Cornell/eBird account in that Chromium window.
The tool opens the public catalog once and otherwise leaves navigation/login
entirely to you. It does not read form fields, record credentials, collect media,
seed/update the database, or clear cooldowns/blocks. The same dedicated
`browser-profile` directory retains normal browser login state; it is private
local state outside Git. Do not copy it into releases or share it. Cookies can
expire or be revoked; use login again when needed. Use a persistent/remember-me
option if Cornell offers one and you want it. Session-only cookies may not survive
closing the browser; no tool can promise that the provider's session will persist.

Close all windows of that dedicated browser (or press Ctrl-C in the login
terminal) when finished. The foreground controller now requests a graceful stop
of a separate browser-helper process; Ctrl-C is normal closure, not a login failure. Then start collection separately:

```sh
scripts/collect-photos start --manual-verification
scripts/collect-photos status
```

Login mode holds the same queue lock, so collection cannot race its browser
profile. Another terminal's `status` reports `mode: login`, zero collection
requests, and `phase: login_browser_open` (or `login_navigation_unavailable` if
initial navigation timed out). `stop` also closes the login helper. `start` while
it remains open explains that it must be closed first. Login mode does not reset
pending jobs, errors, challenge history or existing photos. Once back in
collection, a successfully validated catalog clears only the browser's access
block under the existing manual-verification rules.

`phase: sign_in_required` during collection means a visible date-filter sign-in
gate was detected. The worker stops rather than accepting potentially unfiltered
photos or treating the page as empty. That species/quarter stays pending and no
failed-attempt penalty is applied. Complete login mode and restart. This condition
is separate from HTTP 429/5xx, whose existing backoff still applies; signing in
does not resolve upstream server outages. A login popup closing/replacing a tab
does not close the helper while other dedicated-browser tabs remain open.

`AQ-COLLECT-001` means the login browser failed to launch/remain open. Status
retains `login_browser_error` and a safe exception class, without exception text,
OAuth URLs, cookies or credentials. Check that no other process is using this
profile, that the supported browser environment is installed and that a GUI is
available. No automatic browser restart or login retry is performed in login
mode. See docs/error-codes.md. No staging/production deployment is needed for this
local CLI change.

#### Human verification in the standalone browser

To let the owner complete a challenge in the dedicated browser, start with:

```sh
scripts/collect-photos start --manual-verification
```

This implies `--visible`. If a collector is already running, stop it first:
`start` does not change a running worker's mode. On a challenge the worker sets
`phase: waiting_for_verification` in `status`, leaves the window open, and waits
indefinitely for the owner to complete verification. It only observes the DOM;
it does not click challenge controls, reload, or navigate to retry while waiting.
`stop` still works during this wait. Closing the browser stops collection safely.

A visible standalone `0 results` / `0 results found` message is valid empty-result
evidence even when the photo-type filter badge is absent. The collector records
`no_results` for that species/quarter (or preserves partial/complete coverage if
photos already exist) and proceeds without downloading photos. It does not treat
an empty row list alone as proof: a loading indicator, positive conflicting count,
wrong catalog filters/title or a challenge still prevents acceptance.
`verification.photo_count`, `loading` and `empty_message` give safe diagnostic
clues without saving page text, cookies or browser credentials. A status of
`waiting_for_catalog_validation` with zero rows is not itself evidence of no photos.
After upgrading the local script, stop/start the worker to load it; no application
deployment or manual database edits are needed. Keep `--manual-verification` if
human challenge completion is desired.

Once the requested species/quarter catalog is visible and passes the normal
metadata validator, the worker saves that page and resumes automatically. This
successful verification clears only the standalone browser's challenge count,
block and cooldown; independent HTTP-worker blocks are untouched. An existing
persistent block is not cleared merely by starting in this mode. Without this
flag the original 30-minute / one-retry policy remains unchanged. Stopping before
verification succeeds preserves the challenge count and cooldown/block.

Manual mode permits normal browser resources, including images, so challenge
widgets can render correctly. The browser may cache those resources; the worker
still saves only reference metadata, not photo files. No personal browser profile
or cookies are imported. This mode requires occasional human participation when
the host requests verification; it is not a CAPTCHA solver or access bypass.

## Geography launcher coverage

The homepage collection and enabled launcher entries are derived from the
installed common seasonal packages. If a location is gray, check that its
package is present in `worker/seasonal-packages.json`, its place or descendants
appear in the package index, and its ancestor relationships are correct. Directory
metadata by itself does not enable quizzes. A navigable ancestor without its own
aggregate directs users to a supported subregion. If a location is enabled but
returns a storage error, check that the package objects were uploaded alongside
the deployed registry. See [the CLI workflow](docs/ebd-geography-cli.md).

Use `node test-collection.mjs` and `node test-geography.mjs` to verify counts,
automatic activation, disabled selections, and year-free seasonal windows.
The legacy Colombia material remains at `/quiz` through the header Practice link;
the primary homepage links lead to `/explore`.

## Required release-date finalization

Before first packaging/tagging, set the release entry's `releaseDate` in
`data/releases.json` to the America/New_York calendar date (`YYYY-MM-DD`).
Commit the metadata and regenerated English/Spanish pages, then create/push the
immutable tag and package that exact source for staging. Keep dates null only for
unpackaged development candidates. See [DEPLOYMENT.md](DEPLOYMENT.md).

Promote the same tagged source to production without changing the release date,
even when deployment occurs on a later day. Deployment timestamps belong in
operational receipts. Verify the footer, date and newest-version-first notes after
both staging and production activation. Never move an existing tag to correct
history; publish a later version when source changes.


## Geography quiz launch

`/explore` launches geography quizzes at `/play?...`; `/quiz` remains the original
Practice setup. The same quiz engine handles both, while geography sessions keep
Take a quiz active in the header and preserve their scope/date/family parameters
through questions/results and reloads. Older `/quiz?geo=...` links remain valid and
are canonicalized to `/play` by the client.

The server supplies a dedicated, translated loading view at first paint. It never
shows the home or legacy setup screen during geography initialization. Quiz data
loads independently of optional audio/annotation initialization. Errors stay in
the launch view with retry and return-to-builder controls. Navigation away cancels
stale completions. Reproduce slow/failed launch requests with browser throttling;
check `node test-quiz-launch.mjs` and `node test-app-audio.mjs` before deployment.

## Geography row selected but no child list appears

On Chromium, a native listbox with no initial selection can visibly select its
first enabled option on a click without emitting `change`. The original handler
therefore sent no metadata request. Reproduced on November 28 with South America
then Colombia: the country appeared selected, but the network log contained no
Colombia directory request. The backend separately returned all 33 departments.

Selection handling now also accepts native clicks and Enter/Space activation.
It deduplicates the same current selection, permits returning to an ancestor after
choosing a descendant, and allows clicking the same selection again after failure.
Unsupported rows remain disabled and stale responses still cannot replace a newer
navigation branch. Reproduce this class of bug with actual option clicks, not only
Playwright `select_option()`, which synthesizes `change` and concealed the defect.

`node test-geography.mjs` covers click-only activation, duplicate events, keyboard,
retry, ancestor navigation and stale requests in CI. The optional native Chromium
regression uses entirely local response fixtures (no server, credentials, production
requests, screenshots or recording). Run with the collector's existing Playwright
environment, for example from this checkout:

```sh
PLAYWRIGHT_BROWSERS_PATH=../../outputs/photo_metadata/browser-binaries \
  ../../outputs/photo_metadata/browser-venv/bin/python scripts/test-geography-native.py
```

It checks first-click selection, keyboard activation and same-row retry in English
and Spanish. This test intentionally uses real mouse clicks on native options.

### Directory request hangs after navigating between places

On November 28, the Guaviare (`CO-GUV`) and Boyacá directory requests had runtime
outcome `exception` with a message that the Worker had hung and could not generate
a response. Guaviare's serving shard contained 80 supported hotspots; this symptom
was not evidence of missing hotspot data or an iOS-only layout problem. A failed
`regions` request prevents the launcher from requesting the leaf's `hotspots` list.

The follow-up implementation scopes unfinished serving reads, duplicate-read
promises and concurrency waiters to one request. Only fully decoded, verified
JSON remains in the shared bounded cache. The eBird provider also receives a
request scope for unfinished upstream fetches. Do not reintroduce a shared
promise/stream/semaphore queue across Worker invocations. See Cloudflare's
[request-state guidance](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/)
and [unresolved-promise errors](https://developers.cloudflare.com/workers/observability/errors/).

`node test-serving-release.mjs` checks a fresh API request while an earlier read
is abandoned, a saturated old queue, same-request coalescing, completed-cache
reuse and the per-request concurrency bound. `node test-geography.mjs` checks
the corresponding upstream-directory isolation. The mobile fixture test includes
Guaviare department-to-hotspot navigation in both languages.

After deploying this fix, verify Guaviare on an actual phone while navigating
between departments and inspect fresh runtime logs. Keep TD-001 open for improved
exception diagnostics; do not assume all 503s are resource exhaustion or have
the same cause merely because this regression passes.

## Persistent sign-in sessions

Activation and protected key generation are documented in
[DEPLOYMENT.md](DEPLOYMENT.md#persistent-sign-in-activation-separate-from-deploying-code).
The code defaults to the existing sign-in flow until `AUTH_SESSION_ENABLED=true`.
No deployment in this change activates server sessions automatically.

- `/api/session` returns only authenticated status, verified profile, absolute
  expiry and next-check interval. It never returns provider tokens. HTTP 503 means
  temporary failure: the browser keeps its last known account state and retries.
  Do not clear cookies or delete session rows as the first response to a 503.
- An absent, revoked, expired, or definitively rejected refresh credential produces
  guest status; users can still take guest quizzes. Absolute lifetime is 365 days
  from initial issuance by default; rotation does not restart that clock. Browser
  cookie clearing, private browsing, account restrictions, and provider revocation
  can end it sooner. Existing Cognito credentials do not acquire changed lifetimes
  retroactively: use a fresh sign-in after configuration changes.
- Sign-out first records local revocation, immediately denying that session on new
  authenticated requests. Provider failure queues a retry and still clears the
  cookie. If the local database write fails, sign-out returns 503 and keeps the
  cookie so the user can retry. Already-authorized in-flight requests may finish.
- Run `node server/session-maintenance.mjs` under the deployed service environment
  every minute, as described in deployment steps. It prints counts only. Monitor
  pending counts with `SELECT COUNT(*) FROM auth_sessions WHERE
  revocation_pending=1`; investigate rising counts, not individual encrypted
  payloads. Never log cookies, authorization headers, callback query strings,
  provider responses, or key-ring values.
- Log events `session_callback_failed` and `session_request_unavailable` deliberately
  omit credentials and provider messages. Check canonical origin/callback settings,
  migration/grants, key availability, outbound HTTPS, provider health, DB health,
  and the browser's response status. Never paste callback URLs into issue trackers.
- Refreshes use a database lease, not a process-wide pending request, so multiple
  instances/tabs share rotation safely. An abandoned lease expires after 30 seconds;
  a caller may receive 503 while another refresh completes. Retry rather than
  restarting the service. Completed public signing keys alone are cached in memory.
- Browser/API clients use same-origin HttpOnly session cookies. Cookie-authenticated
  writes require matching Origin and JSON; signed-in UI is not authorization.
  Permissions and disabled-account checks continue to run server-side per request.
  A Cognito-only change is detected on renewal, normally within an hour; an AviQuiz
  account disable is enforced on the next protected application request.

## Code-based incident diagnosis

This procedure applies to releases containing the TD-001 diagnostics work, currently
on `dev`; it does not imply that production alpha.7 already emits these records.
Use [the error-code catalog](docs/error-codes.md) for the complete stable code list.
The code, readable message, operation and cause evidence are equally important:
a 503 alone does not establish load, rate limiting or resource exhaustion.

### 1. Collect a minimal incident report

Record time and timezone, environment/origin, page and selected geography, season,
HTTP status, displayed `AQ-*` code and request reference, browser and reproduction
steps. Ask for the reference, not screenshots containing account data or a full
HAR/network export. Never collect passwords, cookies, tokens, callback query
strings, full URLs containing private state, answers or invitation details.

On the launcher, **Retry loading locations** repeats the same selected geography;
**Retry loading species** preserves the selected place and configuration. A failed
admin refresh preserves prior lists. A degraded success shows a warning reference
while keeping usable cached/bundled locations; do not interpret that as a successful
provider refresh. Empty authoritative results and failed dependencies are distinct.

### 2. Confirm what is running

On DigitalOcean, use an authorized shell and inspect only nonsecret metadata:

```sh
readlink -f /srv/aviquiz/current
jq '{release,version,gitCommit,servingRevision,servingStorage}' /srv/aviquiz/current/release.json
systemctl is-active aviquiz.service caddy.service
curl --fail --silent --show-error https://aviquiz.org/healthz
curl --fail --silent --show-error https://aviquiz.org/api/geography/catalog
```

The health endpoint checks basic DB access; it does not prove every serving object
or grant is correct. Compare the catalog to the **complete** preparation/deployment
receipt, including retained packages. For staging, use the supported Sites tools to
inspect the active deployment/version and access policy, then its runtime logs.
Do not bypass staging access controls or assume local HEAD is the deployed source.

### 3. Find the request and its cause

As an operator permitted to read the journal, choose a narrow incident time window:

```sh
journalctl -u aviquiz.service --since '2026-11-29 10:00:00 America/New_York' \
  --until '2026-11-29 10:10:00 America/New_York' -o cat --no-pager |
  jq -R 'fromjson? | select(.requestId == "REPLACE_WITH_REQUEST_REFERENCE")'
```

To search a category across requests, replace the selector with
`select(.code == "AQ-DATA-002")`. The window above is an example, not a default
incident date. Root/approved journal access may be required; do not broaden the
deploy account's sudo rights as a debugging shortcut.

Follow `request_started`, retry warnings, `application_failure` or degraded warnings,
and `request_completed` sharing the reference. Inspect operation, duration, release,
serving/package revision, object hash, validation check and safe native/provider
codes. Allowed source module/line locations help find the failing operation without
exposing a raw stack or driver message. No query string, provider body or account
record is logged. `database.pool.idle` events have an independent correlation ID
because no HTTP request owns that background event.

For staging, filter the supported runtime-log output by the same request ID/code.
Hosting-generated 5xx responses may have no AviQuiz reference. A start without a
completion requires platform logs/outcome records, deployment/restart timing and
resource evidence. Compare CPU, memory, duration and provider failures before
concluding out-of-memory, a timeout or a request-lifetime hang. JavaScript cannot
reliably log after an abrupt process/runtime termination. Do not declare “no errors”
merely because an application catch block emitted nothing.

### 4. Probe one referenced object safely

For `AQ-DATA-*` or `AQ-STORE-*`, use the new read-only probe from the **running
release**, under its protected runtime environment. It accepts only a hash present
in that release's manifest, checks exact byte size/SHA-256 and bounded metadata
inflation/schema, and prints only diagnostic metadata. It never downloads photos,
changes objects, repairs data, prints credentials or calls AWS management APIs.

As an authorized root operator, first confirm the app's actual service identity and
environment file paths without dumping environment values:

```sh
systemctl show aviquiz.service -p User -p Group -p SupplementaryGroups \
  -p WorkingDirectory -p EnvironmentFiles
```

Then use those values. For the documented DigitalOcean installation:

```sh
AVIQUIZ_OBJECT_HASH=REPLACE_WITH_64_CHARACTER_HASH
systemd-run --wait --collect --pipe --unit=aviquiz-object-check \
  --property=User=aviquiz --property=Group=aviquiz \
  --property=SupplementaryGroups=aviquiz-auth \
  --property=WorkingDirectory=/srv/aviquiz/current \
  --property=EnvironmentFile=/etc/aviquiz/aviquiz.env \
  --property=RuntimeMaxSec=120 \
  /opt/node24/bin/node server/diagnose-serving.mjs --hash "$AVIQUIZ_OBJECT_HASH"
```

Do not run two probes with the same transient unit name concurrently. A probe's
successful verification is read-only evidence for that object, not proof of an
entire deployment. On staging, inspect the exact hash through supported object/log
operations or verify the frozen local artifact; this CLI is for standalone hosts,
not a new public debugging endpoint. `scripts/verify-seasonal.mjs REGISTRY OBJECTS`
verifies a complete local mirror before publication.

### 5. Correct the specific condition

- **Missing/configured data (`AQ-DATA-001/002`):** check storage mode/binding and
  target bucket, then compare the missing hash with the approved manifest/upload
  receipt. Preload the exact reviewed bytes through the geography workflow, or
  roll back the code/manifest pair. Never create an empty bucket as a substitute
  or copy arbitrary files into the release to suppress the error.
- **Integrity/schema failure (`AQ-DATA-003`):** compare `operation`, `validation`,
  hash and package revision. Verify original sealed inputs, immutable object bytes
  and format-reader compatibility. Corrupt hashes are not automatically retried.
  Correct via a reviewed release/preload; do not weaken validation or overwrite a
  hash with different content. Escalate range/reference failures with the frozen
  manifest and source locations; they can indicate a producer/reader defect.
- **Access/private routing (`AQ-STORE-001`):** distinguish provider 401/403/native
  permissions from `storage.private_dns`. Confirm the VPC-local resolver and
  RFC1918 resolution for the configured Spaces origin, TLS verification and the
  service's protected configuration/permissions. Do not print the key file, expose
  the bucket, use public DNS as fallback, or disable certificate checks.
- **Known transient reads (`AQ-STORE-002`, `AQ-LOC-002`):** inspect the recorded
  status/network/timeout cause and retry warnings. Generic eligible reads make at
  most two attempts with short jitter. Spaces SDK requests already retry internally
  and are not wrapped in another retry loop. Wait and try once manually after
  recovery; repeated failures need provider/network/resource investigation.
- **Rate limit (`AQ-LOC-001`):** honor `retryAfterSeconds`/cooldown. The provider
  enforces 60 upstream attempts/hour per instance; retries count toward that budget.
  Cached reads remain available. Do not loop refreshes or restart to clear limits.
- **Rejected/malformed location data (`AQ-LOC-003`):** check safe upstream status
  and `directory.response_validation`/size-limit operations. Preserve prior cache.
  Investigate provider contract changes without logging payloads or following a
  redirect with the API key. A repeated invalid result requires a code/provider fix.
- **Cache read/write failures (`AQ-CACHE-001/002`):** inspect native DB evidence,
  migrations and runtime SELECT/INSERT/UPDATE grants. Fix connectivity, missing
  schema or permission issues first. For a malformed cache row, back up before an
  explicitly authorized single-key repair/retirement. Then refresh that directory
  once. A lost database acknowledgement can leave commit status uncertain; inspect
  the key’s fetched timestamp rather than assuming rollback. Never clear all
  metadata merely to see whether that helps.
- **Cache capacity (`AQ-CACHE-003`):** inspect aggregate count and stored size,
  not body contents: `SELECT COUNT(*), COALESCE(SUM(LENGTH(body_json)),0) FROM
  location_metadata_cache`. Current limits are 1,000 lists, 32 million stored
  characters and 3 MiB per serialized list. Review workload/retention and back up
  before authorized pruning or a reviewed capacity increase. Do not retry the write
  automatically or discard the last-good entry.
- **Database (`AQ-DB-001`):** `42P01` usually requires matching migration/schema;
  `42501` requires the approved runtime grant; `28P01` points to authentication;
  `53300` requires connection/pool investigation; `SQLITE_FULL` requires disk-space
  checks. Use the existing protected migration/runtime environments. Never pass a
  connection URL/password in shell arguments or restore a DB over new activity
  without explicit recovery planning.
- **Unknown (`AQ-STORE-003`, `AQ-LOC-004`, `AQ-APP-001`):** preserve sanitized
  evidence, source locations and version, reproduce a minimal case, and escalate.
  Do not turn an unknown cause into “overload,” “bad password” or a silent empty list.
- **Instrumentation gap (`AQ-APP-002`):** an older handler returned 5xx after
  suppressing its cause. The code deliberately identifies missing evidence; it
  does not recover what was discarded. Check adjacent legacy/platform records and
  improve that handler's cause preservation. Avoid unsupported diagnosis.

### 6. Verify recovery and record the incident

Repeat the original geography/season request, confirm code/status and usable data,
check a previously loaded directory and another retained geography, and verify
that last-good lists and selections survived. Confirm the expected package revision
and no new related failures in a fresh log window. Record cause as confirmed only
when the evidence supports it, the approved correction, timestamps and verification.
If rolling back, restore the approved code/manifest pair and keep immutable objects;
a data-read incident is not authorization to restore user/account databases.

Do not run automated invitation, account creation, credential renewal or destructive
“repair” actions as smoke tests. AWS account operations retain per-action approval.


## Diagnose sign-in differences between tabs

First confirm the live release and inspect its public `/auth-config.mjs`.
`sessionMode: "server"` identifies the shared-cookie flow. A deployment with that
mode absent still runs the legacy sessionStorage implementation and will show
per-tab login state; fix through the documented staging activation/promotion, not
by copying credentials into localStorage. Reload legacy tabs after activation.

Shared sign-in is scoped to the same origin and browser profile. Separate staging
and production hostnames, private windows and different profiles do not share a
login. Do not change cookie Domain or weaken Secure/HttpOnly flags to bridge them.

- Compare `/api/session` response status/authenticated flag and request references;
  do not capture or paste cookie values, tokens, complete callback URLs or profiles.
  An expired/revoked session returns guest status. A 503 is temporary and preserves
  pending results and last-known identity for retry.
- Status GET responses intentionally never set/delete the authentication cookie.
  A delayed old check must not overwrite another tab's newer login or sign-out.
  Only explicit callback/logout responses mutate that cookie. Its absolute
  lifetime remains unchanged by checks or rotation.
- Tabs exchange noncredential change notices through BroadcastChannel and, if
  needed, a temporary localStorage event. That key contains only a random notice,
  is removed immediately and is unrelated to statistics consent or persistence.
  When either mechanism is blocked, focus/visibility/reload and periodic checks
  still consult the server. A received notice itself never establishes identity.
- Reconciliation uses 15-second network deadlines and drops stale responses.
  Browsers supporting AbortSignal.any also cancel superseded checks promptly.
  A 409 with `X-AviQuiz-Account-Changed: true` is a stale-account guard, not an
  authorization grant or a reason to reset a password; allow the client to recheck.
- Confirmed account changes clear historical displays before new history loads.
  Pending contributions retain their original owner; a quiz begun under another
  identity is not silently transferred. This is deliberate isolation, not an
  invitation to delete/import statistics or account rows as a repair.

For reproduction without live accounts, use the local browser fixture described
in DEPLOYMENT.md. Its fake-provider tests verify actual Secure/HttpOnly cookie
sharing, live tab updates, restart restoration, fallback notifications and guest
quiz preservation in English/Spanish. Actual Cognito renewal/callback acceptance
still needs the approved staging test. Do not diagnose AWS settings from a local
fixture or run an AWS lookup without the required per-action approval.

### Activity-driven staging session cleanup

When native cron is unavailable, staging uses
`AUTH_SESSION_ACTIVITY_MAINTENANCE=true`. Session API traffic schedules bounded
background maintenance, at most once per minute per isolate and two revocation
attempts per run. No traffic means no cleanup; sign-out still denies local access
immediately. Leases and provider backoff protect overlapping runs. Investigate
`AQ-AUTH-001` using docs/error-codes.md. Production uses the separate systemd timer.

## Site metrics support

The operator dashboard is `/metrics`, protected by metrics.view or existing
system.admin. Personal `/statistics` is unrelated. Never request a user's analytics
identifier or inspect individual analytics activity to diagnose their quiz score.
Use normal restricted request diagnostics/account context for a reported error.

- **No navigation link / 401 / 403:** verify sign-in, active app account and current
  grants. No delegated viewers were seeded. Hidden links have no href. Do not grant
  permission as a troubleshooting shortcut; use the normal audited grant procedure
  only after explicit authorization.
- **Empty/zero report:** selected ranges exclude today and show only consenting
  observations since collection began. Check `/api/metrics/config`, target hostname,
  UTC day boundaries and opt-in. Never fabricate production traffic or import
  personal histories to fill gaps. Failed collection is not the same as zero use.
- **AQ-METRICS-001:** validate migration 0006 and runtime grants, DB availability and
  safe cause codes. Canonical event conflicts abort a batch; inspect the emitter
  version and retry semantics without logging request bodies or identifiers.
- **AQ-METRICS-002:** report dependency failure; the page preserves an unavailable
  state instead of replacing it with successful zero data. Check migration/SELECT
  access and the running release. The same reference appears in safe diagnostics.
- **AQ-METRICS-003 / overdue cleanup:** fix the scheduled job and database DELETE
  privileges; run `node server/metrics-maintenance.mjs` under the deployment's
  protected runtime. It deletes in bounded portions; repeat on the normal schedule
  until backlog clears. Activity cleanup does not provide an idle-time guarantee.
- **Collection budget:** at 100,000 accepted receipts in a rolling day, ingestion
  returns 429 and quizzes continue. Check actual traffic and configured edge rate
  limits; do not delete receipts to defeat replay controls or reset the budget.
- **Missing charts:** the HTML table and totals remain usable; check locally bundled
  `/chart.mjs` and its release manifest, then refresh. Do not insert a third-party
  CDN or analytics library as an emergency fallback.

Retention: presence/frequency facts 120 days, receipts/quiz context seven days,
aggregate daily totals 24 months. Backups remain private, environment-local and
subject to their own retention. Account snapshot transfer deliberately excludes
all metrics tables. Do not disable cleanup when disabling METRICS_ENABLED.

## Log storage and rotation review (November 30, 2026)

The production host was inspected read-only: application and Caddy stdout/stderr
go to journald. /etc/systemd/journald.conf.d/aviquiz.conf sets 100 MiB persistent,
50 MiB runtime and 14-day retention. Size limits rotate/delete archived journal
files; active-file granularity means this is not an exact instantaneous ceiling.
At inspection the journal used 93.1 MiB and root had about 20 GiB free.

Do not conclude all logging is capped: ForwardToSyslog=yes is enabled, rsyslog is
active, and its text files have weekly rotation/four archives with no size trigger.
The journal limit does not cover those copies. TD-004 tracks tightening that path,
Caddy/file-writer inventory, rate limits and local collector/worker append logs.
No live logging changes have been made.

Read-only checks: `systemctl show aviquiz.service caddy.service -p StandardOutput
-p StandardError`; `systemd-analyze cat-config systemd/journald.conf`;
`journalctl --disk-usage`; `df -h /`; inspect /etc/logrotate.d/rsyslog and
`systemctl status logrotate.timer`. Compare effective drop-ins, not only repo
provisioning defaults. Do not run journal vacuum or force rotation as a read-only
check, truncate active logs, or apply a global forwarding change without checking
its security/log-consumer effects.

Reference: https://www.freedesktop.org/software/systemd/man/latest/journald.conf.html

## Collector catalog visible but verification still pending

`collect-photos status` now reports verification details. `waiting_for_verification`
with `verification.state=challenge_visible` means human verification is still
visible. `waiting_for_catalog_validation` means catalog metadata failed validation;
look at verification.reason and the private verification-diagnostic.json beside
the collector checkpoint. It contains bounded public photo fields, not page HTML,
challenge URLs, cookies or screenshots. Do not reset host blocks or manufacture
photo dates/credits to work around rejection.

November 30 Small Ground-Finch case: ML711539 has dated, credited photo metadata
but no eBird checklist link. A checklist URL is optional; valid photos without one
are now accepted without inventing a link. A present but invalid checklist link
still fails. Species identity, requested quarter, date, source/CDN asset reference
and photographer credit remain required. Prefer distinct known checklists when
available, then fill from other valid candidates. The captured 30-candidate catalog
passed offline validation and supplied the required two April–June references.

Manual restart preserves profile/queue and clears only browser access state after
an actual catalog passes validation, including when the verified profile returns
straight to the catalog without showing another challenge. Independent HTTP-worker
host blocks are unchanged. Diagnostics observe; they do not click, reload or solve
challenges. Source corrections require restarting a running Python collector.

## Metrics cleanup timers on DigitalOcean

The production droplet schedules both environments. Production runs its local
release against production PostgreSQL. Staging performs a narrow authenticated
HTTPS cleanup against staging D1. No analytics records are copied between them.

```sh
systemctl list-timers --all 'aviquiz*metrics*'
systemctl status aviquiz-metrics-cleanup.service aviquiz-staging-metrics-cleanup.service --no-pager
journalctl -u aviquiz-metrics-cleanup.service -u aviquiz-staging-metrics-cleanup.service --since '1 hour ago' --no-pager
systemctl show aviquiz-staging-metrics-cleanup.service -p Result -p ExecMainStatus
```

Successful staging runs log `metrics_cleanup_completed`, `environment: staging`
and a deleted-row count (zero is normal); no identifiers are logged. Production
alpha.7 skips because its runner is absent; this is expected, not cleanup success.
After promotion, require successful local receipts before production collection.
Each invocation is bounded, so an expired backlog can take multiple minutes.

For AQ-METRICS-003 or a failed staging oneshot, the safe `reason` and optional HTTP
`status` distinguish credential-file permissions, configuration, denied HTTP or
invalid responses. Source JSON must remain 0600. Systemd credential copies may
be read-only 0440 inside the private credential mount; group/other writes and all
other-user access are rejected by the runner. Check network/DNS, staging deployment,
private service token validity, matching METRICS_MAINTENANCE_KEY, migration 0006 and
DB access. A private gate redirect or non-JSON response is a failure; redirects are
never followed. Never paste protected JSON, request headers or provider bodies
into logs or tickets. The remote endpoint has no report or account permissions.
Staging key rotation: generate a new secret, update the Sites secret, deploy the
saved version, replace the root-only JSON via protected stdin, start the service
and verify its receipt. Refresh a revoked Sites service token in that same file.
Expect a short failed run during rotation; cleanup resumes on the next minute.

If scheduling fails, disable metrics collection for the affected environment
through its normal runtime deployment workflow; leave retention enabled and fix
its timer. To stop timers for planned maintenance use `systemctl stop` on the two
`.timer` units; this stops future runs, not an already-running oneshot. Restart
with `systemctl start`; disable collection first for an extended outage. Do not
reverse metrics migrations or delete tables as a rollback. Do not stop the app.
The droplet is a shared scheduling dependency: an outage delays staging cleanup
as well as production cleanup. Journal disk caps and TD-004 log-rotation follow-up
apply to these services too.

### Production session maintenance (alpha.10)

`aviquiz-session-cleanup.timer` runs each minute alongside the two metrics timers.
Use `systemctl show aviquiz-session-cleanup.service -p Result -p ExecMainStatus`
and `journalctl -u aviquiz-session-cleanup.service -n 10 --no-pager`. Healthy runs
report only examined/revoked counts; zero is normal. The service must retain
`SupplementaryGroups=aviquiz-auth`, as does the app. If the app works but session
maintenance fails at initialization, compare that group and protected runtime-file
access before changing credentials. The unit template is committed under deploy/.
Never print the EnvironmentFile or key material. Do not replace the installed app
service with a template that loses its Roles Anywhere group/drop-ins.

After the production move from legacy tokens to server sessions, users sign in
again once. This creates the opaque cookie shared by same-origin tabs. Browser
statistics are neither erased nor automatically imported by deployment. Key files
must remain deployment-specific; no new AWS key or Cognito account change was
performed for this promotion.

## EBD resource-limit diagnosis

`AQ-EBD-001` identifies a controlled supervisor stop. Inspect `resource_limit` in
`process-ebd status` and the current attempt's `resource-limit.json` for the exact
violations and measured thresholds; an older combined error cannot establish the
trigger by itself. Aggregation's build_shared_lookup_filters phase exposes bounded
lookup bytes and keys built, followed by cross_region_shared_groups. All positive
prefilter candidates are checked in SQLite, preserving exact reconciliation.
After fixing a failed aggregation, `scripts/process-ebd start <GEO> --resume`
reuses validated completed extraction and starts a new aggregate attempt. Keep
failed evidence and disk/memory floors. See docs/ebd-geography-cli.md.

## EBD job status and incident recovery

Use `scripts/process-ebd status --short` for the compact geography/status table;
use full status for stage, progress and diagnostic paths. The dedicated
[EBD operations runbook](docs/ebd-runbook.md) provides copy/paste commands to
preserve failure evidence, inspect exact limits/errors, compare source/reference
taxonomy read-only, select recover versus resume, and validate the output bundle.
It records the December 2 Florida export/name-update incident and its recovery.
Do not infer a repeated resource issue merely because the same geography failed.

## Saved trips

The current saved-trip controller is `worker/trips-api.mjs`, with migration 0007.
Its ownership policy supersedes the dormant membership prototype for live trip
requests. Guests save one browser trip; active accounts save ten private-by-default
trips and may make them public. See [docs/trips.md](docs/trips.md) for storage,
public-link revocation, quota/version conflicts, backup, deployment and diagnostics.
A 503 must not be presented as an empty trip list. Use request IDs and
`AQ-TRIP-001`/`AQ-TRIP-002` safe diagnostics; never log itinerary contents.

## Collector navigation crash recovery

A confirmed December 3 failure ended at 05:05 Eastern with Playwright reporting
`Page.evaluate: Execution context was destroyed, most likely because of a navigation`
while reading Black Oystercatcher (`blkoys`) Q1. Earlier recoveries in that same
long-running process had exhausted its former lifetime limit. The final snapshot
was outside the per-question handler. The originating redirect/navigation cause
was not recorded and must not be guessed. An HTTP 502 in that old status record
belonged to another species and did not establish the fatal cause.

Updated tooling retries navigation-invalidated DOM reads at most three times,
without another HTTP navigation or challenge interaction. Remaining failures use
a consecutive browser-recovery budget: two recoveries, one-minute waits, then a
stop on the third consecutive failure. Validated saved results reset the budget.
HTTP 429/5xx and challenges are handled before DOM reads so cooldowns still apply.
New-job and successful-save diagnostics clear prior HTTP/error fields; a current
browser failure has `AQ-COLLECT-004` and a safe readable reason.

To investigate, inspect status and the last complete traceback in the protected
`outputs/photo_metadata/seasonal/collector.log`. Check the queue read-only using
SQLite `PRAGMA quick_check`, and inspect the affected species/quarter row. A pending
row with no saved evidence must remain eligible, not be marked as zero results.
Do not delete the queue, profile, evidence, access block or completed photos.

Once the collector is stopped and updated tooling is installed, the operator can
resume using the same database/profile:

```sh
scripts/collect-photos status
scripts/collect-photos start --manual-verification
```

If status says sign-in is required, stop collection and use `collect-photos login`
first. A restart retains completed photos and pending jobs; newly seeded geography
species may change which pending job is selected next. Manual verification never
authorizes automated challenge solving, increased concurrency or faster requests.
