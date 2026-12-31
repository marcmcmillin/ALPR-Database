# Tag-Based Alert Trigger Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a plate trigger Pushover/Gotify/ntfy notifications by carrying a tag (default name `"alert"`, configurable), as a second, independent way to opt a plate into alerting alongside the existing per-plate `plate_notifications` table.

**Architecture:** Add a `notifications.alertTagName` setting (default `"alert"`) to the existing `lib/settings.js` config system, exposed via one new field on the Settings page's General section. Extend `checkPlateForNotification()` in `lib/db.js` — the single shared gate already called once per plate read in `app/api/plate-reads/route.js`, driving Pushover+Gotify+ntfy together — with a single SQL query that returns true if the plate has an enabled `plate_notifications` row OR carries a tag matching the configured name (case-insensitive), via `plate_tags`/`tags`.

**Tech Stack:** Next.js App Router (React Server Components + Server Actions), `pg` (node-postgres) raw SQL via `lib/db.js`, `js-yaml`-backed settings file at `config/settings.yaml`, `node:test` for the project's existing unit tests (`npm test` runs `node --test lib/*.test.mjs`).

## Global Constraints

- Default tag name is exactly `"alert"` (lowercase) when `notifications.alertTagName` is absent from `settings.yaml`.
- Tag-name matching is case-insensitive: a tag named `"Alert"` must match a configured name of `"alert"`.
- This is additive only: a plate with an enabled `plate_notifications` row must keep notifying exactly as it does today, regardless of tags. A plate tagged with the alert tag must notify even with no `plate_notifications` row at all. A plate with neither must not notify.
- Applies to Pushover, Gotify, and ntfy — the three channels that already share this one gate in `route.js`. Do not touch MQTT's separate `checkPlateForMqttNotification`/`mqttnotifications` path.
- No new database table. No new tag-assignment UI — tagging a plate already works today via the existing `tagPlate`/`untagPlate` server actions, wired into `components/KnownPlatesTable.jsx`, `components/PlateTableWrapper.jsx`, `components/PlateTableClient.jsx`, and `components/plateDbTable.jsx`.
- This codebase has no automated tests that touch a live Postgres connection (confirmed: `lib/auth.test.mjs`, `lib/backupService.test.mjs`, `lib/notifications.test.mjs` are all pure-function, no-I/O tests; `npm test` is `node --test lib/*.test.mjs`). Do not introduce new DB-test infrastructure (test containers, fixtures, teardown) for this feature — out of proportion to the change and inconsistent with how every other DB-touching function in this codebase is verified (manually). Manual verification steps are specified in Task 2 and Task 4 instead.

---

### Task 1: Add the `alertTagName` setting

