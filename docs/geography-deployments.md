# Geography-independent data deployment

Use the same workflow for one country, many countries, or selected subregions.
A **selection** is a list of exact processing-package geography IDs and revisions,
not a hardcoded NC/Colombia pair. IDs come from sealed `package.json` files, e.g.
`ID`, `KE`, `IN-KA`, `IN-KL`, `IN-TN`. Supported hotspot package IDs are also valid.
Named collections such as “sub-Saharan Africa” are operator-maintained explicit
lists; no implicit continent expansion or prefix matching is performed.

Processing/assembly produces `aviquiz-seasonal-package-v1`. Publication produces
`aviquiz-serving-release-v1`. The operator selection plan is separately versioned
as **`aviquiz-geography-deployment-v1`**. No format change to existing processed
packages or serving readers is necessary.

## Prepare each selected input

For each geography, find the completed export with `scripts/process-ebd --root
JOB_ROOT status GEOGRAPHY`. Use its `completed.export.package`; a failed or running
job is not an input. Finish the desired collector pass, freeze its SQLite database
using SQLite's backup API (or stop/checkpoint it), and assemble every selected
package against that same photo snapshot:

```sh
scripts/process-ebd assemble "$AVIQUIZ_SOURCE_PACKAGE" \
  --photo-db "$AVIQUIZ_FROZEN_PHOTO_DB" \
  --catalog dist/data.json --catalog dist/nc-birds.json \
  --output "$AVIQUIZ_ASSEMBLED_PACKAGE"
scripts/process-ebd validate "$AVIQUIZ_ASSEMBLED_PACKAGE"
```

Catalog flags are optional supplemental media sources, not geography selectors.
Never copy only the main file of an active WAL database. Keep frozen inputs and
private collector data outside Git, and use a new assembly directory per revision.

## Generate a pinned update plan

Start from the approved base serving registry and its immutable metadata objects.
Confirm its revision matches the intended target’s active catalog/deployment receipt;
a newer local draft is not evidence of what is live.
For example, replace only Indonesia while retaining the rest of the world:

```sh
node scripts/plan-geographies.mjs \
  --base-registry "$AVIQUIZ_BASE_REGISTRY" \
  --base-objects "$AVIQUIZ_BASE_OBJECTS" \
  --package "$AVIQUIZ_INDONESIA_ASSEMBLED" \
  --output "$AVIQUIZ_PLAN"
```

To update three Indian states, use the same command with three selections:

```sh
node scripts/plan-geographies.mjs \
  --base-registry "$AVIQUIZ_BASE_REGISTRY" \
  --base-objects "$AVIQUIZ_BASE_OBJECTS" \
  --package "$AVIQUIZ_KARNATAKA_ASSEMBLED" \
  --package "$AVIQUIZ_KERALA_ASSEMBLED" \
  --package "$AVIQUIZ_TAMIL_NADU_ASSEMBLED" \
  --output "$AVIQUIZ_PLAN"
```

For a larger curated collection, repeat `--package` for every selected country or
subregion, or construct the same JSON plan with another CLI. No application code
change is needed to add another geography to the selection.

The generator pins the base serving revision and each package.json SHA-256,
infers each geography ID from package metadata, and refuses duplicate IDs or an
existing output file. The generated plan has this structure (hash placeholders
below must be replaced by real 64-character hexadecimal values):

```json
{
  "schema": "aviquiz-geography-deployment-v1",
  "base": {
    "registry": "approved/seasonal-packages.json",
    "objects": "objects",
    "revision": "BASE_SERVING_REVISION"
  },
  "updates": [
    {
      "geography": "ID",
      "package": "assembled/indonesia",
      "packageSha256": "SHA256_OF_PACKAGE_JSON"
    }
  ]
}
```

Paths resolve relative to the plan file, independent of shell working directory.
Plans are nonsecret, but contain local paths and belong with private operator
receipts rather than in the public application bundle. Omit `base` only for a
first inventory compiled into a **new** destination registry.

## Compile the complete successor inventory

```sh
AVIQUIZ_PYTHON=python3.13 node scripts/prepare-seasonal.mjs \
  --manifest "$AVIQUIZ_PLAN" \
  --objects "$AVIQUIZ_COMMON_OBJECTS_DIR" \
  --registry worker/seasonal-packages.json \
  --receipt "$AVIQUIZ_PREPARATION_RECEIPT"
```

Node 24 and Python 3.10+ are required; set `AVIQUIZ_PYTHON` explicitly when the
system `python3` is older. The compiler:

1. Verifies the pinned base revision, required metadata and selected package hashes.
2. Validates each selected processing package, checking that its geography matches
   its selection entry and that loaded metadata/chunks match sealed checksums.
3. Replaces matching package IDs and adds new IDs. **Omitted IDs are retained**,
   including their fact descriptors, media order/dates/credits and revisions.
4. Rebuilds shared navigation/species metadata, coverage totals and family inventory
   from the complete resulting set, then atomically writes the generated registry.
5. Writes a preparation receipt containing base/result revisions and explicit
   `updated`, `retained` and complete `packages` lists. `activated: false` means
   preparation has not deployed or switched a running application.

