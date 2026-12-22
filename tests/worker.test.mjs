import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createApp} from '../src/worker.mjs';
const req=(path,options)=>new Request('https://player.example.com'+path,options);
const env={AUDIUS_API_KEY:'private-test-key',AUDIUS_QUOTA:{idFromName:()=>1,get:()=>({fetch:async()=>new Response(null,{status:204})})},ASSETS:{fetch:async()=>new Response('frontend')}};
const id='D7KyD',uuid='393224fb-a0a8-4685-ab4e-a5ced5c80d93';
const song={id,title:'Example',duration:180,user:{name:'Artist'},genre:'Jazz',is_streamable:true};
const radio={stationuuid:uuid,name:'Example FM',country:'India',codec:'MP3',url_resolved:'https://radio.example.net/music',lastcheckok:1,hls:0};

test('frontend enforces same-origin API requests',async()=>{
 const r=await createApp().fetch(req('/'),env);
 assert.equal(await r.text(),'frontend');
 assert.match(r.headers.get('content-security-policy'),/connect-src 'self'/);
 for(const p of ['index.html','app.js','style.css'])assert.doesNotMatch(await readFile(new URL('../public/'+p,import.meta.url),'utf8'),/api\.audius\.co|api\.radio-browser\.info|AUDIUS_API_KEY|x-api-key/);
});
test('Audius search filters gated tracks and redacts credentials and provider URLs',async()=>{
 const app=createApp(async(u,o)=>{
  assert.equal(u.hostname,'api.audius.co'); assert.equal(u.pathname,'/v1/tracks/search');
  assert.equal(u.searchParams.get('query'),'soul & jazz');
  assert.equal(o.headers.get('x-api-key'),'private-test-key');
  return Response.json({data:[{...song,secret:'private-test-key',permalink:'https://audius.co/artist/track'},{...song,id:'Gated',stream_conditions:{purchase:true}}]});
 });
 assert.deepEqual(await (await app.fetch(req('/api/catalog?q=soul%20%26%20jazz&url=https://example.org'),env)).json(),{items:[{id,name:'Example',detail:'Artist',category:'Jazz',seconds:180}]});
});
test('radio directory keeps supported HTTPS streams and never gets the Audius key',async()=>{
 const app=createApp(async(u,o)=>{
  assert.equal(u.hostname,'all.api.radio-browser.info');
  assert.equal(u.searchParams.get('hidebroken'),'true');assert.equal(u.searchParams.get('is_https'),'true');
  assert.equal(new Headers(o.headers).get('x-api-key'),null);
  return Response.json([radio,{...radio,hls:1},{...radio,url_resolved:'http://example.com/listen'},{...radio,url_resolved:'https://127.0.0.1/private'}]);
 });
 assert.deepEqual(await (await app.fetch(req('/api/stations?q=jazz'),env)).json(),{items:[{id:uuid,name:'Example FM',detail:'India',category:'MP3',stream:'https://radio.example.net/music'}]});
});
test('audio relay keeps byte ranges but strips redirect, cookie, and credential headers',async()=>{
 const calls=[];
 const app=createApp(async(u,o)=>{
  calls.push(u.hostname);assert.equal(o.headers.get('range'),'bytes=0-3');
  if(calls.length===1){assert.equal(o.headers.get('x-api-key'),'private-test-key');return new Response(null,{status:302,headers:{Location:'https://media.audius.co/object?token=test'}});}
  assert.equal(o.headers.has('x-api-key'),false);
  return new Response('abcd',{status:206,headers:{'Content-Type':'audio/mpeg','Content-Range':'bytes 0-3/8','Set-Cookie':'test=1','Location':'https://media.audius.co/object'}});
 });
 const r=await app.fetch(req('/api/audio/'+id,{headers:{Range:'bytes=0-3'}}),env);
 assert.deepEqual(calls,['api.audius.co','media.audius.co']);
 assert.equal(r.status,206);assert.equal(r.headers.get('content-range'),'bytes 0-3/8');
 assert.equal(r.headers.get('location'),null);assert.equal(r.headers.get('set-cookie'),null);
 assert.equal(await r.text(),'abcd');
});
test('cross-site requests, malformed ranges, and untrusted redirects are rejected',async()=>{
 let calls=0;const app=createApp(async()=>{calls++;return new Response(null,{status:302,headers:{Location:'https://arbitrary.example.org/other'}})});
 assert.equal((await app.fetch(req('/api/catalog',{headers:{Origin:'https://untrusted.example.org'}}),env)).status,403);
 assert.equal((await app.fetch(req('/api/catalog',{method:'POST'}),env)).status,405);
 assert.equal((await app.fetch(req('/api/audio/x'),env)).status,404);
 assert.equal((await app.fetch(req('/api/audio/'+id,{headers:{Range:'bytes=1-2,4-5'}}),env)).status,416);
 assert.equal((await app.fetch(req('/api/audio/'+id),env)).status,502);
 assert.equal(calls,1);
});
test('station playback credits the directory without forwarding its reply',async()=>{
 const app=createApp(async(u,o)=>{assert.equal(u.pathname,'/json/url/'+uuid);assert.equal(o.headers['User-Agent'],'TuningRoom/1.0');return Response.json({url:radio.url_resolved});});
 assert.equal((await app.fetch(req('/api/stations/'+uuid+'/played'),env)).status,204);
});
test('upstream failures and rate limits are readable and redacted',async()=>{
 const app=createApp(async()=>{throw Error('private-test-key')});
 const failed=await app.fetch(req('/api/catalog'),env);
 assert.equal(failed.status,502);assert.doesNotMatch(await failed.text(),/private-test-key/);
 assert.equal((await app.fetch(req('/api/catalog'),{...env,PLAYER_LIMITER:{limit:async()=>({success:false})}})).status,429);
});