**Files:**
- Modify: `lib/settings.js` (4 edits: `DEFAULT_CONFIG.notifications`, `getInitialEnvConfig()`'s `notifications` block, `getConfig()`'s `finalConfig.notifications` merge, `saveConfig()`'s `configToSave.notifications` merge)

**Interfaces:**
- Produces: `config.notifications.alertTagName` (string), readable anywhere via `const config = await getConfig()`. Defaults to `"alert"` when `settings.yaml` doesn't set it. Round-trips through `saveConfig()` the same way `notifications.pushover`/`gotify`/`ntfy` already do.

This codebase has no test file for `lib/settings.js` today (checked: `ls lib/*.test.mjs` lists only `auth.test.mjs`, `backupService.test.mjs`, `notifications.test.mjs`) even though `DEFAULT_CONFIG` already has many fields. This task follows that existing precedent and does not add one — correctness here is config-shape plumbing (object literal merging), verified manually in Task 3 when the Settings UI actually reads and writes it end-to-end through a real `settings.yaml` file.

- [ ] **Step 1: Add the default.** In `lib/settings.js`, inside `DEFAULT_CONFIG.notifications` (currently lines 24-45, containing `pushover`, `gotify`, `ntfy` sub-objects), add a sibling key:

```javascript
  notifications: {
    pushover: {
      enabled: false,
      app_token: "",
      user_key: "",
      priority: 1,
      sound: "pushover", // Default Pushover sound
      title: "ALPR Alert",
    },
    gotify: {
      enabled: false,
      server_url: "",
      app_token: "",
      priority: 5,
    },
    ntfy: {
      enabled: false,
      server_url: "https://ntfy.sh",
      topic: "",
      auth_token: "",
    },
    alertTagName: "alert",
  },
```

- [ ] **Step 2: Add it to the first-boot env-config bootstrap.** In `getInitialEnvConfig()`, inside its returned `notifications` object (currently containing `pushover`, `gotify`, `ntfy` sub-objects, ending around line 132), add a sibling key after the `ntfy` block:

```javascript
      ntfy: {
        enabled: process.env.NTFY_ENABLED === "true",
        server_url:
          process.env.NTFY_SERVER_URL ||
          DEFAULT_CONFIG.notifications.ntfy.server_url,
        topic: process.env.NTFY_TOPIC || DEFAULT_CONFIG.notifications.ntfy.topic,
        auth_token:
          process.env.NTFY_AUTH_TOKEN ||
          DEFAULT_CONFIG.notifications.ntfy.auth_token,
      },
      alertTagName:
        process.env.ALERT_TAG_NAME || DEFAULT_CONFIG.notifications.alertTagName,
    },
```

(This is the `notifications` object inside `getInitialEnvConfig()`'s return value — the one that currently ends its `ntfy` block then closes with `},` before `homeassistant:`. Add the new `alertTagName` line right after that closing `},` for `ntfy`, still inside `notifications: { ... }`.)

- [ ] **Step 3: Add it to `getConfig()`'s merge.** In `getConfig()`, inside the `finalConfig.notifications` object (currently merging `pushover`, `gotify`, `ntfy` each as `{ ...DEFAULT_CONFIG.notifications.X, ...fileConfig.notifications?.X }`), add a sibling line:

```javascript
      notifications: {
        pushover: {
          ...DEFAULT_CONFIG.notifications.pushover,
          ...fileConfig.notifications?.pushover,
        },
        gotify: {
          ...DEFAULT_CONFIG.notifications.gotify,
          ...fileConfig.notifications?.gotify,
        },
        ntfy: {
          ...DEFAULT_CONFIG.notifications.ntfy,
          ...fileConfig.notifications?.ntfy,
        },
        alertTagName:
          fileConfig.notifications?.alertTagName ??
          DEFAULT_CONFIG.notifications.alertTagName,
      },
```

- [ ] **Step 4: Add it to `saveConfig()`'s merge.** In `saveConfig()`, inside the `configToSave.notifications` object (same `pushover`/`gotify`/`ntfy` shape as Step 3, but merging `newConfig` instead of `fileConfig`), add a sibling line:

```javascript
      notifications: {
        pushover: {
          ...DEFAULT_CONFIG.notifications.pushover,
          ...newConfig.notifications?.pushover,
        },
        gotify: {
          ...DEFAULT_CONFIG.notifications.gotify,
          ...newConfig.notifications?.gotify,
        },
        ntfy: {
          ...DEFAULT_CONFIG.notifications.ntfy,
          ...newConfig.notifications?.ntfy,
        },
        alertTagName:
          newConfig.notifications?.alertTagName ??
          DEFAULT_CONFIG.notifications.alertTagName,
      },
```

- [ ] **Step 5: Sanity-check by eye** that `DEFAULT_CONFIG.notifications.alertTagName`, `getInitialEnvConfig().notifications.alertTagName`, `getConfig()`'s merge, and `saveConfig()`'s merge all reference the exact same key name (`alertTagName`) and the same default source (`DEFAULT_CONFIG.notifications.alertTagName`, literal `"alert"`). A mismatched key name here (e.g. `alert_tag_name` in one spot) would silently break the round-trip — there is no test to catch it, so re-read all four edits side by side before moving on.

- [ ] **Step 6: Commit.**

```bash
git add lib/settings.js
git commit -m "feat: add configurable alertTagName notification setting, defaults to 'alert'"
```

---

### Task 2: Extend `checkPlateForNotification` to also match the alert tag

**Files:**
- Modify: `lib/db.js:473-481` (the `checkPlateForNotification` function)
- Modify: `app/api/plate-reads/route.js` (the one call site, plus hoisting a `getConfig()` call)

**Interfaces:**
- Consumes: `config.notifications.alertTagName` from Task 1.
- Produces: `checkPlateForNotification(plateNumber, alertTagName)` — returns a boolean (`true`/`false`), replacing the old `checkPlateForNotification(plateNumber)` which returned a DB row or `undefined`. Confirmed via `grep -rn "checkPlateForNotification" --include="*.js" .` that `app/api/plate-reads/route.js:260` is the only caller in the whole codebase, so this signature change is safe to make without a compatibility shim.

- [ ] **Step 1: Read the current implementation.** Current `checkPlateForNotification` in `lib/db.js` (around line 473):

```javascript
export async function checkPlateForNotification(plateNumber) {
  const result = await pool.query(
    "SELECT * FROM plate_notifications WHERE plate_number = $1 AND enabled = true",
    [plateNumber]
  );
  return result.rows[0];
}
```

(Open the file and confirm the exact surrounding code/imports — the `pool` variable name and query style — matches this before editing; this plan transcribes it from a prior read, not a live one at implementation time.)

- [ ] **Step 2: Replace it with a single boolean-returning query.** The two relevant tables: `plate_notifications(id, plate_number, enabled, created_at, updated_at, priority)` and, for the tag path, `plate_tags(plate_number, tag_id, created_at)` joined to `tags(id, name, color, created_at)`.

```javascript
export async function checkPlateForNotification(plateNumber, alertTagName) {
  const result = await pool.query(
    `SELECT
       EXISTS (
         SELECT 1 FROM plate_notifications
         WHERE plate_number = $1 AND enabled = true
       )
       OR EXISTS (
         SELECT 1 FROM plate_tags pt
         JOIN tags t ON pt.tag_id = t.id
         WHERE pt.plate_number = $1 AND LOWER(t.name) = LOWER($2)
       ) AS should_notify`,
    [plateNumber, alertTagName]
  );
  return result.rows[0].should_notify;
}
```

- [ ] **Step 3: Update the call site in `app/api/plate-reads/route.js`.** Find the `for (const plateData of plates)` loop (around line 254-276 today):

```javascript
    for (const plateData of plates) {
      // Check notifications
      const shouldNotify = await checkPlateForNotification(
        plateData.plate_number
      );
      if (shouldNotify) {
        const notificationConfig = await getConfig();
        const notificationSenders = [
          notificationConfig.notifications?.pushover?.enabled &&
            sendPushoverNotification(plateData.plate_number, null, data.Image),
          notificationConfig.notifications?.gotify?.enabled &&
            sendGotifyNotification(plateData.plate_number, null, data.Image),
          notificationConfig.notifications?.ntfy?.enabled &&
            sendNtfyNotification(plateData.plate_number, null, data.Image),
        ].filter(Boolean);

        await Promise.allSettled(notificationSenders);
      }
```

Replace it with (hoisting the single `getConfig()` call above the loop so `alertTagName` is available at the check itself, instead of fetching config again inside the `if` block on every notifying plate):

```javascript
    const notificationConfig = await getConfig();

    for (const plateData of plates) {
      // Check notifications
      const shouldNotify = await checkPlateForNotification(
        plateData.plate_number,
        notificationConfig.notifications?.alertTagName
      );
      if (shouldNotify) {
        const notificationSenders = [
          notificationConfig.notifications?.pushover?.enabled &&
            sendPushoverNotification(plateData.plate_number, null, data.Image),
          notificationConfig.notifications?.gotify?.enabled &&
            sendGotifyNotification(plateData.plate_number, null, data.Image),
          notificationConfig.notifications?.ntfy?.enabled &&
            sendNtfyNotification(plateData.plate_number, null, data.Image),
        ].filter(Boolean);

        await Promise.allSettled(notificationSenders);
      }
```

Double-check that no other code between the old `const notificationConfig = await getConfig();` location (inside the `if`) and the new hoisted location depends on `notificationConfig` not existing yet — there is a second, unrelated `const config = await getConfig();` later in the same file (around line 388, used for `cleanupOldRecords`/`fileStorage.cleanupOldFiles`, outside this loop, using the variable name `config` not `notificationConfig`) — leave that one untouched, it's a different call for a different purpose further down the function.

- [ ] **Step 4: Manually verify against a real database**, since this codebase has no automated DB-test harness (see Global Constraints). Run these against the dev/staging Postgres instance this app points at (check `config/settings.yaml` or environment for the connection the app is currently using before running):

```bash
psql "$DATABASE_URL" -c "
  -- pick or create a throwaway plate for this check; replace TESTPLATE1 below
  DELETE FROM plate_notifications WHERE plate_number = 'TESTPLATE1';
  DELETE FROM plate_tags WHERE plate_number = 'TESTPLATE1';

  -- case A: neither condition -> expect false
  SELECT
    EXISTS (SELECT 1 FROM plate_notifications WHERE plate_number = 'TESTPLATE1' AND enabled = true)
    OR EXISTS (
      SELECT 1 FROM plate_tags pt JOIN tags t ON pt.tag_id = t.id
      WHERE pt.plate_number = 'TESTPLATE1' AND LOWER(t.name) = LOWER('alert')
    ) AS should_notify;
"
```

Expected: `should_notify = f`.

```bash
psql "$DATABASE_URL" -c "
  INSERT INTO plate_notifications (plate_number, enabled) VALUES ('TESTPLATE1', true);
  SELECT
    EXISTS (SELECT 1 FROM plate_notifications WHERE plate_number = 'TESTPLATE1' AND enabled = true)
    OR EXISTS (
      SELECT 1 FROM plate_tags pt JOIN tags t ON pt.tag_id = t.id
      WHERE pt.plate_number = 'TESTPLATE1' AND LOWER(t.name) = LOWER('alert')
    ) AS should_notify;
  DELETE FROM plate_notifications WHERE plate_number = 'TESTPLATE1';
"
```

Expected: `should_notify = t` (case B: enabled row only).

```bash
psql "$DATABASE_URL" -c "
  INSERT INTO tags (name, color) VALUES ('Alert', '#ff0000') ON CONFLICT (name) DO NOTHING;
  INSERT INTO plate_tags (plate_number, tag_id)
    SELECT 'TESTPLATE1', id FROM tags WHERE name = 'Alert';
  SELECT
    EXISTS (SELECT 1 FROM plate_notifications WHERE plate_number = 'TESTPLATE1' AND enabled = true)
    OR EXISTS (
      SELECT 1 FROM plate_tags pt JOIN tags t ON pt.tag_id = t.id
      WHERE pt.plate_number = 'TESTPLATE1' AND LOWER(t.name) = LOWER('alert')
    ) AS should_notify;
"
```

Expected: `should_notify = t` (case C: tag-only, case-insensitive match against a tag literally named `Alert`, confirming case B's matching logic also covers case D — case-insensitivity — in the same check).

```bash
psql "$DATABASE_URL" -c "
  -- cleanup
  DELETE FROM plate_tags WHERE plate_number = 'TESTPLATE1';
  DELETE FROM tags WHERE name = 'Alert';
"
```

- [ ] **Step 5: Commit.**

```bash
git add lib/db.js app/api/plate-reads/route.js
git commit -m "feat: let a configurable tag trigger push notifications alongside the existing per-plate toggle"
```

---

### Task 3: Add the `alertTagName` field to the Settings UI

**Files:**
- Modify: `app/settings/SettingsForm.jsx`
- Modify: `app/actions.js:796` (the `updateSettings` function)

**Interfaces:**
- Consumes: `config.notifications.alertTagName` from Task 1, rendered as `initialSettings.notifications?.alertTagName` (this file already receives the full config as `initialSettings` — confirmed by the existing `initialSettings.notifications?.pushover?.title` pattern at line 475).
- Produces: a new input the General section's save flow persists via `updateSettings()` into `config.notifications.alertTagName`.

This codebase's Settings page is NOT one combined "notifications" section — `Push Notifications` (Pushover), `Gotify`, and `ntfy` are three separate sidebar sections (`navigationSections`, lines 63-86), each independently submitted via `handleSettingsSubmit`'s `switch (activeSection)` (lines 102-182) and independently merged server-side in `updateSettings()` (`app/actions.js:796`). Since `alertTagName` applies across all three channels, putting it in any one of those three tabs would be misleading and risks a three-way save race if a user edited it from multiple tabs. Instead, this task adds it to the **General** section (`id: "general"`), which already holds other cross-cutting, non-channel-specific settings (`maxRecords`, `retention`, `ignoreNonPlate`, `timeFormat`).

- [ ] **Step 1: Find the General section's JSX.** Open `app/settings/SettingsForm.jsx` and locate the block that renders when `activeSection === "general"` (it renders the `maxRecords`/`retention`/`ignoreNonPlate`/`timeFormat` fields — search for `initialSettings.general?.maxRecords` to find it). Note the exact `Label`/`Input` wrapper markup used there (e.g. `<div className="space-y-2">` wrapping a `<Label>` and an `<Input>`, matching the style already shown at lines 468-484 for `pushoverTitle`) so the new field matches established formatting.

- [ ] **Step 2: Add the field.** Inside that General section's JSX, add a new field (placed after the existing general fields, before the section ends):

```jsx
          <div className="space-y-2">
            <Label htmlFor="alertTagName" className="text-sm font-medium">
              Alert Tag Name
            </Label>
            <Input
              id="alertTagName"
              name="alertTagName"
              defaultValue={initialSettings.notifications?.alertTagName}
              placeholder="alert"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck="false"
              data-form-type="other"
              {...{ "data-lpignore": "true" }}
            />
            <p className="text-sm text-muted-foreground">
              Plates tagged with this name also trigger notifications on all
              enabled channels below (Pushover, Gotify, ntfy), in addition to
              the per-plate Notifications list.
            </p>
          </div>
```

- [ ] **Step 3: Wire it into `handleSettingsSubmit`'s `"general"` case.** In the `switch (activeSection)` block (around line 109-115 today):

```javascript
      case "general":
        newFormData.append("maxRecords", formData.get("maxRecords"));
        newFormData.append("retention", formData.get("retention"));
        newFormData.append("ignoreNonPlate", formData.get("ignoreNonPlate"));
        newFormData.append("timeFormat", Number(formData.get("timeFormat")));
        break;
```

Add one line:

```javascript
      case "general":
        newFormData.append("maxRecords", formData.get("maxRecords"));
        newFormData.append("retention", formData.get("retention"));
        newFormData.append("ignoreNonPlate", formData.get("ignoreNonPlate"));
        newFormData.append("timeFormat", Number(formData.get("timeFormat")));
        newFormData.append("alertTagName", formData.get("alertTagName"));
        break;
```

- [ ] **Step 4: Wire it into `updateSettings()` in `app/actions.js`.** The General section's fields are currently merged into `newConfig.general` under this gate (around line 805-819):

```javascript
    if (updateIfExists("maxRecords") || updateIfExists("ignoreNonPlate")) {
      newConfig.general = {
        ...currentConfig.general,
        maxRecords: formData.get("maxRecords")
          ? parseInt(formData.get("maxRecords"))
          : currentConfig.general.maxRecords,
        retention: formData.get("retention")
          ? parseInt(formData.get("retention"))
          : currentConfig.general.retention,
        ignoreNonPlate: formData.get("ignoreNonPlate") === "true",
        timeFormat: formData.get("timeFormat")
          ? parseInt(formData.get("timeFormat"))
          : currentConfig.general.timeFormat,
      };
    }
```

`alertTagName` belongs under `newConfig.notifications`, not `newConfig.general` (it's a `notifications.*` setting per Task 1), so add a separate gated block right after it, matching the style of the existing `pushoverEnabled`/`gotifyEnabled`/`ntfyEnabled` blocks further down the same function:

```javascript
    if (updateIfExists("alertTagName")) {
      newConfig.notifications = {
        ...currentConfig.notifications,
        alertTagName:
          formData.get("alertTagName") || currentConfig.notifications.alertTagName,
      };
    }
```

Place this block anywhere after the `maxRecords`/`ignoreNonPlate` block and before the `pushoverEnabled` block (order among these independent `if` blocks doesn't matter — each reads from `currentConfig` and writes its own key — but keeping it near the General block it's submitted alongside makes the file easier to follow).

- [ ] **Step 5: Manually verify.** This form has no automated tests today (confirmed: no `SettingsForm.test.*` file exists), consistent with Task 1's precedent. Start the app locally (`npm run dev` or the project's existing dev command), navigate to Settings → General, confirm the new "Alert Tag Name" field shows `alert` as its placeholder/default when `config/settings.yaml` has no `notifications.alertTagName` key yet. Change it to a test value (e.g. `watchlist`), save, and confirm:
  - `config/settings.yaml` on disk now has `notifications.alertTagName: watchlist`.
  - Other `notifications.*` values (e.g. `pushover.enabled`) are unchanged in the file — the `...currentConfig.notifications` spread in Step 4 must not have clobbered sibling keys.
  - Reloading the Settings page shows `watchlist` as the field's value (round-trip through `getConfig()`).
  - Change it back to `alert` (or leave as desired) before moving on.

- [ ] **Step 6: Commit.**

```bash
git add app/settings/SettingsForm.jsx app/actions.js
git commit -m "feat: add alert-tag-name field to Settings General section"
```

---

### Task 4: Manual end-to-end verification against a real deployment

Not a code task — run once Tasks 1-3 are merged and deployed to the environment you test against:

- [ ] Confirm (or create, via the existing "Add Tag" button on the tag management page) a tag named `alert`.
- [ ] Pick a real plate number in the system that currently has no enabled row in the Notifications page. Tag it with `alert` using the existing tag action on one of the plate tables (Known Plates or the main plate database view).
- [ ] Trigger or wait for a real plate read for that plate number.
- [ ] Confirm Pushover/Gotify/ntfy (whichever are enabled in Settings) fire for that read.
- [ ] Remove the `alert` tag from that plate. Confirm a subsequent read for the same plate does NOT notify (given it still has no enabled Notifications-page row).
- [ ] Pick a different plate, give it an enabled row on the existing Notifications page (no `alert` tag). Confirm a read still notifies — regression check that the pre-existing mechanism is unaffected.
- [ ] If you changed `Alert Tag Name` away from `alert` in Settings during Task 3's manual check, repeat the first three checks above using that custom name instead, to confirm the configured value (not just the hardcoded default) is actually what's being matched.