The destination registry must still match the pinned base if it exists. Concurrent
writers fail on its exclusive `.lock` file; after a crash, inspect the recorded
operation/process before manually removing a stale lock. Validation failures leave
the old registry in place. Interrupted work may leave unreferenced immutable objects
or a preparation receipt; compare revisions before resuming and use new receipt
paths. Neither is evidence that a deployment activated.

All base **metadata** must be available locally. Retained fact chunks may remain in
the target object store; locally present facts are verified/copied when available.
Filesystem deployments require a complete local fact mirror for packaging. Spaces
preload instead verifies all retained facts remotely before issuing its receipt.
This allows partial updates without retaining every old processing package or
redownloading all facts. Metadata hydration still processes the complete inventory;
v1's metadata-size limits remain enforced as worldwide coverage grows.

The older `prepare-seasonal --package DIR ...` interface replaces the **entire**
inventory. Use it only for a deliberate complete-inventory rebuild/removal. The
new update-plan interface never deletes unselected packages.

## Preload data, then deploy the approved manifest

For Spaces, the existing protected runtime configuration supplies credentials and
the VPC-local resolver. From a Droplet, retain `SPACES_REQUIRE_PRIVATE=true`; never
put credentials in the plan or CLI arguments. Example scoped preload:

```sh
node scripts/upload-seasonal.mjs \
  --registry worker/seasonal-packages.json \
  --objects "$AVIQUIZ_COMMON_OBJECTS_DIR" \
  --geography ID \
  --receipt "$AVIQUIZ_UPLOAD_RECEIPT"
```

Repeat `--geography` for an explicit list. Omitting it selects every package in the
resulting registry. Selection limits which fact objects may be uploaded; shared
metadata for the full release is always eligible. Existing hashes are never
overwritten. Objects referenced exclusively by unselected packages must already
exist remotely: if not, preload them
with their sources explicitly rather than silently dropping their packages.

The uploader checks sizes and SHA-256 for **every reference in the resulting
release**, including retained facts, before writing a successful receipt. It may
therefore read unchanged remote data; “update one geography” does not mean skipping
release-integrity checks. Remote verification is sequential and bounded to one
object at a time. The receipt covers the complete registry, not just selected IDs.
Missing/corrupt objects stop publication; ordinary deployment never deletes old
objects. A failed preload can leave harmless new hashes but never activates them.

Legacy endpoint objects are a separate compatibility inventory. While the legacy
NC endpoint is shipped, its unchanged hashes must also exist and verify remotely.
`--legacy-dir DIR` provides their sources when initially missing; ordinary partial
updates need no local legacy directory if those hashes already exist. This does
not make NC a required package in the new geography inventory.

Staging uses the same generated manifest and immutable bytes in R2, not Spaces.
The supported Sites preload adapter must transfer missing hashes from that complete
inventory and verify its receipt. Existing import endpoints accept only hashes in
the running compiled manifest; follow DEPLOYMENT.md's compatible bootstrap procedure
when introducing new hashes. There is no new standalone Sites deployment API in
these tools. Do not claim a zero-gap staging switch until all new objects are loaded.

Commit/push the generated public registry and source before packaging. Stage and
verify that exact candidate, then promote the same commit/tag/registry to production
only after approval. `package-do.mjs` enumerates any number of packages from the
committed registry; it does not require NC/Colombia selections. In Spaces mode its
upload receipt must match the full serving revision and include all required hashes.
The CLI does not mutate an independent live `latest` pointer. A geography-only data
refresh still requires a reviewed manifest/application release under today's design.

## Verification and rollback

Build a frozen test-case list for every selected package: facts at its own scope
where available, representative child regions/hotspots, year-crossing and leap-day
seasons, photo-quarter selection and credits. A country ancestor with only state
packages is navigable but does not automatically acquire country-wide facts.
Compare catalog inventory/revisions against the preparation receipt, and exercise
retained packages outside the changed geographies. Historical NC/Colombia tests
remain regression fixtures, not required deployment inputs for other geographies.

`node test-geography-deployment.mjs` exercises arbitrary country/state updates,
retention, stale bases, integrity failures, scoped uploads and complete receipts.
Use `AVIQUIZ_PYTHON=python3.13` on development hosts when needed.

Retain the prior code-pinned manifest and objects for rollback. Roll back the code
release and its manifest together; no database restore or deletion of new object
hashes is needed for a geography-only change. Relational schema migration and
persistent-session activation remain separate deployment concerns.

## EBD source provenance

Keep each common package's `release` value through registry compilation. New
registries preserve it at `package.release`; page builds and the production
packager resolve installed source IDs/months through `data/data-provenance.json`.
The older CO/US-NC package revisions have explicit legacy mappings. An unfamiliar
package with no source identity is an error, not permission to reuse the latest
known date. Add new EBD release metadata when adopting a new dump; mixed-source
geographies remain explicitly versioned. The website footer and public provenance
JSON must agree with the release artifact. See DEPLOYMENT.md, “Version the EBD
source separately from application semver”. No source taxonomy is guessed from
current media availability.
