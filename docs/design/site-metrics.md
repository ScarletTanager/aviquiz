# Site metrics: approved MVP design

Status: approved November 30, 2026; Essential adoption implemented on dev. Not deployed.
Updated: November 30, 2026.

## Approved direction and scope

Start with the eight ranked metrics below. Practice volume and distinct audience
are essential and form the first complete implementation milestone. Remaining
metrics follow through the same event and reporting boundaries. No classroom
reporting, user rankings, individual results or behavioral-profile viewer.

Sandy accepts recognizing repeat visitors and statistics aggregated across users.
The restriction applies to product analytics, not operational diagnostics: an
operator may need to trace an individual request, inspect a stack trace and link
that request to the reporting account. Diagnostic identity links do not feed the
analytics dataset. Personal learning statistics remain a separate product feature.

Viewing needs its own permission. Initial presentation is inside AviQuiz, with
raw aggregate numbers and simple line/bar charts for fixed intervals. Emission,
collection, aggregation and presentation have separate interfaces so a future
external destination does not require editing every quiz interaction.

## Metric definitions

A visitor means a recognized browser profile, not a verified person. Different
devices/profiles and cleared storage can count the same person more than once;
shared browsers can combine people. Never imply an exact human population.
An analytics visit is separate from an authentication session: the proposed visit
boundary is 30 minutes without qualifying foreground activity. An authentication
cookie lasting a year must not create a year-long analytics visit.

| Priority | Measure | Definition and interpretation |
| --- | --- | --- |
| 1 | Practice volume | Quiz starts, quiz finishes, completed practice quizzes and questions practiced per reporting bucket. Start once the runner presents question 1, not on pressing Start or fetching a pool. A question is practiced on a submitted nonempty identification or deliberate Reveal; media skips and annotation validation are separate. A completed practice quiz reaches results and has at least one practiced question. Finishing an all-skipped quiz is counted separately. No correctness or answer text is needed. |
| 2 | Distinct visitors and practitioners | Visitors are distinct recognized browser profiles with a foreground visit. Practitioners are distinct profiles with at least one practiced question. Both are exact distinct counts within the observed, consenting dataset, not exact people or an extrapolation to all traffic. A period's total is the union across days, never the sum of daily unique counts. |
| 3 | Return-to-practice | Weekly cohorts based on first observed practice, showing return during the following complete week and fourth complete week. First observed is not necessarily first-ever use. Display eligible cohort size and mark immature cohorts unavailable rather than zero. No individual cohort membership is exposed. |
| 4 | Quiz-launch funnel | Visits reaching the launcher, choosing a valid scope, requesting a quiz, receiving a usable pool and starting the runner. Legacy, trip and direct quiz links have separate entry paths; do not label a valid bypass as a dropout. Counts and stage-to-stage percentages. No lifetime first-visit activation claim is needed. |
| 5 | Completion and abandonment | Follow a cohort of quiz starts to results; group by start date. Compare requested question-count bands and photo/audio mode. Unfinished means no finish after a proposed 24-hour observation window; recent starts are pending. Completion received within the seven-day journey window corrects that cohort; older unmatched finishes are reported as a data-quality gap, not guessed matches. Inactivity is observed, not proof of frustration. Display finishes and completed practice distinctly. |
| 6 | Practice frequency | Distribution of visits and quizzes per practitioner within a selected period, with fixed bands (1, 2–3, 4–7, 8+). Recompute period totals per profile before banding; never sum daily frequency bands. No list of frequent visitors or individual timelines. |
| 7 | User-facing failures and recovery | Failed geography loads and quiz launches, categorized by stable application error code, with affected attempts and subsequent successful retries. A failed attempt followed by success is a recovery, not a new person. Correlation is short-lived journey context; do not put request references or account IDs in the analytics reports. Do not claim unseen offline failures were counted. |
| 8 | Demand by quiz geography | Selected country/subregion/hotspot and quiz starts/completions for that selected scope. It is where people choose to practice, not where visitors live or a record of actual travel. A county-scoped quiz counts at that scope; ancestor totals must be labeled as rollups and must not double count the quiz. |

