const {chromium}=require('playwright');
const fs=require('node:fs/promises'),path=require('node:path'),http=require('node:http');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png'};
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));
    if(!file.startsWith(root+path.sep))throw Error('outside fixture');
    const body=await fs.readFile(file);res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(404);res.end('Not found')}
});
const KEY='webdesk:v2:workspaces:v1',SHELL='webdesk:v2:shell:v1';
const a=[{id:'global-weather',x:24,y:24,w:900,h:700,userSized:true},{id:'image-studio',x:942,y:24,w:330,h:300,userSized:true}];
const b=[{id:'global-weather',x:24,y:24,w:400,h:200,userSized:true},{id:'image-studio',x:450,y:200,w:400,h:300,userSized:true}];
const seed={version:1,activeId:'a',items:[{id:'a',name:'Fixture A',cards:a},{id:'b',name:'Fixture B',cards:b}]};
const snapshot=p=>p.evaluate(([key,shell])=>{
  const ws=JSON.parse(localStorage.getItem(key)),s=JSON.parse(localStorage.getItem(shell));
  const cards=[...document.querySelectorAll('.wd-card')].map(e=>{
    const r=e.getBoundingClientRect();
    return {id:e.dataset.id,platform:e.dataset.platform,x:parseFloat(e.style.left),y:parseFloat(e.style.top),w:parseFloat(e.style.width),h:parseFloat(e.style.height),box:[r.left,r.top,r.right,r.bottom]};
  });
  return {ws:ws.items.map(({id,cards})=>({id,cards})),active:ws.activeId,shell:s.cards,cards,width:document.querySelector('#desktop').clientWidth};
},[KEY,SHELL]);
const rectangle=({id,x,y,w,h})=>({id,x,y,w,h});
const same=(s,expected,active='a')=>{
  assert.deepEqual(s.ws.find(w=>w.id===active).cards,expected,'saved workspace geometry');
  assert.deepEqual(s.shell,expected,'saved shell geometry');
};
const fits=s=>{
  for(const card of s.cards)assert.ok(card.x>=24&&card.x+card.w<=s.width-72,'card within usable width');
  const [l,r]=s.cards;
  assert.ok(l.box[2]+17<=r.box[0]||r.box[2]+17<=l.box[0]||l.box[3]+17<=r.box[1]||r.box[3]+17<=l.box[1],'cards separated');
};
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:JSON.parse(process.env.CHROMIUM_ARGS||'[]')});
  try{
    for(const narrow of [1024,1200,810,390]){
      const ctx=await browser.newContext({viewport:{width:1363,height:936},storageState:{cookies:[],origins:[{origin,localStorage:[{name:KEY,value:JSON.stringify(seed)}]}]}});
      const p=await ctx.newPage(),errors=[];
      p.on('pageerror',e=>errors.push(e.message));
      // Hold all weather I/O. Layout, dock and local tools must still work.
      let release;
      const gate=new Promise(r=>release=r);
      await ctx.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.origin===origin)return route.continue();
        if(u.hostname==='api.open-meteo.com'){await gate;return route.abort().catch(()=>{})}
        return route.abort();
      });
      const go=async()=>{await p.goto(origin+'/webdesk-v2/',{waitUntil:'domcontentloaded'});await p.locator('#quickDock button').first().waitFor();await p.locator('[data-id="image-studio"] [data-card-mount] button').waitFor();};
      const resize=async(width,platform)=>{
        await p.setViewportSize({width,height:936});
        await p.waitForFunction(({platform,width})=>document.querySelector('#desktop').clientWidth===width && [...document.querySelectorAll('.wd-card')].every(e=>e.dataset.platform===platform),{platform,width});
        // Same-breakpoint changes also need the resize RAF and projection to settle.
        await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        return snapshot(p);
      };
      const switchTo=async(name)=>{
        await p.locator('.wd-top-actions [data-action="workspace"]').click();
        await p.locator('.wd-workspace-select').filter({hasText:name}).click();
        await p.locator('#workspaceDrawer').waitFor({state:'hidden'});
        await p.locator('[data-id="image-studio"] [data-card-mount] button').waitFor();
      };
      try{
        await go();
        let s=await snapshot(p);same(s,a);fits(s);assert.deepEqual(s.cards.map(rectangle),a.map(rectangle));
        const raw=()=>p.evaluate(([k,s])=>[localStorage.getItem(k),localStorage.getItem(s)],[KEY,SHELL]);
        const beforeResize=await raw();
        s=await resize(narrow,narrow<=820?'mobile':narrow<=1180?'tablet':'desktop');
        same(s,a);assert.deepEqual(await raw(),beforeResize,'passive viewport resize must not write storage');assert.deepEqual(s.ws.find(w=>w.id==='b').cards,b);
        if(narrow>820){fits(s);assert.notDeepEqual(s.cards.map(rectangle),a.map(rectangle));}
        else assert.ok(s.cards.every(c=>c.platform==='mobile'&&Number.isNaN(c.x)));
        await go();s=await snapshot(p);same(s,a);
        s=await resize(1363,'desktop');same(s,a);fits(s);assert.deepEqual(s.cards.map(rectangle),a.map(rectangle));
        await go();s=await snapshot(p);same(s,a);assert.deepEqual(s.cards.map(rectangle),a.map(rectangle));
        console.log('PASS saved + drawn geometry: 1363 →',narrow,'→ reload → 1363 → reload');
        if(narrow===1024){
          s=await resize(1024,'tablet');
          const weather=p.locator('[data-id="global-weather"]'),image=p.locator('[data-id="image-studio"]');
          // A responsive reflow during a pointer gesture cancels that pending edit.
          const pendingGrip=weather.locator('[data-drag-card]');
          const pendingBox=await pendingGrip.boundingBox();
          await p.mouse.move(pendingBox.x+pendingBox.width/2,pendingBox.y+pendingBox.height/2);
          await p.mouse.down();await p.mouse.move(pendingBox.x+pendingBox.width/2+12,pendingBox.y+pendingBox.height/2,{steps:3});
          assert.equal((await snapshot(p)).cards[0].x,36,'pending drag changes display before commit');
          same(await snapshot(p),a);
          await resize(1363,'desktop');await p.mouse.up();
          same(await snapshot(p),a);
          await resize(1024,'tablet');
          // A click without a movement and rejected collision do not save projection.
          const grip=weather.locator('[data-drag-card]');
          await grip.click({force:true});same(await snapshot(p),a);
          await weather.locator('[data-resize-card]').press('ArrowRight');same(await snapshot(p),a);
          await weather.locator('[data-resize-card]').press('ArrowUp');
          const resized=[{...a[0],h:664},a[1]];
          s=await snapshot(p);same(s,resized);assert.equal(s.cards[0].h,664);
          // Pointer drag commits only the moved card, not the clamped neighbour.
          const imgGrip=image.locator('[data-drag-card]');
          await imgGrip.scrollIntoViewIfNeeded();
          const box=await imgGrip.boundingBox();
          const before=s.cards[1];
          await p.mouse.move(box.x+box.width/2,box.y+box.height/2);
          await p.mouse.down();await p.mouse.move(box.x+box.width/2+30,box.y+box.height/2+20,{steps:4});await p.mouse.up();
          const moved=[resized[0],{...a[1],x:before.x+30,y:before.y+20}];
          s=await snapshot(p);same(s,moved);fits(s);
          // The same IDs in a different workspace must resolve current items.
          await switchTo('Fixture B');s=await snapshot(p);same(s,b,'b');
          await p.locator('[data-id="image-studio"] [data-drag-card]').press('ArrowDown');
          const editedB=[b[0],{...b[1],y:b[1].y+16}];
          s=await snapshot(p);same(s,editedB,'b');assert.deepEqual(s.ws.find(w=>w.id==='a').cards,moved);
          await switchTo('Fixture A');s=await snapshot(p);same(s,moved);
          // Arrange is intentional and commits positions, not viewport-clamped sizes.
          await p.locator('[data-action="arrange"]').click();
          const arranged=await snapshot(p);fits(arranged);
          const expected=arranged.cards.map((c,i)=>({...moved[i],x:c.x,y:c.y}));
          same(arranged,expected);assert.notDeepEqual(expected,moved);assert.deepEqual(arranged.ws.find(w=>w.id==='b').cards,editedB);
          // Add/remove another card while narrow cannot promote existing geometry.
          await p.locator('.wd-top-actions [data-action="library"]').click();
          await p.locator('#toolLibrary [data-add="text"]').click();
          await p.locator('[data-id="text"]').waitFor();
          s=await snapshot(p);assert.deepEqual(s.shell.slice(0,2),expected);assert.equal(s.shell[2].id,'text');
          await p.locator('[data-id="text"] [data-remove]').click({force:true});await p.locator('[data-id="text"]').waitFor({state:'detached'});
          same(await snapshot(p),expected);
          s=await resize(1363,'desktop');same(s,expected);fits(s);
          // Detail open/close restores projected position without editing it.
          await image.locator('[data-card-mount] button').click();await image.locator('[data-close-window]').waitFor();
          await image.locator('[data-close-window]').click();
          await image.locator('[data-card-mount] button').waitFor();same(await snapshot(p),expected);
          await go();same(await snapshot(p),expected);
          console.log('PASS no-op, resize, pointer drag, same-ID workspace switch, arrange, membership, detail close and reload');
        }
        assert.deepEqual(errors,[]);
      }finally{release();await ctx.close()}
    }
  }finally{await browser.close();server.close()}
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
