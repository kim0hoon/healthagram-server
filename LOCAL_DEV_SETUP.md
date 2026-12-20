# Healthagram Worker - Local D1 setup

This setup creates a local D1 database schema for `wrangler dev`. It is intentionally separate from the existing Cloudflare production D1 database.

## 1. Add the migration

Copy `migrations/0001_initial_schema.sql` into the Worker project:

```text
healthagram-auth/
├── migrations/
│   └── 0001_initial_schema.sql
├── src/
├── wrangler.jsonc
└── package.json
```

## 2. Update the existing D1 binding

In the existing `wrangler.jsonc`, add these properties to the existing `d1_databases[0]` object:

```jsonc
"database_name": "healthagram-db",
"migrations_dir": "migrations"
```

Keep the existing `binding: "DB"` and existing production `database_id` exactly as they are. Do not replace the database ID or create a new D1 resource.

## 3. Apply only to the local database

From the directory containing `wrangler.jsonc`, run:

```powershell
npx.cmd wrangler d1 migrations apply DB --local
```

The `--local` flag is essential. Do not use `--remote`, and do not omit `--local` for this setup.

Confirm the migration with `y` if Wrangler asks.

## 4. Verify local tables

```powershell
npx.cmd wrangler d1 execute DB --local --command "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
```

Expected application tables:

- `auth_codes`
- `instagram_accounts`
- `sessions`
- `users`

Wrangler also creates `d1_migrations` to track applied migrations.

Check migration state:

```powershell
npx.cmd wrangler d1 migrations list DB --local
```

## 5. Optional local secrets

Copy `.dev.vars.example` to `.dev.vars` only when you need to test code paths that require local secrets. `.dev.vars` must remain untracked by Git.

Generate a separate local encryption key and API test key with Node.js:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Use the first output for `META_TOKEN_ENCRYPTION_KEY` and the second for `HEALTHAGRAM_API_KEY`. Do not use the production encryption key or production API key locally.

Add `META_APP_SECRET` only if you are explicitly testing Meta code exchange in a separate development OAuth setup. Add `OPENAI_API_KEY` only if you are testing AI review locally. Do not copy production `META_ACCESS_TOKEN` into local settings.

## 6. Run the Worker

```powershell
npm.cmd run dev
```

Wrangler uses local D1, KV, and R2 emulation by default. Do not add `--remote` to `wrangler dev`.

## Important: OAuth callback is not yet local-ready

The current application config uses the production callback URL:

`https://healthagram-auth.gns9460.workers.dev/auth/meta/callback`

Therefore, a login started by the local Worker will not complete against the local KV/D1 state: Meta will return to the production Worker. A separate development callback URL and Meta app redirect configuration are needed before end-to-end local OAuth testing. Do not change the production callback configuration as part of this D1 setup.

## Safety

- These commands use `--local` explicitly and must not touch the production D1 database.
- Never use `wrangler d1 migrations apply DB --remote` for this local setup.
- Never run `wrangler deploy` as part of this task.

## 7. Prevent real Instagram publishing outside Production

The Worker only calls Meta's `/{instagram-user-id}/media_publish` endpoint when
both conditions are met:

- `APP_ENV` is exactly `production`.
- `INSTAGRAM_PUBLISH_ENABLED` is exactly `true`.

For local development, add these values to `.dev.vars`:

```dotenv
APP_ENV="development"
INSTAGRAM_PUBLISH_ENABLED="false"
```

The Dev Wrangler environment will also define `APP_ENV=development` and
`INSTAGRAM_PUBLISH_ENABLED=false`. The environment check is an additional guard,
so setting the publish flag to `true` accidentally in Dev still does not publish.

In the top-level Production Worker, `APP_ENV` is set to `production` in
`wrangler.jsonc`. The `INSTAGRAM_PUBLISH_ENABLED` value is intentionally managed
as a Cloudflare Secret, not committed to source control. Before deploying the
new Worker code to Production, explicitly set that Production secret to `true`.
If it is missing or has any other value, the Worker will not call
`media_publish`.

When publishing is disabled, `/api/publish` can still create a Meta media
container and wait for it to become `FINISHED`. It then returns
`published: false` and `dryRun: true` without publishing to the Instagram feed.
This still contacts the real Meta Graph API if valid credentials are configured;
it only prevents the final public Instagram post.
