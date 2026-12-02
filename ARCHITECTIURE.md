# AviQuiz architecture

Status: current implementation, updated November 18, 2026; standalone PostgreSQL/SQLite adapters are locally tested and not yet deployed. Proposed capabilities are identified separately below. This file retains the filename requested for the architecture document.

## Trips storage and sharing (December 2, 2026; dev only)

The existing trip editor and photo-quiz engine now connect to an owner-only saved
trip API. Guests explicitly save one trip in browser storage; registered users
save up to ten in `saved_trips` on SQLite/D1 or PostgreSQL. New trips are private;
public UUID links support guest viewing and whole-trip/single-stop practice.
Unique owner/slot constraints, revision guards and transactional append-only audits
protect quota, concurrent edits and ownership. No collaborator or administrator
editing override is exposed. This is separate from the older staged membership
schema. Trips embed the existing `/explore` browser, save canonical geography IDs
and query the shared seasonal species/photo service for each visit date; no separate
trip site catalog is maintained. See [docs/trips.md](docs/trips.md) for scope, request contract and operations.

```mermaid
flowchart LR
  Editor[Trip editor / saved-trip table] -->|explicit guest Save| Browser[One localStorage trip]
  Editor -->|verified account writes| API[Saved-trip API]
  Visitor[Public-link visitor] -->|public read / quiz scope| API
  API --> Identity[Verified session / permanent principal]
  API --> DB[(SQLite / D1 / PostgreSQL)]
  DB --> Trips[Trip documents and ten owner slots]
  DB --> Audit[Append-only action audit]
  Editor --> Engine[Existing photo-quiz engine]
  Visitor --> Engine
  Directory[Shared /explore geography directory] --> Editor
  Directory --> API
  Seasonal[Shared seasonal quiz queries] --> Engine
```

## System context

### Personal statistics MVP on dev (not deployed)

`worker/statistics-api.mjs` binds cumulative statistics to the verified application
user ID through the existing SQLite/D1/PostgreSQL adapters. Two tables store the
preference and one aggregate document per user. Completed practice contributes
species/site counters and overwrites latest comparison results; no quiz archive
is retained. Small session cursors provide retry safety, while revision guards
serialize concurrent additions. Browser consent and optional account persistence
are independent. A bounded five-quiz contribution window provides local aggregate
statistics, with a protected one-time legacy migration path. See
[STATISTICS.md](STATISTICS.md) for data retention, exclusions, import and deployment.

### Common geography integration on dev (November 25, 2026; not deployed)

The geography launcher and quiz sessions share `/api/geography/quiz` for NC and
Colombia. `worker/seasonal-api.mjs` reads the committed public package registry,
verifies bounded compressed records through `EBD_BUCKET`, and uses
`dist/seasonal-core.mjs` for arbitrary-precision historical year masks. Sites supplies
the bucket in staging; the standalone filesystem adapter supplies it on Node.
The generated registry contains public navigation, species/photo metadata and
hashes. Binary facts and private analytical databases remain outside Git.

Conversion verifies the existing daily database against its report. Photo assembly
reads the shared collector database without changing its queue, creates a new
photo revision, and preserves immutable seasonal chunks. Preparation compiles
the package metadata and copies content-addressed objects locally. Package selection
is frozen in the committed registry; local `active.json` pointers alone do not change
a running app. The original itinerary and old NC API retain their existing behavior.

See [the CLI workflow](docs/ebd-geography-cli.md) for conversion, photo assembly,
validation, preparation, and separate staging/production publication steps.

AviQuiz provides photo and vocalization identification quizzes from a prepared Colombia trip checklist. Visitors select sites, families, lifer filters, question counts, and regular or mistake-review practice. Experimental photo guidance combines paraphrased eBird/Merlin descriptions with manually checked arrows on specific Macaulay Library photographs.

The deployed application is a browser application plus a small HTTP Worker and a shared database. Quiz selection, answer matching, statistics, and personal annotation-review marks run in the browser. The backend serves application assets and manages shared annotation drafts and published snapshots. Media streams directly from Cornell; the backend does not proxy or store it.

Current hosted site: <https://sandy-colombia-bird-quiz.scarlet-tanager.chatgpt.site>

Source repository: <https://github.com/ScarletTanager/aviquiz>

