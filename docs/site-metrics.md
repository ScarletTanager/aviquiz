# Site metrics: Essential adoption

Implemented on dev; not deployed or activated. This delivers approved metrics 1
(practice volume) and 2 (distinct visitors/practitioners), not retention/funnels,
frequency, failures or geography demand from milestones 2/3.

## Viewer

`/metrics` is separate from personal `/statistics`. Existing system administrators
inherit `metrics.view`. No new delegated grant is seeded by the migration. A guest
gets 401, an ordinary signed-in account 403, and no report data is embedded in the
page. The generic denied page still contains sign-in and consent controls. The
navigation target has no href and is hidden until a fresh permission check grants
access. Sign-out/account change clears the report. Each report request rechecks
active account status and database grants; hiding a link is not authorization.

Choose last 7, 30 or 90 **complete UTC days**; today is excluded. Cards show visits,
period-distinct visitors/practitioners, quiz starts, completed practice quizzes and
practiced questions. Two line charts show daily practice and audience; an accessible
HTML table also includes all quiz finishes. The table works when Chart.js fails. Dates before the first observed data are marked unavailable rather than inventing zero historical activity.
The page is bilingual, mobile-compatible and uses no external chart service/CDN.

A visitor is a recognized consenting browser profile, not an exact person. A
practitioner has submitted an identification or deliberately revealed an answer.
Daily unique counts are not summed: period cards count the union of profiles.
A completed practice quiz reaches results and includes at least one practiced
question. An all-skipped quiz is a finish but not completed practice. Annotation
validation is excluded. Experimental tip quizzes count as practice independently
of their exclusion from personal statistics. No answer text/correctness, species,
account identity, geography, auth token or personal-statistics event ID is emitted.
No historical personal statistics are imported into adoption metrics.

## Consent and recognition

Every rendered page includes the common first-visit consent dialog, including
Explore, Review, Invite, release notes and the metrics shell. Version 2 requires
an explicit new analytics choice, even if v1 personal-statistics consent existed.
The old personal-statistics choice is preserved in its own checkbox; analytics
is preselected when no analytics choice exists (November 30 default update). A saved decline stays unchecked. Collection still waits for Save choices; merely displaying the dialog does not authorize tracking. Save choices keeps them independent; Continue without either
explicitly declines both. Cancel on an existing v2 dialog preserves both choices;
cancel on a new prompt preserves the old statistics choice and declines analytics.
Signed-in account-history preferences remain independent.

Footer Privacy choices reopens the dialog on every page. Opt-out stops emissions,
removes the identifier and this tab's pending queue; storage events do the same in
other open tabs. Already accepted aggregate observations remain. An in-flight
request cannot be recalled. With storage blocked, recognition/collection fails
closed; no fingerprinting fallback is used. Controls are browser-local, not tied
to an AviQuiz account or carried across devices.

Browser keys: `aviquiz:site-consent:v2` (choices), `aviquiz:metrics-visitor:v1`
(random identifier and creation date in localStorage), and
`aviquiz:metrics-outbox:v1` (bounded sessionStorage delivery queue). Existing v1
statistics keys remain compatible. Identifier recognition stops after 365 days
and rotates on subsequent initialization/activity; expired client records are
removed/replaced when the browser next executes the relevant code. The queue
accepts events at most 24 hours old and may disappear when its tab closes.
No promise of physical browser-storage deletion while a browser is suspended.

## Data boundaries

`dist/product-metrics.mjs` is the sole quiz-emission interface. Consent initializes
it through the shared dialog; app code invokes startQuiz/question/finish. It sends
only to the first-party `/api/metrics/collect`, with `credentials: omit`. Thus even
signed-in browsers do not attach authentication cookies or Authorization headers.
Quiz identifiers are independently generated, not reused from personal statistics.
Recognition is shared across tabs with first-party localStorage and Web Locks
where available. Without Web Locks, simultaneous first-ever tabs can race when
creating an identifier; no fingerprinting is used to hide that limitation.

