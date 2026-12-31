# ALPR-Database Fork: Alerting, Backups, Tags Fix — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Gotify/ntfy notification channels, an in-app backup export + scheduler wired into the homelab's Borg pipeline, and a migration fixing upstream issue #78 ("Cannot create tags"), on top of the `marcmcmillin/ALPR-Database` fork of `algertc/ALPR-Database`.

**Architecture:** Three independent additions to an existing Next.js/Postgres/Docker app: (1) two new notification-sender functions mirroring the existing Pushover pattern, fanned out from the same dispatch site; (2) a `pg_dump` + storage-tar backup routine exposed via an API route and a Settings button, plus a daily scheduled run wired through the app's existing lazy-init pattern; (3) an idempotent SQL migration appended to the project's existing `migrations.sql`.

**Tech Stack:** Next.js (App Router), Postgres 13, `pg` driver, Docker/Docker Compose, plain `node:test` for unit tests (no test framework exists in the upstream project; introducing one is out of scope).

## Global Constraints

- Repo: fork `marcmcmillin/ALPR-Database`, cloned at `/project/src/alpr-database-fork`. Work as ordinary commits on top of the forked `main` — not a rebase-locked branch.
- No automated test framework exists upstream. Use Node's built-in `node --test` (zero new dependencies) for pure-logic units only; everything that needs Postgres/Docker/a running app uses explicit manual verification commands instead of a mocked unit test.
- Settings are persisted to `config/settings.yaml` via `lib/settings.js`. Any new config block must be added in **four** places in that file: `DEFAULT_CONFIG`, `getInitialEnvConfig()`, `getConfig()`'s merge, and `saveConfig()`'s merge — missing any one silently drops the field.
- Schema changes follow the project's existing idempotent pattern in `migrations.sql` (`CREATE ... IF NOT EXISTS`, `DO $$ ... END $$;`), applied automatically by `docker-compose.yml`'s `db` service on container start via `psql -f /migrations.sql`.
- Do not touch the live production instance (`192.168.42.29:3000`, currently fed real Blue Iris alerts) until Task 7's manual verification passes. Develop and test against a separate Docker Compose stack.
- `lib/cleanupService.js` is dead code — it imports `@/lib/config`, which does not exist, and is never imported anywhere. Do not use it as a pattern for the backup scheduler. The real "run this once, guarded, on first real request" pattern is `app/api/_startup.js`'s `ensureInitialized()`, which IS wired in (called from `app/api/verify-key/route.js`).

---

### Task 1: Fix tags.id sequence + plate_tags unique constraint (upstream issue #78)

**Files:**
- Modify: `migrations.sql` (append)

**Interfaces:**
- Produces: `tags.id` gets a default from a new `tags_id_seq` sequence; `plate_tags` gets a `UNIQUE (plate_number, tag_id)` constraint named `plate_tags_unique`. Nothing else in the codebase references these by name, so no other task depends on this one.

- [ ] **Step 1: Append the migration to `migrations.sql`**

Add this block at the end of the file:

```sql
-- Fix upstream issue #78 "Cannot create tags": tags.id has no default/sequence,
-- so inserts that don't explicitly supply an id fail with
-- `null value in column "id"`.
CREATE SEQUENCE IF NOT EXISTS tags_id_seq OWNED BY tags.id;
SELECT setval('tags_id_seq', COALESCE((SELECT MAX(id) FROM tags), 0) + 1, false);
ALTER TABLE tags ALTER COLUMN id SET DEFAULT nextval('tags_id_seq');

-- Fix upstream issue #78 part 2: plate_tags has no unique constraint matching
-- the app's `INSERT ... ON CONFLICT (plate_number, tag_id) DO NOTHING` query,
-- so that insert fails with "no unique or exclusion constraint matching the
-- ON CONFLICT specification".
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'plate_tags_unique'
    ) THEN
        ALTER TABLE plate_tags ADD CONSTRAINT plate_tags_unique UNIQUE (plate_number, tag_id);
    END IF;
END $$;
```

- [ ] **Step 2: Stand up a scratch Postgres container and apply schema + migrations**

```bash
docker run -d --name alpr-test-db -e POSTGRES_PASSWORD=password -p 15432:5432 postgres:13
sleep 5
PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -f schema.sql
PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -f migrations.sql
```

Expected: both commands exit 0 with no errors.

- [ ] **Step 3: Verify the fix against the two original failure modes**

```bash
PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -c \
  "INSERT INTO tags (name) VALUES ('test-tag') RETURNING id;"

PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -c \
  "INSERT INTO plate_tags (plate_number, tag_id) VALUES ('ABC123', 1) ON CONFLICT (plate_number, tag_id) DO NOTHING;
   INSERT INTO plate_tags (plate_number, tag_id) VALUES ('ABC123', 1) ON CONFLICT (plate_number, tag_id) DO NOTHING;
   SELECT COUNT(*) FROM plate_tags WHERE plate_number = 'ABC123';"
```

Expected: the first command returns a generated `id` (e.g. `1`) with no "null value in column" error. The second returns `count = 1` (the duplicate insert was silently ignored, not errored).

- [ ] **Step 4: Verify the migration is safe to re-run (idempotency)**

```bash
PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -f migrations.sql
```

Expected: exits 0 with no errors — this is the same command Docker Compose runs on every container start, so it must tolerate running against an already-migrated database.

- [ ] **Step 5: Clean up the scratch container**

```bash
docker rm -f alpr-test-db
```

- [ ] **Step 6: Commit**

```bash
git add migrations.sql
git commit -m "fix: add tags.id sequence and plate_tags unique constraint (#78)"
```

---

### Task 2: Add Gotify + ntfy notification functions and settings schema

**Files:**
- Modify: `lib/settings.js`
- Modify: `lib/notifications.js`
- Modify: `package.json` (add `test` script)
- Create: `lib/notifications.test.mjs`