The current Sites audience controls entry to the hosted site. Application-level guest use means no separate AviQuiz account; it does not bypass that staging/hosting access policy. Permanent anonymous access to ordinary quizzes is a product requirement for future public production hosting.

## Page structure

The landing page at `/` introduces AviQuiz and the current collection. Quiz configuration, sessions, and results live at `/quiz`; accuracy summaries and linked species lists live at `/statistics`. The shared review workspace remains at `/review`. The Worker serves the same application shell for `/quiz` and `/statistics` (including trailing slashes); browser History API navigation switches views without resetting quiz settings. Species drilldowns retain their `#species/...` links, including older bookmarks. All pages share the existing origin and unchanged browser-storage keys, so rebranding does not migrate learning history.

## Component interaction diagram

Solid connections represent runtime or build dependencies. The data preparation path is offline; it is not run by a visitor request.

```mermaid
flowchart TB
    visitor[Visitor browser]
    reviewer[Owner review browser]
    platform[Sites access and identity boundary]
    worker[Worker HTTP router and review API]
    assets[Embedded HTML, CSS, ES modules and catalogs]
    db[(D1: photo_reviews)]
    storage[(Per-origin browser localStorage)]
    cornell[Cornell / Macaulay media CDN]
    source[eBird / Merlin source accounts]
    agent[Authorized review batch client]
    prep[Offline Python data preparation]
    inputs[Checklist, life lists, taxonomy and public media metadata]
    repo[Git source: dist, worker, scripts, migrations]
    build[Node Worker build and Sites packaging]

    visitor -->|HTML, modules, catalogs, approved tips| platform
    reviewer -->|Review UI and protected API requests| platform
    agent -->|Site service access plus review agent key| platform
    platform -->|HTTP requests; trusted visitor identity when signed in| worker
    worker --> assets
    worker -->|Annotation reads and revision-guarded writes| db
    visitor -->|Quiz history and personal review marks| storage
    visitor -->|Images and audio directly| cornell
    reviewer -->|Original images| cornell
    visitor -->|Attribution / study links| source
    reviewer -->|Source verification| source
    inputs --> prep
    prep -->|Prepared JSON and CSV| repo
    repo --> build
    build -->|Versioned Worker deployment| worker
```

## Component inventory and technology choices

| Component | Source / technology | Responsibility and reason |
| --- | --- | --- |
| Quiz shell and presentation | `dist/index.html`, `dist/style.css`; HTML/CSS | Responsive setup, quiz, statistics, results, and annotation views without a UI framework. |
| Browser orchestration | `dist/app.mjs`; JavaScript ES modules | Loads catalogs and shared tips; coordinates filters, media events, sessions, and views. |
| Selection and grading | `dist/quiz.mjs` | Pure selection and common/scientific-name matching, including punctuation normalization and limited, unambiguous typo tolerance. |
| Progress and statistics | `dist/progress.mjs`, `dist/statistics.mjs`; localStorage | Separate photo/audio rolling histories and weighted summaries without requiring an AviQuiz account or backend personal-data storage. |
| Personal annotation review | `dist/annotation-review.mjs` | Tracks explicitly reviewed photo IDs separately from shared publication and quiz accuracy. |
| Audio selection | `dist/audio.mjs`, `dist/audio.json` | Ranks saved Macaulay records by geographic preference. A local catalog makes behavior repeatable and avoids an archive search on every quiz. |
| Photo guidance | `dist/id-tips.mjs`; generated SVG | Combines shared annotations with species text and built-in fallback guidance. Normalized coordinates and uncropped images retain landmark placement across display sizes; labels sit outside the image. |
| Shared review UI | `dist/review.html`, `dist/review-app.mjs`, `dist/review.css` | Owner editing, preview, approval, withdrawal, export, and breadth-first queue. |
| Review validation | `dist/review-core.mjs` | Shared browser/server validation and coverage rules reduce inconsistent approval behavior. |
| HTTP backend | `worker/index.mjs`; Worker ESM, Web Request/Response APIs | Serves embedded assets and a small JSON API without a long-running application server. |
| Shared persistence | D1 binding `DB`; SQLite-compatible SQL | Stores annotation documents, published snapshots, and revision numbers. Transactional statement guards prevent stale edits and competing approvals from violating review rounds. |
| Build | `scripts/build-worker.mjs`; Node.js | Embeds authored assets and shared validation into generated `dist/server/index.js`. The generated bundle is ignored by Git. |
| Deployment | Sites tools/helper and `.openai/hosting.json` | Packages a pushed source revision, deploys a saved version, provisions the declared database migration, and preserves the site's access policy. |
| Offline preparation | `prepare_data.py`, `finalize_photos.py`, `scripts/prepare-audio-catalog.py`; Python, `openpyxl` for workbook parsing | Converts source documents and public metadata into runtime catalogs. These tools are not required for an ordinary code deployment. |
| Batch annotation maintenance | `scripts/review-agent.mjs`; Node.js | Sequential, revision-aware shared-data updates without a code deployment. It does not itself inspect or approve the accuracy of images. |

