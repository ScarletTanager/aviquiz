# Trips: ownership, storage and operation

Implemented on `dev`; release/deployment remains a separate approval step.

## User workflow

- Anyone can build a trip at `/trips`, preview its species and take a photo quiz
  without saving or signing in. The scope menu selects the whole trip or one stop.
- Guests may explicitly save **one** trip in `localStorage`, under
  `aviquiz.saved-trip.v1`. Save confirmation explains the browser/device boundary
  and replacement of an earlier trip. Nothing is saved automatically. The saved
  trip's details appear above the editor and it can be opened or deleted there.
  Browser storage rejection produces an error; it is never reported as success.
- Signed-in users see a table of their own trips. Clicking a title opens it for
  editing. Saving a new trip is private by default and requires confirmation.
  Account storage permits at most ten trips; editing an existing trip does not
  consume another slot. Delete a saved trip to free a slot.
- Select one or more rows to delete them or make them public. Both actions require
  confirmation. Public links are shown below the table; sharing the current draft
  also saves it and provides a copyable link. Links use `/trips#saved=<UUID>`.
- A public link needs no AviQuiz account. Visitors see a read-only itinerary and
  can quiz the whole trip or a single stop. They can make an independent editable
  copy; that never edits the original. Only the owning account may update, change
  visibility or delete the saved original. There are **no collaborator roles or
  administrator editing/deletion overrides** in this API.
- Making a trip private stops subsequent public reads; deleting it invalidates
  its saved link and frees a slot. Already loaded pages cannot be remotely erased.
- Saving changes to a public trip updates its public page. New trips created from
  copies start private and count toward the copying account's limit.

Trips have **no separate site catalog**. Choose a location in a native dialog that
embeds `/explore?picker=trip`: the same cached World → continent → country →
subregion → hotspot browser, coverage flags and mobile touch navigation. A place
that can launch a quiz in `/explore` can be used as a trip stop. Navigable ancestors
with no quiz data remain browseable but cannot themselves be selected as stops.
New serving geography packages enable locations in both features automatically.

Each stop stores its canonical geography ID, display name, ancestry trail and visit
date in a version-2 itinerary. The server independently checks the location against
the shared directory and replaces client labels/trails with canonical metadata.
There are no per-trip-catalog date restrictions. Species use the same
`/api/geography/quiz` query as `/explore`, for each stop's visit date. Shared client
`dist/geography-data.mjs` also retains `/explore`'s explicit-404-only legacy fallback;
storage or provider failures never become an empty/successful fallback.

Whole-trip quizzes union species by ID in taxonomic order. Photos selected for the
season of any included stop are eligible, with repeated photo IDs removed. A
single-stop quiz uses just that stop's dates/species/photos. Preview requests run
at most two at a time with a bounded eight-entry in-memory cache, discard stale
responses, and expose an explicit retry after failure. Save remains available for
a structurally valid itinerary even if its current quiz has no photos.

Older browser trips and self-contained `#trip=`/`#route=` links convert v1 IDs using
a build-generated compatibility map from the **shared** geography seed. That map
is only a migration aid, not a selectable location list. Mapped stops use current
shared data; an old stop without current quiz coverage must be replaced before a
new server save. Explicit legacy study targets are retained. Old self-contained
links remain readable but cannot be revoked because they contain their own data.
Only new saved-trip links have server-controlled visibility/deletion.

Photo-only trip quizzes retain their existing exclusion from saved accuracy
statistics. The original Colombia `/quiz` itinerary is unchanged.

Trip visit dates use separate month/day selectors and localized year-free labels
in the editor, saved-browser details and public views. New stops default to the
following calendar day, including December 31 → January 1. February 29 is selectable.
The existing v2 document format remains compatible with older clients: new/edited
dates use the same internal leap-year anchor as `/explore`. The anchor is not a
trip year and is never displayed. Existing dates and links retain their month/day;
no SQL or document-version migration is needed.

## Mobile browser behavior

The location dialog fills the available phone viewport with a visible close
control. It reuses `/explore`'s touch lists, one-level-at-a-time navigation, search
and back controls. Trip stop controls wrap, inputs fit the viewport, action buttons
have at least 44-pixel touch targets, and the saved-trip table scrolls within its
own container instead of widening the page. Public visitors get the same compact
view and whole-trip/single-stop scope selector. Native confirmation dialogs are
used for save, delete and visibility actions. No user-agent sniffing is required.

Automated coverage uses Chromium at phone and desktop widths in English/Spanish.
Physical iOS Safari/Chrome and Android verification remains a staging acceptance
check; these tests do not claim to emulate every device browser.

## Storage and request contract

`worker/trips-api.mjs` uses the standard verified-session principal and the
runtime-neutral DB adapter. Request bodies, identity/owner IDs and visibility
must never be trusted as authorization. Ownership comes only from the registered
principal; no owner ID is accepted in the saved document.

| Request | Access | Result |
| --- | --- | --- |
| `GET /api/trips` | Registered active user | Own saved trips only, newest save first |
| `GET /api/trips/<UUID>` | Owner, or anyone if public | Sanitized document, visibility, revision, timestamps; no owner identity |
| `PUT /api/trips/<UUID>` | Registered creator only | Create at revision 0, otherwise guarded update |
| `DELETE /api/trips/<UUID>` | Registered creator only | Guarded permanent deletion |