**Interfaces:**
- Consumes: `getConfig()` from `lib/settings.js`, extended with `config.notifications.gotify = { enabled, server_url, app_token, priority }` and `config.notifications.ntfy = { enabled, server_url, topic, auth_token }`.
- Produces: `buildGotifyPayload(plateNumber, config, customMessage = null)` → `{ title, message, priority }`. `buildNtfyRequest(plateNumber, config, customMessage = null)` → `{ headers, body }`. `sendGotifyNotification(plateNumber, customMessage = null, imageData = null)` and `sendNtfyNotification(plateNumber, customMessage = null, imageData = null)`, both returning `{ success: true, data }` or `{ success: false, error }` — the same shape as the existing `sendPushoverNotification`. `imageData` is accepted for call-site symmetry with `sendPushoverNotification` but intentionally unused this round (no image attachment for Gotify/ntfy yet — YAGNI).

- [ ] **Step 1: Add the `test` script to `package.json`**

In the `"scripts"` block, add:

```json
    "test": "node --test lib/*.test.mjs"
```

- [ ] **Step 2: Write the failing tests**

Create `lib/notifications.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { buildGotifyPayload, buildNtfyRequest } from "./notifications.js";

test("buildGotifyPayload uses default plate-detected message and priority", () => {
  const payload = buildGotifyPayload("ABC123", { priority: 5 });
  assert.equal(payload.title, "ABC123 Detected");
  assert.match(payload.message, /ABC123/);
  assert.equal(payload.priority, 5);
});

test("buildGotifyPayload uses custom message and test title when provided", () => {
  const payload = buildGotifyPayload("ABC123", { priority: 5 }, "custom test message");
  assert.equal(payload.title, "ALPR Test Notification");
  assert.equal(payload.message, "custom test message");
});

test("buildNtfyRequest omits Authorization header when no auth_token is set", () => {
  const { headers, body } = buildNtfyRequest("XYZ789", {
    server_url: "https://ntfy.sh",
    topic: "alpr",
  });
  assert.equal(headers.Authorization, undefined);
  assert.equal(headers.Title, "XYZ789 Detected");
  assert.match(body, /XYZ789/);
});

test("buildNtfyRequest adds a Bearer Authorization header when auth_token is set", () => {
  const { headers } = buildNtfyRequest("XYZ789", { auth_token: "secret123" });
  assert.equal(headers.Authorization, "Bearer secret123");
});
```

- [ ] **Step 3: Run the tests and confirm they fail**

```bash
node --test lib/notifications.test.mjs
```

Expected: FAIL — `buildGotifyPayload`/`buildNtfyRequest` are not exported yet (import error / undefined is not a function).

- [ ] **Step 4: Extend `lib/settings.js`'s notification schema**

In `DEFAULT_CONFIG`, change:

```js
  notifications: {
    pushover: {
      enabled: false,
      app_token: "",
      user_key: "",
      priority: 1,
      sound: "pushover", // Default Pushover sound
      title: "ALPR Alert",
    },
  },
```

to:

```js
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
  },
```

In `getInitialEnvConfig()`, change:

```js
    notifications: {
      pushover: {
        enabled: process.env.PUSHOVER_ENABLED === "true",
        app_token:
          process.env.PUSHOVER_APP_TOKEN ||
          DEFAULT_CONFIG.notifications.pushover.app_token,
        user_key:
          process.env.PUSHOVER_USER_KEY ||
          DEFAULT_CONFIG.notifications.pushover.user_key,
        priority: process.env.PUSHOVER_PRIORITY
          ? parseInt(process.env.PUSHOVER_PRIORITY)
          : DEFAULT_CONFIG.notifications.pushover.priority,
        sound:
          process.env.PUSHOVER_SOUND ||
          DEFAULT_CONFIG.notifications.pushover.sound,
        title:
          process.env.PUSHOVER_TITLE ||
          DEFAULT_CONFIG.notifications.pushover.title,
      },
    },
```

to:

```js
    notifications: {
      pushover: {
        enabled: process.env.PUSHOVER_ENABLED === "true",
        app_token:
          process.env.PUSHOVER_APP_TOKEN ||
          DEFAULT_CONFIG.notifications.pushover.app_token,
        user_key:
          process.env.PUSHOVER_USER_KEY ||
          DEFAULT_CONFIG.notifications.pushover.user_key,
        priority: process.env.PUSHOVER_PRIORITY
          ? parseInt(process.env.PUSHOVER_PRIORITY)
          : DEFAULT_CONFIG.notifications.pushover.priority,
        sound:
          process.env.PUSHOVER_SOUND ||
          DEFAULT_CONFIG.notifications.pushover.sound,
        title:
          process.env.PUSHOVER_TITLE ||
          DEFAULT_CONFIG.notifications.pushover.title,
      },
      gotify: {
        enabled: process.env.GOTIFY_ENABLED === "true",
        server_url:
          process.env.GOTIFY_SERVER_URL ||
          DEFAULT_CONFIG.notifications.gotify.server_url,
        app_token:
          process.env.GOTIFY_APP_TOKEN ||
          DEFAULT_CONFIG.notifications.gotify.app_token,
        priority: process.env.GOTIFY_PRIORITY
          ? parseInt(process.env.GOTIFY_PRIORITY)
          : DEFAULT_CONFIG.notifications.gotify.priority,
      },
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
    },
```

In `getConfig()`, change:

```js
      notifications: {
        pushover: {
          ...DEFAULT_CONFIG.notifications.pushover,
          ...fileConfig.notifications?.pushover,
        },
      },
```

to:

```js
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
      },
```

In `saveConfig()`, change:

```js
      notifications: {
        pushover: {
          ...DEFAULT_CONFIG.notifications.pushover,
          ...newConfig.notifications?.pushover,
        },
      },
```

to:

```js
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
      },
```

- [ ] **Step 5: Add the Gotify and ntfy functions to `lib/notifications.js`**

Add after the existing `validatePushoverConfig` function, at the end of the file:

