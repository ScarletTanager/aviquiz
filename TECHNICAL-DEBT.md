# Technical debt

## TD-001: Improve geography and seasonal-data error handling

Status: Open. Recorded November 28, 2026.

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
