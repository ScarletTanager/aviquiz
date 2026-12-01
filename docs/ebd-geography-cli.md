# Adding geography data to AviQuiz

Run these commands from `sites/colombia-bird-quiz`. Python 3.10+ and Node 22+ are required; the collector uses its separately installed browser environment. Data paths below are outside Git. Processing, conversion, assembly, validation, and preparation are local operations. Only the photo collector contacts Cornell. None of these commands deploys the app.

## 1. Process a new geography

```sh
scripts/process-ebd start CO
scripts/process-ebd start US-NC
scripts/process-ebd status
scripts/process-ebd status CO
scripts/process-ebd stop CO
scripts/process-ebd start CO --resume
```

Use eBird country, state/province, county, or public hotspot IDs. A hotspot requires `--parent`, for example `start L651593 --parent US-NC`. The default inputs are the completed September 2026 partition manifest and `outputs/ebd_reference/taxonomy-2026.json`, relative to the workspace. Override with `--manifest` and `--taxonomy`. Original worldwide tarballs first need the existing partitioning workflow.

Jobs retain all source years in daily SQLite facts. The serving export defaults to 2017–2025; use `--first-year` and `--last-year` for a different historical reference. The format supports arbitrary-precision hexadecimal year masks. Date windows selected by a quiz taker are matched against the reference years, rather than interpreted as requests for observations in the future travel year.

At most two jobs per root run concurrently, with default 20 GiB/job, 768 MiB worker memory, 24 hours, and a 60 GiB free-space floor. Adjust `--disk-gib` or `--hours` as needed. Do not bypass the concurrency limit with multiple roots to start additional simultaneous jobs. A fresh root can preserve prior completed runs: `scripts/process-ebd --root ../../outputs/ebd_jobs_next start CO`.

Each geography has independent state and stage folders. Resume verifies completed extraction/aggregation and restarts an interrupted stage in a new folder. Missing mappings for named species still stop with a report rather than guessing. Under policy `source-taxonomy-v3`, an eBird `form` explicitly identified as `Genus [undescribed form]`, `Genus [undescribed Amazonian form]` (or another descriptive qualifier), or `Genus epithet [unrecognized species]` has no supported named species identity: it is excluded from species detections, with its ID, names, reason and row count recorded in `taxonomy-exclusions.json` and the aggregation report. Its checklist effort remains included. This rule does not silently exclude ordinary forms, subspecies or unresolved named species. The private extracts and reconciliation files must not be published. Status's `completed.export.package` identifies the package directory.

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
