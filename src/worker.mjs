export {AudiusQuota} from './quota.mjs';

const DEFAULT_MUSIC = 'https://api.audius.co/v1/';
const DEFAULT_RADIO = 'https://all.api.radio-browser.info/';
// Audius creator nodes currently redirect public audio to this exact R2 endpoint.
const AUDIUS_STORAGE = 'validator.eeba4a6ca56a0d87af802270217c2a51.r2.cloudflarestorage.com';
const REDIRECT_STATUS = new Set([301,302,303,307,308]);
const TRANSIENT_STATUS = new Set([500,502,503,504]);
const TRACK_ID = /^[A-Za-z0-9]{3,32}$/;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SET = new Set(['MP3','AAC','AAC+','OGG','OPUS']);
const VALID_RANGE = /^bytes=(?:[0-9]{1,12}-[0-9]{0,12}|-[0-9]{1,12})$/;
const SECURITY = {
  'X-Content-Type-Options':'nosniff',
  'Referrer-Policy':'no-referrer',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; media-src 'self' https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()'
};

function json(value,status=200,headers={}){
  return new Response(JSON.stringify(value),{status,headers:{...SECURITY,'Content-Type':'application/json; charset=utf-8','Cache-Control':status===200?'public, max-age=60':'no-store',...headers}});
}
const fail=(message,status=502)=>json({error:message},status);
const clean=(value,max=120)=>typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,max):'';
function https(value){
  try {
    const u=new URL(value);
    if(u.protocol!=='https:'||(u.username||u.password)||u.port||!u.hostname.includes('.')||/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)||u.hostname.startsWith('[')||/\.(?:local|localhost|internal|lan|home|test|invalid|example)$/i.test(u.hostname))return null;
    return u;
  }catch{return null;}
}
function root(raw,fallback) {
  const candidate=https(raw||fallback);
  if(!candidate||candidate.search||candidate.hash)throw Error('Invalid upstream configuration');
  candidate.pathname = candidate.pathname.replace(/\/*$/,'/');
  return candidate;
}
function simplified(t) {
  if(!t||typeof t!=='object'||!TRACK_ID.test(t.id||'')||t.is_streamable===false||t.is_unlisted||t.is_delete||t.is_gated||Object.keys(t.stream_conditions||{}).length) return null;
  const name=clean(t.title);
  if(!name)return null;
  return {id:t.id,name,detail:clean(t.user?.name)||'Independent artist',category:clean(t.genre,45),seconds:Number.isFinite(t.duration)&&t.duration>0?Math.round(t.duration):null};
}
function station(s){
  if(!s||typeof s!=='object'||!UUID.test(s.stationuuid||'')||Number(s.hls)===1||Number(s.lastcheckok)===0)return null;
  const u=https(s.url_resolved||s.url);
  const codec=clean(s.codec,12).toUpperCase(),name=clean(s.name);
  if(!u||!name||!SET.has(codec))return null;
  // Public station audio plays directly from the broadcaster, not through an open proxy.
  return {id:s.stationuuid,name,detail:clean(s.country,60)||'Internet radio',category:codec,stream:u.href};
}
function distinct(list){const seen=new Set();return list.filter(x=>x&&!seen.has(x.id)&&seen.add(x.id));}
function mediaHosts(env,musicHost){
  const added=(env.AUDIUS_MEDIA_HOSTS||'').split(',').map(x=>x.trim().toLowerCase()).filter(x=>/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(x));
  const known=['audius.co','audius.org','audiuscdn.com','openaudio.org',...added];
  return host=>host===musicHost||host===AUDIUS_STORAGE||known.some(d=>host===d||host.endsWith('.'+d));
}
function routeIdentifier(u){const match=u.pathname.match(/^\/api\/audio\/([A-Za-z0-9]{3,32})$/);return match?.[1]||null;}

async function reserveAudius(env,kind){
  if(!env.AUDIUS_API_KEY)return null;
  try {
    const ns=env.AUDIUS_QUOTA;
    if(!ns)throw Error('Quota unavailable');
    const result=await ns.get(ns.idFromName('tuning-room-audius-quota')).fetch('https://quota.internal/reserve'+(kind==='catalog'?'/catalog':''),{method:'POST'});
    if(result.status===204)return null;
    if(result.status===429){
      const {reason}=await result.json();
      const message={
        month:'Music has reached its request allowance. Live radio is still available.',
        'catalog-month':'Browsing and search have reached their allowance. Live radio is still available.',
        'catalog-second':'Search is busy. Try again in a moment.'
      }[reason]||'Music is busy. Try again in a moment.';
      const retry=Number.parseInt(result.headers.get('Retry-After'),10)||1;
      return json({error:message},429,{'Retry-After':String(Math.max(retry,1))});
    }
  }catch{ /* Never spend a configured key without a recorded reservation. */ }
  return fail('Music is temporarily unavailable. Live radio is still available.',503);
}