`dist/` is primarily authored source despite its name. Only its generated `server/` and `.openai/` subdirectories are ignored build output. There is currently no package-manager build/install step. Node 24+ is used for tooling/tests, including `node:sqlite` in backend tests; it is not the browser or deployed Worker runtime.

## Data inventory and ownership

| Data | Location | Durability / scope |
| --- | --- | --- |
| Prepared species, taxonomy, site X flags, photos, and lifer booleans | Versioned `dist/data.json` | Shared, deployed with source. Lifer flags currently reflect the original user's export, not a visitor's own life list. |
| Audio IDs, credits, localities, and provenance | Versioned `dist/audio.json` | Shared, deployed with source; incomplete catalog. |
| Trip lifer comparison | Versioned `dist/trip_lifer_comparison.csv` | Downloadable prepared output. |
| Original workbook and personal observation inputs | Parent workspace, outside the app's runtime assets | Not sent to visitors or bundled into the Worker. Preparation currently depends on local files, including temporary taxonomy input. |
| Photo/audio binaries | Cornell infrastructure | External availability; no bundled or backend-hosted media copies. |
| Shared annotation drafts and approved snapshots | D1 `photo_reviews` | Cross-device shared content, independent of Git and application deployments. |
| Visual attempts | localStorage `colombia-field-quiz:progress:v1` | This browser profile and origin only. |
| Audio attempts | localStorage `colombia-field-quiz:audio-progress:v1` | Independent from visual attempts. |
| Personal annotation-review marks | localStorage `colombia-field-quiz:annotation-review:v1` | Photo IDs marked by the visitor; no cross-device sync and no revision-based reset. |

The original catalog has 849 species and 13 named sites, with four photo records per species. Audio initially covers 188 species with 674 recordings. The last verified annotation batch on October 31, 2026 brought published coverage to 126 photos across 123 species. These are dated baselines, not constants; query the live API for current review coverage.

Browser storage is not identity or an authorization boundary. Clearing site data, changing browser profiles, or moving the site to another origin does not transfer these histories. A separate memory fallback allows practice when browser storage fails, but it does not provide durable recovery.

## Important runtime flows

### Quiz and statistics

The browser fetches checklist/audio catalogs, selects eligible media, and streams the chosen asset directly from Cornell. Audio requires playback before an answer can be scored. It prefers named site-area records, then department, Colombia, neighboring countries, and broader fallbacks within the saved catalog. Site subspecies and recording elevation matches are not verified.

Each medium retains the last 20 scored attempts per species. Mistake review includes species with a strictly greater than 25% miss rate. Statistics divide retained correct attempts by retained scored attempts, rather than averaging species percentages. A site's X-marked species can contribute answers made in other quiz scopes. Reveals are misses; unavailable/unclear media skips do not count.

The optional Site-only quizzes view uses separately recorded per-site/per-species windows within each medium's existing progress object (`siteSpecies`). Only quizzes scoped to that exact site with All families selected qualify, including site-scoped mistake reviews. Both views are tracked independent of the display switch; family summaries and mistake-review eligibility remain general. Old records lack scope and cannot be attributed retrospectively. `dist/site-clue.mjs` supplies an independent optional checklist-site clue for family/all-sites questions: the browser chooses one valid site per question, retains it through toggles/media retries, and keeps the off-by-default visibility preference for the page visit. This does not assert media locality or change selection/scoring.

All sessions with experimental ID tips enabled bypass progress writes, including correct answers and species without tips. Personal annotation review likewise never affects learning statistics. Earlier saved attempts cannot be retrospectively separated into experimental and normal sessions.

### Annotation publication and personal review

