# Changelog

What changed in each release of Panara Cloud, newest first. To update, see
[`docs/install.md`](docs/install.md#update).

## Unreleased

## 0.2.6 - 2026-12-15

The panel now checks where a request came from before it trusts the client address.

### Highlights

- **Client addresses come only through the panel's own proxy.** Traefik marks requests on the panel's routes with a secret the installer creates (`/etc/panara-cloud/secrets/via-secret`). The web server believes a forwarded address only on those requests. Sign-in and two-factor limits, sessions and the audit log all use it. See "The client address" in [`docs/architecture.md`](docs/architecture.md#the-client-address).
- **Panels updated with the Update button set this up by themselves.** About 90 seconds after the new agent starts, it creates the secret and restarts the panel's web service once. Traefik's main config gains the matching header cleanup, which applies from Traefik's next restart.
- **Connecting a server to a panel behind Cloudflare** registers the server's own address.

### Also new

- The Traefik file browser no longer shows the two files that hold this setup.
- Domains and container labels can't use the panel's internal middleware.
- In development, the server connect command needs `PANARA_CLOUD_PROXY_SECRET` (see `apps/web/README.md`).
