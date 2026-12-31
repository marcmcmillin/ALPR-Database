import test from "node:test";
import assert from "node:assert/strict";
import { buildGotifyPayload, buildNtfyRequest, assertHttpUrl } from "./notifications.js";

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

test("assertHttpUrl accepts an https URL", () => {
  assert.doesNotThrow(() => assertHttpUrl("https://gotify.example.com", "Gotify"));
});

test("assertHttpUrl rejects non-http(s) schemes", () => {
  assert.throws(() => assertHttpUrl("javascript:alert(1)", "ntfy"), /valid http\(s\) URL/);
  assert.throws(() => assertHttpUrl("ftp://ntfy.example.com", "ntfy"), /valid http\(s\) URL/);
});

test("assertHttpUrl rejects malformed URL strings", () => {
  assert.throws(() => assertHttpUrl("not a url", "Gotify"), /valid http\(s\) URL/);
});

test("buildGotifyPayload has no extras when no image URL is given", () => {
  const payload = buildGotifyPayload("ABC123", { priority: 5 });
  assert.equal(payload.extras, undefined);
  assert.doesNotMatch(payload.message, /!\[\]/);
});

test("buildGotifyPayload embeds a markdown image and sets contentType when an image URL is given", () => {
  const payload = buildGotifyPayload(
    "ABC123",
    { priority: 5 },
    null,
    "http://192.168.1.10:3000/images/thumbnails/a.jpg?token=x&exp=1"
  );
  assert.match(payload.message, /!\[\]\(http:\/\/192\.168\.1\.10:3000\/images\/thumbnails\/a\.jpg\?token=x&exp=1\)/);
  assert.equal(payload.extras["client::display"].contentType, "text/markdown");
});

test("buildGotifyPayload still embeds the image on a custom test message", () => {
  const payload = buildGotifyPayload(
    "ABC123",
    { priority: 5 },
    "custom test message",
    "http://example.com/x.jpg"
  );
  assert.match(payload.message, /custom test message/);
  assert.match(payload.message, /!\[\]\(http:\/\/example\.com\/x\.jpg\)/);
});

test("buildNtfyRequest has no Attach header when no image URL is given", () => {
  const { headers } = buildNtfyRequest("XYZ789", { server_url: "https://ntfy.sh", topic: "alpr" });
  assert.equal(headers.Attach, undefined);
});

test("buildNtfyRequest sets the Attach header when an image URL is given", () => {
  const { headers } = buildNtfyRequest(
    "XYZ789",
    { server_url: "https://ntfy.sh", topic: "alpr" },
    null,
    "http://192.168.1.10:3000/images/thumbnails/a.jpg?token=x&exp=1"
  );
  assert.equal(headers.Attach, "http://192.168.1.10:3000/images/thumbnails/a.jpg?token=x&exp=1");
});
