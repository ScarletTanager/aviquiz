# EBD operations and troubleshooting runbook

Use this for repeatable investigation/recovery of local `process-ebd` jobs. The
[CLI workflow guide](ebd-geography-cli.md) documents processing, phases, counters,
package conversion and photo handoff. These operations do not deploy the app.

## 1. Establish the job root and current state

Run from the repository directory (`sites/colombia-bird-quiz`). Examples use the
supported local Python installation; use Python 3.10+ on another machine.

```sh
EBD_JOBS_ROOT=../../outputs/ebd_jobs
EBD_SCOPE=US-FL
EBD_PYTHON=/opt/homebrew/bin/python3.13
scripts/process-ebd --root "$EBD_JOBS_ROOT" status --short
scripts/process-ebd --root "$EBD_JOBS_ROOT" status "$EBD_SCOPE"
```

`--short` lists geography and top-level status only, alphabetically by job
folder. It also supports `status US-FL --short`. Omit it for unchanged full JSON.
Both views detect `interrupted` if state says running but the job lock is free;
this observation does not rewrite the state. A completed normal job has passed
extract, aggregate and export; inspect completed.export.package for its bundle.
Use a custom --root consistently; a job in another root is not missing.

Before trying recovery, establish:

- status and top-level phase: which stage stopped?
- completed: which stages were accepted and can be reused?
- stage_directory and error: where is this attempt's evidence?
- resource_limit: did the supervisor retain an exact exceeded threshold?

A stale progress record or a manifest saying running does not override a failed
job state. An unchanged timestamp during SQL/checksum work alone does not prove
that a process is hung. Do not start another same-geography worker to test that.

## 2. Preserve the failure before resuming

Resume replaces state.json with the new attempt's state. Save the old state and
small diagnostic artifacts, not another copy of multi-gigabyte data. The code
below reads the selected job and creates a new private investigation directory.

```sh
"$EBD_PYTHON" - "$EBD_JOBS_ROOT" "$EBD_SCOPE" <<'PY'
import datetime,fcntl,json,pathlib,shutil,sys
job=pathlib.Path(sys.argv[1]).expanduser().resolve()/sys.argv[2]
lock=(job/'job.lock').open('a')
try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError:raise SystemExit('Job is active; do not resume or modify it')
state=json.loads((job/'state.json').read_text())
if state['status'] not in ('failed','stopped','interrupted','running'):
    raise SystemExit('Job is not a stopped failure; inspect status before proceeding')
case=job/('investigation-'+datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ'))
case.mkdir(mode=0o700)
shutil.copyfile(job/'state.json',case/'state-before-recovery.json')
attempt=pathlib.Path(state['stage_directory'])
for name in ['stage.json','error.log','resource-limit.json','taxonomy-unresolved.json','taxonomy-name-updates.json','progress.json','manifest.json']:
    file=attempt/name
    if file.is_file():shutil.copyfile(file,case/name)
aggregate=state.get('completed',{}).get('aggregate',{}).get('database')
if aggregate:
    report=pathlib.Path(aggregate).parent/'analysis-report.json'
    if report.is_file():shutil.copyfile(report,case/'analysis-report.json')
print('Evidence directory:',case)
print('Saved state:',case/'state-before-recovery.json')
lock.close()
PY
```

Keep extracts, daily.sqlite and reconciliation files where they are. Do not
publish private raw EBD/checklist data, browser profiles, process environments or
credentials in a ticket. Small taxonomy/error reports generally suffice.

Set EBD_STATE_FILE below to the saved state path printed above. This pins the
investigation even after the live job moves on; do not substitute the new attempt
when explaining an old failure.

```sh
EBD_STATE_FILE=../../outputs/ebd_jobs/US-FL/investigation-20261202T131247Z/state-before-recovery.json
```

That particular path is the preserved December 2 Florida case, not a default
path for future incidents. Use your own saved path for another investigation.

## 3. Read the actual failure and completed-stage evidence

Read the entire error and unresolved/limit records before interpreting them:

