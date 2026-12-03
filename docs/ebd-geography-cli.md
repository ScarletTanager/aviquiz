# Adding geography data to AviQuiz

Run these commands from `sites/colombia-bird-quiz`. Python 3.10+ and Node 22+ are required; the collector uses its separately installed browser environment. Data paths below are outside Git. Processing, conversion, assembly, validation, and preparation are local operations. Only the photo collector contacts Cornell. None of these commands deploys the app.

For repeatable failure investigation and recovery, see the
[EBD operations runbook](ebd-runbook.md).

## 1. Process a new geography

```sh
scripts/process-ebd start CO
scripts/process-ebd start US-NC
scripts/process-ebd status
scripts/process-ebd status --short
scripts/process-ebd status CO
scripts/process-ebd stop CO
scripts/process-ebd start CO --resume
```

Use eBird country, state/province, county, or public hotspot IDs. A hotspot requires `--parent`, for example `start L651593 --parent US-NC`. The default inputs are the completed September 2026 partition manifest and `outputs/ebd_reference/taxonomy-2026.json`, relative to the workspace. Override with `--manifest` and `--taxonomy`. Original worldwide tarballs first need the existing partitioning workflow.

Jobs retain all source years in daily SQLite facts. The serving export defaults to 2017–2025; use `--first-year` and `--last-year` for a different historical reference. The format supports arbitrary-precision hexadecimal year masks. Date windows selected by a quiz taker are matched against the reference years, rather than interpreted as requests for observations in the future travel year.

At most two jobs per root run concurrently, with default 20 GiB/job, 768 MiB worker memory, 24 hours, and a 60 GiB free-space floor. Adjust `--disk-gib` or `--hours` as needed. On `start/run --resume`, explicitly supplied limits replace the saved limits; omitted limits retain the saved values (new jobs default to 20 GiB and 24 hours). Do not bypass the concurrency limit with multiple roots to start additional simultaneous jobs. A fresh root can preserve prior completed runs: `scripts/process-ebd --root ../../outputs/ebd_jobs_next start CO`.

Each geography has independent state and stage folders. Resume verifies completed extraction/aggregation and restarts an interrupted stage in a new folder. Missing mappings for named species still stop with a report rather than guessing. Under policy `source-taxonomy-v3`, an eBird `form` explicitly identified as `Genus [undescribed form]`, `Genus [undescribed Amazonian form]` (or another descriptive qualifier), or `Genus epithet [unrecognized species]` has no supported named species identity: it is excluded from species detections, with its ID, names, reason and row count recorded in `taxonomy-exclusions.json` and the aggregation report. Its checklist effort remains included. This rule does not silently exclude ordinary forms, subspecies or unresolved named species. The private extracts and reconciliation files must not be published. Status's `completed.export.package` identifies the package directory.

### Understanding status, phases and duration

Run `scripts/process-ebd status BR` (or omit BR for all jobs in the selected root).
For a custom root, put `--root PATH` before `status`. Status is a snapshot, not a
live display, and does not run extraction or contact Cornell. It currently emits
JSON by default, with no overall percentage or estimated completion time. Use
`status --short` for a geography/status table, or `status US-FL --short` for one
geography. It omits phase/progress details; omit --short for investigation.

There are three major stages, in order:

1. **extract**: verify input partitions, select the geography's observation and
   sampling rows, retain place metadata, and resolve source-native species parents.
2. **aggregate**: reconcile observations with sampling events, deduplicate shared
   outings, quarantine inconsistent outings, and build daily effort/detection facts.
3. **export**: match the current reference taxonomy, generate the shared seasonal
   serving package, and seed/export the shared photo-metadata queue. This does not
   fetch photos or deploy anything. Run the photo collector separately.

`recover_extract` replaces extract during recovery. It validates the original
sources and saved extracts instead of rewriting them, then performs any remaining
source-taxonomy lookup. It is followed by the normal aggregate/export stages.
These stages have unequal costs: finishing extraction does **not** mean 33% of
elapsed work is complete. A small geography can still need large foreign scans.

#### Reading the top-level fields

