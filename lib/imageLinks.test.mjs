import test from "node:test";
import assert from "node:assert/strict";
import { signPathWithSecret, verifyTokenWithSecret } from "./imageLinks.js";

// These two pure, secret-injected functions are tested directly so the test
// suite never touches the real settings file (consistent with this
// codebase's no-live-I/O test convention). signImagePath/verifyImageToken
// (Step 3) are thin wrappers that fetch the real secret via getOrCreateImageLinkSecret()
// and delegate to these.

test("signPathWithSecret + verifyTokenWithSecret: a freshly signed token verifies", () => {
  const secret = "test-secret-aaaa";
  const exp = Date.now() + 60000;
  const { token } = signPathWithSecret("thumbnails/a.jpg", exp, secret);
  assert.equal(verifyTokenWithSecret("thumbnails/a.jpg", token, exp, secret), true);
});

test("verifyTokenWithSecret rejects an expired token", () => {
  const secret = "test-secret-aaaa";
  const exp = Date.now() - 1000; // already expired
  const { token } = signPathWithSecret("thumbnails/a.jpg", exp, secret);
  assert.equal(verifyTokenWithSecret("thumbnails/a.jpg", token, exp, secret), false);
});

test("verifyTokenWithSecret rejects a token signed for a different path", () => {
  const secret = "test-secret-aaaa";
  const exp = Date.now() + 60000;
  const { token } = signPathWithSecret("thumbnails/a.jpg", exp, secret);
  assert.equal(verifyTokenWithSecret("thumbnails/b.jpg", token, exp, secret), false);
});

test("verifyTokenWithSecret rejects a tampered token", () => {
  const secret = "test-secret-aaaa";
  const exp = Date.now() + 60000;
  const { token } = signPathWithSecret("thumbnails/a.jpg", exp, secret);
  const tampered = token.slice(0, -1) + (token.at(-1) === "a" ? "b" : "a");
  assert.equal(verifyTokenWithSecret("thumbnails/a.jpg", tampered, exp, secret), false);
});

test("verifyTokenWithSecret rejects a token signed with a different secret", () => {
  const exp = Date.now() + 60000;
  const { token } = signPathWithSecret("thumbnails/a.jpg", exp, "secret-one");
  assert.equal(verifyTokenWithSecret("thumbnails/a.jpg", token, exp, "secret-two"), false);
});
