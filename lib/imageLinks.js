// lib/imageLinks.js
import crypto from "crypto";
import { getConfig, saveConfig } from "./settings.js";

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
  const config = await getConfig();
  if (config.security?.imageLinkSecret) {
    return config.security.imageLinkSecret;
  }
  const secret = crypto.randomBytes(32).toString("hex");
  await saveConfig({
    ...config,
    security: { ...config.security, imageLinkSecret: secret },
  });
  return secret;
}

const DEFAULT_TTL_MS = 48 * 60 * 60 * 1000; // 48h

export async function signImagePath(relativePath, ttlMs = DEFAULT_TTL_MS) {
  const secret = await getOrCreateImageLinkSecret();
  const exp = Date.now() + ttlMs;
  const { token } = signPathWithSecret(relativePath, exp, secret);
  const url = `${relativePath}?token=${token}&exp=${exp}`;
  return { url, token, exp };
}

export async function verifyImageToken(relativePath, token, exp) {
  const secret = await getOrCreateImageLinkSecret();
  return verifyTokenWithSecret(relativePath, token, exp, secret);
}
