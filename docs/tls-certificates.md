# TLS certificate for the device broker

Devices and the desktop/mobile apps connect to MQTTS at
`iot.trackbudget.app:8883`. nginx terminates TLS there with
`./certs/fullchain.pem` and `./certs/privkey.pem` (see `nginx.conf`, `stream`
block). The web app is not affected: it goes through Cloudflare on
`mqtt.trackbudget.app`, which has its own certificate.

The certificate used to be issued by hand and expired on 2026-09-09. The
desktop app then refused to connect (`invalid peer certificate: Expired`).
Devices kept working only because the firmware does not validate the server
certificate yet.

## How renewal works now

- nginx answers Let's Encrypt HTTP-01 challenges for `iot.trackbudget.app` on
  port 80 from the `certbot_www` volume. That host is DNS-only, so Let's Encrypt
  reaches the server directly.
- The `certbot` service runs `certbot renew` every 12 hours. When a renewal
  happens it copies the new files into `./certs`.
- nginx reloads itself every 12 hours, so a renewed certificate is live within
  a day. Let's Encrypt renews 30 days before expiry, so there is plenty of slack.

## One-time setup (on the server, after deploying this change)

`certbot renew` only renews certificates certbot already manages, so issue the
first one through it. Run these from the deploy directory:

```sh
# 1. Issue the certificate (replace the email; Let's Encrypt sends expiry warnings there).
docker compose --env-file .env.production run --rm --entrypoint certbot certbot \
  certonly --webroot -w /var/www/certbot -d iot.trackbudget.app \
  --email you@example.com --agree-tos --no-eff-email

# 2. Put it where nginx reads it.
docker compose --env-file .env.production run --rm --entrypoint sh certbot -c \
  'cp -L /etc/letsencrypt/live/iot.trackbudget.app/fullchain.pem /etc/letsencrypt/live/iot.trackbudget.app/privkey.pem /certs/'

# 3. Load it now instead of waiting for the next scheduled reload.
docker compose --env-file .env.production exec nginx nginx -s reload
```

## Check it

From any machine:

```sh
echo | openssl s_client -connect iot.trackbudget.app:8883 -servername iot.trackbudget.app 2>/dev/null \
  | openssl x509 -noout -dates
```

`notAfter` should be about 90 days out.
