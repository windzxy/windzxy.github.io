import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source = await readFile(new URL('../cards/global-weather/shared/v1-runtime-adapter.js', import.meta.url),'utf8');
const {mountV1Runtime} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const origin = 'https://webdesk.example';

function exercise(fn) {
  return async () => {
    const previous = {window:globalThis.window,document:globalThis.document,location:globalThis.location,
      setTimeout:globalThis.setTimeout,clearTimeout:globalThis.clearTimeout};
    const win = new EventTarget();
    const timers = new Map();
    const host = {frame:null,appendChild(frame){this.frame=frame;frame.host=this;}};
    let time=0, id=0;
    globalThis.window=win;
    globalThis.location={href:origin+'/webdesk-v2/',origin};
    globalThis.document={createElement(tag){
      assert.equal(tag,'iframe');
      const frame = new EventTarget();
      frame.style={};
      frame.contentWindow={postMessage(){}};
      frame.remove=()=>{if(host.frame===frame)host.frame=null;};
      return frame;
    }};
    globalThis.setTimeout=(f,delay)=>{const n=++id;timers.set(n,{f,at:time+delay});return n;};
    globalThis.clearTimeout=n=>timers.delete(n);
    const advance=ms=>{
      const end=time+ms;
      for (;;) {
        const next=[...timers.entries()].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
        if(!next)break;
        timers.delete(next[0]);time=next[1].at;next[1].f();
      }
      time=end;
    };
    const send=(type,source=host.frame?.contentWindow,from=origin,message)=>{
      const event=new Event('message');
      Object.assign(event,{source,origin:from,data:{type:'webdesk-weather-v1:'+type,message}});
      win.dispatchEvent(event);
    };
    const mount=(signal)=>mountV1Runtime({host,url:origin+'/webdesk-weather-runtime.html',signal,timeout:60000,firstLayerTimeout:20000});
    try {await fn({advance,send,mount,host,timers});}
    finally {Object.assign(globalThis,previous);}
  };
}

test('slow native core plus legitimate first layer survives original 60s cutoff', exercise(async ({advance,send,mount,host,timers})=>{
  const handle=mount();let ready=false;handle.ready.then(()=>{ready=true;});
  advance(45000);send('core-ready');await Promise.resolve();
  assert.equal(ready,false);assert.throws(()=>handle.post({}),/unavailable/);
  advance(18000);assert.ok(host.frame);assert.equal(ready,false);
  send('ready');assert.equal(await handle.ready,handle);assert.equal(ready,true);
  assert.equal(timers.size,0);handle.post({});handle.destroy();assert.equal(host.frame,null);
}));

test('missing native core times out; mismatched origin/frame cannot extend it', exercise(async ({advance,send,mount,host})=>{
  const handle=mount();const rejected=assert.rejects(handle.ready,/氣象核心/);
  advance(59000);send('core-ready',{},origin);send('core-ready',host.frame.contentWindow,'https://other.example');
  advance(1000);await rejected;assert.equal(host.frame,null);
}));

test('core-ready grants a bounded first-layer timeout only once', exercise(async ({advance,send,mount,host,timers})=>{
  const handle=mount();const rejected=assert.rejects(handle.ready,/首個氣象圖層/);
  advance(59000);send('core-ready');advance(19000);send('core-ready');assert.ok(host.frame);
  advance(1000);await rejected;assert.equal(host.frame,null);assert.equal(timers.size,0);
}));

test('native script failure rejects immediately and retry mounts cleanly', exercise(async ({advance,send,mount,host})=>{
  const first=mount();const rejected=assert.rejects(first.ready,/fixture script failure/);
  const old=host.frame.contentWindow;send('core-ready');send('error',old,origin,'fixture script failure');
  await rejected;assert.equal(host.frame,null);
  const second=mount();let complete=false;second.ready.then(()=>{complete=true;});
  send('ready',old);await Promise.resolve();assert.equal(complete,false);
  send('core-ready');advance(1000);send('ready');assert.equal(await second.ready,second);second.destroy();
}));

test('closing before the first layer cancels that frame; reopening is independent', exercise(async ({advance,send,mount,host,timers})=>{
  const controller=new AbortController();const first=mount(controller.signal);const rejected=assert.rejects(first.ready,{name:'AbortError'});
  advance(50000);send('core-ready');const old=host.frame.contentWindow;controller.abort();await rejected;
  assert.equal(host.frame,null);assert.equal(timers.size,0);
  const second=mount();const frame=host.frame;send('error',old,origin,'stale');send('core-ready');send('ready');
  await second.ready;assert.equal(host.frame,frame);second.destroy();
}));
