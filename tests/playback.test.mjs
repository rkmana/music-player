import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const script=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
function element(){
 const listeners=new Map(),attrs=new Map();
 const e={children:[],dataset:{},textContent:'',value:'',disabled:false,hidden:false,
  setAttribute:(k,v)=>attrs.set(k,v),getAttribute:k=>attrs.get(k),removeAttribute:k=>attrs.delete(k),
  append(...children){this.children.push(...children)},replaceChildren(){this.children=[]},
  addEventListener(k,fn){listeners.set(k,fn)},fire(k){listeners.get(k)?.()},
  matches(){return false},querySelector(){return this.children[0]},querySelectorAll(){return this.children.map(x=>x.children[1]).filter(Boolean)}
 };
 return e;
}
async function setup(tracks, customFetch){
 const byId=new Map(),el=id=>{if(!byId.has(id))byId.set(id,element());return byId.get(id)};
 el('play').append(element());
 const audio=el('audio'),sources=[];
 let src='';
 Object.defineProperty(audio,'src',{get(){return src},set(v){src=v;sources.push(v)}});
 Object.assign(audio,{paused:true,ended:false,duration:120,currentTime:0,seekable:{length:1},
  load(){this.ended=false;this.currentTime=0},
  pause(){this.paused=true;this.fire('pause')},
  async play(){this.paused=false;this.ended=false;this.fire('playing')},
  end(){this.paused=true;this.ended=true;this.fire('ended')}
 });
 const tabs=['music','radio'].map(mode=>Object.assign(element(),{dataset:{mode}}));
 const doc={getElementById:el,querySelectorAll:()=>tabs,activeElement:null,createElement:element};
 runInNewContext(script,{document:doc,location:{origin:'https://fixture.example.com'},URL,AbortController,setTimeout,clearTimeout,
  fetch:customFetch|| (async()=>({ok:true,json:async()=>({items:tracks.map(id=>({id,name:id,detail:'Artist'}))})}))});
 await new Promise(resolve=>setImmediate(resolve));
 return {el,audio,sources,tabs,chooseFirst(){el('results').children[0].children[1].fire('click')}};
}
test('natural playback ends at the last track without spending another stream request',async()=>{
 const {el,audio,sources,chooseFirst}=await setup(['first','second']);
 chooseFirst();audio.end();audio.end();
 assert.deepEqual(sources,['/api/audio/first','/api/audio/second']);
 assert.equal(el('play-status').textContent,'Playback ended.');
 el('next').onclick();
 assert.deepEqual(sources,['/api/audio/first','/api/audio/second','/api/audio/first']);
});
test('a single-track result does not automatically repeat',async()=>{
 const {el,audio,sources,chooseFirst}=await setup(['one']);
 chooseFirst();audio.end();
 assert.deepEqual(sources,['/api/audio/one']);
 assert.equal(el('play-status').textContent,'Playback ended.');
});

test('search submits once for duplicate input and reuses results only in the current tab',async()=>{
 const urls=[];
 let deliver;
 const {el}=await setup([],async(u)=>{
  urls.push(String(u));
  if(!u.searchParams.has('q'))return {ok:true,json:async()=>({items:[]})};
  return new Promise(resolve=>{deliver=resolve;});
 });
 const submit=()=>el('search-form').onsubmit({preventDefault(){}});
 el('query').value='x';submit();assert.equal(urls.length,1);
 el('query').value='soul   jazz';submit();submit();assert.equal(urls.length,2);
 deliver({ok:true,json:async()=>({items:[{id:'track',name:'Soul title'}]})});
 await new Promise(resolve=>setImmediate(resolve));
 el('query').value='soul jazz';submit();assert.equal(urls.length,2);
 assert.equal(el('result-count').textContent,'1');
});

test('transport controls use decorative SVGs and preserve their accessible button names',()=>{
 const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
 const css=readFileSync(new URL('../public/style.css',import.meta.url),'utf8');
 for(const [id,label] of [['previous','Previous track'],['play','Play'],['next','Next track']]){
  const markup=html.match(new RegExp('<button id="'+id+'"[^>]*>.*?<\\/button>','s'))[0];
  assert.ok(markup.includes('aria-label="'+label+'"'));
  assert.match(markup,/<svg[^>]+aria-hidden="true"[^>]+focusable="false"/);
  assert.doesNotMatch(markup,/[⏮⏭▶Ⅱ]/u);
 }
 assert.match(css,/#play\[aria-label="Pause"\] \.play-icon\{display:none\}/);
 assert.match(css,/#play\[aria-label="Pause"\] \.pause-icon\{display:block\}/);
});

test('previous and next change tracks and play/pause updates the accessible state',async()=>{
 const {el,sources,chooseFirst}=await setup(['first','second','third']);
 assert.equal(el('previous').disabled,true);
 assert.equal(el('next').disabled,true);
 chooseFirst();
 assert.equal(el('previous').disabled,false);
 assert.equal(el('next').disabled,false);
 assert.equal(el('play').getAttribute('aria-label'),'Pause');
 el('next').onclick();
 el('previous').onclick();
 assert.deepEqual(sources,['/api/audio/first','/api/audio/second','/api/audio/first']);
 el('play').onclick();
 assert.equal(el('play').getAttribute('aria-label'),'Play');
 el('play').onclick();
 assert.equal(el('play').getAttribute('aria-label'),'Pause');
});