Repeat/review quizzes are genuine practice. Experimental ID-tip quizzes can count
as practice with a separate mode, despite remaining excluded from personal
learning statistics. Annotation photo validation, automated fixtures, staging,
known bots and explicitly excluded test visits do not enter production adoption.
Historical personal statistics and old browser imports are NOT a backfill source.
All reporting states the analytics start date; do not invent earlier adoption.

## Permission and navigation

- Introduce global application permission `metrics.view`. Existing system admins
  inherit it through the current admin implication; other accounts require an
  explicit grant. Invitations do not grant it. No automatic grant to Luis Miguel
  or any tester, and no AWS/Cognito group or role change is required.
- Extend the permission registry and both SQL backends with additive migrations.
  The existing app_grants permission CHECK is an implementation concern: preserve
  all existing grants when extending it; never edit applied migration 0001.
- Separate page `/metrics`, labeled **Site metrics**, distinct from `/statistics`
  (**Statistics**, the user's personal progress). Add its header target consistently
  across pages and the compact navigation menu.
- The target starts hidden and inert. Only install/show an operable link after a
  fresh account/permission response. Hide/remove its href immediately on sign-out,
  account change, permission loss or unverified account state. No flash of access.
- Server authorization is mandatory for the page and every report API. Return 401
  for guests, 403 for authenticated accounts without permission. Direct URLs,
  crafted fetches and hidden navigation cannot bypass it. Check active account
  status and the current permission, not only a client token claim.
- Protected report responses use no-store. Clear existing figures/charts on account
  switch or access loss. Reuse current cross-tab account-change handling and stale
  response generation guards; no previously loaded report survives under a new user.
- No new permission-management UI in this MVP. Use the existing controlled grant
  procedure and audit permission changes. The viewer permission does not grant
  access to raw analytics records or special diagnostic/account tools.

## Presentation: one small page

Default: last 30 complete UTC days. Fixed options: last 7, 30 or 90 complete days.
Show the exact date range and timezone in the user's interface language. There is
no arbitrary date picker, query builder, custom dashboard, real-time stream,
visitor explorer, per-account drilldown or raw event export.

Milestone 1 shows cards for visits, distinct visitors, distinct practitioners,
quiz starts, completed practice quizzes and practiced questions. Show a simple
practice-volume line chart and a separate daily audience line chart (different
units are not mixed on a dual-axis chart). A selected period's distinct totals
and its daily line are deliberately different quantities. Current partial-day
numbers can be added later, explicitly marked provisional, not mixed into these
complete-day comparisons.

The remaining metrics add modest fixed views: a launch-funnel bar chart,
completion/frequency bars, a weekly retention table, failure/recovery counts and
a top-geographies bar/table. Geographic drilldown is limited to country -> its
subregions -> hotspots where safe counts exist. No freely combinable filters.
A 7-day report may legitimately show no mature retention cohort; the retention
view explains its separate calendar-week cohort dates.

Use Chart.js for line/bar rendering, loaded only on `/metrics`, with a pinned npm
dependency bundled locally. No framework migration, runtime CDN or dashboard
framework. Respect reduced motion. Provide an accessible text summary and HTML
data table for every chart; the numbers remain usable if charts fail. English and
Colombian Spanish wording stays in message bundles. Small screens stack charts
and cards without page-wide horizontal overflow.

Chart.js supports direct JavaScript integration and the chart types needed here:
https://www.chartjs.org/docs/latest/
Its canvas output needs explicit accessible alternatives:
https://www.chartjs.org/docs/latest/general/accessibility.html
Chart.js was approved; it is bundled only for the metrics page.

## Emission, collection and display boundaries

```mermaid
flowchart LR
    UI[Quiz and navigation actions] --> E[Versioned product-event emitter]
    ERR[Sanitized user-facing failure signals] --> E
    E --> T[First-party batch transport]
    T --> C[Validated collection boundary]
    C --> S[Collector / sink interface]
    S --> P[Aggregate projector]
    P --> DB[(Metrics tables)]
    DB --> Q[Permission-checked report API]
    Q --> V[Site metrics page]
    S -. future reviewed adapter .-> X[External collector or dashboard]
    D[Request diagnostics and account context] --> L[Restricted operational logs]
```

- Product code calls a small emitter, for example
  `emitMetric('quiz.started', attributes)`, never SQL, Chart.js or a vendor SDK.
  Event schema/version and semantics are owned by AviQuiz, not a vendor.
- Browser transport batches bounded messages to a first-party endpoint. Event IDs
  make retries idempotent. Pending delivery is bounded in size and age, and stops
  on opt-out. Flush on supported lifecycle events; no promise of perfect delivery
  when browsers close or are offline. No foreground delay or quiz failure when
  metrics are disabled, blocked or unavailable.
- The guest-capable ingest route does not resolve an application principal or
  renew an auth session. It ignores auth tokens/cookies even when a signed-in
  browser sends them. Review the current global API middleware when inserting it.
- Collectors validate a closed event schema, bounded batches, known enums and
  supported geography IDs. Reject unknown fields, raw URLs, query strings, answer
  text, exception text, arbitrary labels and client-supplied account information.
  First-party origin checks, rate/size limits and replay controls reduce abuse;
  they do not prove every accepted event came from a real human.
- The initial sink projects into relational tables using the existing database
  abstraction (SQLite/D1 in staging, PostgreSQL in production). Ingest receipts
  and projection updates must commit atomically, including distinct-presence rows.
  A duplicate batch/event cannot increment practice counts twice. Concurrency
  and interruption behavior must be tested on both database engines.
- Versioned report APIs return aggregate counts/series only. The view never queries
  the event transport or a database directly. Collection policy is separate from
  presentation choices.
- Future external adapters attach at the sink/collector boundary, not at every UI
  hook. No arbitrary client-selected external destination or unrestricted proxy.
  Review any new recipient, retention or event-level access before activation.
  Aggregate exports should not attach visitor IDs as metric labels.

These are product analytics events, not a claim that an OpenTelemetry counter can
calculate retention or distinct people. Keep operational traces/logs conceptually
separate; a future observability exporter may reuse their own appropriate signals.
Reference: https://opentelemetry.io/docs/concepts/signals/

## Identity, privacy and minimum retained facts

Approved policy; activation follows the normal staging/production workflow:

- First-party random analytics visitor identifier, separate from account identity,
  authentication cookies and personal-statistics keys. No account/email/IP-derived
  identifier, device fingerprint, geolocation or cross-device identity merging.
  Signing in/out does not reset it or associate it with the account.
- Recognize a profile across tabs; coordinate visit activity so multiple tabs do
  not automatically become multiple visits. A shared analytics visit is distinct
  from each independent quiz. Storage denial/reset is a limitation, not a reason
  to fingerprint the browser. Do not claim stable distincts without recognition.
- Start with an explicit analytics consent choice, separate from existing personal
  statistics storage. Declining either must not silently toggle the other. Explain
  the purpose, retained data and controls. Quizzes always work without analytics.
  Treat a not-yet-decided preference as no analytics; show observed-traffic counts,
  not extrapolated estimates for people who declined.
- Proposed identifier lifetime: 12 months. Proposed detailed presence/frequency
  retention: 120 days, enough for 90-day reports and the described weekly cohorts.
  Retain unidentifiable daily aggregate totals for 24 months. These durations were approved November 30, 2026. A reset/new browser is first observed
  again, not a reliable first-ever user.
- Maintain daily global visitor/practitioner membership and the minimum per-day
  visits/quiz counts needed for frequency/cohorts. Do not add visitor+geography,
  visitor+family, individual answer/correctness, or per-visitor page history tables.
  Geographic counts are independent aggregate facts.
- Do not persist a general raw event archive. Keep deduplication receipts and the
  smallest short-lived visit/quiz state needed to join funnel/completion/recovery
  events; proposed 7-day retention, with a maximum 24-hour browser delivery queue.
  Purge expired state through a documented bounded maintenance job. Correct late completions only while their seven-day journey context exists; count older unmatched events as data-quality gaps. Daily counters
  can retain long-term totals while detailed cohort questions expire after 120 days.
- Distinct counts for an exact old date range cannot be reconstructed by adding
  old daily aggregates. Disable unavailable reports instead of substituting a
  misleading sum. Reports never extend before observed collection began.
- Hide fine-grained breakdowns with fewer than a five distinct profiles,
  and protect complementary cells/parent totals so subtraction cannot expose them.
  Suppress incompatible fine-grained rollups or coarsen categories, not only a lone
  cell. Do not retain visitor+place histories merely to enforce suppression: use
  short-lived per-category distinct sketches or coarsen to national totals until
  a reviewed privacy-safe threshold mechanism is available. At today's small
  audience, the overall adoption cards can still be useful while detailed geography
  tables are intentionally sparse. Threshold five is an approved minimum, not a
  guarantee of anonymity.
- Existing historical personal scores are not scanned or joined. Aggregate
  correctness/difficulty was accepted as a later candidate, but lies outside 1–8.

Operational diagnostics may retain request correlation, safe stack/source data
and a restricted account association where necessary for support. They remain
subject to their own access/retention policy and exclude credentials, tokens,
cookies and unnecessary personal content. Analytics messages/reports do not carry
request IDs, trace IDs, auth session IDs or diagnostic account links. Do not print
analytics visitor/visit IDs or ingest bodies into request logs. Aggregate an error
category separately from the trace used to investigate a particular failure.

## Proposed conceptual records (not a migration)

| Record family | Purpose and restriction |
| --- | --- |
| Daily totals | Environment, date, schema/release context and aggregate activity counters. |
| Daily presence | Visitor pseudonym/day with visit/practice counts for exact distinct unions, frequency and retention; restricted, no account or geographic association. |
| Journey state | Expiring visit/quiz IDs, stage markers and start cohort required for idempotent funnel/completion/recovery. No answers, scores or account identity. |
| Ingest receipts | Event/batch ID, payload fingerprint and expiry; duplicate/conflicting retries do not double count. |
| Geography totals | Day and selected place/ancestors with counts and safe breakdown eligibility, without visitor histories. |

Keep metrics out of account/personal-statistics snapshot transfers. Staging and
production use independent identifiers, datasets, controls and dashboards. A
staging run must not increase production numbers. Release/environment metadata
are allowlisted operational dimensions, not freely combinable user filters.

## Delivery milestones and acceptance

1. **Essential adoption:** consent/recognition, independent emitter/collector/sink,
   idempotent counters and distinct presence; `metrics.view`, protected page/API,
   basic fixed-range cards/charts/tables, localization and deployment documentation.
   Items 1 and 2 are useful end to end before adding later charts.
2. **Activation and continuing use:** items 3–6 with mature cohorts, visit handling,
   start-cohort completion, delay/retry rules and corrected late completion.
3. **Failures and geographic demand:** items 7–8 with stable error categories,
   bounded recovery joins and safe hierarchical geography reporting.

Tests must cover guest quizzes with analytics off or failed; consent independence;
no identity/answer leakage; cross-tab visitors versus separate quizzes; exact
period uniques; replay/concurrent ingest and partial-transaction rollback;
recognized visitor/practitioner difference; midnight/timezone boundaries;
new/immature retention cohorts; late or all-skipped finishes; multiple entry paths;
permission revocation, disabled accounts and direct API access; account switches
clearing reports; empty/insufficient data; small-group/complementary suppression;
English/Spanish mobile charts and accessible tables; SQLite/D1-compatible SQL and
PostgreSQL migrations. Use synthetic data; do not generate fake production traffic.

Before deployment, document grants, collection controls, retention cleanup,
health/ingest diagnostic codes, recognizing data gaps and backup/restore behavior.
Do not backfill adoption from test events or private historical quiz summaries.

## Approved decisions - November 30, 2026

Sandy approved all proposed defaults. The existing first-visit dialog must cover
analytics on every rendered application route. Existing visitors must be reprompted
for the additional consent; a prior statistics-storage choice is not analytics
consent. Preserve that statistics choice during the upgrade. Both choices are
independent, with details and later settings access. No analytics until an explicit
allow choice for the new policy version. No delegated metrics.view grants are to
be created initially; existing administrator implication is retained.

Approved defaults: 12-month recognition; 120-day detailed/24-month aggregate
retention; seven-day receipts/journeys; 24-hour delivery/unfinished window; fixed
UTC ranges; small-group suppression; Chart.js with accessible tables. Essential
adoption is the authorized first delivery milestone; metrics 3–8 remain later work.

### Consent default update - November 30, 2026

Sandy requested analytics preselected on the dialog. Apply that default only when
there is no saved analytics choice; preserve existing allow/decline preferences.
The user can uncheck it before saving. Collection still waits for the saved v2
choice, and cancel on an initial prompt declines analytics. This changes the UI
default, not the event schema or permissions, and does not reset earlier choices.
