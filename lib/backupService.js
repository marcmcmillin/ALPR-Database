import { execFile as execFileCallback } from "child_process";
import { promisify } from "util";
import fs from "fs/promises";
import path from "path";
// relative import so this module loads under plain `node --test`, which doesn't resolve the @/ alias
import { getConfig } from "./settings.js";
// relative import so this module loads under plain `node --test`, which doesn't resolve the @/ alias
import {
  sendPushoverNotification,
  sendGotifyNotification,
  sendNtfyNotification,
} from "./notifications.js";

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
  await fs.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });

  const filename = backupFilename();
  const archivePath = path.join(BACKUP_DIR, filename);
  const dumpFilename = `${filename}.sql`;
  const dumpPath = path.join(BACKUP_DIR, dumpFilename);

  const { host, port } = parseDbHost(config.database.host);

  try {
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

    try {
      await execFile("tar", [
        "-czf", archivePath,
        "-C", BACKUP_DIR, dumpFilename,
        "-C", path.dirname(STORAGE_DIR), path.basename(STORAGE_DIR),
      ]);
    } catch (tarError) {
      // tar can leave a partial/empty archive behind on failure; it would
      // otherwise occupy a retention slot and get picked up by the backup pipeline.
      await fs.rm(archivePath, { force: true });
      throw tarError;
    }
  } finally {
    // Always remove the raw unencrypted dump, even if pg_dump/tar failed
    // partway through, so it's never left behind on disk.
    await fs.rm(dumpPath, { force: true });
  }

  await fs.chmod(archivePath, 0o600);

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
  await fs.mkdir(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const files = await fs.readdir(BACKUP_DIR);
  const toDelete = selectBackupsToDelete(files, retentionCount);
  for (const file of toDelete) {
    await fs.unlink(path.join(BACKUP_DIR, file));
  }
  return toDelete;
}

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // check hourly, rather than relying on a 24h timer surviving restarts
const MAX_BACKUP_AGE_MS = 11 * 60 * 60 * 1000; // ~12h cadence; stays under the target so the hourly check never drifts past it

// Pure so it's directly testable: null means no backup exists yet (always stale).
export function needsBackup(latestBackupMs, now = Date.now(), maxAgeMs = MAX_BACKUP_AGE_MS) {
  if (latestBackupMs == null) return true;
  return now - latestBackupMs > maxAgeMs;
}

export async function getLatestBackupMtimeMs(dir = BACKUP_DIR) {
  let files;
  try {
    files = await fs.readdir(dir);
  } catch {
    return null;
  }

  const backups = files.filter((f) => f.startsWith("alpr-backup-") && f.endsWith(".tar.gz"));
  if (backups.length === 0) return null;

  const mtimes = await Promise.all(
    backups.map(async (file) => {
      try {
        const stat = await fs.stat(path.join(dir, file));
        return stat.mtimeMs;
      } catch {
        return null;
      }
    })
  );

  const valid = mtimes.filter((m) => m != null);
  return valid.length ? Math.max(...valid) : null;
}

let schedulerStarted = false;
let backupCheckInProgress = false;

async function checkAndRunBackup() {
  if (backupCheckInProgress) return;
  backupCheckInProgress = true;

  try {
    const latest = await getLatestBackupMtimeMs();
    if (!needsBackup(latest)) return;

    await createBackup();
    await pruneOldBackups(7);
    console.log("Scheduled backup completed successfully");
  } catch (error) {
    console.error("Scheduled backup failed:", error);
    await notifyBackupFailure(error);
  } finally {
    backupCheckInProgress = false;
  }
}

export function ensureBackupScheduler() {
  if (schedulerStarted) return;
  schedulerStarted = true;

  // Run once at startup (covers a fresh deployment, or recovering from a
  // restart that happened to land inside the stale window) then hourly after.
  checkAndRunBackup();
  setInterval(checkAndRunBackup, CHECK_INTERVAL_MS);
}

async function notifyBackupFailure(error) {
  const config = await getConfig();
  const failureMessage = "ALPR scheduled backup failed. Check the server logs for details.";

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
