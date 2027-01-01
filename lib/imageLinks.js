// lib/imageLinks.js
import crypto from "crypto";
import { getConfig, saveConfig, readConfigFile } from "./settings.js";

// Pure, secret-injected core — never touches disk, easy to unit test (see lib/imageLinks.test.mjs).
export function signPathWithSecret(relativePath, exp, secret) {
  const hmac = crypto.createHmac("sha256", secret);
  hmac.update(`${relativePath}:${exp}`);
  const token = hmac.digest("hex");
  return { token, exp };
}

export function verifyTokenWithSecret(relativePath, token, exp, secret) {
  if (!token || !exp) return false;
  if (Date.now() > Number(exp)) return false;
  const { token: expected } = signPathWithSecret(relativePath, exp, secret);
  const a = Buffer.from(token, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function getOrCreateImageLinkSecret() {
  // Read the raw on-disk file directly (not getConfig()) so we can tell real
  // file state apart from getConfig()'s env-default fallback, which kicks in
  // on a read/parse error and must never be persisted back via saveConfig().
  // If readConfigFile() throws (e.g. corrupted YAML), let it propagate --
  // callers (e.g. signImagePath()) already degrade to text-only on error.
  const rawConfig = await readConfigFile();
  if (rawConfig?.security?.imageLinkSecret) {
    return rawConfig.security.imageLinkSecret;
  }

  // No file yet, or file exists but lacks the key -- both are real on-disk
  // state, safe to persist. getConfig() is now safe to call since we've
  // confirmed the raw file is actually readable.
  const secret = crypto.randomBytes(32).toString("hex");
  const currentConfig = await getConfig();
  await saveConfig({
    ...currentConfig,
    security: { ...currentConfig.security, imageLinkSecret: secret },
  });
  return secret;
}

const DEFAULT_TTL_MS = 48 * 60 * 60 * 1000; // 48h

// Plate-derived filenames (e.g. "JY 53 958_....jpg") can contain characters
// -- spaces above all -- that are illegal inside a bare URL and break
// markdown image/link parsing (Gotify, ntfy clients) when embedded as-is.
// Encode each path segment, keeping "/" as the separator; Next.js decodes
// catch-all route segments before route.js ever sees them, so the decoded
// value matches the raw relativePath this was signed against.
export function encodeRelativePathForUrl(relativePath) {
  return relativePath.split("/").map(encodeURIComponent).join("/");
}

export async function signImagePath(relativePath, ttlMs = DEFAULT_TTL_MS) {
  const secret = await getOrCreateImageLinkSecret();
  const exp = Date.now() + ttlMs;
  const { token } = signPathWithSecret(relativePath, exp, secret);
  const url = `${encodeRelativePathForUrl(relativePath)}?token=${token}&exp=${exp}`;
  return { url, token, exp };
}

export async function verifyImageToken(relativePath, token, exp) {
  const secret = await getOrCreateImageLinkSecret();
  return verifyTokenWithSecret(relativePath, token, exp, secret);
}