```sh
"$EBD_PYTHON" - "$EBD_STATE_FILE" <<'PY'
import json,pathlib,sys
state=json.loads(pathlib.Path(sys.argv[1]).read_text())
print(json.dumps({k:state.get(k) for k in ['status','phase','error','completed','resource_limit']},indent=2))
attempt=pathlib.Path(state['stage_directory'])
for name in ['error.log','resource-limit.json','taxonomy-unresolved.json','taxonomy-name-updates.json']:
    file=attempt/name
    if file.is_file():
        print('\nFILE:',file)
        print(file.read_text())
aggregate=state.get('completed',{}).get('aggregate',{}).get('database')
if aggregate:
    report=json.loads((pathlib.Path(aggregate).parent/'analysis-report.json').read_text())
    print('Completed aggregation:',json.dumps({k:report.get(k) for k in ['status','analysis_ready','elapsed_seconds','peak_rss_bytes','daily_database_bytes','daily_database_sha256']}))
PY
```

For a new resource stop, resource_limit.violations names memory, free_disk,
job_disk or runtime; compare observed quantities to limits. The same record is
retained in resource-limit.json. Earlier combined resource errors cannot prove
which limit fired after the fact. A supervisor-terminated child may have no
error.log; that absence does not make it an unknown input-data error. Inspect
worker.log only if the worker itself could not start or its state lacks detail.

Check disk independently with `df -h "$EBD_JOBS_ROOT"`. Current free disk is a
current measurement, not proof of free space when an earlier failure occurred.
Do not disable the 60 GiB free-space floor or 768 MiB memory cap merely to retry.
Completed-stage reports describe those stages, not a later failed stage.

## 4. Investigate export taxonomy failures read-only

For an export error naming taxonomy-unresolved.json, compare the exact source
record to the configured reference. The following prints narrow candidate
metadata; matching common names are evidence to investigate, not permission to
map automatically.

```sh
"$EBD_PYTHON" - "$EBD_STATE_FILE" <<'PY'
import json,pathlib,sys
state=json.loads(pathlib.Path(sys.argv[1]).read_text())
if state['phase']!='export':raise SystemExit('This check is for export failures')
reference=json.loads(pathlib.Path(state['config']['taxonomy']).read_text())
rows=json.loads((pathlib.Path(state['stage_directory'])/'taxonomy-unresolved.json').read_text())
for source in rows:
    print('Source:',json.dumps(source))
    candidates=[r for r in reference if r.get('sciName')==source['scientific_name'] or r.get('comName')==source['common_name']]
    print('Reference candidates:',json.dumps([{k:r.get(k) for k in ['sciName','comName','speciesCode','category','familySciName']} for r in candidates],indent=2))
PY
```

If needed, inspect the completed aggregate through a read-only connection. Check
column names first instead of guessing them. Scope detection totals to one place;
summing country/state/county/hotspot facts together double-counts their overlap.

```sh
"$EBD_PYTHON" - "$EBD_STATE_FILE" <<'PY'
import json,pathlib,sqlite3,sys
state=json.loads(pathlib.Path(sys.argv[1]).read_text())
rows=json.loads((pathlib.Path(state['stage_directory'])/'taxonomy-unresolved.json').read_text())
db=pathlib.Path(state['completed']['aggregate']['database']).resolve()
with sqlite3.connect(db.as_uri()+'?mode=ro',uri=True) as c:
    c.execute('PRAGMA query_only=ON')
    print('Taxon columns:',[r[1] for r in c.execute('PRAGMA table_info(ebd_taxon)')])
    print('Detection columns:',[r[1] for r in c.execute('PRAGMA table_info(ebd_detection_day)')])
    for row in rows:
        key=row['source_taxon']
        print('Taxon:',c.execute('SELECT taxonomy_version,taxon_key,scientific_name,common_name FROM ebd_taxon WHERE taxon_key=?',(key,)).fetchall())
        print('Year/day rows/checklist detections:',c.execute('SELECT observation_year,COUNT(*),SUM(checklist_count) FROM ebd_detection_day WHERE taxon_key=? AND place_id=? GROUP BY observation_year',(key,state['config']['scope'])).fetchall())
PY
```

These are analytical checklist/outing detection counts, not individual birds.
Do not query raw observer records to resolve a scientific-name mismatch.

