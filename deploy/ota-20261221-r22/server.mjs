import { createRequire } from 'node:module';
import { OtaStore } from './store.mjs';
import { MainReader,SyncWorker } from './main-reader.mjs';
import { authenticate } from './auth.mjs';
import { createOtaServer } from './controller.mjs';
const require=createRequire(process.env.OTA_PRISMA_PACKAGE_JSON??new URL('../api/package.json',import.meta.url));
const {PrismaClient}=require('@prisma/client');
const {OTA_MAIN_READONLY_URL,OTA_DB_PATH,OTA_SOURCE_ID,JWT_SECRET}=process.env;
if(!OTA_MAIN_READONLY_URL||!OTA_DB_PATH||!OTA_SOURCE_ID)throw new Error('Explicit readonly source, identity and OTA database required');
// Never fall back to main DATABASE_URL or main write credentials.
const prisma=new PrismaClient({datasources:{db:{url:OTA_MAIN_READONLY_URL}}});
const reader=new MainReader(prisma,OTA_SOURCE_ID);await reader.assertReadOnly();reader.optimized=true;const store=new OtaStore(OTA_DB_PATH);
const auth=authenticate({jwtSecret:JWT_SECRET,userGrants:JSON.parse(process.env.OTA_USER_GRANTS_JSON??'{}'),keys:JSON.parse(process.env.OTA_KEYS_JSON??'[]'),reader});
const worker=new SyncWorker(store,reader);await worker.tick();
const timer=setInterval(()=>void worker.tick(),Math.max(10000,Number(process.env.OTA_SYNC_INTERVAL_MS)||30000));
const server=createOtaServer({store,auth}); server.requestTimeout=30000;server.headersTimeout=10000;
server.listen(Number(process.env.OTA_PORT??3025),process.env.OTA_HOST??'127.0.0.1');
async function stop(){clearInterval(timer);server.closeAllConnections();server.close(async()=>{while(worker.running)await new Promise(r=>setTimeout(r,50));store.close();await prisma.$disconnect();});}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
