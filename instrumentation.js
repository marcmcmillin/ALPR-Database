export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureBackupScheduler } = await import("./lib/backupService.js");
    ensureBackupScheduler();
  }
}