| Field | Meaning |
| --- | --- |
| `status` | `starting`, `running`, `completed`, `failed`, or `stopped`. Status can report `interrupted` when state says running but the geography lock is no longer held. |
| `phase` | Major stage: extract, recover_extract, aggregate, export, or done. |
| `completed` | Results of successfully completed stages; an empty object means no stage has been accepted yet, even if large intermediate extracts exist. Recovery records its result under `completed.extract`. |
| `stage_directory` | Current attempt's files, progress and any error.log. Failed attempts are retained. |
| `started_at` | Unix timestamp in seconds for the current worker attempt, reset by recovery/restart. |
| `finished_at` | Timestamp of a terminal attempt. Older workers could retain a stale value across restart/recovery; new workers clear it. While status is running, ignore any old value. |
| `pid` | Worker supervisor process, not necessarily the subprocess doing the expensive stage. |
| `error` | Failure summary; read the complete referenced error.log for its cause. |
| `progress` | Latest available stage detail, loaded from progress.json or the aggregation manifest.json. It is not an independent job-completion indicator. |
| `config.seconds` | Runtime budget, not a duration prediction or remaining-time estimate. |

Use top-level status/phase/completed to judge completion; the last progress record
may still describe an earlier operation. `updated_at` values are UTC timestamps.
Extraction/recovery progress is throttled to approximately two seconds at explicit
checkpoints; aggregation uses approximately ten seconds at its checkpoints.
Those are **not guaranteed heartbeat intervals**. Checksums, database statements,
final packaging and other operations can run between checkpoints with no update.

#### Extract and recovery progress.phase

| Value | Work underway | Useful counters and limits |
| --- | --- | --- |
| `verifying_source` | SHA-256 verification of a compressed source or output file. Can recur before/after other work. | `source` is the file basename; `bytes_read` counts compressed file bytes for this verification. Compare with that exact file's size for a local percentage. |
| `extracting_sampling` | Scan selected sampling inputs and write in-scope event rows. | `rows_scanned` and `rows_retained` are cumulative within this data-kind pass; `source` identifies the current file. `compressed_bytes` is an approximate read position, including buffering. |
| `extracting_observations` | Scan selected observation inputs, record taxonomy and write in-scope observations. | Same counters, reset for the observations pass. Retained/scanned is selection yield, **not** percent complete. |
| `validating_recovery_source` | Verify original inputs and compute the expected ordered projection. | `kind` identifies sampling or observations. Scanned/retained counters apply to this kind's selected-source pass. |
| `validating_recovered_extract` | Read the saved compressed extract fully and compare its projected content/row count against the source. | `kind`, `rows_scanned`, `expected_rows`: rows_scanned / expected_rows is a useful percentage of this particular validation pass. |
| `resolving_source_taxonomy` | Search other source partitions for named parent-species identities missing locally. | `source` is the other geography currently scanned; `rows_scanned` resets for each partition. `unresolved_species` is the number still missing, not an estimate of time remaining. |
| `exporting` | Export-stage place iteration (see below). | This is a separate major stage, not part of extraction. |

For example, a **BR** job with `source: US-AZ` is still processing Brazil. It is
looking in Arizona's immutable source partition for a taxonomy parent record;
it is not adding Arizona sightings to Brazil. A foreign source may also appear
in checksum verification, where the basename alone is less specific.

The taxonomy search stops when all required parents are found. It can scan many
partitions, including large ones, before finding the last parent. A counter can
remain at two unresolved species for hours while rows_scanned continues to rise.
If a required named parent is never found, this stage fails with a report; it does
not guess an identification. Explicit undescribed/unrecognized placeholders are
excluded by the documented taxonomy policy rather than searched indefinitely.

#### Aggregate progress.phase

Aggregation exposes cumulative `progress.metrics`; the counters remain present
in later phases and are not reset to indicate a new overall percentage.

