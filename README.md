# Mizuki-cron

Cron helper for Amia33/Mizuki-blog  
Following is the template's README.

```txt
npm install
npm run dev
```

```txt
npm run deploy
```

Bindings are declared in `cloudflare.config.ts`. To generate the `Env` type from it, run:

```txt
npm run typecheck
```

Then pass `Env` as the generic when instantiating `Hono`:

```ts
// src/index.ts
const app = new Hono<{ Bindings: Env }>();
```

## Purging unlock grants

After rotating the protected password in the blog, revoke existing access for one target:

```txt
pnpm purge-grants -- --type <post|gallery> --slug <slug> [--dry-run] [--force]
```

This deletes matching `unlock_grants` rows from D1 and matching Astro session entries from the `SESSION` KV namespace. Use `--dry-run` to preview counts without mutating. The script uses the local `cf` CLI, so authenticate first with `cf auth login` or set `CLOUDFLARE_API_TOKEN`; pass `--force` when cf asks for delete confirmation in non-interactive sessions.
