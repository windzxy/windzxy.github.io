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
const a=[{id:'image-studio',x:24,y:24,w:330,h:300,userSized:true},{id:'text',x:24,y:400,w:330,h:180,userSized:true}];
const b=[{id:'image-studio',x:120,y:24,w:330,h:300,userSized:true}];
const seed={version:1,activeId:'a',items:[{id:'a',name:'Fixture A',cards:a},{id:'b',name:'Fixture B',cards:b}]};
const image='[data-id="image-studio"]',grip=image+' [data-drag-card]',resize=image+' [data-resize-card]';
const settle=p=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
const snapshot=p=>p.evaluate(([key,shell])=>({
  ws:localStorage.getItem(key),shell:JSON.parse(localStorage.getItem(shell)).cards,
  writes:window.layoutWrites,rects:[...document.querySelectorAll('.wd-card')].map(e=>({id:e.dataset.id,x:parseFloat(e.style.left),y:parseFloat(e.style.top),w:parseFloat(e.style.width),h:parseFloat(e.style.height)})),
  moving:document.querySelectorAll('.wd-card.is-moving').length
}),[KEY,SHELL]);
const unchanged=(before,after)=>assert.deepEqual(after,before,'cancelled gesture must restore geometry without storage writes');
const center=async(p,selector)=>{const box=await p.locator(selector).boundingBox();return {x:Math.round(box.x+box.width/2),y:Math.round(box.y+box.height/2)}};
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:JSON.parse(process.env.CHROMIUM_ARGS||'[]')});
  try{
    for(const touch of [false,true]){
      const ctx=await browser.newContext({viewport:{width:touch?1024:1363,height:936},hasTouch:touch,storageState:{cookies:[],origins:[{origin,localStorage:[{name:KEY,value:JSON.stringify(seed)}]}]}});
      await ctx.addInitScript(([key,shell])=>{
        const orig=Storage.prototype.setItem;window.layoutWrites=0;
        Storage.prototype.setItem=function(k,v){if(k===key||k===shell)window.layoutWrites++;return orig.call(this,k,v)};
        document.addEventListener('pointerdown',e=>{window.lastPointer=e.pointerId},true);
      },[KEY,SHELL]);
      await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const p=await ctx.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
      await p.goto(origin+'/webdesk-v2/',{waitUntil:'domcontentloaded'});await p.locator('#quickDock button').first().waitFor();
      await p.locator(image+' [data-card-mount] button').waitFor();
      const cdp=await ctx.newCDPSession(p);
      const point=(pos,id)=>({...pos,id,radiusX:3,radiusY:3});
      const send=(type,points)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:points});
      const start=async(selector=grip)=>{
        const pos=await center(p,selector);
        if(touch)await send('touchStart',[point(pos,1)]);
        else {await p.mouse.move(pos.x,pos.y);await p.mouse.down();}
        return pos;
      };
      const move=async(pos,dx,dy=0)=>{
        const q={x:pos.x+dx,y:pos.y+dy};
        if(touch)await send('touchMove',[point(q,1)]);else await p.mouse.move(q.x,q.y,{steps:3});
        await settle(p);return q;
      };
      const end=async()=>{if(touch)await send('touchEnd',[]);else await p.mouse.up();await settle(p)};
      let before=await snapshot(p);
      const pos=await start();await move(pos,50);
      assert.equal((await snapshot(p)).rects[0].x,before.rects[0].x+50,'native pointer capture delivers movement');
      await p.locator(grip).evaluate(el=>el.releasePointerCapture(window.lastPointer));
      await move(pos,70);await end();
      unchanged(before,await snapshot(p));
      console.log('PASS native capture loss',touch?'touch':'mouse');
      before=await snapshot(p);
      let p1=await start();await move(p1,50);await end();
      let after=await snapshot(p);assert.equal(after.shell[0].x,before.shell[0].x+50);assert.equal(after.writes,before.writes+2);assert.equal(after.moving,0);
      before=after;p1=await start(resize);await move(p1,40,20);await end();
      after=await snapshot(p);assert.equal(after.shell[0].w,before.rects[0].w+40);assert.equal(after.shell[0].h,before.rects[0].h+20);assert.equal(after.writes,before.writes+2);
      if(touch){
        before=after;p1=await start();let q=await move(p1,30);
        const other=await center(p,resize);
        await send('touchStart',[point(q,1),point(other,2)]);
        await send('touchMove',[point(q,1),point({x:other.x+60,y:other.y+20},2)]);
        await send('touchEnd',[point({x:other.x+60,y:other.y+20},2)]);
        await send('touchMove',[point({x:p1.x+50,y:p1.y},1)]);
        await end();after=await snapshot(p);
        assert.equal(after.shell[0].x,before.shell[0].x+50);assert.equal(after.shell[0].w,before.shell[0].w);assert.equal(after.writes,before.writes+2);
        console.log('PASS second touch cannot resize/end owner drag');
        before=after;p1=await start(image+' .wd-card-head');q=await move(p1,20);
        // Both pointers land on the same header, with native capture events.
        const head=await p.locator(image+' .wd-card-head').boundingBox();
        const p2={x:Math.round(head.x+45),y:Math.round(head.y+head.height/2)};
        await send('touchStart',[point(q,1),point(p2,2)]);
        await send('touchMove',[point(q,1),point({x:p2.x+70,y:p2.y},2)]);
        await send('touchEnd',[point({x:p2.x+70,y:p2.y},2)]);
        await move(p1,40);await end();after=await snapshot(p);
        assert.equal(after.shell[0].x,before.shell[0].x+40);assert.equal(after.writes,before.writes+2);
        console.log('PASS second touch on same handle cannot move/end owner drag');
        before=after;p1=await start();q=await move(p1,25);
        const otherCard=await center(p,'[data-id="text"] [data-drag-card]');
        await send('touchStart',[point(q,1),point(otherCard,2)]);
        await send('touchMove',[point(q,1),point({x:otherCard.x+90,y:otherCard.y},2)]);
        await send('touchEnd',[point({x:otherCard.x+90,y:otherCard.y},2)]);await end();after=await snapshot(p);
        assert.equal(after.shell[0].x,before.shell[0].x+25);assert.deepEqual(after.shell[1],before.shell[1]);assert.equal(after.writes,before.writes+2);
        console.log('PASS second card cannot take ownership');
        before=after;p1=await start();await move(p1,30);await send('touchCancel',[]);await settle(p);unchanged(before,await snapshot(p));
      }
      before=await snapshot(p);p1=await start();await move(p1,25);
      await p.locator(grip).press('ArrowRight');assert.equal((await snapshot(p)).writes,before.writes);
      await end();after=await snapshot(p);assert.equal(after.shell[0].x,before.shell[0].x+25);
      before=after;await p.locator(grip).press('ArrowRight');await settle(p);after=await snapshot(p);
      assert.equal(after.shell[0].x,before.shell[0].x+16);assert.equal(after.writes,before.writes+2);
      assert.deepEqual(errors,[]);console.log('PASS ordinary drag, resize and focused keyboard',touch?'touch':'mouse');
      before=after;p1=await start();await move(p1,25);
      // Opening the workspace panel cancels the pending projection.
      await p.locator('.wd-top-actions [data-action="workspace"]').evaluate(e=>e.click());
      await end();unchanged(before,await snapshot(p));
      await p.locator('.wd-workspace-select').filter({hasText:'Fixture B'}).click();
      await p.locator('#workspaceDrawer').waitFor({state:'hidden'});await settle(p);
      after=await snapshot(p);assert.deepEqual(after.shell.map(({id,x,y,w,h})=>({id,x,y,w,h})),b.map(({id,x,y,w,h})=>({id,x,y,w,h})));
      assert.deepEqual(JSON.parse(after.ws).items.find(w=>w.id==='a').cards, before.shell);
      // Remove the active host while a pointer is held; stale release must not save.
      p1=await start();await move(p1,25);
      await p.locator(image+' [data-remove]').evaluate(e=>e.click());
      await p.locator(image).waitFor({state:'detached'});await end();
      after=await snapshot(p);assert.deepEqual(after.shell,[]);assert.equal(after.moving,0);
      assert.deepEqual(JSON.parse(after.ws).items.find(w=>w.id==='a').cards,before.shell);
      assert.deepEqual(errors,[]);console.log('PASS drawer cancellation, workspace switch and removal',touch?'touch':'mouse');
      await ctx.close();
    }
  }finally{await browser.close();server.close()}
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