| Value | Work underway | Useful progress signal |
| --- | --- | --- |
| `sampling` | Load/check the geography's sampling events and eligibility. | `metrics.sampling_rows` versus the completed extract manifest's sampling row count. |
| `deduplicate_outings` | Index events and combine shared submissions into independent outings; flag conflicting local metadata. | SQL/index work; no reliable intermediate percentage. |
| `build_shared_lookup_filters` | Build bounded prefilters over local event/shared-group IDs; every candidate match is checked exactly in SQLite. | `metrics.shared_lookup_event_keys`, `shared_lookup_group_keys` and `shared_lookup_filter_bytes`; no unbounded Python ID sets. |
| `cross_region_shared_groups` | Verify/scan foreign sampling partitions to detect duplicated event IDs and conflicting shared groups. | `metrics.external_sampling_rows_checked` grows across foreign sources. It is not a count of local observations; current status has no denominator/source-completion list. Initial checksum verification may leave it unchanged. |
| `observations` | Match observations to events, apply taxonomy/approval rules, deduplicate outing/species detections, and quarantine inconsistent outings. | `metrics.observation_rows` versus the completed extract manifest's observation row count. Final reconciliation/quarantine SQL follows the scan under the same phase. |
| `place_membership` | Associate valid outings with supported region levels and public hotspots. | No explicit processed/total counter; other metrics can remain unchanged. |
| `daily_effort` | Group valid outings into daily effort/denominator facts by place. | SQL aggregation; no intermediate percentage. |
| `daily_detections` | Group detections into daily place/species facts. | SQL aggregation; no intermediate percentage. |
| `integrity_checks` | Check database integrity, foreign keys and detection/effort consistency. | No intermediate percentage. |
| `seasonal_validation` | Run representative seasonal species queries to validate the resulting facts. | No intermediate percentage. |

`progress.elapsed_seconds`, when present, is time since **aggregation** started,
not the entire job. Completion publishes analysis-report.json and daily.sqlite;
status then advances to export. The report includes elapsed time, peak memory,
row counts, outcomes and exclusions. Large reconciliation files remain private.

#### Export progress and completion

During `progress.phase: exporting`, `places` is the place-iteration position and
`species` is the mapped species count. Neither is a photo-download count. Places
without reference-period effort can be skipped, so the position need not equal the
final package's place_count. Status does not currently expose the iteration total.

Final chunk writing, checksums, package validation metadata and shared photo-queue
seeding/export can take time after the last exporting update. Completion is
`status: completed`, `phase: done`, with `completed.export.package` identifying
the common serving package. Species already represented in the shared photo queue
are reused by identity; the collector separately fills missing seasonal coverage.

#### Percentages and estimated duration

A useful **local** percentage is possible when a pass has a known denominator:
`100 * rows_scanned / expected_rows` during saved-extract validation, or
`100 * sampling_rows / extract_sampling_rows` during aggregation's sampling pass.
For byte verification use the actual current file size. The completed extract
manifest is at `completed.extract.manifest`; original selected-source totals are
in config.manifest. Choose the matching file/kind/scope, not the worldwide total.

A rough ETA for one sequential pass is remaining rows divided by recent rows/sec,
using two readings in the same pass and source context. It assumes throughput
stays similar. It does **not** include later scans, database work or queue export.
Do not present that ETA as the whole-job finish time, or average stages equally.

Time depends on source row counts, shared groups, missing parent lookups, disk/CPU
throughput, SQL grouping sizes and concurrent jobs. Country area or species count
alone is a poor predictor. Recovery avoids rewriting extracts, but still reads
and validates sources/extracts and can repeat necessary foreign taxonomy scans.
A future overall progress estimator should report pass totals, foreign-source
index/count, per-phase durations/throughput and a clearly labeled ETA range,
calibrated from completed runs. SQL phases should show activity/elapsed time
rather than inventing percentages. No such overall estimator is implemented yet.

### Recover a failed extraction without writing it again

Use `recover` when a failed/interrupted **extraction** left both complete compressed
projections but did not publish its final taxonomy profile/manifest. It also handles
legacy failures created before this recovery command existed. For Ecuador:

```sh
scripts/process-ebd --root ../../outputs/ebd_jobs_ec recover EC --check-only
scripts/process-ebd --root ../../outputs/ebd_jobs_ec recover EC
scripts/process-ebd --root ../../outputs/ebd_jobs_ec status EC
```

`--check-only` runs in the foreground and leaves job state, extracts, and the photo
queue unchanged. It verifies the original partition checksums and streams the
selected source projections and saved extracts to compare exact ordered projected
content and row counts. Reading both gzip streams to completion checks their
integrity. Missing, truncated, altered, out-of-scope or mismatched extracts are
rejected. This is real validation, not a check for the presence of files, and may
take several minutes for large extracts. It reports exclusions and named parents
that still require lookup; it does not perform the foreign-parent search.

Without `--check-only`, `recover` starts a managed background job. It first repeats
that validation, then resolves any remaining **named** species parents against the
original partitions, stopping the search once all are found. It does not search
for a described parent for excluded undescribed or explicitly unrecognized forms. It publishes new
metadata, marks extraction complete, and proceeds to aggregation/export and the
shared photo queue automatically. Aggregation may still need its normal foreign
sampling reconciliation; recovery does not bypass that correctness check.

