import { createServer } from 'node:http';
import { Fault } from './store.mjs';
import { ingest,reservationView } from './ingestion.mjs';
export function createOtaServer({store,auth}) {
 // This route serializes only property-filtered booking rows. Never cache
 // identity, context, individual records or errors. Authenticate every request.
 let recent,expiry;
 function revision(){
  return store.db.prepare('SELECT total_changes() AS n,(SELECT data_version FROM pragma_data_version) AS v').get();
 }
 const streams=new Map();let totalStreams=0;
 return createServer(async(req,res)=>{
  let actor,id;
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');res.setHeader('X-Content-Type-Options','nosniff');
  const send=(status,body)=>{res.writeHead(status);res.end(JSON.stringify(body));};
  try{
   const url=new URL(req.url,'http://ota.internal');const path=url.pathname;
   const m=/^\/ota\/api\/(bookings|reservations)(?:\/(ota_[a-z0-9-]+|mirror_[a-f0-9]+))?$/.exec(path);
   if(!['/ota/api/context','/ota/api/history','/ota/api/events'].includes(path)&&!m)throw new Fault(404,'Route not found');
   const write=req.method!=='GET';actor=await auth(req.headers,write);const compatible=m?.[1]==='reservations';id=m?.[2];
   if(req.method==='GET'){
    if(path==='/ota/api/history')return send(200,{ok:true,data:store.history(actor.properties,url.searchParams)});
    if(path==='/ota/api/events'){
     const raw=req.headers['last-event-id']??url.searchParams.get('cursor')??'0';if(!/^\d{1,15}$/.test(raw))throw new Fault(400,'Invalid cursor');
     if(totalStreams>=32||(streams.get(actor.id)??0)>=4)throw new Fault(429,'Stream limit reached');
     totalStreams++;streams.set(actor.id,(streams.get(actor.id)??0)+1);
     let cursor=Number(raw),closed=false,running=false;
     res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-store','Connection':'keep-alive','X-Accel-Buffering':'no'});res.flushHeaders();
     res.write('retry: 1000\n\n');
     const cleanup=()=>{if(closed)return;closed=true;totalStreams--;streams.set(actor.id,Math.max(0,(streams.get(actor.id)??1)-1));clearInterval(timer);store.events.off('change',flush);};
     const flush=async()=>{if(running||closed)return;running=true;try{
      const current=await auth(req.headers,false);if(closed)return;
      const rows=store.notifications(current.properties,cursor);
      if(rows.length){cursor=rows[rows.length-1].id;const kind=rows.length>500?'reset':'change';if(!res.write('id: '+cursor+'\nevent: '+kind+'\ndata: {}\n\n')){cleanup();res.end();}}
      else res.write(': heartbeat\n\n');
     }catch{cleanup();res.end();}finally{running=false;}};
     const timer=setInterval(flush,10000);store.events.on('change',flush);req.on('close',cleanup);res.on('close',cleanup);await flush();return;
    }
    if(path==='/ota/api/context')return send(200,{ok:true,data:{rooms:store.roomList(actor.properties),sync:store.health(),canWrite:actor.scopes.includes('ota:write')&&!actor.readOnly}});
    if(!id && store.db && Array.isArray(actor.properties) && actor.properties.every(p=>typeof p==='string')){
     const key=JSON.stringify([compatible,[...actor.properties].sort()]);
     const before=revision();
     if(recent && recent.key===key && recent.n===before.n && recent.v===before.v && performance.now()<recent.until){
      res.writeHead(200);return res.end(recent.bytes);
     }
     clearTimeout(expiry);recent=undefined;
     const rows=store.list(actor.properties);
     const bytes=Buffer.from(JSON.stringify({ok:true,data:compatible?rows.map(reservationView):rows}));
     const after=revision();
     if(before.n===after.n && before.v===after.v && bytes.length<=12*1024*1024){
      const entry=recent={key,...after,bytes,until:performance.now()+5000};
      const timer=expiry=setTimeout(()=>{if(recent===entry)recent=undefined;},5000);
      timer.unref();
     }
     res.writeHead(200);return res.end(bytes);
    }
    const rows=store.list(actor.properties);const data=id?rows.find(b=>b.id===id):rows;
    if(!data)throw new Fault(404,'Booking not found');
    return send(200,{ok:true,data:compatible?(Array.isArray(data)?data.map(reservationView):reservationView(data)):data});
   }
   if(!m||!['POST','PUT','PATCH','DELETE'].includes(req.method)||(req.method==='POST'?!!id:!id))throw new Fault(405,'Method not allowed');
   if(req.headers['content-type']?.split(';')[0]!=='application/json')throw new Fault(415,'JSON required');
   const chunks=[];let size=0;
   for await(const chunk of req){
    size+=chunk.length;
    if(size>16384)throw new Fault(413,'Body too large');
    chunks.push(chunk);
   }
   const raw=Buffer.concat(chunks,size).toString('utf8');
   let body;try{body=JSON.parse(raw||'{}');}catch{throw new Fault(400,'Invalid JSON');}
   const v=req.headers['if-match'];const version=v&&/^\d+$/.test(v)?Number(v):undefined;
   const input=compatible&&req.method!=='DELETE'?ingest(body,{store,actor,method:req.method,key:req.headers['idempotency-key']}):body;
   const data=store.mutate(actor,req.method,id??null,input,req.headers['idempotency-key'],version);
   return send(req.method==='POST'&&compatible?201:200,{ok:true,data:compatible?reservationView(data):data});
  }catch(e){if(actor&&req.method!=='GET')try{store.recordFailure(actor,id,e.status??503,req.headers['idempotency-key']);}catch{}send(e.status??503,{ok:false,error:{message:e.status?e.message:'OTA temporarily unavailable'}});}
 });
}