PUT sends `{trip, revision, visibility}`; DELETE sends `{revision}`. Writes
require same-origin JSON and reject cross-site requests. The browser includes
`x-trip-owner` to reject delayed writes after an account switch. UUIDs are random
v4 and are not substitutes for authorization. Missing/private/other-owner writes
return the same 404, limiting information disclosure. Validation rejects unsupported
shared-directory places, invalid dates, bad titles, versions, oversized bodies and unrecognized visibility.

Migration `0007_saved_trips` adds the same table on SQLite/D1 and PostgreSQL.
`UNIQUE(owner_user_id, slot)` plus a slot constraint of 1–10 bounds storage across
concurrent app instances. Contending creates retry unused slots. Revision guards
prevent lost edits. Saves, visibility changes and deletes are transactional with
append-only `audit_events` (`trip.create`, `trip.update`, `trip.delete`), containing
IDs and action only, never itinerary text or email. Bulk UI actions operate one
trip at a time; if one fails, earlier successful operations remain and the list
refreshes. They are not an all-or-nothing bulk transaction.

The older `schema/*routes.sql` and membership-aware account-service examples are
isolated historical test scaffolding. They are not this saved-trip controller,
are not live migration inputs, and must not be exposed as delegation endpoints.

## Deployment checklist

Follow `DEPLOYMENT.md` for the target, backup, exact source and approval gates.

1. Package the reviewed `0007_saved_trips` migrations and D1 journal entry. Do not
   modify old migrations or apply the staged historical `schema/*routes.sql` files.
2. Staging: the Sites publisher applies the additive Drizzle migration to `DB`.
   Verify migration success and preserve existing hosting access controls.
3. Production: take a protected native PostgreSQL backup, run all pending
   migrations with the schema-owner environment, then apply
   `deploy/trips-runtime-grants.sql` through that same protected connection.
   Runtime needs SELECT/INSERT/UPDATE/DELETE on `saved_trips`; existing account,
   identity and append-only audit grants remain necessary. No new key, AWS
   permission or identity-provider configuration is required.
4. Using the **runtime role**, verify the table is accessible; then smoke-test an
   ordinary account's private save, table, edit and delete. Test public viewing in
   a signed-out browser, then make private and confirm signed-out access stops.
5. Confirm one browser trip can still be saved without account login. Verify
   guest quizzes and the legacy Colombia page still work. Do not create test
   public itineraries containing private real-world travel details.

The production packager includes the new grants and all SQL migrations. The
protected application snapshot allowlist includes `saved_trips`; older snapshots
import with that table empty. Regular backups must retain these user-created
records: unlike derived EBD data, they cannot be regenerated. Code rollback to a
previous release may retain this additive table; do not drop it or restore an old
whole database merely to roll back UI code.

## Troubleshooting

- **Ten-trip limit:** refresh the table. Delete a selected trip, then save the new
  draft. Changing its visibility does not free space. A 409 limit is expected, not
  a database failure. Edits still work at ten.
- **409 version conflict:** keep the draft text, reopen the saved trip to obtain
  its current version, and deliberately reapply the intended edits. Never clear
  revision guards or blindly retry an older overwrite. A lost save response may
  already have committed; reload saved trips before retrying.
- **404 public link:** check whether the owner made it private/deleted it, or
  whether the link points at another deployment's independent database. Do not
  disclose private-trip existence to unauthenticated reporters.
- **Browser storage error:** check blocked/quota-limited storage or a malformed
  saved document. Preserve wanted itinerary details before manually removing only
  `aviquiz.saved-trip.v1` through browser developer tools. Never clear all browser
  data to fix one trip; that can remove other preferences/statistics.
- **503 / AQ-TRIP-001:** use the request ID in safe server logs. Verify migration
  0007, runtime-role grants, DB connectivity/disk health and existing audit write
  permissions. Audit failure rolls the trip mutation back. Do not log raw SQL,
  connection strings, itinerary documents, cookies or email.
- **503 / AQ-TRIP-002:** identity verification failed; it was not treated as guest
  access. Check session/provider diagnostics and clock/connectivity, and retry
  after correcting the cause. Do not bypass verification for private reads.

## Local verification

From the repository root, with the project's Node 24 executable on PATH:

```sh
node scripts/build-worker.mjs
node test-trips-api.mjs --sqlite
node test-trip-geography.mjs
node scripts/test-local-postgres.mjs
node test-i18n.mjs
```

DOM-only browser regression (uses local fake sign-in, no live AWS/email/captures):

```sh
AVIQUIZ_NODE="$(command -v node)" \
PLAYWRIGHT_BROWSERS_PATH=/path/to/installed/playwright-browsers \
/path/to/playwright-venv/bin/python scripts/test-trips-browser.py
```

Database tests exercise ownership including administrator denial, public guest
reads, request/account guards, invalid documents, concurrent revisions/ten-trip
quota, audit rollback, deletion and slot reuse on SQLite and PostgreSQL. Browser
tests exercise English/Spanish guest and account workflows at mobile and desktop
widths, including the shared picker and a hotspot outside the old site list.