Brazil's November 30 failure contains `Synallaxis [undescribed Amazonian form]`
and `Phaethornis maranhaoensis [unrecognized species]`, both source category `form`.
The latter has reason `unrecognized_form_without_species_identity`; undescribed
forms retain reason `undescribed_form_without_species_identity`. Named species
and ordinary forms still fail if their parent cannot be resolved. For that job:

```sh
scripts/process-ebd recover BR --check-only
scripts/process-ebd recover BR
scripts/process-ebd status BR
```

The compressed extracts are never copied, linked, overwritten or deleted. New
metadata goes in a `recover_extract-*` attempt folder and a new manifest at the
job root referencing the existing files. The original failure logs remain intact,
and `state-before-recovery-*.json` preserves the prior job state. Inspect
`completed.extract.recovery_validation` and `completed.extract.taxonomy_exclusions`
in status for the resulting private reports. Keep the original extract directory
while this job or its later resume depends on it.

Recovery inherits the job's scope, input release, year range, taxonomy and photo
queue. Optional `--hours` (1–72) and `--disk-gib` (1–150) override its work budget;
the memory ceiling is at most 768 MiB and the free-space floor is at least 60 GiB.
It obeys the same geography lock and two-jobs-per-root limit. Do not use separate
roots to evade that limit. `stop EC` works normally. After stopping/failing during
recovery, `start EC --resume` retains the saved original-extract pointer and retries
recovery, rather than rewriting those TSVs. After extraction has completed, use
normal `--resume` for subsequent-stage failures.

`--extract-dir PATH` may select another extract attempt belonging directly to the
same geography job. Otherwise the most recent failed extract (or original extract
from an earlier recovery attempt) is selected. Recovery refuses active jobs and
jobs with completed stages. If validation fails because a file is incomplete,
preserve the old job and run a new extraction in a new root; do not manually mark
the failed extraction complete.

### Quarantine observation/sampling metadata conflicts

Aggregation policy `regional-daily-v2` quarantines the entire shared outing when
an observation's date, country, state, county, locality ID or locality type differs
from its matched sampling event. This includes conflicts on otherwise ineligible
members of a shared checklist group. Both effort and **all** detections for that
outing are excluded, regardless of observation row order. Dates/locations are
never guessed or rewritten. Unrelated outings remain usable.

The analysis report records the quarantine policy and counts; the stage's
`quarantine.private.json` lists the affected outing keys and mismatch counts.
The private reconciliation SQLite database retains the event audit. Keep these
private files out of serving packages and public storage. Accepted observation
outcome counts describe row classification before whole-outing quarantine;
final detection/effort metrics describe the retained facts.

Missing sampling events, out-of-partition observations, checksum failures and
invalid taxonomy still stop processing. Quarantine is not a general validation
bypass. Existing completed packages are unchanged until explicitly rebuilt.

For Ecuador's recovered extraction followed by aggregation failure, resume with:

```sh
scripts/process-ebd --root ../../outputs/ebd_jobs_ec start EC --resume
scripts/process-ebd --root ../../outputs/ebd_jobs_ec status EC
```

This reuses the verified recovered extracts, creates a new aggregation attempt,
and then exports and enqueues missing photo coverage. It does not repeat recovery
or extract the worldwide archive again. Old failure logs remain intact.

## 2. Convert an existing validated daily database instead

This skips the expensive EBD extraction and aggregation. The report must match the database size, SHA-256, and geography. By default, years come from the database's actual effort range. Output must be a new directory.

Colombia can use the existing ZIP's **manifest only** as place metadata. The converter does not reuse its facts or species numbering:

```sh
scripts/process-ebd convert CO \
  --database ../../outputs/ebd_aggregation/co-20261122T070336/daily.sqlite \
  --report ../../outputs/ebd_aggregation/co-20261122T070336/analysis-report.json \
  --places ../../outputs/ebd_aggregation/co-20261122T070336/quiz-export/colombia-quiz.zip \
  --output ../../outputs/ebd_common/co-converted-next
```

NC can use the cached node list and an explicit reference range:

