# Technical debt

## TD-002: Share sign-in state across browser tabs

Priority: Highest. Status: Open; implementation explicitly deferred by Sandy.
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

No session implementation, activation, key provisioning or deployment is authorized
by this debt-recording request.

## TD-001: Improve geography and seasonal-data error handling

Status: Open. Recorded November 28, 2026.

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
