import { cleanupExpiredGrants } from "./d1-cleanup.ts";
import { cleanupExpiredSessions } from "./session-kv-cleanup.ts";

function errorClassName(error: unknown): string {
  return error instanceof Error ? error.name : "UnknownError";
}

export async function runHourlyCleanup(env: Env): Promise<void> {
  try {
    await cleanupExpiredGrants(env);
  } catch (error) {
    console.error("d1-cleanup failed", { error: errorClassName(error) });
  }
  try {
    await cleanupExpiredSessions(env);
  } catch (error) {
    console.error("session-kv-cleanup failed", {
      error: errorClassName(error),
    });
  }
}