```sh
scripts/process-ebd convert US-NC \
  --database ../../outputs/ebd_aggregation/nc-20261121-r2/daily.sqlite \
  --report ../../outputs/ebd_aggregation/nc-20261121-r2/analysis-report.json \
  --places dist/nc-locations.json \
  --first-year 2017 --last-year 2025 \
  --output ../../outputs/ebd_common/nc-converted-next
```

`--places` accepts `{nodes:[...]}`, `{place_names:{...}}`, a map by place ID, or legacy department summaries. A place without cached naming metadata retains its public ID as the label. Use the ZIP manifest or complete nodes for correct hotspot parent relationships.

## 3. Collect photo metadata using the shared queue

Processing and conversion enqueue species into `../../outputs/photo_metadata/queue.sqlite`. `--photo-db` can override this. Species already collected for another geography retain their photos and quarter job state. Seeding does not reset blocked/no-results/review quarter jobs or their challenge history. The target is two dated photos per quarter per species.

```sh
scripts/collect-photos start --manual-verification
scripts/collect-photos status
scripts/collect-photos stop
```

The wrapper defaults to the same queue and `../../outputs/photo_metadata/seasonal/` output. Use one collector at a time to share Cornell pacing and challenge controls. Manual verification permits a human to complete a challenge; collection never solves it automatically. Stop/start without manual verification preserves the backoff. A manual restart permits one recovery visit while retaining the minimum request interval and clears its access block only after validating catalog access.

## 4. Assemble a new photo revision

Use a new output directory and substitute the package path from processing/conversion. Assembly reads a consistent snapshot of the shared queue and never writes to it. Additional existing catalogs can contribute public Cornell references; scientific identities must match. Credits are required. This step updates species metadata and coverage without rebuilding the daily facts or changing the chunk bytes.

```sh
scripts/process-ebd assemble ../../outputs/ebd_common/co-converted-next/serving \
  --catalog dist/data.json --catalog dist/nc-birds.json \
  --output ../../outputs/ebd_common/co-photos-next
scripts/process-ebd assemble ../../outputs/ebd_common/nc-converted-next/serving \
  --catalog dist/nc-birds.json --catalog dist/data.json \
  --output ../../outputs/ebd_common/nc-photos-next
scripts/process-ebd validate ../../outputs/ebd_common/co-photos-next
```

Both geographies use `aviquiz-seasonal-package-v1`: `package.json` identifies immutable files and revision hashes; `manifest.json` indexes gzip records within chunk files; `places.json` contains the navigation nodes; `species.json` establishes bird indices and credited photo references. Assembly adds `photo-coverage.json`. Validation checks file/revision hashes, record bounds/digests, decompressed sizes, year masks, species indices, place coverage, photo references, and detections against effort masks.

## 5. Prepare application integration locally

Use a pinned [geography deployment plan](geography-deployments.md) to add or
replace any explicit list of countries/subregions while retaining every unselected
package. Generate the plan from the approved base serving registry and assembled
package paths, then compile the full successor inventory:

```sh
node scripts/plan-geographies.mjs \
  --base-registry "$AVIQUIZ_BASE_REGISTRY" \
  --base-objects "$AVIQUIZ_BASE_OBJECTS" \
  --package "$AVIQUIZ_ASSEMBLED_PACKAGE" \
  --output "$AVIQUIZ_PLAN"
AVIQUIZ_PYTHON=python3.13 node scripts/prepare-seasonal.mjs \
  --manifest "$AVIQUIZ_PLAN" \
  --objects "$AVIQUIZ_COMMON_OBJECTS_DIR" \
  --receipt "$AVIQUIZ_PREPARATION_RECEIPT"
node scripts/build-worker.mjs
```

Repeat `--package` on the plan generator for an arbitrary selection. The older
`prepare-seasonal --package` mode replaces the entire inventory and is only for
deliberate full rebuilds, not partial updates. No binary facts, raw EBD, private
identifiers or collector database go into Git.

The application uses `/api/geography/quiz` for every common-format geography. Its shared reader selects the package/place, reads a bounded range through `EBD_BUCKET`, verifies the compressed digest, and decodes hexadecimal masks with `BigInt`. It supports family filters, leap days, and cross-year windows. Photos matching the travel quarters are preferred; other dates are allowed when matching coverage is unavailable. Species without photos appear in coverage lists but cannot become photo questions. The original Colombia practice itinerary remains available.