For a proposed change, verify the old/new identities in an authoritative Cornell
Clements taxonomy update and the target species code in the local reference.
Maintainers may add a narrowly tested, explicit one-to-one name update in
SOURCE_NAME_UPDATES in scripts/ebd-geography-data.py. The exporter verifies both
target scientific name and expected species code, prefers exact reference names,
and rejects multiple source taxa mapping to one identity. It never infers a
split/lump from common-name similarity. Unknown cases remain failures for review
or a future EBD refresh. Do not delete an inconvenient species, relabel source
facts, edit the reference snapshot to force success, or mark a stage completed.

Applied name updates are recorded in taxonomy-name-updates.json in the export
attempt and referenced by completed.export.taxonomy_name_updates. Source daily
facts retain their original identity. Current names/code drive the serving/photo
catalog, reusing shared photo coverage by species code.

## 5. Choose and perform the correct recovery

| Situation | Operator action |
| --- | --- |
| Failed export; extract and aggregate are completed | Install the reviewed tooling fix, then start GEO --resume. Both completed stages are checksummed/reused; only export restarts. |
| Failed aggregation; extract completed | Correct the cause, then start GEO --resume. A fresh aggregation attempt reuses the verified extracts. |
| Failed/interrupted extraction; no completed stages, both full extracts saved | Use recover GEO --check-only, then recover GEO if validation succeeds. See the CLI guide. |
| Failed extraction with missing/truncated/changed files | Preserve evidence; create a new job in a new root or follow a maintainer-approved rebuild. Do not override integrity checks. |
| Resource threshold exceeded | Diagnose its measurements and fix the cause first. Preserve the floors/budgets; verify config after restarting. Resume retains the saved configuration; start flags do not currently override its stored limits or taxonomy path. |
| Unknown/ambiguous taxonomy change or duplicate mapped identity | Escalate with the small reports and source citation. No automatic common-name mapping, split reassignment or deletion. |

On this development checkout, reviewed fixes are pushed to dev. On another
installation, update the CLI from the approved source workflow first; do not
switch/reset a dirty checkout or change code under another running job blindly.
No app deployment or AWS action is needed to load this local export fix.

```sh
AVIQUIZ_PYTHON="$EBD_PYTHON" scripts/process-ebd --root "$EBD_JOBS_ROOT" start "$EBD_SCOPE" --resume
scripts/process-ebd --root "$EBD_JOBS_ROOT" status "$EBD_SCOPE"
scripts/process-ebd --root "$EBD_JOBS_ROOT" status --short
```

The launch command verifies completed-file checksums before starting; on a large
daily database this can take time while the old state still says failed. Do not
start a second launch because there is not yet a new PID. The scheduler and job
locks prevent duplicate workers and retain the two-jobs-per-root limit. Do not
use another root to evade that concurrency cap. Restart does not deploy a quiz.

## 6. Verify recovery rather than just accepting "Started"

- The full status should show the expected resumed stage and retain completed
  inputs. Check progress or the new attempt's mapping report to see that it passed
  the prior failure point. A fresh error must be investigated from its new path.
- Normal completion is status completed, phase done, with completed.export.package.
  The last progress may still say exporting; it is not authoritative completion.
- Explicitly validate the generated bundle before staging/production preparation:

```sh
"$EBD_PYTHON" - "$EBD_JOBS_ROOT" "$EBD_SCOPE" <<'PY'
import json,pathlib,subprocess,sys
state=json.loads((pathlib.Path(sys.argv[1])/sys.argv[2]/'state.json').read_text())
if state['status']!='completed':raise SystemExit('Job has not completed')
subprocess.run([sys.executable,'scripts/process-ebd.py','validate',state['completed']['export']['package']],check=True)
print('Bundle:',state['completed']['export']['package'])
print('Name-update report:',state['completed']['export'].get('taxonomy_name_updates'))
PY
```

Keep old attempt/evidence directories until reviewed retention cleanup is safe;
they count toward the job disk budget. Export seeds the shared photo queue without
resetting coverage already obtained for other geographies. Do not stop or reset
the photo collector merely to perform these read-only checks.

## Worked incident: Florida export failure, December 2, 2026

This second Florida failure was **not another resource stop**:

