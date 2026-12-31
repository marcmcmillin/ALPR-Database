# ALPR-Database Fork: Alerting, Backups, Tags Fix — Design

## Context

This repo is a fork of [algertc/ALPR-Database](https://github.com/algertc/ALPR-Database) (MIT, upstream last pushed 2025-08-15, 107 stars / 14 forks / 13 open issues), a self-hosted Next.js/Postgres/Docker dashboard that receives license-plate reads from Blue Iris via an HTTP alert action and displays them with tagging, notifications, and MQTT integration.

The MMC Homelab runs this app (currently pulling CodeProject.AI data, per [[blueiris_builtin_ai_alpr_migration_2026-12-31]]) at `192.168.42.29:3000`. This fork adds features the upstream project is missing and fixes one known bug, without waiting on upstream (which has shipped no tagged release since Aug 2025, though its Docker `latest` tag and Featurebase roadmap still see activity).

## Goals

1. **Alerting**: add Gotify and ntfy as notification channels alongside the existing Pushover/MQTT support, since the homelab already standardizes on Gotify elsewhere.
2. **Backups**: the app has zero backup capability today (confirmed — no export/dump/cron code anywhere in the tree). Add an in-app export feature, a scheduled internal backup job, and wire the output into the homelab's existing Borg backup pipeline (same one already covering Trilium/CNPG/Vault on the `.135` Borg target).
3. **Bug fix**: fix upstream issue [#78 "Cannot create tags"](https://github.com/algertc/ALPR-Database/issues/78).

## Non-goals (for this round)

- Blue Iris built-in-AI JSON compatibility (the `"api":"alpr"` tag issue) — tracked separately via the weekly upstream watch task, not in scope here.
- Other known upstream bugs (forced re-logins, live viewer dropouts, whitespace-duplicate plates) — future rounds.
- Any change to the live production instance until this fork has passed its own test pass (see Testing).

## Architecture

### Repo setup
- GitHub fork: `marcmcmillin/ALPR-Database`, cloned to `/project/src/alpr-database-fork`.
- Work happens as ordinary commits on top of the forked `main`, not a maintained rebase — this keeps a real diff against upstream so future upstream fixes (e.g. built-in-AI compatibility) can still be cherry-picked later, without committing to an ongoing rebase workflow.
- Deploy to a separate test instance first. The live instance (`192.168.42.29:3000`, feeding real Blue Iris alerts) only gets cut over after the test pass below succeeds.

### 1. Alerting: Gotify + ntfy channels

**Current state**: `lib/notifications.js` has `sendPushoverNotification()` — a config lookup (via `lib/settings.js`) + payload build + `fetch` call, wrapped in try/catch so a notification failure doesn't throw. MQTT is a separate mechanism (`lib/mqtt-client.js`, for Home-Assistant-style integration, not phone push).

**Changes**:
- `lib/notifications.js`: add `sendGotifyNotification()` and `sendNtfyNotification()`, mirroring the Pushover function's structure (config lookup, payload build, fetch, try/catch-and-log — never throw into the caller).
- `lib/settings.js`: extend the config schema with `notifications.gotify` (`server_url`, `app_token`, optional `priority`) and `notifications.ntfy` (`server_url`, `topic`, optional `auth_token`) blocks.
- `app/notifications/page.jsx` + `components/NotificationsTable.jsx`: add config forms for the two new channels, following the existing Pushover form's pattern.
- `components/TestNotificationButton.jsx` + `app/api/notifications/test/route.js`: extend to test each channel independently.
- Dispatch site (wherever Pushover currently fires on a new plate read — likely `app/api/plate-reads/route.js` or a shared helper): confirm during implementation whether this is already multi-channel-capable; if not, change it to fan out to every *enabled* channel rather than a single hardcoded one.

### 2. Backups: in-app export + scheduled job + Borg wiring

**Current state**: `docker-compose.yml` bind-mounts `./storage` (images/thumbnails), `./config`, `./auth` directly to host paths, but Postgres data lives in a plain Docker-managed volume (`db-data`), not a bind mount — so DB backup needs `pg_dump`, not a direct file copy.

**Changes**:
- New API route (e.g. `app/api/backup/route.js`) + a button in Settings: runs `pg_dump` against the Postgres container, tars the `./storage` directory, bundles both into one timestamped archive under a new `./backups` bind mount (added to `docker-compose.yml` following the existing bind-mount pattern).
- New `lib/backupService.js`, mirroring the existing scheduled-job pattern already used by `lib/cleanupService.js`: runs the same export daily, writes to `./backups`, prunes archives beyond a configurable retention count.
- On a failed scheduled backup, fire a notification through the channels added in part 1 (Gotify/Pushover/ntfy) — the two features tie together here.
- Borg wiring: once `./backups` exists as a predictable host path producing timestamped archives, wire it into the existing Borg pipeline the same way Trilium/CNPG/Vault are already wired (exact push/pull mechanism and schedule to be confirmed against those existing configs during implementation — this is homelab-infra-specific, not app code).

### 3. Tags bug fix (upstream #78)

**Root cause** (confirmed from `schema.sql`): `tags.id` is a plain `integer NOT NULL` with no default/sequence — inserts that don't explicitly supply an `id` hit `null value in column "id"`. Separately, `plate_tags` has no unique constraint on `(plate_number, tag_id)`, so the app's `INSERT ... ON CONFLICT (plate_number, tag_id) DO NOTHING` query errors because there's no constraint for `ON CONFLICT` to target.

**Fix**: a new migration, following the project's own existing pattern (`migrations.sql`, applied against the Postgres container on startup):
- Add a sequence to `tags.id` (backfilled from `MAX(id)` on existing rows) and set it as the column's default.
- Add `ALTER TABLE plate_tags ADD CONSTRAINT plate_tags_unique UNIQUE (plate_number, tag_id)`.
- Both written idempotently (guarded so they're safe to apply to the already-running production DB, and safe to re-run).

## Error Handling

- New notification channels fail independently and don't block each other or the plate-read pipeline, matching the existing Pushover try/catch-and-log pattern.
- Backup failures are logged **and** alert via notifications — not silently swallowed.
- The tags migration is idempotent/guarded so it can't corrupt an already-populated production database.

## Testing

No automated test suite exists in the upstream repo (confirmed via file tree — no test framework, no `__tests__`). Testing for this round is manual/integration, against a separate test instance:
1. Stand up the fork's own `docker-compose.yml` on a test host.
2. Verify real Gotify and ntfy delivery using actual homelab endpoints.
3. Verify tag creation via the UI, then confirm directly in Postgres that the row and the `plate_tags` join succeeded.
4. Verify an in-app backup produces an archive that actually restores into a fresh Postgres + storage directory and the app reads it back correctly.
5. Verify the scheduled backup job fires on schedule and prunes correctly.
6. Only after all of the above pass: cut the live instance (`192.168.42.29:3000`) over to the fork.

## Related

- [[blueiris_builtin_ai_alpr_migration_2026-12-31]] — why this app is still on CodeProject.AI, and the weekly upstream watch task tracking built-in-AI compatibility separately.
