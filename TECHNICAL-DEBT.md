# Technical debt

## TD-001: Improve geography and seasonal-data error handling

Priority: Highest (Sandy’s November 29 direction).
Status: Implemented on dev; staging/operator verification pending.
Recorded November 28, 2026.

November 29 implementation: added the stable `AQ-*` catalog and code-specific
runbook procedures; shared request correlation/lifecycle logs; typed geography,
seasonal, object-store, provider and cache failures; bounded transient-read retries
without multiplying SDK retries; explicit degraded-success warnings; localized
references and selection-preserving retry controls; a read-only standalone serving
object probe; fault/redaction/retention/recovery tests and CI coverage. The current
production release is unchanged. Verify an actual staged incident and recovery
through the new runbook before closing TD-001. No session activation is included.

November 29 follow-up: alpha.7 passed staging and production navigation checks,
including fresh reads after canceled requests. Luis Miguel reported that the
Colombia department navigation issue appears resolved for him. The broader
diagnostics and recovery work below remains open.

November 28 follow-up: Guaviare and Boyacá directory requests produced a Worker
runtime cancellation reporting that the code had hung without a response. The
Guaviare serving data contains 80 supported hotspots. A follow-up on `dev` isolates
unfinished metadata/directory reads and semaphore queues by request, while sharing
only completed cache values. Regression tests model an abandoned invocation and a
fresh request, including a saturated old queue. This mitigation still requires
live staging verification; it does not complete the broader diagnostics work below
or establish that every observed 503 has the same cause.

Staging browser verification of `v0.2.0-alpha.5` encountered intermittent HTTP
503 responses from the Colombia region directory and Caldas hotspot directory.
Worker logs also recorded `seasonal_package_failed` for Colombia quiz previews.
The underlying cause is unconfirmed. Existing handlers suppress exceptions or
record only their type, which prevents distinguishing storage failures from
runtime resource constraints and other causes. A 503 alone does not establish
overload or imply that production is unaffected.

Work to complete:

- Add structured diagnostics to geography navigation reads, ancestor lookups,
  and seasonal-package reads, including the failing operation, geography,
  package revision, elapsed time, and a request/correlation identifier.
- Record safe error codes and sanitized exception details. Exclude credentials,
  authorization headers, cookies, user data, and sensitive upstream responses.
- Distinguish transient dependency failures, missing or invalid data, and
  runtime-limit failures where evidence permits; avoid returning an unrelated
  refresh-failure message for ordinary directory reads.
- Preserve usable cached metadata when refresh fails. Provide clear, localized
  retry guidance for users, without exposing implementation details.
- Evaluate bounded retries with backoff for retryable, read-only operations;
  avoid retry storms or retries of permanent failures.
- Document diagnosis in the runbook and verify behavior with injected storage
  failures, malformed data, concurrent reads, and recovery after a transient
  failure. Compare staging and production resource behavior before assigning
  resource exhaustion as the cause.

Done when a reproduced failure can be traced to its failing operation using
sanitized logs, the user can recover without losing the selected geography,
and tests cover the relevant failure and recovery paths.

## TD-002: Share sign-in state across browser tabs

Priority: Next after TD-001.
Status: Implemented on dev; persistent-session activation and staging acceptance pending.
Recorded November 29, 2026.

Reported production behavior on alpha.7: signing in in one tab does not sign in a
second tab. Reloading a previously anonymous tab after signing in elsewhere also
fails to restore the signed-in account. The desired scope is all tabs for the same
AviQuiz origin and browser profile. The report does not establish a backend cause.

Acceptance criteria:

- Sign in in tab A, then open tab B: tab B restores the same signed-in account.
- Open anonymous tab A, sign in in tab B, then reload A: A shows the signed-in account.
- Verify cross-tab sign-out and account changes cannot leave stale authorization
  or mix different users' statistics; server permission checks remain authoritative.
- Cover English/Spanish account UI, browser restart/renewal behavior and guest
  quizzes. Do not expose provider credentials in browser-readable persistent storage.
- Evaluate the existing undeployed persistent-session work against these cases;
  its presence on dev is not evidence that production is fixed. Deploy only through
  the approved staging/testing/production flow when the work is resumed.

November 29 follow-up: Sandy authorized TD-002 implementation. The deployed legacy
client uses sessionStorage, which isolates credentials by tab. The completed dev
implementation uses the existing opt-in server session and shared HttpOnly cookie,
with credential-free BroadcastChannel notifications and ephemeral storage-event
fallback. New/reloaded tabs restore from the server; stale status/permission work
is discarded or canceled, and status responses never rewrite authentication cookies.
Expected-subject guards reject stale account operations. Statistics views clear on
confirmed identity changes while pending contributions keep their original owner.
Existing quizzes remain usable. Automated tests cover client races, both database
adapters and real browser tabs with a local HTTPS/fake-provider fixture. No real
Cognito action, key provisioning, staging activation or production deployment has
been performed for this task. Verify the documented staging checklist before closure.

## TD-003: Migrate remaining legacy failure handlers to structured causes

Priority: After the currently prioritized items. Status: Open.
Recorded November 29, 2026.

TD-001 establishes the diagnostic contract and instruments geography/seasonal
paths plus the outer HTTP/Worker boundary. Some older account, invitation, review,
statistics and session handlers still return sanitized 5xx responses after dropping
cause details. The outer boundary labels those responses `AQ-APP-002`; this is an
explicit instrumentation gap and does not reveal the original failure.

Audit these handlers and background jobs individually, preserving safe causes,
request correlation, localized messages and existing security/consent behavior.
Add appropriate catalog/runbook entries and fault tests. Do not log credentials,
change authentication flows, retry writes or send invitations as diagnostic probes.
This follow-up is distinct from TD-002's cross-tab sign-in behavior.