// Never log thrown messages, response bodies, URLs, headers, or query terms.
function catalogLog(event,status){
  console.warn('Audius catalog',event,...(Number.isInteger(status)?[status]:[]));
}

async function loadCatalog(upstream,env,request,query){
  let api;
  try{
    const base=root(env.AUDIUS_BASE_URL,DEFAULT_MUSIC);
    api=new URL(query?'tracks/search':'tracks/trending',base);
  }catch{
    catalogLog('invalid-base-url');
    return fail('Music service configuration is invalid.',503);
  }
  if(query)api.searchParams.set('query',query);
  api.searchParams.set('limit','25');
  const headers=new Headers({Accept:'application/json'});
  const key=env.AUDIUS_API_KEY?.trim();
  if(env.AUDIUS_API_KEY!==undefined && (!key || /[^!-~]/.test(key))){
    catalogLog('invalid-key-format');
    return fail('Music service configuration is invalid.',503);
  }
  if(key)headers.set('x-api-key',key);
  const origin=api.origin, path=api.pathname, search=api.search;
  let retried=false, redirected=false;
  for(let attempt=0;attempt<3;attempt++){
    const denied=await reserveAudius(env,'catalog');
    if(denied){catalogLog('quota-admission',denied.status);return denied;}
    const deadline=AbortSignal.timeout(8500);
    let res;
    try{
      res=await upstream(api,{headers,redirect:'manual',
        signal:AbortSignal.any([deadline,request.signal])});
    }catch{
      if(request.signal.aborted)return fail('Music request cancelled.');
      catalogLog(deadline.aborted?'upstream-timeout':'upstream-fetch-failed');
      if(!retried){retried=true;continue;}
      return fail('Audius did not respond. Try music again shortly.');
    }
    if(REDIRECT_STATUS.has(res.status)){
      const location=res.headers.get('Location');
      await res.body?.cancel();
      let next;
      try{if(location)next=https(new URL(location,api).href);}catch{}
      if(redirected||!next||next.origin!==origin||next.hash||
          next.pathname.replace(/\/$/,'')!==path.replace(/\/$/,'')||
          next.search!==search||next.href===api.href){
        catalogLog('unexpected-redirect',res.status);
        return fail('Audius returned an unexpected redirect.');
      }
      catalogLog('same-origin-redirect',res.status);
      redirected=true;
      api=next;
      continue;
    }
    if(!res.ok){
      await res.body?.cancel();
      catalogLog('upstream-http',res.status);
      if(!retried&&TRANSIENT_STATUS.has(res.status)){retried=true;continue;}
      if(res.status===401||res.status===403)return fail('Audius rejected the music request.');
      return fail(res.status===429?'Music search is busy. Try again shortly.':'Music search is unavailable right now.',res.status===429?429:502);
    }
    let rows;
    try{rows=(await res.json())?.data;}catch{catalogLog('invalid-json');}
    if(!Array.isArray(rows)){
      catalogLog('invalid-catalog');
      if(!retried){retried=true;continue;}
      return fail('Music search returned an invalid response.');
    }
    return json({items:distinct(rows.map(simplified)).slice(0,25)},200,{'Cache-Control':'private, no-store'});
  }
  return fail('Music search is unavailable right now.');
}