At startup and before a new photo quiz, the browser requests approved snapshots from `/api/annotations`. Normal experimental quizzes show guidance after a wrong/revealed answer. Exact approved photographs get arrows; other photographs of covered species get general text with visibility caveats. The dedicated personal-review mode shows the species and annotations directly and filters out explicitly marked photo IDs.

An owner or authorized batch client saves a draft or approves a document. Draft edits preserve the last published snapshot. Approval replaces it; `unpublish` removes it. Each successful save increments a revision. Stale requests return 409. New-photo approvals obey a global breadth-first round; revising an already approved photo remains possible.

`photo_reviews` stores `photo_id`, `species_id`, `status`, `revision`, `document_json`, `approved_json`, and `updated_at`. This is current state plus one published snapshot, not a full audit/version history. Published API responses exclude private notes and source/photo-check flags.

### HTTP surface

| Route | Current purpose / access |
| --- | --- |
| `/`, static asset paths | Quiz and authored assets, subject to hosting access policy. |
| `/review` | Review application shell; the shell itself does not grant API permissions. |
| `GET /api/annotations` | Published annotation snapshots and coverage, subject to hosting policy. |
| `GET /api/reviews` | Drafts, published state, revisions, and coverage; owner or review agent only. |
| `POST /api/reviews/save` | `draft`, `approve`, `skip`, or `unpublish`; owner or review agent only. |
| `POST /api/reviews/seed` | Idempotent original six-photo import; maintenance only. |

## Security boundaries

Sites supplies the current hosting access boundary and trusted visitor identity headers. The Worker allows review editing for the configured owner identity/email or the review agent key. These headers are trusted only behind the hosting boundary; running this Worker on a new provider requires replacing or reproducing that trust boundary before exposing protected APIs.

The owner's current ID is in `worker/index.mjs`; `REVIEW_OWNER_EMAIL` handles the platform's site-scoped identity case. `REVIEW_AGENT_KEY` is a runtime secret. Its ignored local counterpart `.review-agent.json` is used by the batch client. Unattended hosted requests also use the platform service credential. Platform access does not itself give a caller a visitor identity or application editing privileges.

Server checks include JSON payload validation, same-origin checks when an Origin header is supplied, revision checks, and approval guards. This is a narrow owner/agent model, not the proposed general AAA system. There is no AviQuiz password store, customer signup, per-user feature authorization, general admin console, comprehensive audit trail, or Turnstile integration today. Experimental UI options are not currently restricted by per-user grants.

## Availability and operational limits

The application depends on Sites dispatch, the deployed Worker, D1 for shared tips/reviews, and Cornell for playable media. A database/API failure can leave ordinary quiz functionality available using already loaded or built-in photo guidance. An audio-catalog load failure disables audio while retaining photo practice. Unavailable external media has retry/skip paths.

There is no application health endpoint, background job, scheduler, queue, full local Worker/D1 development launcher, implemented maintenance switch, or application-managed shutdown endpoint. The Worker is request-driven. Provider monitoring, database recovery, and access controls must be operated through supported provider facilities; the repository does not configure alerting or automated backups.

See [RUNBOOK.md](RUNBOOK.md) for deployment, verification, backups, and incident diagnosis. Existing feature details remain in [README.md](README.md), [AUDIO.md](AUDIO.md), and [REVIEW.md](REVIEW.md).

## Dormant account foundation

Server-only `worker/identity.mjs`, `worker/permissions.mjs`, and `worker/accounts.mjs` now provide identity mapping, global and per-route authorization, private route shells/sharing, and transactional audit records. `schema/identity-routes.sql` is staged outside active migrations; `test-accounts.mjs` validates it in isolated SQLite. These modules are not imported by the deployed Worker and do not alter the runtime diagram, owner/agent authorization, or guest quizzes. They are a foundation, not activated AAA or route features. See [AAA.md](AAA.md) for boundaries, permissions, implemented methods, and activation requirements.

## Planned evolution, not activated

