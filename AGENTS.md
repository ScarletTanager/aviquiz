# AviQuiz repository instructions

## Production releases

- Develop on dev and push that branch, then run local checks.
- Deploy the exact tested dev commit to staging, preserving its access controls.
- Wait for Sandy to test and explicitly approve the staging result.
- Only then promote the approved source to main and deploy production.
- A separate staging branch is not required. Never deploy uncommitted code to production.
- Commit and push the exact source revision to GitHub before packaging/deploying.
- Build deployment artifacts from that clean, pushed revision, not a dirty tree.
- Record the Git commit SHA in release metadata and deployment documentation.
- Release dates represent initial packaging/tagging, not deployment. Set
  `releaseDate` in `data/releases.json` to the America/New_York calendar date
  (YYYY-MM-DD) before creating/pushing the immutable release tag and staging package.
  Commit regenerated English/Spanish pages before tagging. Carry the same date,
  source commit and tag through staging and production; never redate on promotion.
  Keep the date null only for development candidates not yet packaged/tagged.
- Display release notes newest semantic version first. Clearly identify candidates
  whose capabilities shipped through a later release, preserving their history.
- Public website release notes contain only end-user changes and limitations.
  Record technical workflow details in `docs/releases/<tag>.md` and the matching
  GitHub release notes; never include secrets or private account details there.
- Keep ChatGPT staging unchanged unless its deployment is explicitly requested.
- Preserve the original Colombia quiz and itinerary at least through December 18, 2026.

## Credential safety

- Never commit API keys, private keys, passwords, temporary credentials, protected
  environment files, database exports, or account-data snapshots.
- Read secrets only within the process that needs them; never print them in logs
  or tool output. Public Cognito client/pool IDs and public resource ARNs are not secrets.
- Run a redacted secret scan on the proposed source changes before pushing.
- User confirmation is required before each AWS account action, even reads and
  credential renewal. Documentation searches/retrieval are exempt. The AWS profile
  is aviquiz; specify the service's intended Region explicitly.

## Error handling and operator diagnostics

- Use stable `AQ-*` codes from `shared/diagnostics.mjs` for new runtime failures.
  Add new codes to `docs/error-codes.md` with concrete runbook recovery steps; do
  not recycle codes or derive them from translated messages.
- Preserve original failures as causes. Log once at the responsible request
  boundary, with readable messages, request correlation and safe operation/data
  revision context. Do not hide failed dependencies behind empty successful data.
- Log degraded fallbacks as warnings; retain last-good data. Unexpected causes
  remain explicitly unclassified rather than being labeled overload or timeout.
- Never serialize raw exceptions, provider bodies, connection URLs, SQL, query
  parameters, authorization headers, cookies, credentials, user email or answers.
  Use the diagnostic allowlist for cause codes and application source locations.
- Retry only bounded, explicitly transient reads. Respect provider cooldowns and
  existing SDK retries; do not retry authorization/integrity failures or writes.
- Keep public error messages localized and give users a request reference and a
  retry path preserving their selection. Test failure and recovery paths, and
  update operator instructions alongside changes.

## Release version classification

New user-facing capabilities, including mobile browser support, bump the minor
version while AviQuiz is pre-1.0 (for example v0.3.0-alpha.1). Fixes/refinements
within that capability line may advance its alpha prerelease number. Do not
rewrite published tags to retroactively reclassify earlier releases.

## Mandatory security release gate

For every new release, run GitHub Security checks (`security.yml`) against the
exact candidate commit and require success before publishing its release tag,
creating its GitHub release, or deploying staging/production. This is a standing
requirement and authorization; do not ask whether to run it. Push candidate source
to dev first so GitHub can test it. Record the run URL, commit SHA and successful
conclusion. Local tests do not replace this gate. A changed candidate needs a new
passing run; promotion may reuse the recorded success only for the same source.
