# Self-hosted server (nginx + pm2)

www.edfinco.com runs on a Debian 13 droplet (512 MB RAM). nginx handles HTTPS and passes
requests to the Next.js app, which pm2 runs on `127.0.0.1:3000`.

| Piece | Where |
|---|---|
| App process | pm2, `ecosystem.config.cjs` (name `edfinco-site`), starts at boot via `pm2-root.service` |
| Settings and secrets | `.env` in this folder (`APP_URL=https://www.edfinco.com`, `DATABASE_URL`) |
| Database | Postgres 17 (Debian package) on this server, `127.0.0.1:5432` only; database and role `edfinco`. Low-memory settings in `/etc/postgresql/17/main/conf.d/edfinco.conf` |
| Database backups | `/etc/cron.d/edfinco-db-backup`: nightly `pg_dump` at 03:15 UTC into `/var/backups/edfinco/`, kept 14 days |
| nginx site | `/etc/nginx/sites-available/edfinco` (+ `/etc/nginx/snippets/edfinco-ssl.conf`) |
| TLS certificate | Let's Encrypt, `/etc/letsencrypt/live/www.edfinco.com/`, renewed by `certbot.timer` (webroot `/var/www/letsencrypt`); nginx reloads after a renewal |
| Logs | `pm2 logs edfinco-site` (`/root/.pm2/logs/`, rotated weekly by `/etc/logrotate.d/pm2-root`); nginx in `/var/log/nginx/` |

`http://`, `edfinco.com` and `https://edfinco.com` all redirect (301) to `https://www.edfinco.com`.
nginx serves `/_next/static/` from disk with a one-year cache and sends everything else to the app.
nginx replaces `X-Forwarded-For`/`X-Real-IP` with the real visitor address and clears
`CF-Connecting-IP`, so visitors can't fake their IP past the per-IP rate limits (`lib/server/http.ts`).

## Deploy a new version

```bash
cd /home/edfinco-site && git pull
cd edfinco-site && npm ci && npm run build
pm2 reload edfinco-site
```

## Useful commands

```bash
pm2 ls                      # status
pm2 logs edfinco-site       # live logs
nginx -t && systemctl reload nginx
certbot renew --dry-run     # test certificate renewal
sudo -u postgres psql edfinco   # database shell
```

## Database

The app creates its tables and imports the starter content on the first request after a start
(`lib/server/schema.ts`, `lib/server/seed.ts`), so a new or empty database needs no setup beyond
`DATABASE_URL=postgres://edfinco:<password>@127.0.0.1:5432/edfinco` in `.env`.

The backups are on the same disk as the database, so copy them off the server now and then (or
point a backup service at `/var/backups/edfinco/`). To restore one:

```bash
pm2 stop edfinco-site
sudo -u postgres pg_restore --clean --if-exists -d edfinco /var/backups/edfinco/edfinco-YYYY-MM-DD.dump
pm2 start edfinco-site
```

`.data/pglite` is the embedded database used only for local development; production does not use it.

The old `edfinco-site.service` systemd unit is disabled; pm2 replaced it.
