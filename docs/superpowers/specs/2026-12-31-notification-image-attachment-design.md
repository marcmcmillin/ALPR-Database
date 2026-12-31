# Notification Image Attachment (Gotify + ntfy) — Design

## Summary

Send the plate's photo along with Gotify and ntfy push notifications, not just Pushover (which already attaches images directly). Both `sendGotifyNotification` and `sendNtfyNotification` already accept an `imageData` parameter in their signatures — neither uses it today.

## Background

Pushover supports binary image attachment directly in its API (base64, already implemented). Gotify and ntfy are self-hosted and don't accept binary attachments in their push payload the same way:
- Gotify messages are text/markdown only. A photo has to be embedded as a markdown image pointing at a URL (`![](url)`), which Gotify client apps render inline when the message's content type is set to markdown.
- ntfy natively supports attaching an image by URL via its own `Attach` header — no markdown needed.

Both approaches need a URL the phone can fetch *without* a login session, since the Gotify/ntfy client apps have no cookie for this dashboard. `app/images/[...path]/route.js` already serves stored plate photos with no authentication at all today — which is what makes a URL-embed approach workable, but is also a pre-existing gap independent of this feature (confirmed with the user: out of scope to fully lock down right now, but not something to build on top of silently either).

The ALPR dashboard is LAN/VPN-only today (confirmed with the user) — a photo link will only render when the phone is on the home network or VPN, same as any other LAN-only service. That's an accepted limitation, not something this feature changes.

## Goals

- Gotify and ntfy notifications include the plate's photo (thumbnail), the way Pushover's already do.
- The image URL used for this is signed and time-limited, rather than a bare permanent link to the open route — real, enforced, working now (not just a future stub).
- No change to Pushover's existing behavior.
- No change to the general `/images/[...path]` route's behavior for ordinary (non-notification, un-tokened) requests — it keeps working exactly as it does today for the rest of the app's UI.

## Non-Goals

- Not locking down `/images/[...path]` to require authentication for every request — that's a separate, bigger decision the user explicitly deferred.
- Not exposing the dashboard externally (Cloudflare Tunnel or otherwise) to make photo links work away from home — out of scope, a separate infra decision.
- Not making MQTT notifications carry an image — unrelated, separate mechanism, untouched.
- Not making the per-plate `priority` field (pre-existing, already known to be unused) suddenly meaningful.

## Design

**Signed image links (new `lib/imageLinks.js`)**: a new secret, `security.imageLinkSecret`, auto-generated (`crypto.randomBytes(32).toString("hex")`, same generation pattern already used for the existing Blue Iris `apiKey` in `lib/auth.js`) and stored in `config/settings.yaml` the first time it's needed — a dedicated secret, not a reuse of the unrelated `apiKey`, so each can be rotated independently without side effects on the other. Two functions: `signImagePath(relativePath, ttlMs)` returns `{ url, token, exp }` (HMAC over `path + exp` using the secret); `verifyImageToken(relativePath, token, exp)` returns a boolean, checking both the signature and that `exp` hasn't passed.

**Route change**: `app/images/[...path]/route.js` gains one check at the top: if the request has `?token=&exp=` query params, both must validate via `verifyImageToken` (HMAC mismatch or expired → `403`); if neither is present, the route serves the image exactly as it does today, unchanged. This makes the token mechanism real and enforced for whoever uses it, while leaving every existing caller (the dashboard's own `<img>` tags) exactly as unauthenticated as before — no regression, and no false sense of a broader fix.

**Data flow change in `app/api/plate-reads/route.js`**: `fileStorage.saveImage()` currently runs after the Gotify/Pushover/ntfy notification fan-out in the per-plate loop. It needs to move earlier, before that fan-out, so the saved thumbnail path exists at the point notifications are built. If there's no image, or `saveImage()` throws, the notification senders just fall back to today's text-only message — an image is never a precondition for a notification actually going out.

**Per-channel wiring**:
- `sendGotifyNotification` / `buildGotifyPayload`: when an image URL is available, set the message's content type to markdown (via Gotify's `extras` mechanism) and append `![](url)` to the message body; when there's no image, behave exactly as today (plain text, no extras).
- `sendNtfyNotification` / `buildNtfyRequest`: when an image URL is available, add it via ntfy's `Attach` header; when there's no image, behave exactly as today.
- `sendPushoverNotification`: untouched.

**Default image size**: link to the thumbnail (`imagePaths.thumbnailPath`, 200×150, already generated on every plate read) rather than the full image — faster to load on a phone over VPN, and this is a notification preview, not the detail view.

**Error handling**: signing/verification are pure functions and can't fail in a way that blocks a notification. If `fileStorage.saveImage()` throws (already an existing, already-handled failure mode in that file today), the loop continues and the notification is sent without an image — logged, non-fatal, matching how that failure is already handled elsewhere in the same function.

**Testing**: pure unit tests for `signImagePath`/`verifyImageToken` (valid token verifies; expired token is rejected; a token signed for a different path is rejected; a tampered token is rejected) — same style and location convention as the existing `assertHttpUrl` tests in `lib/notifications.test.mjs`. No new live-DB or live-network tests, consistent with this codebase's existing test conventions (no test file touches a live Postgres or a live HTTP call anywhere today).

## Open Questions / Risks

- None outstanding. The two real forks in this design (how to make the image URL work without a login session, and whether to also cover ntfy) were resolved with the user before this write-up.