```js
export function buildGotifyPayload(plateNumber, config, customMessage = null) {
  const message = customMessage || `🚗 Plate ${plateNumber} Detected\n`;
  const title = customMessage ? "ALPR Test Notification" : `${plateNumber} Detected`;
  return {
    title,
    message,
    priority: config.priority || 5,
  };
}

let gotifyConfigCache = null;
let gotifyConfigLastLoaded = 0;

async function getGotifyConfig() {
  if (!gotifyConfigCache || Date.now() - gotifyConfigLastLoaded > CONFIG_CACHE_TTL) {
    const config = await getConfig();
    gotifyConfigCache = config.notifications?.gotify;
    gotifyConfigLastLoaded = Date.now();
  }

  if (!gotifyConfigCache?.enabled) {
    throw new Error("Gotify notifications are not enabled");
  }

  if (!gotifyConfigCache?.server_url || !gotifyConfigCache?.app_token) {
    throw new Error("Gotify configuration is missing or incomplete");
  }

  return gotifyConfigCache;
}

export async function sendGotifyNotification(
  plateNumber,
  customMessage = null,
  imageData = null
) {
  try {
    const config = await getGotifyConfig();

    if (!plateNumber) {
      throw new Error("Plate number is required");
    }

    const payload = buildGotifyPayload(plateNumber, config, customMessage);
    const url = `${config.server_url.replace(/\/$/, "")}/message?token=${config.app_token}`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Gotify API error: ${errorText}`);
    }

    const result = await response.json();
    return { success: true, data: result };
  } catch (error) {
    console.error("Gotify notification error:", error);
    return {
      success: false,
      error: error.message || "Failed to send Gotify notification",
    };
  }
}

export function buildNtfyRequest(plateNumber, config, customMessage = null) {
  const message = customMessage || `Plate ${plateNumber} Detected`;
  const title = customMessage ? "ALPR Test Notification" : `${plateNumber} Detected`;
  const headers = {
    "Content-Type": "text/plain",
    Title: title,
    Tags: "car",
  };
  if (config.auth_token) {
    headers.Authorization = `Bearer ${config.auth_token}`;
  }
  return { headers, body: message };
}

let ntfyConfigCache = null;
let ntfyConfigLastLoaded = 0;

async function getNtfyConfig() {
  if (!ntfyConfigCache || Date.now() - ntfyConfigLastLoaded > CONFIG_CACHE_TTL) {
    const config = await getConfig();
    ntfyConfigCache = config.notifications?.ntfy;
    ntfyConfigLastLoaded = Date.now();
  }

  if (!ntfyConfigCache?.enabled) {
    throw new Error("ntfy notifications are not enabled");
  }

  if (!ntfyConfigCache?.server_url || !ntfyConfigCache?.topic) {
    throw new Error("ntfy configuration is missing or incomplete");
  }

  return ntfyConfigCache;
}

export async function sendNtfyNotification(
  plateNumber,
  customMessage = null,
  imageData = null
) {
  try {
    const config = await getNtfyConfig();

    if (!plateNumber) {
      throw new Error("Plate number is required");
    }

    const { headers, body } = buildNtfyRequest(plateNumber, config, customMessage);
    const url = `${config.server_url.replace(/\/$/, "")}/${config.topic}`;

    const response = await fetch(url, { method: "POST", headers, body });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`ntfy API error: ${errorText}`);
    }

    const result = await response.json();
    return { success: true, data: result };
  } catch (error) {
    console.error("ntfy notification error:", error);
    return {
      success: false,
      error: error.message || "Failed to send ntfy notification",
    };
  }
}
```

- [ ] **Step 6: Run the tests and confirm they pass**

```bash
node --test lib/notifications.test.mjs
```

Expected: PASS, 4 tests.

- [ ] **Step 7: Commit**

```bash
git add lib/settings.js lib/notifications.js lib/notifications.test.mjs package.json
git commit -m "feat: add Gotify and ntfy notification senders"
```

---

### Task 3: Wire Gotify/ntfy into the Settings UI, server action, and test route

**Files:**
- Modify: `app/actions.js:810-874` (the `updateSettings` function's `pushoverEnabled` block)
- Modify: `app/settings/SettingsForm.jsx` (nav, `handleSettingsSubmit`, `renderPushSection`)
- Modify: `app/api/notifications/test/route.js`

**Interfaces:**
- Consumes: `sendGotifyNotification`, `sendNtfyNotification` from Task 2; `config.notifications.gotify`/`config.notifications.ntfy` schema from Task 2.
- Produces: the Settings "Push Notifications" page (renamed "Notifications" in its heading) has working Gotify and ntfy config forms, each independently testable from the UI, that persist through `updateSettings`.

- [ ] **Step 1: Extend `updateSettings` in `app/actions.js`**

After the existing `if (updateIfExists("pushoverEnabled")) { ... }` block (ends around line 874), add:

```js
    if (updateIfExists("gotifyEnabled")) {
      newConfig.notifications = {
        ...currentConfig.notifications,
        gotify: {
          ...currentConfig.notifications?.gotify,
          enabled: formData.get("gotifyEnabled") === "true",
          server_url:
            formData.get("gotifyServerUrl") ??
            currentConfig.notifications?.gotify?.server_url,
          app_token:
            formData.get("gotifyAppToken") === "••••••••"
              ? currentConfig.notifications?.gotify?.app_token
              : formData.get("gotifyAppToken") ??
                currentConfig.notifications?.gotify?.app_token,
          priority: formData.get("gotifyPriority")
            ? parseInt(formData.get("gotifyPriority"))
            : currentConfig.notifications?.gotify?.priority,
        },
      };
    }

    if (updateIfExists("ntfyEnabled")) {
      newConfig.notifications = {
        ...currentConfig.notifications,
        ntfy: {
          ...currentConfig.notifications?.ntfy,
          enabled: formData.get("ntfyEnabled") === "true",
          server_url:
            formData.get("ntfyServerUrl") ??
            currentConfig.notifications?.ntfy?.server_url,
          topic:
            formData.get("ntfyTopic") ?? currentConfig.notifications?.ntfy?.topic,
          auth_token:
            formData.get("ntfyAuthToken") === "••••••••"
              ? currentConfig.notifications?.ntfy?.auth_token
              : formData.get("ntfyAuthToken") ??
                currentConfig.notifications?.ntfy?.auth_token,
        },
      };
    }