- Permanent guest quizzes, with independent managed AviQuiz authentication for account-backed capabilities. Provider selection and hosting compatibility remain undecided; production may use Azure or another host.
- Immutable internal user IDs linked to verified provider identities; no application password storage. Global grants for administration, experimentation, and annotation editing/publication.
- Seasonal species evidence for future routes: see [EBD.md](EBD.md) for archive findings, the local aggregate schema and query, and refresh limits. This is not deployed.
- Server-owned routes: ordered sites and optional dates, private/public visibility, owner-only deletion except explicit administrator intervention, invited viewers, contributors, and optional editors. Per-route permissions must be checked server-side.
- Account-backed history and personal review marks with explicit, deduplicated import of local history. Staging and production identity/data must be isolated.
- Versioned eBird bulk-data ingestion and derived seasonal/geographic species lists. This requires an ingestion/storage design and confirmation of permitted use, including commercial-guide use, attribution, redistribution, and sensitive-species handling.
- Audit events, stronger privileged-user authentication, and optional later Turnstile integration.

The current SQL binding and Sites identity integration are provider-specific. A hosting migration is more than moving static files: port the Worker/API, storage access and migrations, secrets, identity verification, data, and operating procedures; verify public guest access separately.


### Cognito-backed application accounts

The optional browser OIDC session now enrolls through the Worker account API.
The Worker verifies identity assertions with jose against the fixed Cognito
issuer, audience and public signing keys, then maps issuer/subject to a D1
AviQuiz user UUID. D1 stores current grants, not credentials or tokens. A
Sites-owner plus verified Cognito-email check permits one-time audited admin
bootstrap. This hosting-specific bootstrap must be removed on migration.
The esbuild development dependency bundles jose into the Worker. Public quizzes
and browser-local statistics retain their existing behavior. `users.invite` is
a reserved granular capability; delegated invitation UI and provider-side user
creation are future work. See AAA.md for security boundaries and RUNBOOK.md for
bootstrap diagnosis.

### Configurable database adapters (production and staging)

The application resolves a small runtime-neutral database interface through
`worker/database.mjs`. Sites defaults to its existing D1 binding. The Node-only
`server/database/index.mjs` startup factory supports explicit standalone SQLite
or PostgreSQL selection; PostgreSQL connections use the maintained `pg` driver
with a bounded pool and verified TLS. Node imports and connection configuration
are excluded from the Cloudflare Worker bundle. Native PostgreSQL migrations
are separate from the existing immutable SQLite/D1 migration history.

```mermaid
flowchart LR
    sites[Sites deployment] --> d1[D1 platform binding]
    startup[Standalone Node startup] --> config[DB_DRIVER configuration]
    config --> sqlite[SQLite file adapter]
    config --> pg[PostgreSQL pooled adapter]
    api[Account and review controllers] --> contract[Shared database contract]
    contract --> d1
    contract --> sqlite
    contract --> pg
```

PostgreSQL transaction batches keep mutations and audit events on one connection.
A transaction-scoped review lock preserves breadth-first approval invariants
across concurrent writers. Standalone environments reject Sites owner headers
and the Sites-only bootstrap mechanism. This wiring was verified against local
SQLite and real PostgreSQL 17 and 18. DigitalOcean production now runs Node
24.22.3 behind Caddy with managed PostgreSQL 18.7; Sites staging retains D1 and
its existing access gate. See DATABASES.md and DO-PRODUCTION.md for configuration,
migration boundaries and deployment details. Bulk eBird processing
remains a separate offline workload, not part of this application database.

### DigitalOcean runtime (November 19, 2026)

```mermaid
flowchart LR
    guest[Guest or signed-in browser] -->|HTTPS aviquiz.org| caddy[Caddy TLS and reverse proxy]
    caddy -->|Loopback HTTP| node[Node 24 HTTP adapter]
    node --> worker[Bundled Worker application]
    worker --> db[Shared database interface]
    db -->|Verified TLS over VPC| pg[Managed PostgreSQL 18]
    browser[Signed-in browser] --> auth[Existing Cognito pool/client]
    worker -->|JWT public-key verification| auth
    staging[ChatGPT access gate and Sites Worker] --> d1[Separate staging D1]
```

The Node adapter provides canonical-origin routing, bounded requests, health
checks, graceful shutdown, and public environment-specific authentication
configuration. It strips hosting identity headers before reaching the Worker.
Caddy terminates and renews TLS; systemd runs the app as a restricted service
account. PostgreSQL uses a five-connection pool with a separate migration role.
These choices keep the small host focused on request serving and permit SQLite
for local development without maintaining a second application implementation.

