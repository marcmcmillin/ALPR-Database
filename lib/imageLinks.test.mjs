import test from "node:test";
import assert from "node:assert/strict";
import {
  signPathWithSecret,
  verifyTokenWithSecret,
  encodeRelativePathForUrl,
} from "./imageLinks.js";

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

test("encodeRelativePathForUrl percent-encodes spaces in a plate-derived filename", () => {
  assert.equal(
    encodeRelativePathForUrl("thumbnails/2027/01/01/JY 53 958_12345_abcd_thumb.jpg"),
    "thumbnails/2027/01/01/JY%2053%20958_12345_abcd_thumb.jpg"
  );
});

test("encodeRelativePathForUrl keeps '/' as the path separator, not encoded", () => {
  const encoded = encodeRelativePathForUrl("thumbnails/2027/01/01/a.jpg");
  assert.equal(encoded, "thumbnails/2027/01/01/a.jpg");
  assert.ok(!encoded.includes("%2F"));
});

test("encodeRelativePathForUrl leaves an already-safe path unchanged", () => {
  assert.equal(
    encodeRelativePathForUrl("thumbnails/2027/01/01/ABC123_thumb.jpg"),
    "thumbnails/2027/01/01/ABC123_thumb.jpg"
  );
});