```

Note: `newConfig.notifications = { ...currentConfig.notifications, gotify: {...} }` would clobber a `pushover` edit made in the same submission, the same way the existing pushover block would clobber gotify/ntfy — this is pre-existing behavior (each section submits independently per `handleSettingsSubmit`'s per-section `switch`, so in practice only one notifications sub-block is ever present in a given `formData`). Not a new bug introduced here.

- [ ] **Step 2: Extend `handleSettingsSubmit`'s switch in `app/settings/SettingsForm.jsx`**

After the existing `case "push":` block (ends with `newFormData.append("pushoverSound", formData.get("pushoverSound")); break;`), add two new cases:

```js
      case "gotify":
        newFormData.append(
          "gotifyEnabled",
          formData.get("gotifyEnabled") === "on"
        );
        newFormData.append("gotifyServerUrl", formData.get("gotifyServerUrl"));
        newFormData.append("gotifyAppToken", formData.get("gotifyAppToken"));
        newFormData.append("gotifyPriority", formData.get("gotifyPriority"));
        break;
      case "ntfy":
        newFormData.append("ntfyEnabled", formData.get("ntfyEnabled") === "on");
        newFormData.append("ntfyServerUrl", formData.get("ntfyServerUrl"));
        newFormData.append("ntfyTopic", formData.get("ntfyTopic"));
        newFormData.append("ntfyAuthToken", formData.get("ntfyAuthToken"));
        break;
```

- [ ] **Step 3: Add nav entries and render cases**

In `navigationSections`, inside the `"Integrations"` group, after `{ title: "Push Notifications", id: "push", icon: Bell },`, add:

```js
      { title: "Gotify", id: "gotify", icon: Bell },
      { title: "ntfy", id: "ntfy", icon: Bell },
```

In the main render switch (around line 705-715), after `case "push": return renderPushSection();`, add:

```js
      case "gotify":
        return renderGotifySection();
      case "ntfy":
        return renderNtfySection();
```

- [ ] **Step 4: Add `renderGotifySection()` and `renderNtfySection()`**

Immediately after the existing `renderPushSection` function definition, add:

```jsx
  const renderGotifySection = () => (
    <div key="gotify-section" className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-foreground mb-2">
          Gotify Configuration
        </h2>
        <p className="text-muted-foreground">
          Configure Gotify push notifications for plate detection events.
        </p>
      </div>
      <div className="space-y-6">
        <div className="max-w-4xl px-4 border rounded-lg">
          <div className="flex items-center justify-between py-4">
            <div className="space-y-1">
              <Label htmlFor="gotifyEnabled" className="text-sm font-medium">
                Enable Gotify
              </Label>
              <p className="text-sm text-muted-foreground">
                Receive notifications when plates are detected
              </p>
            </div>
            <Switch
              id="gotifyEnabled"
              name="gotifyEnabled"
              defaultChecked={initialSettings.notifications?.gotify?.enabled}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-4xl ml-2">
          <div className="space-y-2">
            <Label htmlFor="gotifyServerUrl" className="text-sm font-medium">
              Server URL
            </Label>
            <Input
              id="gotifyServerUrl"
              name="gotifyServerUrl"
              defaultValue={initialSettings.notifications?.gotify?.server_url}
              placeholder="https://gotify.example.com"
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gotifyAppToken" className="text-sm font-medium">
              Application Token
            </Label>
            <Input
              id="gotifyAppToken"
              name="gotifyAppToken"
              type="token"
              defaultValue={initialSettings.notifications?.gotify?.app_token}
              placeholder="Your Gotify application token"
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gotifyPriority" className="text-sm font-medium">
              Priority (0-10)
            </Label>
            <Input
              id="gotifyPriority"
              name="gotifyPriority"
              type="number"
              min="0"
              max="10"
              defaultValue={initialSettings.notifications?.gotify?.priority}
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
        </div>
      </div>
    </div>
  );

  const renderNtfySection = () => (
    <div key="ntfy-section" className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-foreground mb-2">
          ntfy Configuration
        </h2>
        <p className="text-muted-foreground">
          Configure ntfy push notifications for plate detection events.
        </p>
      </div>
      <div className="space-y-6">
        <div className="max-w-4xl px-4 border rounded-lg">
          <div className="flex items-center justify-between py-4">
            <div className="space-y-1">
              <Label htmlFor="ntfyEnabled" className="text-sm font-medium">
                Enable ntfy
              </Label>
              <p className="text-sm text-muted-foreground">
                Receive notifications when plates are detected
              </p>
            </div>
            <Switch
              id="ntfyEnabled"
              name="ntfyEnabled"
              defaultChecked={initialSettings.notifications?.ntfy?.enabled}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-4xl ml-2">
          <div className="space-y-2">
            <Label htmlFor="ntfyServerUrl" className="text-sm font-medium">
              Server URL
            </Label>
            <Input
              id="ntfyServerUrl"
              name="ntfyServerUrl"
              defaultValue={initialSettings.notifications?.ntfy?.server_url}
              placeholder="https://ntfy.sh"
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ntfyTopic" className="text-sm font-medium">
              Topic
            </Label>
            <Input
              id="ntfyTopic"
              name="ntfyTopic"
              defaultValue={initialSettings.notifications?.ntfy?.topic}
              placeholder="alpr-alerts"
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ntfyAuthToken" className="text-sm font-medium">
              Auth Token (optional)
            </Label>
            <Input
              id="ntfyAuthToken"
              name="ntfyAuthToken"
              type="token"
              defaultValue={initialSettings.notifications?.ntfy?.auth_token}
              placeholder="Only needed for a protected topic"
              autoComplete="off"
              {...{ "data-lpignore": "true" }}
            />
          </div>
        </div>
      </div>
    </div>
  );
```

- [ ] **Step 5: Extend the test-notification route to support all three channels**

Replace the full contents of `app/api/notifications/test/route.js` with:

```js
import {
  sendPushoverNotification,
  sendGotifyNotification,
  sendNtfyNotification,
} from "@/lib/notifications";
import { NextResponse } from "next/server";

