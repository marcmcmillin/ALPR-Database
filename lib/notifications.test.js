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