For a standalone local app, set `EBD_DATA_DIR` to the prepared objects directory alongside the existing local database/auth configuration. PostgreSQL or SQLite application storage does not alter the serving format. Geography browsing uses existing cached/API metadata plus package nodes. Browsing a place without serving coverage can still use the explicitly labeled pilot fallback where supported.

`activate PACKAGE --target DIR` additionally creates a validated local copy and atomic `active.json` pointer. It is a local inventory operation: the app currently uses the committed/compiled registry, not live pointer changes. Use preparation and rebuild to change the app's active package revisions. Keep prior packages to prepare a rollback.

## 6. Commit and verify before deployment

Commit the source and generated public registry, run the shared-reader, launcher, and package tests, and push to `dev`. Binary objects stay outside Git. Staging deployment requires separate authorization. A future Sites upload uses `/api/geography/import?sha=...`, accepting only the exact sizes/hashes compiled into the registry. Standalone production packaging reads `EBD_COMMON_OBJECTS_DIR` (default `../../outputs/ebd_common/objects`) and includes verified objects for its filesystem adapter. It retains the existing NC legacy adapter for compatibility.

Checks available locally:

```sh
python3.13 -B scripts/test-seasonal-package.py
node scripts/build-worker.mjs
node test-seasonal.mjs
node test-geography.mjs
AVIQUIZ_PYTHON=python3.13 node scripts/test-seasonal-daily.mjs
```

The daily comparison check uses the existing private NC and Colombia analytical databases. No eBird, Macaulay, AWS, or DigitalOcean calls are made. Geography quizzes continue to exclude responses from saved statistics.

### Launcher activation and collection counts

After the generated common package registry is included in a deployment,
`/api/geography/catalog` derives collection counts from all installed packages:
unique species IDs (including species without photos), represented first-level
subregions (US states or national equivalents such as Colombian departments),
and unique processed hotspot/site IDs. Cached directory entries alone do not
count. A first-level subregion with processed descendants counts even if it lacks
its own aggregate. Counties and country roots are not extra first-level regions.

`/api/geography` marks each directory entry with `supported` for navigation and
`quizSupported` for its own processed species list. The launcher disables and
grays out entries without coverage or covered descendants. Installing a new
package automatically enables its locations and ancestor path; there is no
separate country/continent allowlist to edit. A country may be navigable to reach
a supported state without offering a whole-country quiz. Upload the referenced
objects as part of the same staged release so enabled locations can serve data.
Run `node test-collection.mjs` in addition to the checks above.

The launcher selects recurring months and days, not travel years. Earlier end
dates span New Year; February 29 remains available. Internal reference years
serialize this calendar window for the existing shared reader and are not shown
in the date controls or quiz titles. The legacy itinerary/trip editor still has
real visit dates and remains independent.

## 7. External serving objects and Spaces preload

Processing packages remain `aviquiz-seasonal-package-v1`. Preparation now produces
`aviquiz-serving-release-v1`: a thin committed manifest and external, immutable
navigation/species/photo objects as well as the existing fact chunks. Both NC and
Colombia follow this path, as will every new geography. See
[the format specification](serving-format.md) for schemas, byte/hash rules, limits,
sharing, storage adapters and version compatibility.

For a complete filesystem mirror after `prepare-seasonal.mjs`, verify all objects
without network access (Spaces-only updates may instead verify retained facts
remotely through the preload receipt):

```sh
node scripts/verify-seasonal.mjs worker/seasonal-packages.json \
  ../../outputs/ebd_common/objects
node test-serving-release.mjs
node test-ebd-spaces.mjs
node test-seasonal.mjs
```

Pass `--registry PATH` to preparation to write a candidate manifest elsewhere;
this does not activate it. The update-plan mode retains unselected packages and
produces the complete resulting registry; the legacy direct-package mode requires
the complete desired list. Shared identical species records are stored once. Upstream processing jobs can
continue filling the same species-aware photo queue before one collection pass.
Queue/collector inputs remain the processing catalogs, not the compressed serving
shards. Do not pass `worker/seasonal-packages.json` to the photo collector as a
species catalog. Assembly then preparation incorporates new photo metadata.

An authorized operator can preload the immutable release into Spaces using these
nonsecret settings; the secret stays in its protected file:

