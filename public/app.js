'use strict';
const $=id=>document.getElementById(id);
const audio=$('audio'), seek=$('seek'), play=$('play'), buttons=[...document.querySelectorAll('[data-mode]')];
let mode='music', selection=null, queue=[], rows=[], finding, requestNumber=0, playNumber=0, activeReported=false;
const searchByMode={music:'',radio:''};
const tabMusicResults=new Map();
let activeBrowseKey='',musicRetryAt=0,musicRetryMessage='';
function showResults(data,q){
 rows=data.items;
 $('result-count').textContent=rows.length?String(rows.length):'';
 $('library-status').textContent=rows.length?'':q?'No results. Try a different search.':'Nothing listed yet. Try a search.';
 resultButtons();
}
const states={
 music:{label:'Music',initial:'TRENDING TRACKS',search:'Search music',placeholder:'Search tracks or artists…',api:'/api/catalog'},
 radio:{label:'Live radio',initial:'POPULAR STATIONS',search:'Search radio stations',placeholder:'Search station names…',api:'/api/stations'}
};
function format(n){
 if(!Number.isFinite(n)||n<0)return '–:––';
 const s=Math.floor(n);
 return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');
}
function sync(){
 const playing=selection&&!audio.paused&&!audio.ended;
 play.setAttribute('aria-label',playing?'Pause':'Play');
 play.querySelector('span').textContent=playing?'Ⅱ':'▶';
 play.disabled=!selection;
 $('previous').disabled=$('next').disabled=selection?.kind!=='music'||queue.length<2;
 const finite=Number.isFinite(audio.duration)&&audio.duration>0;
 const live=selection?.kind==='radio';
 seek.disabled=!selection||live||!finite||!audio.seekable.length;
 if(document.activeElement!==seek||!seek.matches(':active')){
   seek.value=!live&&finite?Math.round(1000*Math.min(1,audio.currentTime/audio.duration)):0;
 }
 seek.setAttribute('aria-valuetext',format(audio.currentTime)+' of '+(live?'live radio':format(audio.duration)));
 $('elapsed').textContent=live?'LIVE':format(audio.currentTime);
 $('duration').textContent=live?'':format(audio.duration);
}
function resultButtons(){
 const list=$('results');
 list.replaceChildren();
 for(const item of rows){
   const li=document.createElement('li'), desc=document.createElement('div'), name=document.createElement('span'), sub=document.createElement('span'), b=document.createElement('button');
   li.className='entry';name.className='name';sub.className='description';
   name.textContent=item.name;
   sub.textContent=[item.detail,item.category,item.seconds?format(item.seconds):''].filter(Boolean).join(' · ');
   desc.append(name,sub);
   b.type='button';b.dataset.id=item.id;
   b.textContent=mode==='radio'?'Tune in':'Play';
   b.setAttribute('aria-label',b.textContent+' '+item.name);
   if(selection?.kind===mode&&selection?.id===item.id)b.setAttribute('aria-current','true');
   b.addEventListener('click',()=>pick(item,mode,rows));li.append(desc,b);list.append(li);
 }
}
function markSelection(){
 for(const b of $('results').querySelectorAll('button[data-id]')){
   if(selection?.kind===mode&&selection.id===b.dataset.id)b.setAttribute('aria-current','true');
   else b.removeAttribute('aria-current');
 }
}
function playStatus(s){$('play-status').textContent=s;}
function playFailure(seq){
 if(seq!==playNumber)return;
 playStatus(selection?.kind==='radio'?'This station could not play. Try another station.':'This track could not play. Try again or choose another track.');
 sync();
}
async function start(){
 if(!selection)return;
 const seq=++playNumber;
 playStatus(selection.kind==='radio'?'Connecting to live radio…':'Loading track…');
 try {await audio.play();if(seq===playNumber)sync();}
 catch {playFailure(seq);}
}
function browserStation(raw){
 try{const u=new URL(raw);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
function pick(item,kind,from){
 if(!item||!item.id)return;
 const source=kind==='radio'?browserStation(item.stream):'/api/audio/'+encodeURIComponent(item.id);
 if(!source){playStatus('This station does not have a supported stream.');return;}
 ++playNumber;
 audio.pause();
 selection={...item,kind};
 queue=kind==='music'?[...from]:[];
 activeReported=false;
 audio.src=source;audio.load();
 $('track-name').textContent=item.name;$('track-detail').textContent=item.detail;
 $('mode-badge').textContent=kind==='radio'?'LIVE RADIO':'MUSIC';
 markSelection();sync();start();
}
function next(delta){
 const index=queue.findIndex(t=>t.id===selection?.id);
 if(index<0||queue.length<2)return;
 pick(queue[(index+delta+queue.length)%queue.length],'music',queue);
}
async function browse(){
 const curr=mode,state=states[curr],q=searchByMode[curr],key=curr+':'+q;
 if(activeBrowseKey===key)return;
 const id=++requestNumber;
 finding?.abort();
 activeBrowseKey=key;
 $('retry').hidden=true;$('result-count').textContent='';
 $('list-heading').textContent=q?'SEARCH RESULTS':state.initial;
 $('results').setAttribute('aria-busy','true');
 rows=[];resultButtons();
 let timer;
 try{
   if(curr==='music'){
     const cached=tabMusicResults.get(q);
     if(cached?.expires>Date.now()){showResults(cached.data,q);return;}
     tabMusicResults.delete(q);
     if(musicRetryAt>Date.now()){
       $('library-status').textContent=musicRetryMessage;
       $('retry').hidden=false;return;
     }
   }
   const controller=finding=new AbortController();
   timer=setTimeout(()=>controller.abort(),curr==='music'?28500:10500);
   $('library-status').textContent='Loading '+(curr==='radio'?'stations…':'tracks…');
   const u=new URL(state.api,location.origin);
   if(q)u.searchParams.set('q',q);
   const res=await fetch(u,{signal:controller.signal,headers:{Accept:'application/json'}});
   if(!res.ok){
     if(curr==='music'&&[400,429,503].includes(res.status)){
       const problem=await res.json();
       if(id===requestNumber&&typeof problem.error==='string'){
         if(res.status===429){
           const delay=Number.parseInt(res.headers.get('Retry-After'),10);
           musicRetryAt=Date.now()+1000*(Number.isFinite(delay)?Math.min(60,Math.max(1,delay)):1);
           musicRetryMessage=problem.error;
         }
         $('library-status').textContent=problem.error;$('retry').hidden=false;return;
       }
     }
     throw Error('request failed');
   }
   const data=await res.json();
   if(id!==requestNumber)return;
   if(!Array.isArray(data.items))throw Error('invalid response');
   if(curr==='music'){
     if(tabMusicResults.size>=12)tabMusicResults.delete(tabMusicResults.keys().next().value);
     tabMusicResults.set(q,{data,expires:Date.now()+60000});
   }
   showResults(data,q);
 }catch{
   if(id!==requestNumber)return;
   $('library-status').textContent='Couldn’t load the '+(curr==='radio'?'radio directory.':'music library.');
   $('retry').hidden=false;
 }finally{
   clearTimeout(timer);
   if(id===requestNumber){
     activeBrowseKey='';
     $('results').removeAttribute('aria-busy');
   }
 }
}
for(const b of buttons)b.onclick=()=>{
 const next=b.dataset.mode;
 if(next===mode)return;
 mode=next;
 for(const v of buttons)v.setAttribute('aria-pressed',String(v.dataset.mode===mode));
 $('query').value=searchByMode[mode];$('query').placeholder=states[mode].placeholder;
 $('query-label').textContent=states[mode].search;browse();
};
$('search-form').onsubmit=e=>{
 e.preventDefault();
 const raw=$('query').value;
 const q=mode==='music'?raw.normalize('NFC').replace(/\s+/gu,' ').trim():raw.trim();
 if(mode==='music'&&q&&[...q].length<2){
   $('library-status').textContent='Enter at least 2 characters to search.';
   return;
 }
 searchByMode[mode]=q;browse();
};
$('retry').onclick=browse;
play.onclick=()=>{if(!selection)return;if(audio.paused||audio.ended)start();else{++playNumber;audio.pause();playStatus('Paused.');sync();}};
$('previous').onclick=()=>next(-1);$('next').onclick=()=>next(1);
audio.addEventListener('playing',()=>{
 if(!selection)return;
 playStatus(selection.kind==='radio'?'Listening live.':'Playing.');sync();
 if(selection.kind==='radio'&&!activeReported){
   activeReported=true;
   fetch('/api/stations/'+encodeURIComponent(selection.id)+'/played',{keepalive:true,cache:'no-store'}).catch(()=>{});
 }
});
audio.addEventListener('error',()=>{if(selection&&audio.error)playFailure(playNumber);});
audio.addEventListener('ended',()=>{
 const index=queue.findIndex(t=>t.id===selection?.id);
 if(selection?.kind==='music'&&index>=0&&index+1<queue.length)next(1);
 else {playStatus('Playback ended.');sync();}
});
for(const type of ['timeupdate','pause','play','loadedmetadata','canplay','durationchange','progress','seeked'])audio.addEventListener(type,sync);
seek.oninput=()=>{
 const duration=audio.duration;
 if(selection?.kind==='music'&&Number.isFinite(duration)&&duration>0&&audio.seekable.length){
   const t=Math.min(duration,Math.max(0,Number(seek.value)/1000*duration));
   if(!Number.isFinite(t))return;
   try{audio.currentTime=t;}catch{playStatus('That part of the track is not available yet.');}
 }
};
$('volume').oninput=()=>{audio.volume=Number($('volume').value);};
audio.volume=.65;
sync();browse();
