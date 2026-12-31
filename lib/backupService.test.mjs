import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import os from "os";
import path from "path";
import {
  parseDbHost,
  backupFilename,
  selectBackupsToDelete,
  needsBackup,
  getLatestBackupMtimeMs,
} from "./backupService.js";

test("parseDbHost splits host:port", () => {
  assert.deepEqual(parseDbHost("db:5432"), { host: "db", port: 5432 });
});

test("parseDbHost defaults to localhost:5432 when empty", () => {
  assert.deepEqual(parseDbHost(""), { host: "localhost", port: 5432 });
});

test("backupFilename produces a sortable, filesystem-safe timestamped name", () => {
  const name = backupFilename(new Date("2026-12-31T10:15:00.000Z"));
  assert.equal(name, "alpr-backup-2026-12-31T10-15-00-000Z.tar.gz");
});

test("selectBackupsToDelete keeps the newest N and drops the rest", () => {
  const files = [
    "alpr-backup-2026-12-01T00-00-00-000Z.tar.gz",
    "alpr-backup-2026-12-02T00-00-00-000Z.tar.gz",
    "alpr-backup-2026-12-03T00-00-00-000Z.tar.gz",
    "not-a-backup.txt",
  ];
  const toDelete = selectBackupsToDelete(files, 2);
  assert.deepEqual(toDelete, ["alpr-backup-2026-12-01T00-00-00-000Z.tar.gz"]);
});

test("needsBackup is true when no backup exists yet", () => {
  assert.equal(needsBackup(null), true);
});

test("needsBackup is false for a backup younger than the max age", () => {
  const now = Date.parse("2026-12-31T10:00:00.000Z");
  const latest = now - 1 * 60 * 60 * 1000; // 1h old
  assert.equal(needsBackup(latest, now), false);
});

test("needsBackup is true once a backup is older than the max age", () => {
  const now = Date.parse("2026-12-31T10:00:00.000Z");
  const latest = now - 24 * 60 * 60 * 1000; // 24h old
  assert.equal(needsBackup(latest, now), true);
});

test("getLatestBackupMtimeMs returns null when the directory doesn't exist", async () => {
  const result = await getLatestBackupMtimeMs("/nonexistent/backup/dir/for/test");
  assert.equal(result, null);
});

test("getLatestBackupMtimeMs returns null when no backup files are present", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alpr-backup-test-"));
  try {
    await fs.writeFile(path.join(dir, "not-a-backup.txt"), "x");
    const result = await getLatestBackupMtimeMs(dir);
    assert.equal(result, null);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("getLatestBackupMtimeMs returns the mtime of the newest backup file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "alpr-backup-test-"));
  try {
    const older = path.join(dir, "alpr-backup-2026-12-01T00-00-00-000Z.tar.gz");
    const newer = path.join(dir, "alpr-backup-2026-12-02T00-00-00-000Z.tar.gz");
    await fs.writeFile(older, "x");
    await fs.writeFile(newer, "x");

    const oldTime = new Date("2026-12-01T00:00:00.000Z");
    const newTime = new Date("2026-12-02T00:00:00.000Z");
    await fs.utimes(older, oldTime, oldTime);
    await fs.utimes(newer, newTime, newTime);

    const result = await getLatestBackupMtimeMs(dir);
    assert.equal(result, newTime.getTime());
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