```sh
EBD_STORAGE=spaces \
SPACES_ENDPOINT=https://nyc3.digitaloceanspaces.com \
SPACES_BUCKET=aviquiz-data \
SPACES_ACCESS_KEY_ID='<Spaces access key ID>' \
SPACES_SECRET_KEY_FILE='/protected/path/spaces-secret' \
SPACES_REQUIRE_PRIVATE=true \
node scripts/upload-seasonal.mjs \
  --registry /path/to/seasonal-packages.json \
  --objects /path/to/objects \
  --receipt /path/to/new-upload-receipt.json
```

Run this from the Droplet for VPC-private transfer. It checks the manifest revision
and all local bytes before writing, uploads missing objects with private access,
then reads back and verifies every selected object. Existing hashes are verified,
not overwritten; upload interruption can be resumed with the same manifest and a
new receipt path. The CLI never updates an active pointer, deploys code, deletes
objects, or uploads original/derived EBD archives. An upload receipt's complete
verified set is required before promoting its manifest. Do not alter a validated
manifest by hand: regenerate it from processing packages.

For local development keep `EBD_STORAGE=files` and point `EBD_DATA_DIR` at the object
directory. Production can select `spaces` while staging keeps `EBD_BUCKET` bound to
R2; the byte format and reader are identical. The production packager retains a
verified filesystem mirror for rollback/local deployment, including all metadata
objects, not just chunks. Staging imports must likewise enumerate **all** objects
using `servingObjects()` rather than only `packages[].index.chunks`. See
[DEPLOYMENT.md](../DEPLOYMENT.md) for the initial R2 preload limitation and approval
boundary. No storage configuration change deploys the new app automatically.

For a migration, compare the new reader with a retained pre-migration API receipt:

```sh
node scripts/test-serving-parity.mjs /path/to/frozen-expected-api.json
AVIQUIZ_PYTHON=python3.13 node scripts/test-seasonal-daily.mjs
```

CI tests generate tiny synthetic packages when private object files are unavailable;
local checks with the real files continue exercising NC and Colombia. Python CLI
integration also tests export -> serving preparation -> object verification when
`node` is installed (or `AVIQUIZ_NODE` names its executable). It verifies that the
shared photo queue preserves already collected coverage across geographies.

When initially preloading missing objects for the older `/api/nc/*` endpoint,
supply `--legacy-dir ../../outputs/ebd_serving/nc-20261121` to the upload command.
Later updates can verify those unchanged objects remotely without local copies.
The receipt covers the four pinned legacy NC objects as well; it does not regenerate
or substitute them for the common-format NC package. A Spaces-only production
archive requires a receipt covering both sets. Set
`EBD_PACKAGE_STORAGE=spaces EBD_UPLOAD_RECEIPT=/path/to/receipt.json` when running
`package-do.mjs` to omit the filesystem object mirror. The default `files` mode
continues to include all objects. Runtime `EBD_STORAGE` must match the chosen mode;
a Spaces-only archive cannot serve through the filesystem adapter.

The frozen API parity check also accepts `EBD_STORAGE=spaces` and the same
`SPACES_*` settings. Run it on the Droplet to exercise the real private range-read
adapter against a pre-migration receipt, then close the client. This validates quiz
behavior over Spaces without changing the active application or involving its
relational database.

### Revisit photo coverage gaps

