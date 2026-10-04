# Housekeeping VPS connection — October 3, 2026

## Cross-project handoff — October 4, 2026, 22:35 ICT

PMS commits `2dc419e`, `3e2c688`, and `f0ecb29` add Housekeeping report/status support, its report migration, and bedroom metadata for cleaning scores. PMS booking/check-in/check-out remains authoritative. Both canonical shared Obsidian project notes have been updated without credentials or guest data.

Housekeeping-only commits `10364ee`, `6b5a4cb`, and `b350221` deliver the compact dashboard, current-guest checkout display, and next-checkout cleaning availability. Deployed API/web image: `20261004-next-clean`; 37 API fixture tests passed and live dashboard labels/actions were inspected. This is not a new full PMS acceptance run. No PMS or n8n deployment was performed for these dashboard/availability fixes.

## Verified state on October 3, 2026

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
- At the October 3 connection milestone, no new schema migration/db push was run. Subsequent feature commits and deployment are recorded below.

## Feature deployment — October 4, 2026, 05:41 ICT

The VPS architecture is AMD64, not ARM64. New images were built on the VPS, preserving the existing PMS API source/schema hotfixes and adding only the Housekeeping controller, report model/migration, and room-status display. Current images are `hotel-manager-api:20261004-housekeeping` and `hotel-manager-web:20261004-housekeeping`; Housekeeping runs API/web `20261004-feature`. Compose overrides on disk reference the new images, so a restart will not revert them.

Both databases were backed up before migration. Root-only backups and the prior Compose overrides are under `/opt/hk-feature-20261004/backups/`. `/opt/hk-feature-20261004/rollback.sh` restores the prior application images without overwriting new bookings or evidence. Keep the additive schema during application rollback; do not restore the entire databases blindly.

The initial dry-run detected an unrelated pending currency migration whose columns already existed. Its explicit SQL transaction did not commit; Prisma recorded the failed attempt. The candidate image excludes that unrelated migration. Its failed history was marked rolled back using Prisma, then the dedicated `20261003230000_housekeeping_reports` migration passed on an isolated restored database and production. Housekeeping's `20261003230000_lost_found_context` migration also passed. No existing booking API contract was changed.

Verification: both public API health endpoints return 200; PMS API/web and Housekeeping API are healthy, Housekeeping web is running. Scoped operations returns 200 with 93 active PMS rooms matching 93 active mirrors and HEALTHY sync. Exact checkout guest context passed without printing guest details; anonymous access is 401, unrelated routes with the key are 403, a report for a nonexistent room is 404 without mutation. Housekeeping API tests passed 26/26 with real S3-compatible test storage and web tests 1/1. An isolated synthetic flow covered two cleaners, BEFORE 2 / LOST_FOUND 1 / AFTER 2, private image reads, contact-status audit and durable submission outbox. The isolated PMS report test confirmed visibility, duplicate idempotence and older-report rejection. A 390×844 live browser check confirmed the mobile task layout and Lost & Found filters. No real room was marked clean to test.
