import test from 'node:test';
import assert from 'node:assert/strict';
import {reserveQuota,DAY,MONTH_WINDOW,AudiusQuota} from '../src/quota.mjs';
import {createApp} from '../src/worker.mjs';
const time=Date.UTC(2026,11,31,23,59,59,995);

test('ten requests pass in a rolling second, including a calendar rollover',()=>{
 let state=null;
 for(let i=0;i<10;i++){const r=reserveQuota(state,time+i);assert.ok(r.allowed);state=r.state;}
 assert.deepEqual(reserveQuota(state,time+10),{allowed:false,reason:'second',retryAfter:1});
 assert.ok(reserveQuota(state,time+1000).allowed);
});
test('a backwards clock cannot open a fresh window',()=>{
 let state=null;
 for(let i=0;i<10;i++)state=reserveQuota(state,time).state;
 assert.equal(reserveQuota(state,time-10000).reason,'second');
});
test('500,001st request is refused even across dates and old buckets eventually expire',()=>{
 const d=Math.floor(time/DAY)*DAY;
 const begin={clock:time-2000,stamps:[],days:[[d-DAY,499999]]};
 const last=reserveQuota(begin,time);
 assert.ok(last.allowed);
 const over=reserveQuota(last.state,time+2000);
 assert.equal(over.reason,'month');assert.ok(over.retryAfter>0);
 assert.ok(reserveQuota(last.state,d+MONTH_WINDOW+DAY).allowed);
});
test('a bucket that still intersects the window is counted in full',()=>{
 const d=Math.floor(time/DAY)*DAY;
 const seed={clock:d,stamps:[],days:[[d-MONTH_WINDOW,500000]]};
 assert.equal(reserveQuota(seed,d+DAY-1).reason,'month');
 assert.ok(reserveQuota(seed,d+DAY).allowed);
});
test('one object stores reservations across object recreation',async()=>{
 let row,transactions=0;
 const storage={
  sql:{exec(command,field){
   if(command.startsWith('SELECT'))return {toArray:()=>row?[{state:row}]:[]};
   if(command.startsWith('INSERT'))row=field;
   return {};
  }},
  transactionSync(run){transactions++;return run();}
 };
 for(let n=0;n<10;n++)assert.equal((await new AudiusQuota({storage}).fetch(new Request('https://quota.internal/reserve',{method:'POST'}))).status,204);
 const eleventh=await new AudiusQuota({storage}).fetch(new Request('https://quota.internal/reserve',{method:'POST'}));
 assert.equal(eleventh.status,429);assert.equal(transactions,11);
 assert.equal((await new AudiusQuota({storage}).fetch(new Request('https://quota.internal/reserve'))).status,404);
});

test('all keyed catalog and stream admissions share one counter; radio does not consume it',async()=>{
 let grants=0,onward=0;
 const app=createApp(async(u)=>{
  onward++;
  return u.pathname.endsWith('/stream')?new Response('bytes',{headers:{'Content-Type':'audio/mpeg'}}):Response.json(u.hostname.includes('radio-browser')?[]:{data:[]});
 });
 const tracker={idFromName(n){assert.equal(n,'tuning-room-audius-quota');return 1;},get(){return{async fetch(){grants++;return grants<3?new Response(null,{status:204}):Response.json({reason:'second'},{status:429,headers:{'Retry-After':'1'}})}}}};
 const env={AUDIUS_API_KEY:'private-test-key',AUDIUS_QUOTA:tracker};
 const request=p=>new Request('https://player.example.com'+p);
 assert.equal((await app.fetch(request('/api/catalog'),env)).status,200);
 assert.equal((await app.fetch(request('/api/audio/D7KyD'),env)).status,200);
 const third=await app.fetch(request('/api/catalog'),env);
 assert.equal(third.status,429);assert.equal(third.headers.get('Retry-After'),'1');
 assert.equal((await app.fetch(request('/api/stations'),env)).status,200);
 assert.equal(grants,3);assert.equal(onward,3);
});
test('a missing or unavailable quota object cannot leak or spend the key',async()=>{
 let requests=0;
 const app=createApp(async()=>{requests++;return Response.json({data:[]})});
 const request=new Request('https://player.example.com/api/catalog');
 const missing=await app.fetch(request,{AUDIUS_API_KEY:'private-test-key'});
 assert.equal(missing.status,503);
 assert.doesNotMatch(await missing.text(),/private-test-key/);
 const broken=await app.fetch(request,{AUDIUS_API_KEY:'private-test-key',AUDIUS_QUOTA:{idFromName:()=>1,get(){throw Error('unreachable')}}});
 assert.equal(broken.status,503);assert.equal(requests,0);
 assert.equal((await app.fetch(request,{})).status,200);assert.equal(requests,1);
});
