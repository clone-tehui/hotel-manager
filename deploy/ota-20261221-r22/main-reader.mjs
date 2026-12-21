// Transaction-scoped coordination between OTA and CH. No session locks on pooled connections.
// A slow peer must never prevent a reconciliation or cause an unbounded wait.
async function coordinate(tx) {
 for(let retry=0;retry<=12;retry++){
  const [r]=await tx.$queryRawUnsafe('SELECT pg_try_advisory_xact_lock(22061221,4419) AS acquired');
  if(r.acquired || retry===12) return;
  await new Promise(resolve=>setTimeout(resolve,200));
 }
}
// Adapter exposes SELECT only. Use a dedicated non-owner PostgreSQL login with
// SELECT on exactly users, rooms, buildings, reservations; NO PMS application key.
export class MainReader {
 constructor(prisma,sourceId){this.prisma=prisma;this.sourceId=sourceId;}
 async user(id){const rows=await this.prisma.$queryRawUnsafe('SELECT id, role::text AS role, "isActive", "isLocked" FROM users WHERE id = $1',id);return rows[0]??null;}
 async assertReadOnly(){
  const [role]=await this.prisma.$queryRawUnsafe(`SELECT r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb,
   current_setting('default_transaction_read_only') AS readonly,
   has_schema_privilege(current_user,'public','CREATE') AS schema_create,
   EXISTS(SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p') AND has_table_privilege(c.oid,'INSERT,UPDATE,DELETE,TRUNCATE')) AS can_write
   FROM pg_roles r WHERE r.rolname=current_user`);
  if(!role||role.rolsuper||role.rolbypassrls||role.rolcreaterole||role.rolcreatedb||role.readonly!=='on'||role.schema_create||role.can_write)throw new Error('OTA main reader must use a restricted SELECT-only PostgreSQL role');
 }
 async snapshot(last){return this.prisma.$transaction(async tx=>{
  await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
  await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '15000ms'");
  if(this.optimized)await coordinate(tx);
  const rooms=await tx.$queryRawUnsafe('SELECT r.id, r.number, r."buildingId", r."isActive", r."deletedAt", b.name AS "propertyName" FROM rooms r JOIN buildings b ON b.id=r."buildingId"');
  let proof;
  if(this.optimized){
   const [{stamp}]=await tx.$queryRawUnsafe(`SELECT encode(sha256(string_agg(record_send(q),''::bytea ORDER BY q.id)),'hex') AS stamp FROM (SELECT id, "roomId", "primaryGuestName", "reservationCode", source, "checkInDate", "checkOutDate", status::text AS status, "deletedAt", "updatedAt", "pricePerNight", "discountAmount", "depositAmount", "totalAmount", "totalNights", adults, children, company, "ratePlanName", notes FROM reservations) q`);
   if(stamp!==null && !/^[0-9a-f]{64}$/.test(stamp))throw Error('Invalid booking checksum');
   const catalog=JSON.stringify(rooms.slice().sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0));
   proof={catalog,stamp};
   if(last && last.stamp===stamp && last.catalog===catalog)return {unchanged:true};
  }
  const bookings=await tx.$queryRawUnsafe('SELECT id, "roomId", "primaryGuestName", "reservationCode", source, "checkInDate", "checkOutDate", status::text AS status, "deletedAt", "updatedAt", "pricePerNight", "discountAmount", "depositAmount", "totalAmount", "totalNights", adults, children, company, "ratePlanName", notes FROM reservations');
  return {...(proof?{proof}:{}),complete:true,rooms:rooms.map(r=>({id:r.id,propertyId:r.buildingId,label:r.number,propertyName:r.propertyName,active:r.isActive&&!r.deletedAt})),bookings:bookings.map(b=>({id:b.id,roomId:b.roomId,guestName:b.primaryGuestName,externalCode:b.reservationCode,channel:b.source??'main',checkInDate:b.checkInDate.toISOString(),checkOutDate:b.checkOutDate.toISOString(),status:b.status,notes:b.notes??'',pricePerNight:Number(b.pricePerNight??0),discountAmount:Number(b.discountAmount??0),depositAmount:Number(b.depositAmount??0),totalAmount:Number(b.totalAmount??0),totalNights:b.totalNights??0,adults:b.adults??1,children:b.children??0,company:b.company??'',ratePlanName:b.ratePlanName??'',deletedAt:b.deletedAt?.toISOString()??null,updatedAt:b.updatedAt.toISOString()}))};
 },{isolationLevel:'RepeatableRead',timeout:25000,maxWait:5000});}
}
export class SyncWorker {
 constructor(store,reader){this.store=store;this.reader=reader;this.running=false;}
 async tick(){
  if(this.running)return false;
  this.running=true;
  try{
   const source=this.reader.sourceId;
   const seq=this.store.beginSync(source);
   const prior=this.last;
   const reuse=prior && prior.source===source && performance.now()-prior.at<600000 && this.store.getMeta('applied')===prior.sequence;
   const data=await this.reader.snapshot(reuse?prior.proof:undefined);
   if(data.unchanged && reuse){
    const ok=this.store.confirmUnchanged(source,seq,prior.sequence);
    if(ok)prior.sequence=seq;
    else this.last=null;
    return ok;
   }
   const ok=this.store.applySnapshot(source,seq,data);
   this.last=ok&&data.proof?{proof:data.proof,source,sequence:seq,at:performance.now()}:null;
   return ok;
  }catch{this.last=null;this.store.syncFailed();return false;}
  finally{this.running=false;}
 }
}
