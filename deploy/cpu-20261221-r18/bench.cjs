const assert=require('node:assert/strict'), fs=require('node:fs'),crypto=require('node:crypto');
async function run(){
let result,iterations,requireStore;
const stamp=()=>process.cpuUsage();

 const {TimelineService}=require('./dist/src/timeline/timeline.service.js');
 const rows=Array.from({length:850},(_,i)=>({id:i,checkInDate:i===0?null:new Date(1735689600000+i*68750000),checkOutDate:i===1?'invalid':new Date(1735776000000+i*68750000),guests:[]}));
 const svc=new TimelineService({reservation:{findMany:async()=>rows}});
 const t=stamp();
 for(let i=0;i<3;i++)result=await svc.getTimelineData({});
 iterations=process.cpuUsage(t);
 assert.equal(result.length,850);

console.log('cpu_ms',Math.round((iterations.user+iterations.system)/1000),'digest',crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex'))
}
run().catch(e=>{console.error(e.message.slice(0,110));process.exit(1)});