1. `status US-FL` showed phase export and completed extract **and** aggregate.
2. The failed attempt was export-1796215778070018000. Its complete error.log said
   current taxonomy mapping unresolved; taxonomy-unresolved.json named exactly
   avibase-1866F80E / Emberiza pusilla / Little Bunting.
3. The completed aggregation report said aggregated, analysis_ready true, about
   1,772 seconds and 352,075,776 bytes peak RSS (about 336 MiB), below the 768 MiB cap.
4. The configured reference had Little Bunting as Schoeniclus pusillus, species
   code litbun, category species. The source aggregate retained Emberiza pusilla.
5. Cornell's [October 2026 Generic Changes](https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/)
   explicitly lists the old/new Little Bunting names under the resurrection of
   Schoeniclus. A verified one-to-one update was added in tooling commit 8571726.
6. The original state/error/config/taxonomy and aggregate report were preserved in
   investigation-20261202T131247Z under the Florida job, before resume.
7. `scripts/process-ebd start US-FL --resume` reused the original extract and the
   7,166,676,992-byte daily.sqlite. It started export-1796217470376534000 and
   completed with **595 species**, **6,753 places**, **29,376,885 serving bytes**.
   The name-update report records the authority and stable litbun identity.
8. The explicit common-package validator returned valid true, revision
   02b1d142d46794aa833527fad6f3baa947c4c166a8cca1d6167d2d2d8af6b4bd,
   595 species, 6,753 places and 31,852,660 total package-file bytes. Serving
   chunk bytes and total package-file bytes are different quantities.

The changed mapping does not reinterpret source observations, hand-resolve a
split, broaden the memory cap, rewrite the aggregate or deploy Florida support.
The common package still needs the normal photo assembly and staged release flow.

## US-SD export recovery: Pacific Wren name update

The failed US-SD export reported source taxon `avibase-CF5B7A9D`, Pacific Wren,
`Troglodytes pacificus`. The configured reference contains `Nannus pacificus`
(`pacwre1`). Cornell's 2026 page-2 update explicitly transfers this species to
Nannus; it is a reviewed one-to-one genus change. The guarded exporter alias
requires the exact current scientific name and species code, and records the
change in `taxonomy-name-updates.json`. Source facts remain unchanged.

After installing the reviewed fix, resume the existing job from the repo root:

```sh
scripts/process-ebd start US-SD --resume
scripts/process-ebd status US-SD
```

Its extract and aggregate stages completed; normal resume reuses them and creates
a new export attempt. Do not delete the old error reports, alter the taxonomy
reference, edit job state, or repeat extraction. Resume may first spend time
checking the completed aggregate. If another job occupies the scheduler capacity,
wait rather than bypassing the limit with another job root.

## US-WA export recovery: Rustic Bunting name update

The failed export reported `avibase-DA9746CE`, Rustic Bunting, as
`Emberiza rustica`. The configured reference uses `Schoeniclus rusticus`
(`rusbun`). Cornell's 2026 page-2 update documents the genus reassignment.
The reviewed alias requires that exact target name and species code, preserves
source facts and records the update in the new export attempt's mapping report.
It does not infer a split/lump or match by common name.

After installing the tooling fix, run from the repository root:

```sh
scripts/process-ebd start US-WA --resume
scripts/process-ebd status US-WA
```

Completed extraction and aggregation are reused; a new export attempt is made.
Keep the previous error reports and leave job state/reference data untouched.
The normal checksum checks and concurrency/resource limits still apply.

## California job disk limit (December 3, 2026)

US-CA completed extraction, then aggregation stopped with `AQ-EBD-001` and
`resource_limit.violations: ["job_disk"]`. Observed job usage was 21,511,083,738
bytes against a 21,474,836,480-byte limit; free disk and worker memory remained
within their limits. This was not a missing taxonomy mapping.

After installing the resume-limit fix, an operator can use:

```sh
scripts/process-ebd start US-CA --resume --disk-gib 50
scripts/process-ebd status US-CA
```

The explicit total disk allowance now persists to job configuration. Omitted
`--disk-gib`/`--hours` preserve saved values. The failed aggregate is retained and
counts toward the allowance; aggregation starts afresh using the verified extract.
Startup reserves only remaining possible growth, plus other active job reservations,
and keeps at least 60 GiB free. Do not delete inputs, relax the free-space floor,
or assume 50 GiB guarantees completion. See the CLI resource-limit section.