export function createApp(upstream=(...args)=>fetch(...args)){
  return {async fetch(request,env,ctx={}){
    const url=new URL(request.url);
    if(!url.pathname.startsWith('/api/')){
      const res=await env.ASSETS.fetch(request);
      const headers=new Headers(res.headers);
      Object.entries(SECURITY).forEach(([k,v])=>headers.set(k,v));
      return new Response(res.body,{status:res.status,statusText:res.statusText,headers});
    }
    if(request.method!=='GET')return json({error:'Method not allowed.'},405,{'Allow':'GET'});
    const origin=request.headers.get('Origin');
    if((origin&&origin!==url.origin)||request.headers.get('Sec-Fetch-Site')==='cross-site')return fail('Use the player to make this request.',403);

    const isCatalog=url.pathname==='/api/catalog';
    const isStations=url.pathname==='/api/stations';
    const isClick=/^\/api\/stations\/[0-9a-f-]{36}\/played$/i.test(url.pathname);
    const id=routeIdentifier(url);
    if(!id&&!isCatalog&&!isStations&&!isClick)return fail('Not found.',404);
    const rawQuery=url.searchParams.get('q')||'';
    const query=isCatalog?clean(rawQuery,160).normalize('NFC').replace(/\s+/gu,' ').trim():clean(rawQuery,80);
    if(isCatalog&&(rawQuery.length>160||query.length>80||(rawQuery&&[...query].length<2))){
      return fail('Use 2 to 80 characters to search.',400);
    }
    try{
      const ip=request.headers.get('CF-Connecting-IP')||'local';
      // Native per-IP throttles supplement the shared Audius quota, not the other way around.
      if(env.PLAYER_LIMITER){
        const result=await env.PLAYER_LIMITER.limit({key:ip});
        if(!result.success)return fail('Too many requests. Try again in a moment.',429);
      }
      if(isCatalog){
        if(env.SEARCH_LIMITER){
          const result=await env.SEARCH_LIMITER.limit({key:ip});
          if(!result.success)return json({error:'Too many music searches. Wait up to a minute and try again.'},429,{'Retry-After':'60'});
        }
        return await loadCatalog(upstream,env,request,query);
      }
      if(isStations||isClick){
        const base=root(env.RADIO_BROWSER_BASE_URL,DEFAULT_RADIO);
        if(isClick){
          const uuid=url.pathname.split('/')[3];
          if(!UUID.test(uuid))return fail('Not found.',404);
          const report=upstream(new URL('json/url/'+uuid,base),{headers:{'User-Agent':'TuningRoom/1.0'},redirect:'error',signal:AbortSignal.timeout(4000)}).then(r=>r.body?.cancel()).catch(()=>{});
          if(ctx.waitUntil)ctx.waitUntil(report);else await report;
          return new Response(null,{status:204,headers:{...SECURITY,'Cache-Control':'no-store'}});
        }
        const api=new URL('json/stations/search',base);
        api.searchParams.set('limit','50');
        api.searchParams.set('hidebroken','true');
        api.searchParams.set('is_https','true');
        api.searchParams.set('order','clickcount');
        api.searchParams.set('reverse','true');
        if(query)api.searchParams.set('name',query);
        const res=await upstream(api,{headers:{Accept:'application/json','User-Agent':'TuningRoom/1.0'},redirect:'follow',signal:AbortSignal.timeout(7500)});
        if(!res.ok)return fail('Radio directory is unavailable right now.');
        const rows=await res.json();
        if(!Array.isArray(rows))return fail('Radio directory returned an invalid response.');
        return json({items:distinct(rows.map(station)).slice(0,25)});
      }
      const range=request.headers.get('range');
      if(range&&!VALID_RANGE.test(range))return fail('Unsupported byte range.',416);
      const denied=await reserveAudius(env);if(denied)return denied;
      const base=root(env.AUDIUS_BASE_URL,DEFAULT_MUSIC);
      let endpoint=new URL('tracks/'+id+'/stream',base);
      const allow=mediaHosts(env,base.hostname);
      let res;
      for(let hop=0;hop<4;hop++){
        const headers=new Headers({Accept:'audio/mpeg, audio/*, application/octet-stream'});
        if(range)headers.set('Range',range);
        if(hop===0&&env.AUDIUS_API_KEY)headers.set('x-api-key',env.AUDIUS_API_KEY.trim());
        // Only forward the range after a redirect. Never forward credentials to media hosts.
        const gate=new AbortController();
        const timer=setTimeout(()=>gate.abort(),15000);
        try{res=await upstream(endpoint,{headers,redirect:'manual',signal:AbortSignal.any([request.signal,gate.signal])});}
        finally{clearTimeout(timer);}
        if(!REDIRECT_STATUS.has(res.status))break;
        const to=res.headers.get('Location');
        await res.body?.cancel();
        const next=to?https(new URL(to,endpoint).href):null;
        if(hop===3||!next||!allow(next.hostname))return fail('This track cannot be streamed here.');
        endpoint=next;
      }
      if(!res||![200,206,416].includes(res.status))return fail('This track is unavailable for playback.',res?.status===404?404:502);
      const mime=res.headers.get('Content-Type')||'';
      const out=new Headers({...SECURITY,'Cache-Control':'no-store'});
      for(const h of ['Accept-Ranges','Content-Range','Content-Length']){
        const v=res.headers.get(h);if(v)out.set(h,v);
      }
      if(res.status===416){
        await res.body?.cancel();out.delete('Content-Length');
        return new Response(null,{status:416,headers:out});
      }
      if(!/^(audio\/[a-z0-9.+-]+|application\/octet-stream)(?:[;\s]|$)/i.test(mime)){
        await res.body?.cancel();return fail('This track cannot be streamed here.');
      }
      out.set('Content-Type',mime==='application/octet-stream'?'audio/mpeg':mime);
      // No redirect, metadata URL or upstream headers are exposed to the browser.
      return new Response(res.body,{status:res.status,headers:out});
    }catch{
      return fail('The audio service did not respond. Try again.');
    }
  }};
}
export default createApp();
