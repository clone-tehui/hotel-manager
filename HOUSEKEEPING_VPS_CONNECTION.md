# Housekeeping VPS connection — October 3, 2026

## Current verified state

The existing PMS VPS source was selectively extended with `housekeeping-sync`, the restricted integration-key guard, and stable signed webhook envelope/retry IDs. The reservation service and Prisma schema retained their original VPS checksums; this is not a wholesale replacement from GitHub. The new PMS API image is `hotel-manager-api:housekeeping-20261003`. Both PMS and Housekeeping API health checks pass; Housekeeping has 109 mirrored rooms and HEALTHY sync.

One dedicated API key covers the Housekeeping integration routes with `housekeeping:sync:read`, `housekeeping:rooms:read`, `housekeeping:reservations:read`, and `housekeeping:rooms:write`. Do not give it unrestricted access to guest identities, finance, administration, or unrelated integrations. Employee PIN sessions remain separate. Signed webhooks use a separate HMAC secret.

## Network and configuration

The internal Docker network `chihome_housekeeping_link` is externally managed by Compose. Attach only the two API services alongside each service's own original network. PMS alias: `hotel-manager-link`; Housekeeping alias: `housekeeping-link`. Housekeeping's private environment uses `HOTEL_MANAGER_BASE_URL=http://hotel-manager-link:3001`, integration mode enabled, and the dedicated key. PMS's signed webhook target is `http://housekeeping-link:3001/api/integrations/hotel-manager/webhook`; subscriptions cover reservation create/update/cancel/check-in/check-out/room-change and room status changes. Do not subscribe n8n or change its configuration as part of this deployment.

## Privileged one-time provisioning

`apps/api/scripts/provision-housekeeping.cjs` is a container-root console utility, not an HTTP authentication bypass or public endpoint. It invokes the existing `ApiKeysService.create` and `WebhooksController.createWebhook` administrative implementation without forging a JWT or inserting keys via SQL. Xieu explicitly authorized this key/webhook provisioning. Require `HOUSEKEEPING_ROOT_PROVISION=approved`, pass `{"secret":"..."}` on stdin, and redirect stdout straight to a root-only private file. It returns the full key once. Never copy stdout, keys, signing secrets, cookies, or DB backups into Git or Obsidian. It refuses duplicate active keys of its fixed name; restore/recover the root-only provisioning receipt rather than rerunning blindly.

For the deployed filesystem layout, the console file can be copied to `/app/provision-housekeeping.cjs` and run through `docker exec -i -e HOUSEKEEPING_ROOT_PROVISION=approved chihome_hotel-api-1 node /app/provision-housekeeping.cjs`. Mount or redirect private input/output separately; do not embed values in commands committed to the repo.

## Evidence and rollback

- PMS sync contract build/test passes VACANT/RESERVED writeback policy, stale/occupied guards and retry idempotence. JWT active/locked policy tests pass.
- Live read routes return 200, anonymous requests 401, unrelated routes with this key 403. A write probe on a nonexistent room returns 404 without changing a real room.
- A read-only snapshot of an actual room was published through the dedicated signed delivery path twice with the same event ID: both deliveries returned 201; Housekeeping persisted one PROCESSED inbox entry. No PMS room/booking was mutated and no event was sent to unrelated webhooks.
- Real checkout/check-in latency, outage recovery over time, and cleaning-approved writeback on an actually cleaned production room still require operational acceptance; do not mark rooms clean merely to test.
- Rollback image: `hotel-manager-api:pre-housekeeping-20261003-213126`; database backup: `/opt/chihome-hotel-manager/pms-pre-housekeeping-20261003-213126.dump`, root-only. Rollback must disable Housekeeping integration/writeback first and restore the previous API/Compose override. Do not restore the full PMS database blindly after new bookings have arrived.
- No new schema migration/db push was run. No Git commit or push was made by this session.