## Alaska export taxonomy mappings (December 3, 2026)

US-AK completed extraction and aggregation, then export reported four unresolved
source names: Emberiza aureola, E. chrysophrys, E. pallasi and E. variabilis.
Cornell’s October 2026 generic changes move these to Schoeniclus aureolus,
S. chrysophrys, S. pallasi and S. variabilis respectively. The reviewed aliases
require exact target scientific names and species codes yebbun, yebbun1, palbun
and grybun. Direct reference matches retain priority; unknown names still fail.
Source facts remain unchanged and the export records the mapping provenance.

After installing the fix, run from the repository root:

```sh
scripts/process-ebd start US-AK --resume
scripts/process-ebd status US-AK
```

Completed extracts and aggregation are verified and reused; only export retries.
Keep earlier failure reports. No edits to job state, reference taxonomy or databases
are needed. The concurrency, disk and memory safeguards remain in force.

Authority: https://www.birds.cornell.edu/clementschecklist/updates-and-corrections-october-2026-page-2/

## Archived jobs and interrupted intermediate cleanup

A job with `status: archived` has a fully verified portable package in Spaces and
retained locally, but its reproducible extracts/databases have been removed. Check
`archive.receipt`, `archive.manifest_sha256`, `archive.verified_at` and
`archive.deleted_bytes`. Do not use `--resume`; use the retained package with
`assemble`, or start a new job root to reprocess source data.

`status: cleaning` means the receipt and deletion inventory were persisted before
an interrupted deletion. Re-run `process-ebd --root ROOT cleanup GEO --receipt FILE`
using the original receipt. It verifies retained bundle integrity before each
attempt and tolerates inventory entries already removed. If a target or receipt
changed, stop and inspect; never mark the job archived by hand. An upload failure
or checksum mismatch must leave the local job/intermediates untouched.

Uploads run on the droplet with private Spaces DNS. Copy only compact processed
packages there, not the analytical extracts/databases, and verify one geography
completely before beginning its local cleanup. The service and active geography
registry are not modified by archiving. Small reports and receipts remain for
audit and reconstruction. The shared collector queue/profile are never cleanup
targets, and photo collection need not have completed.

## Completed archival batch - December 3, 2026

55 completed jobs were retained in private `aviquiz-data`: the 50 US states and
District of Columbia, plus Bolivia, Brazil, Ecuador and Peru. Canada (`CA`) was
explicitly excluded. Each local bundle passed full validation before transfer;
every stored file was downloaded and SHA-256 checked over VPC-private Spaces,
then only that job’s inventoried reproducible intermediates were deleted.

The batch removed 270,326,065,637 logical bytes (251.76 GiB); approximately 346 GiB
was free afterward. 402 unique package objects total 717,480,341 bytes. All 55
retained local packages were checksum-checked again after cleanup. A Bolivia
photo assembly succeeded using the retained package and shared collector queue
after its extract/aggregate files were removed; this does not represent final
photo collection approval or a serving release.

Receipts, plan, logs and summary remain under workspace
`outputs/ebd_archive_20261203/`; per-package remote receipts remain in the droplet
support directory `/srv/aviquiz/support/ebd-archive-942057b/receipts/`. The combined
`aviquiz-ebd-package-inventory-v1` inventory identifies every package.json object
and every constituent file for reconstruction. Inventory descriptor SHA-256:
`bc9fdfe9f4ccfca343577293ba8525fe49d1fcfe0e77b0f838f3351a89226c5e`.
The inventory is not a live serving registry or activation pointer.

Operational adjustments: recovered jobs have sibling `recover_extract-*.manifest.json`
files; cleanup preserves them rather than mistaking them for directories. The
small droplet accepts a hash-bound full local validation attestation instead of
repeating semantic parsing; all transfer and remote read-back checks remain.
One SSH establishment timeout occurred after Ecuador was already verified and
cleaned; the batch resumed from saved receipts, without reprocessing facts.
Original EBD/partition archives, collector queue/profile, exported packages and
small provenance/error/quarantine reports were retained.