The server ingester deliberately bypasses account/session resolution. It checks
same origin, fixed schema, consent version, dates, UUID formats, canonical event
IDs, size and batch limits. Initial batches contain at most two events and 8 KiB.
The 24-hour submission window and seven-day receipts make transport retry safe.
A safety budget stops ingestion after 100,000 accepted event receipts in the past
24 hours; it is approximate under concurrent requests and not bot-proof. Proxy
rate controls can provide additional abuse protection without putting IPs into
analytics. No challenge or signup is imposed on quiz takers.

The collector invokes a replaceable sink (`collectMetrics` by default). It hashes
visitor IDs and atomically updates receipts, counters, minimum quiz state and
presence. PostgreSQL locks the visitor row; SQLite/D1 use their atomic batch.
Canonical IDs and fingerprints prevent duplicate delivery from inflating totals.
Conflicting reuse of an event ID aborts its whole batch and returns 409, allowing the transport to discard the invalid batch rather than retry it indefinitely. A missing/finished quiz
context cannot increment practiced-question counts. No general raw event archive
exists. Report APIs emit aggregates only. Future external destinations belong at
the collector/sink boundary and require a separate data-policy review.

Visits use 30 minutes of inactivity observed at receipt, shared across tabs. When
offline events arrive together, historical visit boundaries may be undercounted;
practice/visitor day buckets use the validated occurrence date. Browser clock skew
beyond five minutes ahead or 24 hours behind is rejected. Delivery is best effort,
not a billing ledger. A foreground visit can be observed after consent is granted;
activities before permission are not backfilled. Background analytics failure is
silent to the quiz, retains a bounded queue and backs off up to five minutes.

Detailed presence is retained for 120 days, receipts/quiz context for seven days,
and daily aggregate totals for 24 months. Browser visitor records are recognized
for up to 12 months. These are distinct lifetimes. Scheduled maintenance is a
required activation dependency; traffic cleanup is only opportunistic catch-up.

Metrics tables are excluded from account snapshot import/export and have no account
foreign keys. Diagnostic request/account context remains in its own restricted
system. Do not log ingest bodies, visitor IDs, analytics headers or raw events.
The dashboard contains no person/visitor drilldown and no arbitrary filters.
Small-group suppression is relevant to later geography/cohort breakdowns; this
milestone exposes only global adoption totals, not those breakdowns.

## Validation

- `node test-metrics-api.mjs`: schemas, exact distinct unions, completed versus
  all-skipped quizzes, replay/concurrent deduplication, rollback, grants, revocation,
  disabled users and bounded retention cleanup.
- `node test-metrics-client.mjs`: consent gating, independent statistics choice,
  recognition reuse, delayed config readiness, optional transport and opt-out.
- `node scripts/test-local-postgres.mjs`: includes metrics on SQLite and PostgreSQL.
- `scripts/test-metrics-browser.py`: local HTTPS fake-provider integration in
  English/Spanish, old-choice upgrade, shared recognition, no auth/answer payloads,
  practice emission, guest denial, protected charts/tables and account changes.
- Existing session, personal-statistics, application, navigation, localization and
  HTTP suites remain required. Fixtures explicitly decline v2 analytics unless
  testing this feature; no synthetic events are sent to production.

See DEPLOYMENT.md for migrations, activation and retention scheduling; RUNBOOK.md
and docs/error-codes.md cover AQ-METRICS-001/002/003. No AWS configuration is
required. Remote staging cleanup requires the separate maintenance credential
described below. Code installation alone leaves collection disabled.

### Scheduled staging retention

Alpha.10 adds independent minute-level systemd timers on the DigitalOcean droplet.
The staging runner calls only POST `/api/metrics/maintenance` with private Sites
service access plus a separate cleanup-only secret. It resolves no user session
and cannot read reports or select another database. Production uses its local
script and DB configuration; alpha.7 safely skips until that runner is deployed.
See DEPLOYMENT.md and RUNBOOK.md for activation, credential rotation and failure
recovery. Opportunistic traffic cleanup remains an additional catch-up mechanism.
