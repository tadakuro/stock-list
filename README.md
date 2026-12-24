# hermes

A simple shared table: **item name, qty, stock**. Anyone with the link can read it.
Only you can edit, behind an owner password.

## How it works

- `site/index.html` — public read-only table. Sells-out rows are highlighted. Polls every 60s.
- `site/edit.html` — owner page. Ask for the password, then add / edit / delete rows.
- `worker/worker.js` — Cloudflare Worker + D1.
  - `GET  /api/items`            public read (no password)
  - `GET  /api/check`            protected password probe
  - `POST /api/items`            create (password)
  - `PATCH /api/items/:id`       edit (password)
  - `DELETE /api/items/:id`      delete (password, soft)
- Writes are rejected unless the request carries `Authorization: Bearer <EDIT_KEY>`.

## First-time setup

1. Create the D1 database:
   ```bash
   cd worker
   wrangler d1 create hermes
   ```
   Copy the `database_id` it prints into `wrangler.toml` (replacing `REPLACE_WITH_D1_DATABASE_ID`).

2. Apply the schema (creates the separate `hermes_items` table — it does not touch
   sales-notes' tables):
   ```bash
   wrangler d1 execute hermes --file=./schema.sql --remote
   ```

3. Set the owner password (a long random string):
   ```bash
   wrangler secret put EDIT_KEY
   ```
   Alternatively, set `EDIT_KEY_SALT`, `EDIT_KEY_HASH`, and `EDIT_KEY_ITERATIONS`
   in `wrangler.toml` `[vars]` to a salted PBKDF2-SHA256 hash of the password
   (the Worker checks this when `EDIT_KEY` is not set).

4. Deploy the Worker:
   ```bash
   wrangler deploy
   ```
   Note the Worker URL, e.g. `https://hermes.<your-subdomain>.workers.dev`.

5. Put that URL into the pages. Edit the two HTML files and set:
   - in `site/index.html`: `const API = 'https://<worker-origin>/api/items';`
   - in `site/edit.html`: `const API_BASE = 'https://<worker-origin>/api';`

   Easiest: set `window.STOCK_API` in `site/config.js` to the Worker origin
   (e.g. `https://hermes.<subdomain>.workers.dev` — with or without a trailing `/api`).

6. Push to `main`. GitHub Actions deploys the Worker (needs `CF_API_TOKEN` and
   `CF_ACCOUNT_ID` repo secrets) and the static site to Pages.

## Repository secrets

- `CF_API_TOKEN` — Cloudflare token with Worker+D1 edit permission
- `CF_ACCOUNT_ID` — your Cloudflare account id

## Deploying via GitHub Actions (recommended)

The workflow `.github/workflows/deploy.yml` does everything through Cloudflare's API
(no local wrangler login needed):

- **On every push to `main`**: deploys the Worker, then deploys the static site to Pages.
- **Manually (Actions tab → Run workflow → check `apply_schema`)**: also applies
  `worker/schema.sql` (creates the `hermes_items` table). It's idempotent.

Required repo secrets:
- `CF_API_TOKEN` — Cloudflare API token with Workers + D1 edit permission
- `CF_ACCOUNT_ID` — your Cloudflare account ID

To deploy for the first time:
1. Create the D1 database in the dashboard and copy its **Database ID** (keep the one
   already in `worker/wrangler.toml` if it's the correct one).
2. Add the two secrets above in repo *Settings → Secrets and variables → Actions*.
3. Actions → Deploy → **Run workflow** → check `apply_schema` → Run.
4. After the Worker deploys, copy its URL and set `site/config.js`:
   `window.STOCK_API = "https://hermes.<subdomain>.workers.dev";`
   then push (that also deploys the pages).
5. The owner password is set as a Worker secret, not in Actions: `wrangler secret put
   EDIT_KEY` once locally, OR set it via `wrangler secret put` in the dashboard's
   Worker settings → Variables/Secrets. (Actions cannot set secrets from a repo
   variable safely; use the dashboard or a one-time local command.)

## Tests

```bash
node test/worker.test.js   # 16 checks: auth (401), create/patch/delete, validation
node test/pages.test.js    # public table + sold-out highlight + owner password gate
```

## Notes / limits

- The public page is fully public by design. Do **not** put anything secret in it.
- `qty` = sold/ordered amount, `stock` = currently on hand. Sold out = stock <= 0.
- Soft deletes keep the row in D1 but hide it from the public list.
- No authentication for readers (as requested). Editing is guarded by the password
  only on the Worker; the password is sent per request and never stored in the page.
