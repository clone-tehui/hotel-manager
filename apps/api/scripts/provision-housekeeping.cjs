require('reflect-metadata');
const { PrismaService } = require('/app/dist/src/prisma/prisma.service');
const { ApiKeysService } = require('/app/dist/src/api-keys/api-keys.service');
const { WebhooksController } = require('/app/dist/src/webhooks/webhooks.controller');
const { WebhooksService } = require('/app/dist/src/webhooks/webhooks.service');
const { EventEmitter2 } = require('/app/node_modules/@nestjs/event-emitter');

async function main() {
  if (process.env.HOUSEKEEPING_ROOT_PROVISION !== 'approved') throw new Error('Explicit root provisioning approval required');
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const config = JSON.parse(input);
  if (typeof config.secret !== 'string' || config.secret.length < 32) throw new Error('Invalid signing secret');
  const prisma = new PrismaService();
  await prisma.onModuleInit();
  const keys = new ApiKeysService(prisma);
  let created;
  try {
    const existing = await keys.findAll();
    if (existing.some(key => key.name === 'ChiHomeHousekeeping dedicated integration' && key.isActive)) throw new Error('Key already exists; recover the private provisioning file instead of creating duplicates');
    created = await keys.create({ name: 'ChiHomeHousekeeping dedicated integration', scopes: ['housekeeping:sync:read', 'housekeeping:rooms:read', 'housekeeping:reservations:read', 'housekeeping:rooms:write'] });
    const controller = new WebhooksController(new WebhooksService(prisma), prisma, new EventEmitter2());
    const webhook = await controller.createWebhook({ name: 'ChiHomeHousekeeping signed events', url: 'http://housekeeping-link:3001/api/integrations/hotel-manager/webhook', secret: config.secret, events: ['reservation.created', 'reservation.updated', 'reservation.cancelled', 'reservation.checked_in', 'reservation.checked_out', 'reservation.room_changed', 'room.status_changed'], isActive: true });
    process.stdout.write(JSON.stringify({ key: created.key, keyId: created.id, webhookId: webhook.data.id }));
  } catch (error) {
    if (created) await keys.revoke(created.id);
    throw error;
  } finally { await prisma.onModuleDestroy(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
