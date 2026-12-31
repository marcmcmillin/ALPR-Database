// lib/notifications.js
// relative import so this module loads under plain `node --test`, which doesn't resolve the @/ alias
import { getConfig } from "./settings.js";

// Cache for config to avoid repeated disk reads
let configCache = null;
let configLastLoaded = 0;
const CONFIG_CACHE_TTL = 60000; // 1 minute cache

async function getPushoverConfig() {
  // Refresh cache if expired or doesn't exist
  if (!configCache || Date.now() - configLastLoaded > CONFIG_CACHE_TTL) {
    const config = await getConfig();
    configCache = config.notifications?.pushover;
    configLastLoaded = Date.now();
  }

  if (!configCache?.enabled) {
    throw new Error("Pushover notifications are not enabled");
  }

  if (!configCache?.app_token || !configCache?.user_key) {
    throw new Error("Pushover configuration is missing or incomplete");
  }

  return configCache;
}

async function buildNotificationPayload(
  plateNumber,
  config,
  customMessage = null,
  imageData = null
) {
  // Build message without requiring plate details
  let message = customMessage;

  if (!message) {
    message = `🚗 Plate ${plateNumber} Detected\n`;
    // message += `\n🕒 Time: ${new Date().toLocaleString()}`;
  }

  const basePayload = {
    token: config.app_token,
    user: config.user_key,
    title: customMessage ? "ALPR Test Notification" : `${plateNumber} Detected`,
    priority: config.priority || 1,
    message: message,
  };

  // Add optional configuration if present
  if (config.sound) basePayload.sound = config.sound;
  if (config.device) basePayload.device = config.device;
  if (config.url) basePayload.url = config.url;

  // Add image if available
  if (imageData) {
    const base64Data = imageData.replace(/^data:image\/[a-z]+;base64,/, "");
    basePayload.attachment_base64 = base64Data;
    basePayload.attachment_type = "image/jpeg";
  }

  return basePayload;
}

export async function sendPushoverNotification(
  plateNumber,
  customMessage = null,
  imageData = null
) {
  try {
    const config = await getPushoverConfig();

    if (!plateNumber) {
      throw new Error("Plate number is required");
    }

    const payload = await buildNotificationPayload(
      plateNumber,
      config,
      customMessage,
      imageData
    );

    const response = await fetch("https://api.pushover.net/1/messages.json", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Pushover API error: ${errorText}`);
    }

    const result = await response.json();
    return {
      success: true,
      data: result,
    };
  } catch (error) {
    console.error("Notification error:", error);
    return {
      success: false,
      error: error.message || "Failed to send notification",
    };
  }
}

// Utility to validate Pushover configuration
export async function validatePushoverConfig() {
  try {
    const config = await getPushoverConfig();

    const response = await fetch(
      "https://api.pushover.net/1/users/validate.json",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          token: config.app_token,
          user: config.user_key,
        }),
      }
    );

    const result = await response.json();
    return {
      success: response.ok,
      data: result,
    };
  } catch (error) {
    return {
      success: false,
      error: error.message,
    };
  }
}

export function assertHttpUrl(value, label) {
  try {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error();
  } catch {
    throw new Error(`${label} server_url must be a valid http(s) URL`);
  }
}

export function buildGotifyPayload(plateNumber, config, customMessage = null, imageUrl = null) {
  let message = customMessage || `🚗 Plate ${plateNumber} Detected\n`;
  const title = customMessage ? "ALPR Test Notification" : `${plateNumber} Detected`;
  const payload = {
    title,
    message,
    priority: config.priority || 5,
  };
  if (imageUrl) {
    payload.message = `${message}\n![](${imageUrl})`;
    payload.extras = {
      "client::display": { contentType: "text/markdown" },
    };
  }
  return payload;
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

  assertHttpUrl(gotifyConfigCache.server_url, "Gotify");

  return gotifyConfigCache;
}

export async function sendGotifyNotification(
  plateNumber,
  customMessage = null,
  imageData = null,
  imageUrl = null
) {
  try {
    const config = await getGotifyConfig();

    if (!plateNumber) {
      throw new Error("Plate number is required");
    }

    const payload = buildGotifyPayload(plateNumber, config, customMessage, imageUrl);
    const url = `${config.server_url.replace(/\/$/, "")}/message`;

    // no automatic redirect-following: an admin-configured server_url (or a compromised target) could otherwise redirect to an unintended internal address
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "X-Gotify-Key": config.app_token,
      },
      body: JSON.stringify(payload),
    });

    if (response.status >= 300 && response.status < 400) {
      throw new Error("Gotify server redirected an unexpected response (redirects are not followed)");
    }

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

export function buildNtfyRequest(plateNumber, config, customMessage = null, imageUrl = null) {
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
  if (imageUrl) {
    headers.Attach = imageUrl;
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

  assertHttpUrl(ntfyConfigCache.server_url, "ntfy");

  return ntfyConfigCache;
}

export async function sendNtfyNotification(
  plateNumber,
  customMessage = null,
  imageData = null,
  imageUrl = null
) {
  try {
    const config = await getNtfyConfig();

    if (!plateNumber) {
      throw new Error("Plate number is required");
    }

    const { headers, body } = buildNtfyRequest(plateNumber, config, customMessage, imageUrl);
    const url = `${config.server_url.replace(/\/$/, "")}/${encodeURIComponent(config.topic)}`;

    // no automatic redirect-following: an admin-configured server_url (or a compromised target) could otherwise redirect to an unintended internal address
    const response = await fetch(url, { method: "POST", redirect: "manual", headers, body });

    if (response.status >= 300 && response.status < 400) {
      throw new Error("ntfy server redirected an unexpected response (redirects are not followed)");
    }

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