const SENDERS = {
  pushover: sendPushoverNotification,
  gotify: sendGotifyNotification,
  ntfy: sendNtfyNotification,
};

export async function POST(request) {
  try {
    const formData = await request.formData();
    const plateNumber = formData.get("plateNumber");
    const channel = formData.get("channel") || "pushover";

    if (!plateNumber) {
      return NextResponse.json(
        { success: false, error: "Plate number is required" },
        { status: 400 }
      );
    }

    const sendNotification = SENDERS[channel];
    if (!sendNotification) {
      return NextResponse.json(
        { success: false, error: `Unknown notification channel: ${channel}` },
        { status: 400 }
      );
    }

    const testMessage = `🔔 TEST NOTIFICATION:\nPlate number ${plateNumber} detected\n\nThis is a test notification sent from the ALPR Database settings panel.`;

    const result = await sendNotification(plateNumber, testMessage);

    if (result.success) {
      return NextResponse.json({
        success: true,
        message: `Test notification sent successfully via ${channel}`,
        data: result.data,
      });
    } else {
      return NextResponse.json(
        {
          success: false,
          error: result.error || "Failed to send test notification",
          details: result.data,
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error("Test notification error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Failed to send test notification",
        details: error.message,
      },
      { status: 500 }
    );
  }
}
```

(`channel` defaults to `"pushover"` when omitted, so any existing caller of this route keeps working unchanged.)

- [ ] **Step 6: Manual verification**

```bash
npm run build
npm run start &
```

In the Settings UI, enable Gotify with a real homelab Gotify server URL + app token, save, then use the Test Notification control (passing `channel=gotify` in the form) and confirm a push arrives on the Gotify app/web UI. Repeat for ntfy against a real ntfy topic (e.g. a throwaway topic on `https://ntfy.sh`), confirming delivery in the ntfy app or `curl -s https://ntfy.sh/<topic>/json`. Then stop the dev server.

- [ ] **Step 7: Commit**

```bash
git add app/actions.js app/settings/SettingsForm.jsx app/api/notifications/test/route.js
git commit -m "feat: wire Gotify and ntfy into Settings UI and test-notification route"
```

---

### Task 4: Fan out plate-read notifications to every enabled channel

**Files:**
- Modify: `app/api/plate-reads/route.js:1-6` (imports)
- Modify: `app/api/plate-reads/route.js:254-265` (notification dispatch)

**Interfaces:**
- Consumes: `sendGotifyNotification`, `sendNtfyNotification` from Task 2; `getConfig()` (already imported in this file).
- Produces: no new exports — this task only changes dispatch behavior at the one call site.

- [ ] **Step 1: Update the import line**

Change:

```js
import { sendPushoverNotification } from "@/lib/notifications";
```

to:

```js
import {
  sendPushoverNotification,
  sendGotifyNotification,
  sendNtfyNotification,
} from "@/lib/notifications";
```

- [ ] **Step 2: Replace the single-channel dispatch with a fan-out**

Change:

```js
      const shouldNotify = await checkPlateForNotification(
        plateData.plate_number
      );
      if (shouldNotify) {
        await sendPushoverNotification(
          plateData.plate_number,
          null,
          data.Image
        );
      }
```

to:

```js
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

(`getConfig` is already imported at the top of this file for other purposes, so no new import is needed. `Promise.allSettled` ensures one channel's failure can't block or fail the others — each `sendXNotification` already catches its own errors internally and returns `{success: false, error}` rather than throwing, so `allSettled` here is defense in depth, not the only thing standing between a failure and a crash.)

- [ ] **Step 3: Manual verification**

With a test Docker Compose stack running (see Task 1 for a scratch DB, or use the full stack), enable Pushover, Gotify, and ntfy all at once in Settings, then POST a synthetic plate-read:

```bash
curl -s -X POST http://localhost:3000/api/plate-reads \
  -H "Content-Type: application/json" \
  -d '{"plate_number": "TEST999", "camera": "Test Camera"}'
```

First, insert a matching row into `plate_notifications` so `checkPlateForNotification` returns a hit:

```bash
PGPASSWORD=password psql -h localhost -p 15432 -U postgres -d postgres -c \
  "INSERT INTO plate_notifications (plate_number, enabled) VALUES ('TEST999', true);"
```

Then re-run the `curl` POST above. Expected: all three enabled channels receive a push for `TEST999`, confirmed by checking each service's own inbox/log.

- [ ] **Step 4: Commit**

```bash
git add app/api/plate-reads/route.js
git commit -m "feat: fan out plate-read notifications to all enabled channels"
```

---

### Task 5: Backup export core (pg_dump + storage archive)

**Files:**
- Create: `lib/backupService.js`
- Create: `lib/backupService.test.mjs`
- Create: `app/api/backup/route.js`
- Modify: `Dockerfile` (add `postgresql-client` to the final stage)
- Modify: `docker-compose.yml` (add a `backups` bind-mounted volume to the `app` service)

**Interfaces:**
- Consumes: `getConfig()` from `lib/settings.js` for `config.database.{host,user,password,name}`.
- Produces: `parseDbHost(hostString)` → `{ host, port }`. `backupFilename(date = new Date())` → `"alpr-backup-<ISO timestamp>.tar.gz"`. `selectBackupsToDelete(filenames, retentionCount = 7)` → array of filenames beyond the newest `retentionCount`. `createBackup()` → `Promise<{ filename, path }>`, writing a `.tar.gz` containing the DB dump and the `storage/` directory into `BACKUP_DIR`. Task 6 (UI button) and Task 7 (scheduler) both depend on `createBackup`, `selectBackupsToDelete`/`pruneOldBackups` from this task.

- [ ] **Step 1: Add `postgresql-client` to the Dockerfile**

In the final stage's `apt-get install` list, change:

```dockerfile
RUN apt-get update && apt-get install -y \
    libcairo2 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libjpeg62-turbo \
    libgif7 \
    librsvg2-2 \
    && rm -rf /var/lib/apt/lists/*
```

to:

```dockerfile
RUN apt-get update && apt-get install -y \
    libcairo2 \
    libpango-1.0-0 \
    libpangocairo-1.0-0 \
    libjpeg62-turbo \
    libgif7 \
    librsvg2-2 \
    postgresql-client \
    && rm -rf /var/lib/apt/lists/*
```

(Debian bullseye's default `postgresql-client` package tracks PostgreSQL 13, matching `docker-compose.yml`'s `postgres:13` image — no version pin needed.)

- [ ] **Step 2: Add the `backups` volume to `docker-compose.yml`**

Change the `app` service's volumes:

```yaml
    volumes:
      - app-auth:/app/auth
      - app-config:/app/config
      - app-plate_images:/app/storage
```

to:

```yaml
    volumes:
      - app-auth:/app/auth
      - app-config:/app/config
      - app-plate_images:/app/storage
      - app-backups:/app/backups
```

And in the top-level `volumes:` section, after the `app-plate_images` entry, add:

```yaml
  app-backups:
    driver: local
    driver_opts:
      type: none
      o: bind
      device: ./backups
```

- [ ] **Step 3: Write the failing tests**

Create `lib/backupService.test.mjs`:

```js
import test from "node:test";
import assert from "node:assert/strict";
import { parseDbHost, backupFilename, selectBackupsToDelete } from "./backupService.js";

test("parseDbHost splits host:port", () => {
  assert.deepEqual(parseDbHost("db:5432"), { host: "db", port: 5432 });
});

test("parseDbHost defaults to localhost:5432 when empty", () => {
  assert.deepEqual(parseDbHost(""), { host: "localhost", port: 5432 });
});

test("backupFilename produces a sortable, filesystem-safe timestamped name", () => {
  const name = backupFilename(new Date("2026-12-31T10:15:00.000Z"));
  assert.equal(name, "alpr-backup-2026-12-31T10-15-00-000Z.tar.gz");
});

test("selectBackupsToDelete keeps the newest N and drops the rest", () => {
  const files = [
    "alpr-backup-2026-12-01T00-00-00-000Z.tar.gz",
    "alpr-backup-2026-12-02T00-00-00-000Z.tar.gz",
    "alpr-backup-2026-12-03T00-00-00-000Z.tar.gz",
    "not-a-backup.txt",
  ];
  const toDelete = selectBackupsToDelete(files, 2);
  assert.deepEqual(toDelete, ["alpr-backup-2026-12-01T00-00-00-000Z.tar.gz"]);
});
```

- [ ] **Step 4: Run the tests and confirm they fail**

```bash
node --test lib/backupService.test.mjs
```

Expected: FAIL — `lib/backupService.js` doesn't exist yet.

- [ ] **Step 5: Implement `lib/backupService.js`**

```js
import { execFile as execFileCallback } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
import { getConfig } from "@/lib/settings";

const execFile = promisify(execFileCallback);

const BACKUP_DIR = process.env.BACKUP_PATH || path.join(process.cwd(), "backups");
const STORAGE_DIR = process.env.STORAGE_PATH || path.join(process.cwd(), "storage");

export function parseDbHost(hostString) {
  const [host, portStr] = (hostString || "localhost:5432").split(":");
  return { host, port: parseInt(portStr || "5432", 10) };
}

export function backupFilename(date = new Date()) {
  const stamp = date.toISOString().replace(/[:.]/g, "-");
  return `alpr-backup-${stamp}.tar.gz`;
}

export async function createBackup() {
  const config = await getConfig();
  await fs.mkdir(BACKUP_DIR, { recursive: true });

  const filename = backupFilename();
  const archivePath = path.join(BACKUP_DIR, filename);
  const dumpFilename = `${filename}.sql`;
  const dumpPath = path.join(BACKUP_DIR, dumpFilename);

  const { host, port } = parseDbHost(config.database.host);

  // execFile (no shell) with an argv array avoids command injection from
  // config values; the password is passed via env, never interpolated.
  await execFile(
    "pg_dump",
    [
      "-h", host,
      "-p", String(port),
      "-U", config.database.user,
      "-d", config.database.name,
      "-f", dumpPath,
    ],
    { env: { ...process.env, PGPASSWORD: config.database.password } }
  );

  await execFile("tar", [
    "-czf", archivePath,
    "-C", BACKUP_DIR, dumpFilename,
    "-C", path.dirname(STORAGE_DIR), path.basename(STORAGE_DIR),
  ]);

  await fs.unlink(dumpPath);

  return { filename, path: archivePath };
}

export function selectBackupsToDelete(filenames, retentionCount = 7) {
  const backups = filenames
    .filter((f) => f.startsWith("alpr-backup-") && f.endsWith(".tar.gz"))
    .sort()
    .reverse();
  return backups.slice(retentionCount);
}

export async function pruneOldBackups(retentionCount = 7) {
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  const files = await fs.readdir(BACKUP_DIR);
  const toDelete = selectBackupsToDelete(files, retentionCount);
  for (const file of toDelete) {
    await fs.unlink(path.join(BACKUP_DIR, file));
  }
  return toDelete;
}
```

- [ ] **Step 6: Run the tests and confirm they pass**

```bash
node --test lib/backupService.test.mjs
```

Expected: PASS, 4 tests.

- [ ] **Step 7: Implement the API route**

Create `app/api/backup/route.js`:

```js
import { NextResponse } from "next/server";
import { createBackup } from "@/lib/backupService";
import fs from "fs/promises";

export async function POST() {
  try {
    const { filename, path: archivePath } = await createBackup();
    const data = await fs.readFile(archivePath);

    return new NextResponse(data, {
      status: 200,
      headers: {
        "Content-Type": "application/gzip",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error("Backup error:", error);
    return NextResponse.json(
      { success: false, error: error.message || "Backup failed" },
      { status: 500 }
    );
  }
}
```

- [ ] **Step 8: Manual verification (build, run, backup, restore)**

```bash
docker compose build app
docker compose up -d
sleep 10

curl -s -X POST http://localhost:3000/api/backup -o /tmp/test-backup.tar.gz
tar -tzf /tmp/test-backup.tar.gz
```

Expected: the archive listing shows one `.sql` file and a `storage/` directory.

```bash
mkdir -p /tmp/backup-restore-test
tar -xzf /tmp/test-backup.tar.gz -C /tmp/backup-restore-test
ls /tmp/backup-restore-test

DB_CONTAINER=$(docker compose ps -q db)
docker exec "$DB_CONTAINER" createdb -U postgres alpr_restore_test
cat /tmp/backup-restore-test/*.sql | docker exec -i "$DB_CONTAINER" psql -U postgres -d alpr_restore_test
docker exec "$DB_CONTAINER" psql -U postgres -d alpr_restore_test -c "SELECT COUNT(*) FROM plates;"
```

Expected: the restore completes with no errors and the final `SELECT COUNT(*)` returns a row (even `0` is fine — the point is the table exists and the dump loaded cleanly).

```bash
docker exec "$DB_CONTAINER" dropdb -U postgres alpr_restore_test
rm -rf /tmp/backup-restore-test /tmp/test-backup.tar.gz
docker compose down
```

- [ ] **Step 9: Commit**

```bash
git add lib/backupService.js lib/backupService.test.mjs app/api/backup/route.js Dockerfile docker-compose.yml
git commit -m "feat: add backup export (pg_dump + storage archive)"
```

---

### Task 6: "Backup Now" button in Settings UI

**Files:**
- Create: `components/BackupButton.jsx`
- Modify: `app/settings/SettingsForm.jsx`

**Interfaces:**
- Consumes: `POST /api/backup` from Task 5.
- Produces: a "Backups" settings section with a working download button. No other task depends on this one.

- [ ] **Step 1: Create `components/BackupButton.jsx`**

```jsx
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export default function BackupButton() {
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState("");

  const handleBackup = async () => {
    setIsRunning(true);
    setError("");
    try {
      const response = await fetch("/api/backup", { method: "POST" });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error || "Backup failed");
      }

      const disposition = response.headers.get("Content-Disposition") || "";
      const match = disposition.match(/filename="(.+)"/);
      const filename = match ? match[1] : "alpr-backup.tar.gz";

      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button onClick={handleBackup} disabled={isRunning}>
        {isRunning ? "Creating backup..." : "Backup Now"}
      </Button>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
```

- [ ] **Step 2: Wire it into `app/settings/SettingsForm.jsx`**

Add the import near the top, with the other component imports:

```js
import BackupButton from "@/components/BackupButton";
```

Add `HardDrive` to the `lucide-react` import list (it's not already used elsewhere in this file):

```js
import {
  Eye,
  EyeOff,
  Settings2,
  X,
  Database,
  Wifi,
  Bell,
  Home,
  Shield,
  Lock,
  Share,
  Cpu,
  Server,
  HardDrive,
} from "lucide-react";
```

In `navigationSections`, inside the `"System"` group, after `{ title: "Sharing & Privacy", id: "privacy", icon: Share },`, add:

```js
      { title: "Backups", id: "backups", icon: HardDrive },
```

In the main render switch, after the `case "push":`/`case "gotify":`/`case "ntfy":` block, add:

```js
      case "backups":
        return renderBackupsSection();
```

Immediately after `renderNtfySection` (added in Task 3), add:

```jsx
  const renderBackupsSection = () => (
    <div key="backups-section" className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold text-foreground mb-2">
          Backups
        </h2>
        <p className="text-muted-foreground">
          Export a full backup (database + plate images) as a downloadable
          archive.
        </p>
      </div>
      <BackupButton />
    </div>
  );
```

This section has no form fields to submit, so it does not need a case in `handleSettingsSubmit`'s switch — `BackupButton` makes its own `fetch` call independent of the settings form.

- [ ] **Step 3: Manual verification**

```bash
npm run dev &
```

Open the Settings page in a browser, navigate to the new "Backups" section, click "Backup Now", and confirm a `.tar.gz` file downloads and is non-empty (`ls -la ~/Downloads/alpr-backup-*.tar.gz` or equivalent). Stop the dev server.

- [ ] **Step 4: Commit**

```bash
git add components/BackupButton.jsx app/settings/SettingsForm.jsx
git commit -m "feat: add Backup Now button to Settings UI"
```

---

### Task 7: Scheduled daily backup with retention pruning and failure alert

**Files:**
- Modify: `lib/backupService.js`
- Modify: `app/api/_startup.js`

**Interfaces:**
- Consumes: `createBackup`, `pruneOldBackups` (this file, Task 5); `sendPushoverNotification`, `sendGotifyNotification`, `sendNtfyNotification` (Task 2); `getConfig` (Task 2 schema).
- Produces: `ensureBackupScheduler()` — idempotent, starts a 24-hour `setInterval` the first time it's called; subsequent calls are no-ops. Called once from `app/api/_startup.js`'s `ensureInitialized()`, which is itself already called from `app/api/verify-key/route.js` on every request — this is what makes the scheduler actually start, unlike the dead `lib/cleanupService.js`.

- [ ] **Step 1: Add the scheduler to `lib/backupService.js`**

Add the notification imports at the top of the file:

```js
import {
  sendPushoverNotification,
  sendGotifyNotification,
  sendNtfyNotification,
} from "@/lib/notifications";
```

Add at the end of the file:

```js
let schedulerStarted = false;

export function ensureBackupScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  const DAILY_MS = 24 * 60 * 60 * 1000;

  const runScheduledBackup = async () => {
    try {
      await createBackup();
      await pruneOldBackups(7);
      console.log("Scheduled backup completed successfully");
    } catch (error) {
      console.error("Scheduled backup failed:", error);
      await notifyBackupFailure(error);
    }
  };

  setInterval(runScheduledBackup, DAILY_MS);
}

async function notifyBackupFailure(error) {
  const config = await getConfig();
  const failureMessage = `ALPR scheduled backup failed: ${error.message}`;

  // "BACKUP" is used as the plate-number slot on these senders, which were
  // designed around plate alerts — there is no separate generic-alert
  // function, and adding one for a single caller would be premature.
  if (config.notifications?.pushover?.enabled) {
    await sendPushoverNotification("BACKUP", failureMessage);
  }
  if (config.notifications?.gotify?.enabled) {
    await sendGotifyNotification("BACKUP", failureMessage);
  }
  if (config.notifications?.ntfy?.enabled) {
    await sendNtfyNotification("BACKUP", failureMessage);
  }
}
```

- [ ] **Step 2: Wire it into `app/api/_startup.js`**

Change:

```js
import { initializeAuth } from "@/lib/auth";

let initialized = false;
let initializationPromise = null;

export async function ensureInitialized() {
  if (initialized) return;

  // If initialization is in progress, wait for it
  if (initializationPromise) {
    await initializationPromise;
    return;
  }

  // Start initialization
  initializationPromise = (async () => {
    try {
      await initializeAuth();
      initialized = true;
    } catch (error) {
      console.error("Failed to initialize auth system:", error);
      throw error;
    } finally {
      initializationPromise = null;
    }
  })();

  await initializationPromise;
}
```

to:

```js
import { initializeAuth } from "@/lib/auth";
import { ensureBackupScheduler } from "@/lib/backupService";

let initialized = false;
let initializationPromise = null;

export async function ensureInitialized() {
  if (initialized) return;

  // If initialization is in progress, wait for it
  if (initializationPromise) {
    await initializationPromise;
    return;
  }

  // Start initialization
  initializationPromise = (async () => {
    try {
      await initializeAuth();
      ensureBackupScheduler();
      initialized = true;
    } catch (error) {
      console.error("Failed to initialize auth system:", error);
      throw error;
    } finally {
      initializationPromise = null;
    }
  })();

  await initializationPromise;
}
```

- [ ] **Step 3: Manual verification (failure path, since the real path is just Task 5's createBackup + Task 2's senders, already verified)**

Temporarily point the DB host at something unreachable to force a failure, confirm the failure notification fires, then revert:

```bash
docker compose up -d
DB_CONTAINER=$(docker compose ps -q db)
docker exec "$DB_CONTAINER" pg_ctl stop -D /var/lib/postgresql/data -m immediate

# In a Node REPL or a throwaway script inside the app container:
docker exec -it <app-container> node -e "
require('@/lib/backupService').ensureBackupScheduler;
const { createBackup, pruneOldBackups } = require('./lib/backupService.js');
createBackup().catch(e => console.error('expected failure:', e.message));
"
```

Expected: the `pg_dump` call fails because Postgres is stopped, the error is logged, and (with at least one channel enabled from Task 3's manual test) a failure push notification arrives. Restart the `db` container afterward:

```bash
docker compose restart db
docker compose down
```

- [ ] **Step 4: Commit**

```bash
git add lib/backupService.js app/api/_startup.js
git commit -m "feat: schedule daily backups with retention pruning and failure alerts"
```

---

### Task 8: Wire the new backup output into the homelab's existing Borg pipeline

**Files:** none in this repo — this task is infra-side configuration on a different host (`.135`), using its existing `borg-ui` application. No code in this repo changes.

**Interfaces:** none — this task consumes the `./backups` host directory produced by Task 5's `docker-compose.yml` change (the directory that, on whichever host runs this stack, holds the bind-mounted `app-backups` volume).

- [ ] **Step 1: Confirm the deployment host path**

On the host that will actually run this fork's `docker-compose.yml` in production, confirm the absolute path of the `./backups` directory (it is relative to wherever the compose file lives, e.g. `/docker/alpr-database-fork/backups` per this homelab's `/docker/<service-name>/docker-compose.yml` convention).

- [ ] **Step 2: Add a new source in borg-ui**

The existing Trilium/CNPG/Vault backups are managed through a `borg-ui` web application running on `.135` (found at `/home/markmcmilli/borg-ui` on that host), backed by `/srv/borg-repos` — not cron or a systemd timer. Log into that UI and add a new backup source pointing at the path confirmed in Step 1, following the exact same job shape already used for the Trilium source (same schedule cadence, same retention policy conventions). The precise fields in that UI were not inspected as part of this plan — mirror whatever the existing Trilium job uses.

- [ ] **Step 3: Verify**

Trigger the new job once from the `borg-ui` (or wait for its first scheduled run), then confirm a new archive containing the ALPR backup appears:

```bash
borg list /srv/borg-repos/<the-new-repo-name>
```

Expected: at least one archive listed, with a timestamp matching the triggered run.

- [ ] **Step 4: No commit** — this task makes no changes to this git repository.

---

## Self-Review

**Spec coverage:**
- "Add Gotify and ntfy as notification channels" → Tasks 2, 3, 4.
- "In-app export/backup feature producing a DB dump + image archive" → Task 5.
- "Scheduled job... prunes old archives" → Task 7.
- "Failed scheduled backup fires a notification" → Task 7.
- "Wire into the existing Borg pipeline" → Task 8.
- "Fix GitHub issue #78 (tags.id sequence, plate_tags unique constraint)" → Task 1.
- "Deploy to a separate test instance first... only cut over after the test pass" → every task's manual-verification step uses a scratch DB or `docker compose` stack, never the live `192.168.42.29:3000` instance; this is called out explicitly in Global Constraints.

**Placeholder scan:** no "TBD"/"TODO" literals. Task 8 has no application code (by design — the integration point is a different host's existing UI tool), but its steps are concrete commands, not vague prose, and the plan states plainly that the exact UI fields weren't pre-inspected rather than inventing fictional ones.

**Type/signature consistency:** `sendGotifyNotification(plateNumber, customMessage = null, imageData = null)` and `sendNtfyNotification(...)` (Task 2) match the call sites in Task 3 (test route, 2-arg call), Task 4 (3-arg call), and Task 7 (`notifyBackupFailure`, 2-arg call) exactly. `createBackup()` and `pruneOldBackups(retentionCount)` (Task 5) match their call sites in Task 7. `selectBackupsToDelete(filenames, retentionCount)` is pure and used by both the Task 5 test and `pruneOldBackups`'s implementation.