test('temporary Audius transport failures retry once, reserve each try and trim the key',async()=>{
 let calls=0,reservations=0;
 const quota={idFromName:()=>1,get:()=>({fetch:async()=>{reservations++;return new Response(null,{status:204});}})};
 const app=createApp(async(u,o)=>{
  assert.equal(o.headers.get('x-api-key'),'private-test-key');
  assert.equal(o.redirect,'manual');
  if(++calls===1)throw Error('not-for-logs');
  return Response.json({data:[song]});
 });
 const res=await app.fetch(req('/api/catalog'),{...env,AUDIUS_API_KEY:' private-test-key\n',AUDIUS_QUOTA:quota});
 assert.equal(res.status,200);assert.equal((await res.json()).items[0].id,id);
 assert.equal(calls,2);assert.equal(reservations,2);
});

test('catalog follows a canonical same-origin redirect but never sends the key to another origin',async()=>{
 let calls=0;
 const app=createApp(async(u,o)=>{
  assert.equal(o.headers.get('x-api-key'),'private-test-key');
  if(++calls===1)return new Response(null,{status:301,headers:{Location:u.pathname+'/'+u.search}});
  return Response.json({data:[song]});
 });
 assert.equal((await app.fetch(req('/api/catalog'),env)).status,200);
 assert.equal(calls,2);
 calls=0;
 const blocked=createApp(async()=>{calls++;return new Response(null,{status:302,headers:{Location:'https://example.net/v1/tracks/trending?limit=25'}});});
 assert.equal((await blocked.fetch(req('/api/catalog'),env)).status,502);
 assert.equal(calls,1);
});

test('invalid key format and upstream rejection do not cause unauthenticated fallbacks',async()=>{
 let calls=0;
 const app=createApp(async(u,o)=>{
  calls++;assert.equal(o.headers.get('x-api-key'),'private-test-key');
  return new Response(null,{status:401});
 });
 assert.equal((await app.fetch(req('/api/catalog'),{...env,AUDIUS_API_KEY:'key\nsecret'})).status,503);
 assert.equal(calls,0);
 const rejected=await app.fetch(req('/api/catalog'),env);
 assert.equal(rejected.status,502);
 assert.deepEqual(await rejected.json(),{error:'Audius rejected the music request.'});
 assert.equal(calls,1);
});

