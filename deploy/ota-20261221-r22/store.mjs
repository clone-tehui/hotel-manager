import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { statSync,openSync,closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
export class Fault extends Error { constructor(status, message) { super(message); this.status=status; } }
export const statuses=['PENDING','BOOKED','PENDING_CHECKIN','IN_HOUSE','CHECKED_OUT','CANCELLED'];
const text=(v,n,max=160)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw new Fault(400,`Invalid ${n}`);return v.trim();};
export const bookingFields=['propertyId','roomId','guestName','channel','externalCode','checkInDate','checkOutDate','status','notes','company','adults','children','ratePlanName','pricePerNight','discountAmount','depositAmount','internalNotes','threadId'];
export function validate(body) {
 const keys=bookingFields;
 if(!body||Array.isArray(body)||Object.keys(body).some(k=>!keys.includes(k)))throw new Fault(400,'Unknown booking fields');
 const b={}; for(const k of ['propertyId','roomId','guestName','channel','externalCode']) b[k]=text(body[k],k);
 for(const k of ['checkInDate','checkOutDate']) { const v=text(body[k],k); if(!/T.*(?:Z|[+-]\d\d:\d\d)$/.test(v)||!Number.isFinite(Date.parse(v)))throw new Fault(400,`Timezone required: ${k}`); b[k]=new Date(v).toISOString(); }
 if(b.checkInDate>=b.checkOutDate)throw new Fault(400,'Checkout must follow checkin');
 b.status=body.status??'BOOKED'; if(!statuses.includes(b.status))throw new Fault(400,'Invalid status');
 for(const k of ['company','ratePlanName','internalNotes','threadId']) { b[k]=body[k]??''; if(typeof b[k]!=='string'||b[k].length>(k==='internalNotes'?2000:160))throw new Fault(400,`Invalid ${k}`); }
 for(const k of ['pricePerNight','discountAmount','depositAmount']) { b[k]=body[k]??0; if(typeof b[k]!=='number'||!Number.isFinite(b[k])||b[k]<0||b[k]>9999999999.99||Math.abs(b[k]*100-Math.round(b[k]*100))>0.001)throw new Fault(400,`Invalid ${k}`); }
 for(const k of ['adults','children']) { b[k]=body[k]??(k==='adults'?1:0);if(!Number.isInteger(b[k])||b[k]<0||b[k]>100)throw new Fault(400,`Invalid ${k}`); }
 b.totalNights=Math.max(1,Math.ceil((Date.parse(b.checkOutDate)-Date.parse(b.checkInDate))/86400000));b.totalAmount=Math.max(0,Math.round((b.pricePerNight*b.totalNights-b.discountAmount)*100)/100);
 b.channel=b.channel.toLowerCase(); b.notes=body.notes==null?'':String(body.notes); if(b.notes.length>2000)throw new Fault(400,'Notes too long'); return b;
}
// Unknown legacy actors must never be inferred to be UI users.
const actorSource=actor=>typeof actor==='string'&&actor.startsWith('key:')?'api':typeof actor==='string'&&actor.startsWith('user:')?'manual':'unknown';
const historySourceSql=alias=>`CASE WHEN ${alias}source IN ('api','manual') THEN CASE WHEN ${alias}actor LIKE 'key:%' THEN 'api' WHEN ${alias}actor LIKE 'user:%' THEN 'manual' ELSE 'unknown' END ELSE ${alias}source END`;
export class OtaStore {
 constructor(path) {
  const parent=statSync(dirname(path));if((parent.mode&0o077)!==0||parent.uid!==process.getuid())throw new Error('OTA data directory must be private (0700) and owned by the service user');
  const fd=openSync(path,'a',0o600);closeSync(fd);const file=statSync(path);if((file.mode&0o077)!==0||file.uid!==process.getuid())throw new Error('OTA database must be private (0600)');
  this.events=new EventEmitter();this.events.setMaxListeners(32); this.db=new DatabaseSync(path); this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,property TEXT NOT NULL,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bookings(id TEXT PRIMARY KEY,property TEXT NOT NULL,origin TEXT NOT NULL,source_key TEXT UNIQUE,external_key TEXT UNIQUE,version INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,hash TEXT NOT NULL,response TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,booking TEXT,at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS history_events(id INTEGER PRIMARY KEY AUTOINCREMENT,property TEXT NOT NULL,booking TEXT,origin TEXT NOT NULL,actor TEXT,source TEXT NOT NULL,action TEXT NOT NULL,at TEXT NOT NULL,ref TEXT,request_id TEXT,before_json TEXT,after_json TEXT,limitation TEXT);
  CREATE INDEX IF NOT EXISTS history_property_id ON history_events(property,id);
  CREATE INDEX IF NOT EXISTS history_booking_id ON history_events(booking,id);
  `);
  this.tx(()=>{if(!this.getMeta('historyStarted')){
   const at=new Date().toISOString();this.meta('historyStarted',at);
   for(const row of this.db.prepare('SELECT * FROM bookings').all())this.recordHistory(row,null,'BASELINE',null,'baseline',at,null,'Bản chụp lúc bật lịch sử; không biết tác giả hoặc thời điểm tạo ban đầu.');
   for(const a of this.db.prepare('SELECT a.*,b.property,b.origin,b.body,b.deleted,b.version FROM audit a JOIN bookings b ON b.id=a.booking ORDER BY a.id').all()){
    this.recordHistory({...a,id:a.booking},null,a.action,a.actor,actorSource(a.actor),a.at,null,'Nhật ký cũ có tác giả/thời điểm/hành động; chưa ghi before/after hoặc request ID.',false);
   }
  }});
 }
 tx(fn) {this.db.exec('BEGIN IMMEDIATE');try {const r=fn();this.db.exec('COMMIT');queueMicrotask(()=>this.events.emit('change'));return r;} catch(e){this.db.exec('ROLLBACK');throw e;} }
 getMeta(k){const r=this.db.prepare('SELECT value FROM meta WHERE key=?').get(k);return r?JSON.parse(r.value):null;}
 meta(k,v){this.db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k,JSON.stringify(v));}
 beginSync(source) {return this.tx(()=>{const bound=this.getMeta('source'); if(bound&&bound!==source)throw new Error('Source binding mismatch'); this.meta('source',source);const n=(this.getMeta('allocated')??0)+1;this.meta('allocated',n);return n;});}
 confirmUnchanged(source,sequence,prior){
  return this.tx(()=>{
   if(source!==this.getMeta('source')||prior!==this.getMeta('applied')||sequence<=prior)return false;
   this.meta('applied',sequence);this.meta('lastSuccess',new Date().toISOString());this.meta('lastError',null);
   return true;
  });
 }
 applySnapshot(source, sequence, snapshot) {
  // Only complete, successful repeatable-read snapshots reach this transaction.
  if(!snapshot.complete||!Array.isArray(snapshot.rooms)||!Array.isArray(snapshot.bookings))throw new Error('Incomplete snapshot');
  return this.tx(()=>{
   if(source!==this.getMeta('source'))throw new Error('Source binding mismatch');
   if(sequence<=(this.getMeta('applied')??0))return false;
   const roomIds=new Set(); for(const r of snapshot.rooms){if(roomIds.has(r.id)||!r.propertyId)throw new Error('Invalid room snapshot');roomIds.add(r.id);}
   const ids=new Set(); for(const b of snapshot.bookings){if(ids.has(b.id)||!roomIds.has(b.roomId))throw new Error('Invalid booking snapshot');ids.add(b.id);}
   const prior=new Map();
   for (const row of this.db.prepare("SELECT * FROM bookings WHERE origin='main'").iterate()) prior.set(row.id,row);
   this.db.exec('DELETE FROM rooms');
   for(const r of snapshot.rooms)this.db.prepare('INSERT INTO rooms VALUES (?,?,?)').run(r.id,r.propertyId,JSON.stringify(r));

   const seenIds=new Set();const saveBooking=this.db.prepare(`INSERT INTO bookings VALUES (?,?, 'main',?,NULL,?,?,?) ON CONFLICT(source_key) DO UPDATE SET property=excluded.property,version=excluded.version,deleted=excluded.deleted,body=excluded.body`);
   const roomMap=new Map(snapshot.rooms.map(r=>[r.id,r]));
   for(const b of snapshot.bookings){
    const room=roomMap.get(b.roomId); const sourceKey=JSON.stringify([source,b.id]);
    const id='mirror_'+createHash('sha256').update(sourceKey).digest('hex');
    const body={id,propertyId:room.propertyId,roomId:b.roomId,guestName:b.guestName,channel:b.channel??'main',externalCode:b.externalCode,checkInDate:b.checkInDate,checkOutDate:b.checkOutDate,status:b.status,notes:b.notes??'',sourceId:b.id,sourceUpdatedAt:b.updatedAt,origin:'main',pricePerNight:b.pricePerNight??0,discountAmount:b.discountAmount??0,depositAmount:b.depositAmount??0,totalAmount:b.totalAmount??0,totalNights:b.totalNights??0,adults:b.adults??1,children:b.children??0,company:b.company??'',ratePlanName:b.ratePlanName??''};
    seenIds.add(id);const original=prior.get(id),serialized=JSON.stringify(body);
    if(original && original.deleted===(b.deletedAt?1:0) && original.body===serialized && original.property===room.propertyId)continue;
    saveBooking.run(id,room.propertyId,sourceKey,sequence,b.deletedAt?1:0,serialized);
   }
   const remove=this.db.prepare("UPDATE bookings SET deleted=1,version=? WHERE origin='main' AND id=?");
   for(const row of prior.values())if(!row.deleted&&!seenIds.has(row.id))remove.run(sequence,row.id);
   for(const row of this.db.prepare("SELECT * FROM bookings WHERE origin='main'").iterate()){
    const old=prior.get(row.id);if((!old&&!row.deleted)||(old&&(old.deleted!==row.deleted||old.body!==row.body))){
     const action=row.deleted?'DELETE_OBSERVED':!old?'IMPORT_OBSERVED':'UPDATE_OBSERVED';
     this.recordHistory(row,old,action,null,'main-reconciliation',undefined,null,'Thay đổi quan sát từ snapshot main; không phải nhật ký mọi sự kiện, tác giả/thời điểm commit không được ghi.');
     if(old&&old.property!==row.property)this.recordHistory({...old,deleted:1},old,'MOVED_OUT_OBSERVED',null,'main-reconciliation');
    }
   }
   this.meta('applied',sequence);this.meta('lastSuccess',new Date().toISOString());this.meta('lastError',null);return true;
  });
 }
 syncFailed(){this.meta('lastError',{code:'MAIN_SYNC_FAILED',at:new Date().toISOString()});}
 roomList(properties) {
  if (properties.length === 0) return [];
  const rooms = [];
  for (const row of this.db.prepare('SELECT * FROM rooms').iterate()) {
   if (properties.includes(row.property)) rooms.push(JSON.parse(row.body));
  }
  return rooms;
 }
 list(properties) {
  if (properties.length === 0) return [];
  const mirrorVersion=this.getMeta('applied');
  const bookings = [];
  const firstByReference = new Map();
  const referenceKey = booking => JSON.stringify([booking.propertyId, booking.channel.toLowerCase(), booking.externalCode]);
  for (const row of this.db.prepare('SELECT * FROM bookings WHERE deleted=0').iterate()) {
   if (!properties.includes(row.property)) continue;
   const booking = JSON.parse(row.body);
   booking.version = row.origin==='main' ? mirrorVersion??row.version : row.version;
   bookings.push(booking);
   const key = referenceKey(booking);
   const first = firstByReference.get(key);
   booking.referenceConflict = first !== undefined;
   if (first) first.referenceConflict = true;
   else firstByReference.set(key, booking);
  }
  return bookings;
 }
 health(){return {mode:'reconciliation-poll',mainRealtime:false,historyStarted:this.getMeta('historyStarted'),lastSuccess:this.getMeta('lastSuccess'),lastError:this.getMeta('lastError'),sequence:this.getMeta('applied')??0};}
 mutate(actor, method, id, input, key, expectedVersion) {
  if(!key||!/^[A-Za-z0-9_-]{8,100}$/.test(key))throw new Fault(400,'Idempotency-Key required (8–100 safe characters)');
  const fingerprint=createHash('sha256').update(JSON.stringify({method,id,input,expectedVersion})).digest('hex');
  const requestKey=JSON.stringify([actor.id,key]);
  return this.tx(()=>{
   const previous=this.db.prepare('SELECT * FROM requests WHERE key=?').get(requestKey);
   if(previous){if(previous.hash!==fingerprint)throw new Fault(409,'Idempotency key reused with different request');const response=JSON.parse(previous.response);if(!actor.properties.includes(response.propertyId))throw new Fault(403,'Property no longer allowed');return response;}
   const row=id?this.db.prepare('SELECT * FROM bookings WHERE id=?').get(id):null;
   if(id&&(!row||!actor.properties.includes(row.property)))throw new Fault(404,'Booking not found');
   if(row?.origin==='main')throw new Fault(409,'Mirror is read-only; edit the main timeline');
   if(row&&(row.deleted||!Number.isInteger(expectedVersion)||row.version!==expectedVersion))throw new Fault(409,'Stale booking version; reload');
   const body=method==='DELETE'?JSON.parse(row.body):validate(method==='PATCH'?{...Object.fromEntries(Object.entries(JSON.parse(row.body)).filter(([k])=>bookingFields.includes(k))),...input}:input);
   if(!actor.properties.includes(body.propertyId))throw new Fault(403,'Property not allowed');
   if(row&&row.property!==body.propertyId)throw new Fault(403,'Property cannot be changed');
   const room=this.db.prepare('SELECT * FROM rooms WHERE id=? AND property=?').get(body.roomId,body.propertyId);
   if(method!=='DELETE'&&(!room||!JSON.parse(room.body).active))throw new Fault(400,'Unknown or inactive OTA room');
   // Never merge by reservation code alone: surface collisions for human review.
   const duplicate=this.list([body.propertyId]).find(b=>b.id!==id&&b.channel.toLowerCase()===body.channel&&b.externalCode===body.externalCode);
   if(method!=='DELETE'&&duplicate)throw new Fault(409,'Reference already exists; review provenance');
   const bookingId=id??'ota_'+randomUUID();const version=(row?.version??0)+1;
   const result={...body,id:bookingId,origin:'ota',version,deleted:method==='DELETE'};
   try {this.db.prepare(`INSERT INTO bookings VALUES (?,?,'ota',NULL,?,?,?,?) ON CONFLICT(id) DO UPDATE SET external_key=excluded.external_key,version=excluded.version,deleted=excluded.deleted,body=excluded.body`).run(bookingId,body.propertyId,JSON.stringify([body.propertyId,body.channel,body.externalCode]),version,result.deleted?1:0,JSON.stringify(result));}
   catch(e){if(e.code?.includes('CONSTRAINT')||String(e.message).includes('UNIQUE'))throw new Fault(409,'OTA reference already reserved');throw e;}
   this.db.prepare('INSERT INTO audit(actor,action,booking,at) VALUES (?,?,?,?)').run(actor.id,method,bookingId,new Date().toISOString());
   this.recordHistory({id:bookingId,property:body.propertyId,origin:'ota',body:JSON.stringify(result),deleted:result.deleted?1:0},row,method==='POST'?(actor.id.startsWith('key:')?'IMPORT':'CREATE'):method==='DELETE'?'DELETE':'UPDATE',actor.id,actorSource(actor.id),undefined,key);
   this.db.prepare('INSERT INTO requests VALUES (?,?,?)').run(requestKey,fingerprint,JSON.stringify(result));return result;
  });
 }
 recordHistory(row,old,action,actor,source,at=new Date().toISOString(),requestId=null,limitation=null,includeAfter=true){
  const allowed=['propertyId','roomId','channel','externalCode','checkInDate','checkOutDate','status','deleted'];
  const safe=(r)=>{if(!r||r.property!==row.property)return null;const b=JSON.parse(r.body);return Object.fromEntries(allowed.map(k=>[k,k==='deleted'?!!r.deleted:b[k]??null]));};
  const after=includeAfter?safe(row):null;const before=safe(old);const b=JSON.parse(row.body);
  this.db.prepare('INSERT INTO history_events(property,booking,origin,actor,source,action,at,ref,request_id,before_json,after_json,limitation) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(row.property,row.id,row.origin,actor,source,action,at,b.externalCode??null,requestId,before?JSON.stringify(before):null,after?JSON.stringify(after):null,limitation);
 }
 recordFailure(actor,id,status,requestId){
  const row=id?this.db.prepare('SELECT * FROM bookings WHERE id=?').get(id):null;
  if(!row||!actor.properties.includes(row.property))return;
  this.tx(()=>this.recordHistory(row,null,'ERROR_'+status,actor.id,actorSource(actor.id),undefined,/^[A-Za-z0-9_-]{8,100}$/.test(requestId??'')?requestId:null,'Yêu cầu thất bại; không lưu payload/lỗi nhạy cảm.',false));
 }
 history(properties,params){
  const page=Number(params.get('page')??1),limit=Number(params.get('limit')??25);
  if(!Number.isInteger(page)||page<1||page>100000||!Number.isInteger(limit)||limit<1||limit>100)throw new Fault(400,'Invalid pagination');
  const view=params.get('view')??'bookings';if(!['bookings','events'].includes(view))throw new Fault(400,'Invalid view');
  const q=params.get('q')??'';if(q.length>160)throw new Fault(400,'Search too long');
  // Mandatory scope precedes every search, filter, count and pagination query.
  // Mirror journal remains intact for diagnostics and timeline invalidations.
  const where=["origin='ota'"],values=[];const arg=(clause,value)=>{where.push(clause);values.push(value);};
  if(!properties.length)return {items:[],total:0,page,limit,historyStarted:this.getMeta('historyStarted')};
  where.push('property IN ('+properties.map(()=>'?').join(',')+')');values.push(...properties);
  const prop=params.get('property');if(prop)arg('property=?',prop);
  const source=params.get('source');if(source)arg(view==='events'?historySourceSql('')+'=?':"EXISTS(SELECT 1 FROM history_events h WHERE h.origin='ota' AND h.booking=bookings.id AND h.property=bookings.property AND "+historySourceSql('h.')+"=?)",source);
  const origin=params.get('origin');if(origin)arg('origin=?',origin);
  const status=params.get('status');if(status)arg(view==='events'?"COALESCE(json_extract(after_json,'$.status'),json_extract(before_json,'$.status'))=?":"json_extract(body,'$.status')=?",status);
  const deleted=params.get('deleted');if(deleted&&view==='bookings')arg('deleted=?',deleted==='yes'?1:0);
  const dates=[],dateValues=[];
  for(const [key,operator] of [['from','>='],['to','<=']]){const value=params.get(key);if(value){if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(Date.parse(value)))throw new Fault(400,'Invalid date');
   const stamp=key==='from'?new Date(value+'T00:00:00+07:00').toISOString():new Date(value+'T23:59:59.999+07:00').toISOString();
   if(view==='events')arg('at'+operator+'?',stamp);else{dates.push('h.at'+operator+'?');dateValues.push(stamp);}
  }}
  if(dates.length){where.push('EXISTS(SELECT 1 FROM history_events h WHERE h.booking=bookings.id AND h.property=bookings.property AND '+dates.join(' AND ')+')');values.push(...dateValues);}
  const booking=params.get('booking');if(booking)arg(view==='events'?'booking=?':'id=?',booking);
  if(q){const col=view==='events'?"COALESCE(ref,'')||' '||COALESCE(booking,'')||' '||action":"COALESCE(json_extract(body,'$.externalCode'),'')||' '||id";arg('instr(lower('+col+'),lower(?))>0',q);}
  const table=view==='events'?'history_events':'bookings';const filter=where.join(' AND ');
  const total=this.db.prepare(`SELECT count(*) n FROM ${table} WHERE ${filter}`).get(...values).n;
  const rows=this.db.prepare(`SELECT * FROM ${table} WHERE ${filter} ORDER BY ${view==='events'?'id DESC':'rowid DESC'} LIMIT ? OFFSET ?`).all(...values,limit,(page-1)*limit);
  const items=rows.map(row=>view==='events'?{id:row.id,bookingId:row.booking,propertyId:row.property,origin:row.origin,actor:row.actor,source:['api','manual'].includes(row.source)?actorSource(row.actor):row.source,action:row.action,at:row.at,ref:row.ref,requestId:row.request_id,before:row.before_json?JSON.parse(row.before_json):null,after:row.after_json?JSON.parse(row.after_json):null,limitation:row.limitation}:{id:row.id,propertyId:row.property,origin:row.origin,version:row.version,...Object.fromEntries(Object.entries(JSON.parse(row.body)).filter(([k])=>['externalCode','channel','roomId','status','checkInDate','checkOutDate'].includes(k))),deleted:!!row.deleted});
  return {items,total,page,limit,historyStarted:this.getMeta('historyStarted')};
 }
 notifications(properties,cursor){
  if(!properties.length)return [];
  return this.db.prepare('SELECT id FROM history_events WHERE id>? AND property IN ('+properties.map(()=>'?').join(',')+') ORDER BY id LIMIT 501').all(cursor,...properties);
 }
 close(){this.events.removeAllListeners();this.db.close();}
}
