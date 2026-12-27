export async function cleanupExpiredGrants(env: Env): Promise<void> {
  const result = await env.AUTH_DB.prepare(
    "DELETE FROM unlock_grants WHERE expires_at <= ?",
  )
    .bind(Date.now())
    .run();
  console.log("d1-cleanup", { deleted: result.meta.changes ?? 0 });
}
