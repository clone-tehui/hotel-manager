const {roomIndicatorState:state}=require('/app/dist/src/housekeeping-sync/room-indicator-state');
const {project}=require('/app/dist/src/housekeeping-sync/cleaning-evidence.cjs');
const assert=require('node:assert/strict');
let seed=20;
function rand(n){seed=seed*16807%2147483647;return seed%n}
const now=100,when=()=>rand(4)?rand(14)+90:null;
let tests=0;
for(let i=0;i<4000;i++){
 const all=Array.from({length:rand(20)},(_,j)=>({id:String(j+1),status:['CHECKED_OUT','IN_HOUSE','CANCELLED','CHECKED_OUT'][rand(4)],actualCheckIn:when(),actualCheckOut:when()}));
 const top=(rows,k)=>rows.filter(r=>r[k]).sort((a,b)=>b[k]-a[k]).slice(0,2);
 const slim=[...new Set([...all.filter(s=>s.status==='IN_HOUSE'||s.actualCheckIn>now),...top(all.filter(s=>s.actualCheckIn<=now),'actualCheckIn'),...top(all,'actualCheckOut'),...top(all.filter(s=>s.status==='CHECKED_OUT'),'actualCheckOut')])];
 const departure=rand(4)?null:when();
 for(const s of all){
  const e={...s,roomId:'r',reservationId:s.id,taskId:'t',submittedAt:when(),cycleStartedAt:s.actualCheckIn,status:rand(2)?'completed':'in_progress',names:['A']};
  const result=rows=>[state('r',rows,e,now,now,departure),project({id:'r',reservations:rows},e,now,now,departure)];
  assert.deepEqual(result(all),result(slim));tests++;
 }
}
console.log('parity',tests);