test('Audius creator-node audio follows the exact R2 host without sending credentials',async()=>{
 const hosts=[];
 const r2='validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com';
 const app=createApp(async(u,o)=>{
  hosts.push(u.hostname);
  assert.equal(o.headers.get('range'),'bytes=0-3');
  assert.equal(o.headers.get('x-api-key'),hosts.length===1?'private-test-key':null);
  if(hosts.length===1)return new Response(null,{status:302,headers:{Location:'https://creatornode.audius.co/audio'}});
  if(hosts.length===2)return new Response(null,{status:307,headers:{Location:'https://'+r2+'/audio?signature=private-url'}});
  return new Response('abcd',{status:206,headers:{'content-type':'audio/mpeg','content-range':'bytes 0-3/8'}});
 });
 const res=await app.fetch(req('/api/audio/'+id,{headers:{Range:'bytes=0-3'}}),env);
 assert.deepEqual(hosts,['api.audius.co','creatornode.audius.co',r2]);
 assert.equal(res.status,206);assert.equal(res.headers.has('location'),false);
 assert.equal(await res.text(),'abcd');
 let calls=0;
 const rejected=createApp(async()=>{calls++;return new Response(null,{status:307,headers:{Location:'https://other.'+r2.split('.').slice(1).join('.')+'/audio'}});});
 assert.equal((await rejected.fetch(req('/api/audio/'+id),env)).status,502);
 assert.equal(calls,1);
});

test('music search rejects short or oversized queries before spending quota',async()=>{
 let requests=0;
 const app=createApp(async(u)=>{
  requests++;
  assert.equal(u.searchParams.get('query'),'soul jazz');
  return Response.json({data:[song]});
 });
 for(const q of ['x',' '.repeat(2),'a'.repeat(81),'b'.repeat(161)]){
  assert.equal((await app.fetch(req('/api/catalog?q='+encodeURIComponent(q)),env)).status,400);
 }
 assert.equal(requests,0);
 const good=await app.fetch(req('/api/catalog?q=soul%20%20jazz'),env);
 assert.equal(good.status,200);
 assert.equal(good.headers.get('Cache-Control'),'private, no-store');
 assert.equal(requests,1);
});

test('the separate per-IP music limiter blocks only catalog and never spends upstream quota on denial',async()=>{
 const admissions=[],upstream=[];
 const app=createApp(async (u)=>{upstream.push(u.pathname);return u.pathname.endsWith('/stream')?new Response('bytes',{headers:{'Content-Type':'audio/mpeg'}}):Response.json([]);});
 const e={...env,SEARCH_LIMITER:{limit:async({key})=>{assert.equal(key,'192.0.2.10');return {success:false};}},AUDIUS_QUOTA:{idFromName:()=>1,get:()=>({fetch:async(u)=>{admissions.push(new URL(u).pathname);return new Response(null,{status:204});}})}};
 const blocked=await app.fetch(req('/api/catalog?q=jazz',{headers:{'CF-Connecting-IP':'192.0.2.10'}}),e);
 assert.equal(blocked.status,429);assert.equal(blocked.headers.get('Retry-After'),'60');
 assert.equal((await app.fetch(req('/api/stations'),e)).status,200);
 assert.equal((await app.fetch(req('/api/audio/'+id),e)).status,200);
 assert.deepEqual(admissions,['/reserve']);assert.equal(upstream.length,2);
});

test('public footer has no provider credits and links to the README policies',async()=>{
 const html=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
 const footer=html.match(/<footer>.*?<\/footer>/s)[0];
 assert.doesNotMatch(footer,/audius|radio browser/i);
 assert.match(footer,/music-player#listening-policies/);
});