Production preserves the existing account UUID/identity mapping, administrator
grant, audit/bootstrap history, and 126 reviews. Staging remains an independent
copy. The existing managed identity pool and client serve both callback origins
for now; a separate staging pool can be reconsidered as the user base grows.
Statistics remain browser-local and need export/import across origins. Production
guest quizzes are publicly accessible; review data/mutations require granular
application permissions. No AWS management credentials are required by the app.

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

### Application messages

Browser and server share pinned i18next with local English and Colombian Spanish
message bundles. A header selector stores an explicit host-specific preference
cookie; English remains the default. Static HTML is generated for each language
and selected per request. Browser messages and formatting use the document locale;
API display messages are localized without changing shared translator state.
`pages/` and `locales/{en,es-CO}/` generate committed localized assets through
`scripts/build-i18n.mjs`, which also runs as part of the Worker build. The
standalone release includes the shared runtime for server adapters. This keeps
message ownership separate from application behavior without adding a remote
translation service. See [I18N.md](I18N.md).

## Optional persistent server sessions

When `AUTH_SESSION_ENABLED=true`, the existing public Cognito app client remains
an identity provider, while AviQuiz owns deployment-local session persistence.
The browser sends no refresh/ID/access tokens to JavaScript: a random 256-bit
session ID is held in a Secure, HttpOnly, SameSite=Lax `__Host-` cookie. Only its
SHA-256 digest is indexed in the RDBMS. AES-256-GCM protects the rotated refresh
credential and verified identity, with environment origin and session digest bound
as authenticated data. A separate 256-bit key ring per environment is runtime-only
configuration, outside Git and release artifacts.

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as AviQuiz API
  participant D as SQLite / D1 / PostgreSQL
  participant C as Cognito OAuth
  B->>A: POST session/start (same origin)
  A->>D: One-use encrypted PKCE/nonce transaction
  A-->>B: Authorization URL + HttpOnly browser-binding cookie
  B->>C: Authorization code + PKCE login
  C-->>B: Callback authorization code
  B->>A: Callback code + bound state
  A->>D: Consume transaction
  A->>C: Exchange code + PKCE verifier
  A->>A: Verify signed ID token and nonce
  A->>D: Encrypted session, hashed session ID
  A-->>B: Persistent opaque HttpOnly cookie
  B->>A: Protected same-origin API request
  A->>D: Read session / claim renewal lease when needed
  A->>C: Rotate refresh credential when needed
  A->>D: Save encrypted rotated credential with revision guard
  A->>A: Resolve current application account and permissions
  A-->>B: Authorized application response
