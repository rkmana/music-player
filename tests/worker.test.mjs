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
