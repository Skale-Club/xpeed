# Private Virtual review fixture

**play-reviewer-virtual.mjs** needs Node 24 and an injected, idle PostgreSQL
client. It opens a read-only transaction and has no apply or upload mode.
It uses the same synthetic generator and XLAP encoder as the app, without
position channels, track-layout files or real driver telemetry.

Supply the expected database name and explicit pins for existing public
catalog entries. Read only the relevant catalog rows and match their fields
before passing the selection to **inspectPlayReviewerVirtual**. Use the
catalog relations only. The columns needed are **id**, **game**, **slug**,
**name**, and **length_m** for the track. The car uses the same columns
except **length_m**.

    import { inspectPlayReviewerVirtual } from './scripts/ops/play-reviewer-virtual.mjs';

    const plan = await inspectPlayReviewerVirtual(client, {
      database: expectedDatabase,
      catalog: {
        game: existingGameId,
        track: { id: existingTrackId, slug: existingTrackSlug, name: existingTrackName, lengthM: existingLengthM },
        car: { id: existingCarId, slug: existingCarSlug, name: existingCarName },
      },
    });

The plan returns a hash, an insert manifest and two encoded objects for
**sim-laps** scoped to the review account prefix. An empty plan expects an
isolated review account with no prior publication consent or conflicting
Virtual records. A complete replay returns the same manifest hash. Treat
a partial or modified fixture as a conflict.

An authorized operator flow must independently pin the database and runtime,
check the exact reviewer account again, and verify the plan hash before
inserting a row. Write the two blobs only to the pinned private bucket and
prefix with create-only semantics. Verify existing blobs by size and
SHA-256. Keep the files and inserted rows consistent on any failure. Insert
the profile, session and laps in that order. Existing triggers count the
two laps and compute the reviewer's private personal best. Keep the profile
private and the synthetic laps ineligible for ranking and publication.

Run **node --test --test-concurrency=1 scripts/ops/play-reviewer-virtual.test.mjs**
with the existing isolated PGlite test dependencies.

For an existing automatically generated reviewer profile, pass **initialProfile**
as the full JSON returned by PostgreSQL for the current row. Query with
**to_jsonb(profile)** so the timestamp retains PostgreSQL's full precision.
The manifest returns **profilePlan.expected** and **profilePlan.changes**
instead of a profile insert. Match the full initial row in the operator
transaction before updating only visibility and handle confirmation.
The replay preserves the manifest hash after the database refreshes
**updated_at**.
