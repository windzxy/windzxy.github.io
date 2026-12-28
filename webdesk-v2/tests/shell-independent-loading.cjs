const {chromium} = require('playwright');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname,'../..');
const types = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'};
const server = http.createServer(async (req,res) => {
  try {
    const url=new URL(req.url,'http://localhost'), filename=path.resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
    if(!filename.startsWith(root+path.sep))throw Error('path outside fixture');
    const body=await fs.readFile(filename);res.writeHead(200,{'Content-Type':types[path.extname(filename)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(404);res.end('Not found');}
});
const fixture = value => ({current:{time:'2026-12-28T09:00',temperature_2m:value,apparent_temperature:value,relative_humidity_2m:45,weather_code:0,wind_speed_10m:12,wind_gusts_10m:18,surface_pressure:1010},hourly:{time:[]},daily:{time:[]}});
const wait = async (condition,ms=3000) => {const until=Date.now()+ms;while(!condition()){if(Date.now()>until)throw Error('fixture condition timed out');await new Promise(r=>setTimeout(r,20));}};
const cardsInStorage = p=>p.evaluate(()=>JSON.parse(localStorage.getItem('webdesk:v2:shell:v1')).cards.map(c=>c.id));
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const b=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:JSON.parse(process.env.CHROMIUM_ARGS||'[]')});
  try{
    for(const [device,viewport] of [['desktop',{width:1366,height:900}],['tablet',{width:1024,height:768}],['mobile',{width:390,height:844}]]){
      const ctx=await b.newContext({viewport}),p=await ctx.newPage(),requests=[],errors=[];
      let rejectTextStyle=true,abortedWeather=0;
      p.on('pageerror',error=>errors.push(error.message));
      p.on('requestfailed',r=>{if(/api\.open-meteo\.com/.test(r.url()))abortedWeather++;});
      await ctx.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.origin===origin){
          if(rejectTextStyle&&u.pathname.includes('/cards/text/')&&u.pathname.endsWith('/card.css')){rejectTextStyle=false;return route.abort();}
          return route.continue();
        }
        if(u.hostname==='api.open-meteo.com'){
          let release;const gate=new Promise(r=>release=r);requests.push({release});
          const value=await gate;
          return route.fulfill({json:fixture(value),headers:{'Access-Control-Allow-Origin':'*'}}).catch(()=>{});
        }
        return route.abort();
      });
      try{
        await p.goto(origin+'/webdesk-v2/',{waitUntil:'domcontentloaded'});
        await wait(()=>requests.length===1);
        const weather=p.locator('[data-id="weather"]'),image=p.locator('[data-id="image-studio"]');
        const t=Date.now();
        await p.locator('#quickDock [data-quick-add="image-studio"]').click({timeout:1500});
        const imageButton=image.locator('[data-card-mount] button');
        await imageButton.waitFor({state:'attached',timeout:2000});
        const elapsed=Date.now()-t;
        assert.equal(await weather.locator('[data-card-mount][aria-busy="true"]').count(),1,'held weather stays in loading state');
        assert.deepEqual(await cardsInStorage(p),['weather','image-studio']);
        const geometry=await image.evaluate(e=>[e.style.left,e.style.top,e.style.width,e.style.height]);
        await imageButton.click();
        await image.locator('[data-app-mount] .is-app').waitFor({state:'attached',timeout:2000});
        assert.equal(await weather.locator('[data-card-mount][aria-busy="true"]').count(),1,'another app opened without weather result');
        await image.locator('[data-close-window]').click();
        await imageButton.waitFor({state:'attached',timeout:2000});
        assert.deepEqual(await image.evaluate(e=>[e.style.left,e.style.top,e.style.width,e.style.height]),geometry);
        // Remove and immediately re-add the still-loading preview. Its old fetch
        // must not resurrect the original card or replace the new generation.
        await weather.locator('[data-remove]').click({force:true});
        await weather.waitFor({state:'detached',timeout:2000});
        await p.waitForFunction(()=>!JSON.parse(localStorage.getItem('webdesk:v2:shell:v1')).cards.some(c=>c.id==='weather'));
        await p.locator('#quickDock [data-quick-add="weather"]').click();
        await wait(()=>requests.length===2);
        requests[0].release(99);
        assert.equal(await weather.locator('[data-card-mount][aria-busy="true"]').count(),1);
        requests[1].release(31);
        await weather.locator('[role="button"]').waitFor({state:'attached',timeout:3000});
        assert.match(await weather.locator('[role="button"]').getAttribute('aria-label'),/31/);
        assert.deepEqual(await cardsInStorage(p),['image-studio','weather']);
        if(device==='desktop'){
          // A style failure still yields an actionable error surface and recovery.
          await p.locator('.wd-top-actions [data-action="library"]').click();
          await p.locator('#toolLibrary [data-add="text"]').click();
          const text=p.locator('[data-id="text"]');
          await text.locator('[data-card-retry]').waitFor({state:'attached',timeout:3000});
          await text.locator('[data-card-retry]').click();
          await text.locator('[data-card-mount] button:not([data-card-retry])').waitFor({state:'attached',timeout:3000});
          // A workspace switch must retire a pending preview and persist independently.
          await weather.locator('[data-remove]').click({force:true});
          await weather.waitFor({state:'detached',timeout:2000});
          await p.locator('#quickDock [data-quick-add="weather"]').click();await wait(()=>requests.length===3);
          await p.locator('.wd-top-actions [data-action="workspace"]').click();
          await p.locator('[data-workspace-action="create"]').click();await p.locator('#workspaceName').fill('Fixture other');
          await p.locator('#workspaceForm button[type="submit"]').click();
          await p.locator('.wd-desktop-empty').waitFor({state:'attached',timeout:2500});
          assert.deepEqual(await cardsInStorage(p),[]);
          await p.locator('.wd-workspace-select').filter({hasText:'工作區 1'}).click();await wait(()=>requests.length===4);
          await p.locator('[data-id="image-studio"] [data-card-mount] button').waitFor({state:'attached',timeout:2500});
          requests[2].release(98);requests[3].release(27);
          await weather.locator('[role="button"]').waitFor({state:'attached'});
          assert.match(await weather.locator('[role="button"]').getAttribute('aria-label'),/27/);
          assert.deepEqual(await cardsInStorage(p),['image-studio','text','weather']);
          // Closing an async application and remounting its slow card cannot steal focus later.
          await weather.locator('[role="button"]').click();await wait(()=>requests.length===5);
          await weather.locator('[data-close-window]').click();await wait(()=>requests.length===6);
          await image.locator('[data-card-mount] button').focus();
          requests[4].release(97);requests[5].release(26);
          await weather.locator('[role="button"]').waitFor({state:'attached'});
          assert.match(await weather.locator('[role="button"]').getAttribute('aria-label'),/26/);
          assert.equal(await image.locator('[data-card-mount] button').evaluate(e=>document.activeElement===e),true);
        }
        assert.deepEqual(errors,[]);
        console.log(device,'unrelated card ready while weather held:',elapsed+'ms; aborted weather requests:',abortedWeather,'; lifecycle/persistence/close/reopen PASS');
      }finally{for(const request of requests)request.release(20);await ctx.close();}
    }
    // Exercise the real card-host generation boundaries with a controlled test module.
    // The synthetic module completes or rejects after its host is superseded.
    const lifecycle=await b.newContext();
    const p=await lifecycle.newPage();
    try{
      await lifecycle.route('**/*',route=>{
        if(route.request().url().startsWith(origin+'/webdesk-v2/cards/lifecycle-fixture/'))return route.fulfill({contentType:'text/javascript',body:`
          export async function mount({host,sdk,signal}) {
            const run=window.fixtureRuns.shift();run.started=true;run.signal=signal;
            sdk.onCleanup(()=>run.sdkCleanups++);
            host.textContent='pending '+run.label;
            await run.gate;
            if(run.reject)throw Error('late rejected mount');
            if(!signal.aborted)host.textContent=run.label;
            return async()=>{run.cleanups++;if(run.cleanupGate)await run.cleanupGate;};
          }`});
        return route.request().url().startsWith(origin)?route.continue():route.abort();
      });
      await p.goto(origin+'/webdesk-v2/');
      const result=await p.evaluate(async()=>{
        const {mountCard,unmountCard}=await import('./core/card-host.js?v=20261228-shell3');
        const host=document.createElement('div');document.body.append(host);window.fixtureRuns=[];
        const manifest={id:'lifecycle-fixture',version:'test',schemaVersion:1,entry:{desktop:{card:'./desktop/card.js'}}};
        const create=(label,reject=false)=>{let release;const gate=new Promise(r=>release=r);const run={label,reject,gate,release,cleanups:0,sdkCleanups:0,started:false};window.fixtureRuns.push(run);return run;};
        const waitStarted=async run=>{const end=performance.now()+3000;while(!run.started){if(performance.now()>end)throw Error('fixture mount not started');await new Promise(r=>setTimeout(r,10));}};
        const a=create('first');const ma=mountCard(host,manifest,'desktop');await waitStarted(a);
        await unmountCard(host);const d=create('second');const md=mountCard(host,manifest,'desktop');await waitStarted(d);d.release();await md;
        a.release();await ma;const afterResolve=host.textContent;
        const c=create('reject',true);const mc=mountCard(host,manifest,'desktop');await waitStarted(c);
        await unmountCard(host);const e=create('fourth');const me=mountCard(host,manifest,'desktop');await waitStarted(e);e.release();await me;
        c.release();await mc;const afterReject=host.textContent;
        // Supersede one remount while the outgoing, already-ready cleanup is held.
        let cleanupRelease;e.cleanupGate=new Promise(r=>cleanupRelease=r);
        const skipped=mountCard(host,manifest,'desktop');const f=create('sixth');const mf=mountCard(host,manifest,'desktop');await waitStarted(f);f.release();await mf;
        cleanupRelease();await skipped;const afterCleanup=host.textContent;
        await unmountCard(host);await unmountCard(host);
        return {afterResolve,afterReject,afterCleanup,cleared:host.textContent,counts:[a,d,c,e,f].map(x=>({label:x.label,cleanups:x.cleanups,sdkCleanups:x.sdkCleanups,aborted:x.signal.aborted}))};
      });
      assert.deepEqual(result,{afterResolve:'second',afterReject:'fourth',afterCleanup:'sixth',cleared:'',counts:[
        {label:'first',cleanups:1,sdkCleanups:1,aborted:true},{label:'second',cleanups:1,sdkCleanups:1,aborted:true},
        {label:'reject',cleanups:0,sdkCleanups:1,aborted:true},{label:'fourth',cleanups:1,sdkCleanups:1,aborted:true},
        {label:'sixth',cleanups:1,sdkCleanups:1,aborted:true}]});
      console.log('Late resolve/reject/async cleanup supersession PASS',result);
    }finally{await lifecycle.close()}
  }finally{await b.close();server.close();}
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
