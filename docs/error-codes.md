# Runtime error codes

AviQuiz codes identify stable operator-facing failure categories. Each JSON failure
log includes both a code and a readable English message. Codes are not HTTP status
codes, and are never reused with a different meaning. Public messages are localized
and contain only a safe code/request reference, not technical provider details.

The source of truth is `shared/diagnostics.mjs`. Additions require a runbook entry
and failure/recovery tests. Follow the procedures in
[RUNBOOK.md: Code-based incident diagnosis](../RUNBOOK.md#code-based-incident-diagnosis).

| Code | Meaning | First action and recovery |
| --- | --- | --- |
| `AQ-DATA-001` | Serving storage is not configured. | Check the running release's storage mode and binding/protected configuration. Restore the matching environment; never create an empty replacement bucket. |
| `AQ-DATA-002` | A manifest-referenced object is missing. | Probe the logged object hash against the deployed manifest. Complete its verified preload or roll back the code/manifest pair. |
| `AQ-DATA-003` | Schema, checksum, size, decompression, range or reference validation failed. | Use the operation, validation field and object hash to distinguish the check. Verify the exact approved object/package. Do not weaken integrity limits or overwrite a hash with different bytes. |
| `AQ-STORE-001` | Object access or storage configuration was rejected. | Check native/provider cause codes and `storage.private_dns`. Restore private resolver routing, approved permissions or protected configuration through normal change controls. Never fall back to public routing or disable TLS. |
| `AQ-STORE-002` | Explicit transient object-storage failure. | Check the recorded timeout/network/status evidence and provider health; inspect retry warnings. SDK requests already retry up to three attempts; generic reads get at most two total. Wait/retry once manually; escalate persistent failures. |
| `AQ-STORE-003` | Unclassified object read failure. | Preserve the reference and source locations; reproduce with the read-only object probe. Treat cause as unknown until evidence identifies it. No automatic retry. |
| `AQ-LOC-001` | Upstream 429, local cooldown or hourly request budget. | Honor the logged retry interval/provider cooldown. Use cached metadata; do not loop admin refreshes or restart to reset throttles. |
| `AQ-LOC-002` | Explicit transient location-provider failure. | Inspect upstream HTTP/network/timeout evidence; allow the single read retry. Use last-good metadata when available. Reattempt a failed refresh after provider recovery. |
| `AQ-LOC-003` | Rejected, redirected, malformed or oversized provider response. | Verify provider behavior and response/schema limits without logging its payload. Keep old data. Do not follow redirects with the API token or bypass validation. |
| `AQ-LOC-004` | Unclassified location-provider request failure. | Check safe causes and operation; reproduce with the affected geography. Do not infer rate limiting, credentials failure or load from a generic error. |
| `AQ-CACHE-001` | Persistent metadata cache read failed. | Check DB connectivity, schema and runtime SELECT privileges; inspect native codes. Preserve the cache; malformed rows require a backed-up, targeted repair. |
| `AQ-CACHE-002` | Persistent cache update failed. | Fix the recorded DB problem, then refresh that directory once. Do not clear last-good data or retry the write automatically; a lost DB acknowledgement can leave commit status uncertain. |
| `AQ-CACHE-003` | Cache size/list capacity reached. | Inspect public metadata cache counts and aggregate size; review capacity before increasing it. Targeted retirement of unused records requires backup and approval. Existing data is retained. |
| `AQ-DB-001` | Application database operation failed. | Inspect safe native codes: e.g. `42P01` missing migration/table, `42501` missing grant, `28P01` authentication, `53300` connection exhaustion, `SQLITE_FULL` disk capacity. Correct the specific condition through the database runbook; never copy credentials into diagnostics. |
| `AQ-APP-001` | Unexpected application failure. | Correlate deployment, operation and allowlisted source locations. Reproduce the smallest failing request, compare the approved release, and escalate with sanitized evidence. |
| `AQ-APP-002` | An older handler returned a server error without structured cause information. | This is an instrumentation gap, not a diagnosed underlying cause. Check adjacent legacy/platform logs; improve that handler's cause preservation rather than guessing or hiding it. |

`retryable` describes the category, not permission for an unlimited client retry
loop. Missing/corrupt data and unknown causes are nonretryable automatically even
when the public status is 503. A known rate-limit code is nonretryable immediately;
its cooldown controls a later operator attempt. Writes, invitations, imports, cache
publication and audit writes are never automatically retried by this policy.

Legacy endpoints that already use `code` or `requestId` as business/audit references
retain them; the added fields are `diagnosticCode` and/or `diagnosticRequestId`. The
`X-Request-ID` header always identifies the HTTP request. Invitation/audit references
are not overwritten by diagnostic correlation.

## Reading a record

A typical record has `event: application_failure`, `code`, `message`, `requestId`,
`operation`, `elapsedMs`, `retryable`, and allowlisted context such as `geography`,
`parent`, `directoryType`, `servingRevision`, `packageRevision`, `objectHash` and
`validation`. Retry warnings include `attempt`; final failures include outer `attempts`. SDK causes
record `retryHandled` and `providerAttempts` when supplied by the SDK. Degraded-success warnings include
`degraded: true`; a successful fallback response exposes a safe warning reference.

`causes` retain known native/provider status codes, error types and up to four
allowlisted application module/line locations per cause. Raw exception messages,
stacks, URLs, query strings, provider bodies, DB connection strings, SQL and user
records are deliberately excluded. `release` labels packaged requests; correlate
with the running `release.json` commit rather than a developer's local HEAD.

Geography request lifecycle logs pair `request_started` and `request_completed`
with the same request ID, duration and final status. A missing completion is a
signal to consult the hosting platform; it does not by itself prove cancellation,
CPU exhaustion, a hang or out-of-memory termination. Abrupt platform termination
may prevent JavaScript from emitting any final error log.

### `AQ-AUTH-001`: Session maintenance failed

Pending cleanup/provider revocations remain queued; local sign-out is already
enforced. Check migration 0005, runtime table grants, configured encryption key
ring, and provider connectivity. Do not delete pending rows or print keys/tokens.
Correct the dependency, then rerun maintenance under its normal protected runtime.
Sites activity cleanup resumes on session traffic; no idle cron is implied.

### `AQ-METRICS-001`: Product metrics collection failed

Quiz use is unaffected. Check migration 0006, metrics runtime grants and DB health.
Use the request reference and safe cause code, not ingest bodies or visitor IDs.
The collector's atomic receipt/projector transaction prevents double counts on
transport retry. Conflicting reuse of an event ID intentionally aborts the batch;
check the emitter's canonical IDs, not a user's answers. Do not weaken validation.

### `AQ-METRICS-002`: Site metrics report unavailable

Check database reachability, migration 0006 and SELECT grants. A 401/403 is an
access decision, not this failure: verify the active account and metrics.view or
existing system.admin grant through normal authorized support procedures. Do not
grant access to make a failed health check pass. Preserve empty versus unavailable.

### `AQ-METRICS-003`: Metrics cleanup failed

Verify the scheduled maintenance job runs under its protected runtime, with DELETE
on all metrics tables and migration 0006 installed. Rerun bounded maintenance until
backlog is cleared. Do not print rows or copy metrics into account snapshots.

AQ-METRICS-003 scheduled-run checks: inspect the corresponding systemd service's
Result/ExecMainStatus and journal. Staging requires private Sites service access
and its cleanup-only secret; a redirect, denied key or non-JSON result is failure.
Check deployment, migration 0006 and DB access without logging headers/provider
bodies. Production alpha.7's missing-runner condition is an intentional skip.
See RUNBOOK.md, “Metrics cleanup timers on DigitalOcean”.

### `AQ-COLLECT-001`: dedicated login browser failed

The standalone collector's human-only `login` command could not launch or keep
its dedicated Chromium context open. Check the collector is stopped, no other
browser owns that profile, the browser environment exists and a GUI is available.
Read status mode/phase/error_kind; never collect browser credentials or raw OAuth
URLs for diagnosis. No queue processing or automatic login retry occurs. See
RUNBOOK.md, “Sign in to the dedicated collection browser”.

### `AQ-COLLECT-002`: photo audit/requeue failed

Check the safe reason/error_kind and optional SQLite code. Verify the absolute
queue DB path, expected schema and filter values. Write mode requires collection
and login mode to release the queue lock. No partial batch is committed; restore
access or correct filters and rerun the audit. Do not reset access-control rows.
See RUNBOOK.md, “Audit coverage and retry gaps”.

### `AQ-COLLECT-003`: catalog service/data unavailable

A failed catalog data response or visible provider error prevented accepting photo
or zero-result evidence. The main HTML document can still have HTTP 200. Observe
its saved backoff (at least 30 minutes, extended by Retry-After) and bounded failed
attempts. Requeue selected underfilled review/empty/partial jobs through the audit
workflow after upstream health improves. Do not fabricate dates or clear host
blocks. No raw provider body, credential-bearing URL or headers are logged.

### `AQ-EBD-001`: EBD processing resource limit

The supervisor stopped a stage after a configured free-disk, job-size, runtime or
RSS threshold was exceeded. Read state.resource_limit.violations and its observed
versus limits values; the same record is retained in that attempt's
resource-limit.json. This is a controlled stop, not proof of corrupt input.
Completed stages can be reused with --resume; failed aggregation restarts into a
new attempt directory. Preserve extracts and private reconciliation evidence.
Do not disable the memory or free-disk safeguards to force a retry. Shared-group
lookup prefilters are bounded and require exact indexed SQL confirmation; their
bytes/keys appear in aggregation progress. See the CLI guide and RUNBOOK.md.

### `AQ-TRIP-001`: saved-trip storage request failed

Read the request ID and safe cause chain; confirm migration 0007 and the runtime
role's saved-trip and existing audit grants. Check database connectivity and disk
health. Saves/visibility changes/deletes roll back if their audit write fails.
Retain the user's draft and retry after fixing the cause; never mask this as an
empty trip list. See [trips troubleshooting](trips.md#troubleshooting).

### `AQ-TRIP-002`: trip identity verification failed

The request could not establish its account identity and was not downgraded to
guest access. Check session/provider diagnostics, clock and connectivity using
the correlated request. Do not bypass private-trip authorization. Guest quiz
creation remains available independently of account storage.

### `AQ-COLLECT-004`: browser automation interrupted collection

Read the current species/quarter, attempt and safe reason in `collector-status.json`
and the protected collector log. A navigation can destroy Playwright's JavaScript
context before catalog extraction; this is not evidence of an empty catalog.
The collector retries that DOM read at most three times without navigating.
Persistent errors receive at most two browser recoveries with one-minute waits;
the third consecutive failure stops. Successful validated collection resets this
budget. HTTP/challenge cooldowns are handled separately and remain in force.

Saved evidence and queue rows remain intact; check `scripts/collect-photos status`
and follow [collector recovery](../RUNBOOK.md#collector-navigation-crash-recovery).
Never infer the provider's cause from an old HTTP field or clear access blocks
merely to restart.
