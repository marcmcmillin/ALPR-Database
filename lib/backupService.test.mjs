import test from "node:test";
import assert from "node:assert/strict";
import { parseDbHost, backupFilename, selectBackupsToDelete } from "./backupService.js";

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
