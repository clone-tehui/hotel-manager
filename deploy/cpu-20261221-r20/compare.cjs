const {PrismaClient}=require('@prisma/client'), db=new PrismaClient(),Module=require('module'),path=require('path');
function pair(key,name){
 const file='/app/'+key, m=new Module(file,module);
 m.filename=file;m.paths=Module._nodeModulePaths(path.dirname(file));m._compile(data[key],file);
 return [require(file)[name],m.exports[name]];
}
function same(a,b,k){if(!require('util').isDeepStrictEqual(a,b))throw Error('difference '+k)}
const sort=a=>a.sort((x,y)=>String(x.roomId).localeCompare(String(y.roomId)));
const start=Date.now();Date.now=()=>start;
db.$transaction(async tx=>{
 await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");

 const values=[];
 for(const C of pair('dist/src/housekeeping-sync/room-indicators.controller.js','RoomIndicatorsController')){
  const c=new C(tx,{get:()=>null}), raw=await c.loadRaw();
  const snapshot={observedAt:new Date(start),data:raw.rooms.map(r=>{
    const s=r.reservations.filter(s=>s.status==='CHECKED_OUT'&&s.actualCheckOut).sort((a,b)=>b.actualCheckOut-a.actualCheckOut||a.id.localeCompare(b.id))[0];
    return {roomId:r.id,...s,taskId:'test',reservationId:s?.id,submittedAt:s?.actualCheckOut}
  })};
  c.raw={at:start,value:{...raw,snapshot}};
  values.push([raw.departures,sort((await c.read({})).data)]);
  console.log('PMS rooms,rows',raw.rooms.length,raw.rooms.reduce((a,r)=>a+r.reservations.length,0));
 }
 same(...values,'pms');

},{isolationLevel:'RepeatableRead',timeout:30000}).then(()=>console.log('PASS')).catch(e=>{console.error(e.name,e.code,e.message.startsWith('difference')?e.message:e.message.slice(-150));process.exitCode=1}).finally(()=>db.$disconnect());
