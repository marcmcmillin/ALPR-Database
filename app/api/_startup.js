import { initializeAuth } from "@/lib/auth";
import { ensureBackupScheduler } from "@/lib/backupService";

let initialized = false;
let initializationPromise = null;

export async function ensureInitialized() {
  if (initialized) return;

  // If initialization is in progress, wait for it
  if (initializationPromise) {
    await initializationPromise;
    return;
  }

  // Start initialization
  initializationPromise = (async () => {
    try {
      await initializeAuth();
      ensureBackupScheduler();
      initialized = true;
    } catch (error) {
      console.error("Failed to initialize auth system:", error);
      throw error;
    } finally {
      initializationPromise = null;
    }
  })();

  await initializationPromise;
}