After the collector completes, `scripts/collect-photos audit` reports coverage
gaps from the shared queue, including partial/no-results/review quarters and
missing quarter jobs. Read-only audit works during collection. Stop collection
before `scripts/collect-photos audit --retry-gaps`; it prepares retries without
fetching photos, removing assets or clearing Cornell cooldowns/blocks. Start the
normal collector afterwards. Filters and incident-window examples are in
[RUNBOOK.md: Audit coverage and retry gaps](../RUNBOOK.md#audit-coverage-and-retry-gaps).

## Resource-limit failures and safe resume

New workers record `resource_limit` in job status and `resource-limit.json` in
the stopped attempt. `violations` names free_disk, job_disk, runtime or memory;
`observed` contains free_bytes, job_bytes, elapsed_seconds and rss_bytes; `limits`
contains reserve_free_bytes, disk_bytes, seconds and memory_bytes. The stable
code is AQ-EBD-001. An RSS value of null means a measurement was unavailable;
it is not evidence that memory was exceeded. Older workers emitted only a
combined resource-limit message, so their exact trigger may be unprovable later.

The December 2 Florida attempt completed extraction (5,234,054 sampling rows and
73,214,445 observation rows) and stopped early in shared-checklist reconciliation.
The then-unbounded Python event-ID set was a likely memory cause; no RSS snapshot
was retained. The replacement uses fixed-size prefilters plus exact indexed SQL
checks, including explicit tests forcing all prefilter matches to be false
positives. These cannot create false duplicate events or quarantined outings.
Default caps remain 768 MiB worker RSS, 20 GiB job storage and 60 GiB free disk.

Use `scripts/process-ebd start US-FL --resume` after correcting the cause. It
verifies/reuses completed extraction and restarts aggregation in a new folder;
it does not continue an incomplete SQLite transaction. Failed attempt files
remain and count toward the job disk budget. `recover` is only for incomplete
extraction, not this situation. Never manually label an incomplete aggregate
complete or remove source checksums/limits.

### Increasing a resumed job’s disk budget

For a confirmed `job_disk` failure, choose a larger total job budget, for example:

```sh
scripts/process-ebd start US-CA --resume --disk-gib 50
```

This retains and verifies the completed extract, then restarts aggregation; it
cannot continue the incomplete aggregate database. Existing failed-attempt files
remain and count toward the total 50 GiB budget. The command rejects a budget
smaller than current job usage and checks remaining growth plus other active jobs’
reservations against the 60 GiB free-space floor. A larger budget is a ceiling,
not a guarantee that aggregation will finish within it. Recheck disk/status as it
runs. `--hours 48` can similarly replace the runtime budget; omitting either
option preserves that saved limit. Rejected starts leave saved job state unchanged.

## Retain portable bundles and clean reproducible intermediates

Photo collection and release activation are independent of processed bundle retention.
Keep the shared collector SQLite database, browser profile, original EBD archives,
portable `serving/` package, photo catalog, reports and small job state locally.
Never run cleanup on an incomplete job (including Canada while still processing).

1. Run `scripts/process-ebd validate /path/to/job/export-N/serving` locally.
2. Transfer only that portable package to a temporary folder on the DO droplet.
   Run the committed `scripts/archive-ebd-package.mjs --package DIR --receipt NEW_FILE`
   with the existing protected Spaces environment through systemd EnvironmentFile.
   The helper requires VPC-private DNS, validates all package facts and local file
   hashes, writes missing files privately under their SHA-256 keys, and downloads
   every object to verify length and SHA-256. It never changes serving registries,
   pointers, application code, bucket policy or an existing immutable object.
3. Copy the small receipt back locally and retain it on the droplet. It identifies
   the geography, version, every filename/hash/length and the package.json object key.
   The uncompressed package.json descriptor and its files are independently
   recoverable using those immutable keys; keep the receipt with job provenance.
4. Only after successful read-back verification, clean that one job:

```sh
scripts/process-ebd --root /path/to/ebd_jobs cleanup US-AK \
  --receipt /path/to/US-AK-archive-receipt.json
```

Cleanup takes the job lock, revalidates the retained package, matches all receipt
files and revision, writes a durable deletion inventory, and removes only named
extract TSV gzip files and aggregate/reconciliation SQLite databases and sidecars
from direct stage directories. It includes failed earlier attempts. Reports,
metadata, exports, archives outside the job and the shared photo queue are retained.
Symlinks, changed targets and nonempty temporary work directories cause a stop.

The job transitions `completed -> cleaning -> archived`. Status still lists its
retained package and remote receipt; `archive.deleted_bytes` records logical file
bytes removed. An interrupted cleanup is rerun with the identical receipt. Both
`cleaning` and `archived` reject `--resume` with explicit instructions rather than
trying deleted checksummed inputs. Archived bundles remain usable for photo
assembly and deployment. To recompute facts, start a fresh job in a new root.

A receipt covers this immutable package revision, not future photo enrichments;
assembly later produces a new revision without needing the deleted raw extracts
or aggregation database. No geographic support becomes active until a separately
approved release consumes the prepared serving registry.

To avoid repeating expensive semantic validation on the small droplet, the archive
helper accepts `--validation FILE`. This is a trusted operator-generated
`aviquiz-package-validation-v1` JSON object with `packageSha256` (the exact
package.json SHA-256) and `validation` (the successful full local validator output).
The helper rejects mismatched manifest hashes, geography or revision, still checks
every local transferred file against the validated descriptor before any upload,
and still downloads every remote object and verifies its full SHA-256. The optional
attestation replaces only repeated semantic fact parsing, not integrity checks.
Keep the original local validation report and generate it for this exact package.
