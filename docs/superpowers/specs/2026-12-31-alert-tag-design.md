# Tag-Based Alert Trigger — Design

## Summary

Let a plate trigger Pushover/Gotify/ntfy notifications by carrying a tag (default name `"alert"`, configurable), as a second, independent way to opt a plate into alerting — alongside the existing per-plate "Notifications" table (`plate_notifications`), not replacing it.

## Background

The app already has a per-plate opt-in alerting mechanism: a dedicated `/notifications` page lets an admin manually add a plate number, toggle it `enabled`, and set an (currently unused) priority. When a plate read comes in, `checkPlateForNotification(plateNumber)` checks that table, and if the plate is `enabled`, the app fans out to whichever of Pushover/Gotify/ntfy are enabled in Settings. MQTT has its own fully separate, parallel mechanism (`mqttnotifications` table) — out of scope here.

Separately, the app has a general tag system (`tags`/`plate_tags`, fixed in this fork's Task 1 / upstream issue #78): an admin can define named, colored tags on a dedicated tag-management page, and attach any tag to any plate from the existing plate browsing tables (Known Plates, the main plate database view). Today tags are purely informational/display — nothing reacts to them.

The gap: there's no quick way to say "alert me on this plate" without visiting the separate Notifications page. Since tagging a plate is already part of the normal workflow when reviewing plates, using a tag as a second trigger path is more convenient for that case.

## Goals

- A plate tagged with the configured alert tag (default `"alert"`) notifies on Pushover/Gotify/ntfy, exactly as if it had an enabled row in the existing Notifications table.
- This is additive: the existing Notifications table keeps working unchanged. A plate notifies if *either* condition is true (logical OR).
- The tag name is configurable (not hardcoded), defaulting to `"alert"`, living alongside the other notification settings.
- No new UI is needed for *assigning* the tag to a plate — the existing tag/untag actions on the plate tables already do this.

## Non-Goals

- Not touching MQTT's separate notification mechanism.
- Not changing or removing the existing Notifications table/UI.
- Not making the per-plate `priority` field (currently unused in the actual send) suddenly meaningful — out of scope, pre-existing gap.
- Not restricting the tag trigger to only Gotify/ntfy while excluding Pushover — it applies to all three, matching how the existing Notifications-table trigger already works today (one shared gate, not per-channel).

## Design

**Settings**: add `notifications.alertTagName` (string, default `"alert"`) to the existing settings schema (`DEFAULT_CONFIG`/`getConfig()`/`settings.yaml`), following the exact pattern already used for every other notification setting. Add one corresponding field to the Settings UI (`SettingsForm.jsx`), placed near the top of the notifications section since it applies across all three channels, with helper text explaining the effect.

**Trigger logic**: extend the existing `checkPlateForNotification(plateNumber)` function in `lib/db.js` — the single shared gate already called once per plate read in `app/api/plate-reads/route.js`, whose truthy/falsy result currently drives whether Pushover/Gotify/ntfy fire — so it also returns truthy when the plate carries a tag whose name case-insensitively matches the configured `alertTagName`. Implemented as one SQL query with an `OR EXISTS` (or equivalent) subquery joining `plate_tags`/`tags`, rather than a second separate query, keeping the existing single-round-trip shape. The function's call site passes the configured tag name in (read via `getConfig()`, which `route.js` already calls right after this check today — moving that call earlier if needed).

**Data flow**: plate read arrives → `checkPlateForNotification(plateNumber, alertTagName)` → SQL checks (`plate_notifications.enabled = true` for this plate) OR (plate has a `plate_tags` row joining to a `tags` row matching `alertTagName`, case-insensitive) → if either true, fan out to whichever of Pushover/Gotify/ntfy are enabled, exactly as today.

**Error handling**: no new failure modes — this is the same query shape and same call site as the existing check; a DB error here already propagates the same way `checkPlateForNotification` errors do today (caller's existing handling, unchanged).

**Testing**: unit/integration tests alongside the existing test style in this codebase (real-DB-backed, matching patterns already used for other `lib/db.js`/`lib/backupService.js` functions) covering: enabled-row-only, tag-only, neither, a non-matching tag, and case-insensitivity of the tag match. Manual end-to-end verification once deployed: tag a real plate, confirm a live read notifies; confirm the existing Notifications-table path still works unchanged (regression check).

## Open Questions / Risks

- None outstanding — scope, trigger semantics (OR, not replace), and channel coverage (all three, not Gotify/ntfy-only) were confirmed with the user during brainstorming.