```

Modules `worker/session-api.mjs`, `session-store.mjs`, `session-provider.mjs` and
`session-config.mjs` implement runtime-neutral OAuth orchestration, encryption and
portable SQL. `server/session-config.mjs` loads protected files on standalone
hosts. `dist/server-session-client.mjs` restores account UI and checks sessions on
focus/reconnect and periodically while visible. `worker/cognito.mjs` verifies
RS256 issuer/audience/expiry/token-use using bounded, trusted JWKS retrieval;
only completed public key data is shared across requests.

A compare-and-swap database lease serializes refresh-token rotation across tabs
and server instances. Revision/revocation guards prevent late renewal from
resurrecting a signed-out session. Transient provider/DB failures produce 503,
retain the credential, and preserve browser account/history state for retry.
Explicit invalid-grant, revocation or absolute expiry ends the session. No raw
Bearer bypass is accepted in server-session mode. Every protected application
operation still resolves current database permissions; a session is not an admin
grant. Guest geographies and quizzes remain public and do not trigger renewal.

Sign-out denies the session locally before attempting provider revocation. Failed
upstream revocations are retried by bounded maintenance, exposed as a Worker
scheduled handler or standalone `server/session-maintenance.mjs`. Migration 0005
creates `auth_sessions` and `auth_login_transactions`; PostgreSQL runtime grants
are explicit. Logical account/statistics snapshots exclude both tables. Feature
activation, keys, timer provisioning, rollback and provider acceptance checks are
separate operational steps in DEPLOYMENT.md. Until activated, the legacy OIDC
browser flow remains available for a controlled rollout.

## Operator diagnostics and error contracts

`shared/diagnostics.mjs` defines stable `AQ-*` categories and readable operator
messages, preserves safe cause codes/application source locations, and supplies
per-request correlation shared by the Worker and standalone HTTP adapter.
Geography requests emit start/completion records; failures/retries/degraded results
include operation, duration and applicable serving/package/object revisions.
Raw exceptions, headers, provider bodies, query strings and user records are never
serialized. Public errors remain localized with safe references and retry controls.

The geography/seasonal paths classify dependency/cache/integrity failures and retain
last-good metadata. Only known transient reads retry; writes and integrity failures
do not. Existing SDK retries are not multiplied. Unclassified failures stay unknown;
older 5xx handlers lacking cause details are explicitly marked `AQ-APP-002`.
A read-only standalone `server/diagnose-serving.mjs` probes a deployed object hash
under existing protected runtime configuration. See `docs/error-codes.md` and the
code-based RUNBOOK procedures for diagnosis, correction and verification. Abrupt
platform termination still requires host/runtime outcome and resource evidence.

## Browser-wide session consistency

With server sessions enabled, all tabs for one origin/browser profile use the same
HttpOnly cookie. `dist/account-notifications.mjs` sends only versioned random change
notices through BroadcastChannel and an ephemeral storage-event fallback; messages
contain no tokens, subject IDs, email or permissions. Every recipient rechecks the
server. Startup, reload, focus, visibility, reconnect and periodic checks also
restore current state when channels are unavailable. Staging and production origins
and separate browser/private profiles remain independent.

`dist/server-session-client.mjs` coalesces checks, invalidates/cancels stale work and
uses bounded network deadlines. Permissions come from a fresh account read; routine
checks do not repeatedly enroll existing users. Noncredential expected-subject
headers reject accidental requests from a stale account view; they never authorize
an operation. Application permissions remain server-side checks on every request.

Only explicit sign-in/out changes the authentication cookie. Passive status
responses cannot overwrite a newer login or resurrect a logged-out cookie, and
polling does not extend the original absolute expiry. Confirmed identity changes
clear displayed statistics and invalidate old reads; pending records retain owner
bindings. A quiz spanning an account change is not reassigned to the next user.
Transient failures preserve pending results and last-known identity for recovery.
The legacy per-tab flow remains solely as the explicit disabled-feature rollback;
rollout requires the persistent-session activation steps in DEPLOYMENT.md.

## Product adoption metrics (Essential adoption, dev)

Product analytics is independent of account learning statistics and restricted
request diagnostics. The first-party browser emitter in product-metrics.mjs uses
versioned consent and random browser recognition, strips identity/answer details,
and sends credential-free bounded batches. A replaceable server collector/sink
projects replay-safe activity counters and distinct-presence facts through the
shared RDBMS adapter. Reports compute exact within-period distinct unions, not
sums of daily uniques. No account foreign key or raw event archive is introduced.

`metrics.view` protects the separate `/metrics` page and aggregate report API;
existing administrators inherit it. No additional grants are installed. Chart.js
is bundled locally for simple charts, with an accessible table for every series.
SQLite/D1 and PostgreSQL use additive migration 0006. The separate maintenance
runner/scheduled Worker performs bounded retention cleanup; deployment scheduling
is required before activating the default-off METRICS_ENABLED setting. See
[site metrics operations](docs/site-metrics.md) and
[approved design](docs/design/site-metrics.md). Later metrics 3–8 are not implemented.

Metrics retention scheduling: independent systemd timers on the DigitalOcean
application droplet schedule production-local cleanup and staging HTTPS cleanup.
The staging service uses systemd's private credential mount with a cleanup-only
secret plus the existing private Sites service token; it has no human account or
report privileges and cannot target another environment. No metrics data passes
between databases. This introduces a shared scheduling dependency on the droplet:
staging cleanup pauses during a droplet outage, with one catch-up run on restart.
See DEPLOYMENT.md and RUNBOOK.md for service names and activation safeguards.

Dataset provenance is an independent release dimension. Common seasonal packages
retain the EBD source release; the serving compiler now preserves it per geography.
`scripts/data-provenance.mjs` resolves those identities against the public source
configuration, with explicit revision-pinned provenance for older registries.
The result drives localized footer disclosure, `/data-provenance.json`, and the
DigitalOcean release artifact's dataProvenance field. Unknown sources fail the
build. Mixed EBD source releases remain distinguishable; application semver and
packaging dates are unchanged. Source taxonomy and reference display-name mapping
are distinct, so newer splits can remain unavailable until an EBD refresh.
