import test from "node:test";
import assert from "node:assert/strict";
import { isValidSessionId } from "./auth.js";

test("isValidSessionId accepts a valid 64-char lowercase hex string", () => {
  const valid = "a".repeat(64);
  assert.equal(isValidSessionId(valid), true);
});

test("isValidSessionId rejects __proto__", () => {
  assert.equal(isValidSessionId("__proto__"), false);
});

test("isValidSessionId rejects constructor", () => {
  assert.equal(isValidSessionId("constructor"), false);
});

test("isValidSessionId rejects an empty string", () => {
  assert.equal(isValidSessionId(""), false);
});

test("isValidSessionId rejects undefined and null", () => {
  assert.equal(isValidSessionId(undefined), false);
  assert.equal(isValidSessionId(null), false);
});

test("isValidSessionId rejects right-length strings with uppercase or non-hex characters", () => {
  const uppercase = "A".repeat(64);
  const nonHex = "g".repeat(64);
  assert.equal(isValidSessionId(uppercase), false);
  assert.equal(isValidSessionId(nonHex), false);
});
