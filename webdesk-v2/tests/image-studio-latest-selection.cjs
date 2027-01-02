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
const KEY='webdesk:v2:workspaces:v1';
const seed={version:1,activeId:'a',items:[{id:'a',name:'Fixture',cards:[{id:'image-studio',x:24,y:24,w:330,h:76,userSized:true}]}]};
const image='[data-id="image-studio"]',input=image+' [data-file]';
const snapshot=p=>p.evaluate(()=>{
  const app=document.querySelector('[data-id="image-studio"] .is-app'),src=app?.querySelector('[data-source]');
  const state=app&&{name:window.imageURLs.get(src?.src),w:app.querySelector('[data-w]').value,h:app.querySelector('[data-h]').value,crop:app.querySelector('[data-crop]').value,meta:app.querySelector('[data-meta]').textContent,status:app.querySelector('[data-selection-status]')?.textContent};
  return {state,urls:[...window.imageURLs],revoked:[...window.revokedURLs],gates:[...window.decodeGates.keys()]};
});
const png=async(p,color,w,h)=>Buffer.from(await p.evaluate(({color,w,h})=>{
  const c=document.createElement('canvas');c.width=w;c.height=h;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,w,h);return c.toDataURL('image/png').split(',')[1];
},{color,w,h}),'base64');
const released=(s,name)=>s.urls.filter(([,file])=>file===name).map(([url])=>s.revoked.filter(x=>x===url).length);
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,headless:true,args:JSON.parse(process.env.CHROMIUM_ARGS||'[]')});
  try{
    for(const [platform,width,height] of [['desktop',1363,936],['tablet',1024,768],['mobile',390,844]]){
      const ctx=await browser.newContext({viewport:{width,height},acceptDownloads:true,storageState:{cookies:[],origins:[{origin,localStorage:[{name:KEY,value:JSON.stringify(seed)}]}]}});
      await ctx.addInitScript(()=>{
        const origCreate=URL.createObjectURL.bind(URL),origRevoke=URL.revokeObjectURL.bind(URL),origDecode=HTMLImageElement.prototype.decode,origToBlob=HTMLCanvasElement.prototype.toBlob;
        HTMLCanvasElement.prototype.toBlob=function(cb,...args){const hold=window.holdNextExport;window.holdNextExport=false;return origToBlob.call(this,blob=>{if(hold)window.releaseExport=()=>{window.releaseExport=null;cb(blob)};else cb(blob)},...args)};
        window.imageURLs=new Map();window.outputURLs=[];window.revokedURLs=[];window.decodeGates=new Map();
        URL.createObjectURL=blob=>{const url=origCreate(blob);if(blob instanceof File)window.imageURLs.set(url,blob.name);else window.outputURLs.push(url);return url};
        URL.revokeObjectURL=url=>{window.revokedURLs.push(url);return origRevoke(url)};
        HTMLImageElement.prototype.decode=function(){
          const name=window.imageURLs.get(this.src);
          const decoded=origDecode.call(this);
          if(!name||this.isConnected)return decoded;
          // Hold service decodes after the native decoder actually succeeds or fails.
          // Releasing the gate will deliver the original result (including failure).
          return decoded.then(()=>new Promise(resolve=>window.decodeGates.set(name,resolve)),error=>new Promise((_,reject)=>window.decodeGates.set(name,()=>reject(error))));
        };
      });
      await ctx.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
      const p=await ctx.newPage(),errors=[];p.on('pageerror',err=>errors.push(err.message));
      await p.goto(origin+'/webdesk-v2/',{waitUntil:'domcontentloaded'});
      const open=async()=>{await p.locator(image+' [data-card-mount] button').click();await p.locator(input).waitFor({state:'attached'});assert.equal(await p.locator(image).getAttribute('data-platform'),platform)};
      const close=async()=>{await p.locator(image+' [data-close-window]').click();await p.locator(image+' [data-card-mount] button').waitFor()};
      const red=await png(p,'#ff0000',120,80),blue=await png(p,'#0000ff',96,64),green=await png(p,'#00ff00',90,60);
      const choose=async(name,buffer,mimeType='image/png')=>{
        await p.locator(input).setInputFiles({name,mimeType,buffer});
        await p.waitForFunction(name=>window.decodeGates.has(name),name);
      };
      const release=async name=>p.evaluate(name=>{const done=window.decodeGates.get(name);window.decodeGates.delete(name);done()},name);
      const waitName=async name=>p.waitForFunction(name=>window.imageURLs.get(document.querySelector('[data-id="image-studio"] [data-source]')?.src)===name,name);
      const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const verifyDownload=async(d,name,expectedW,expectedH,rgb)=>{
        assert.equal(d.suggestedFilename(),name+'-'+expectedW+'x'+expectedH+'.png');
        const bytes=await fs.readFile(await d.path());
        const pixels=await p.evaluate(async base64=>{const img=new Image();img.src='data:image/png;base64,'+base64;await img.decode();const c=document.createElement('canvas');c.width=img.width;c.height=img.height;const ctx=c.getContext('2d');ctx.drawImage(img,0,0);return {w:c.width,h:c.height,rgba:[...ctx.getImageData(0,0,1,1).data]}},bytes.toString('base64'));
        assert.deepEqual(pixels,{w:expectedW,h:expectedH,rgba:[...rgb,255]});
      };
      const download=async(name,w,h,rgb)=>{const promise=p.waitForEvent('download');await p.locator(image+' [data-export]').click();await verifyDownload(await promise,name,w,h,rgb)};
      try{
        await open();await choose('A.png',red);await choose('B.png',blue);
        await release('B.png');await waitName('B.png');await settle();
        await p.locator(image+' [data-crop]').selectOption('1:1');
        await p.locator(image+' [data-w]').fill('48');await settle();
        let before=await snapshot(p);
        const preview=await p.locator(image+' [data-source]').evaluate(e=>({width:e.naturalWidth,height:e.naturalHeight,visible:!!e.getBoundingClientRect().width}));
        assert.deepEqual(preview,{width:96,height:64,visible:true});
        const cropBox=await p.locator(image+' [data-cropbox]').evaluate(e=>e.getBoundingClientRect().toJSON());
        assert.ok(cropBox.width>0&&cropBox.height>0);
        await release('A.png');await settle();let after=await snapshot(p);
        assert.deepEqual(after.state,before.state,'older decode must not overwrite newest image or crop/output settings');
        assert.deepEqual(await p.locator(image+' [data-cropbox]').evaluate(e=>e.getBoundingClientRect().toJSON()),cropBox);
        assert.deepEqual(released(after,'A.png'),[1]);assert.deepEqual(released(after,'B.png'),[0]);
        await download('B',48,48,[0,0,255]);console.log('PASS latest file + actual PNG filename/dimensions/pixels',platform);
        // Invalid replacement must keep the current image and its crop/output settings.
        await choose('bad.png',Buffer.from('not a PNG'));await release('bad.png');
        await p.waitForFunction(()=>document.querySelector('[data-selection-status]')?.textContent.includes('無法讀取'));
        after=await snapshot(p);assert.equal(after.state.name,'B.png');assert.equal(after.state.crop,'1:1');assert.equal(after.state.w,'48');assert.equal(after.state.h,'48');
        assert.deepEqual(released(after,'B.png'),[0]);assert.deepEqual(released(after,'bad.png'),[1]);await download('B',48,48,[0,0,255]);
        // Newer error cannot be overwritten by stale success; stale failure cannot replace newer selection.
        await choose('C.png',green);await choose('bad-latest.png',Buffer.from('bad'));await release('bad-latest.png');
        await p.waitForFunction(()=>document.querySelector('[data-selection-status]')?.textContent.includes('無法讀取'));
        before=await snapshot(p);await release('C.png');await settle();after=await snapshot(p);assert.deepEqual(after.state,before.state);assert.deepEqual(released(after,'C.png'),[1]);
        // An export already started belongs to the image and output size at click time.
        await p.evaluate(()=>{window.holdNextExport=true});
        await p.locator(image+' [data-export]').click();await p.waitForFunction(()=>typeof window.releaseExport==='function');
        await choose('bad-stale.png',Buffer.from('bad'));await choose('D.png',green);await release('D.png');await waitName('D.png');await settle();
        before=await snapshot(p);await release('bad-stale.png');await settle();after=await snapshot(p);assert.deepEqual(after.state,before.state);assert.deepEqual(released(after,'bad-stale.png'),[1]);assert.deepEqual(released(after,'B.png'),[1]);
        await download('D',90,60,[0,255,0]);
        const heldDownload=p.waitForEvent('download');await p.evaluate(()=>window.releaseExport());await verifyDownload(await heldDownload,'B',48,48,[0,0,255]);
        // Re-select exactly the same named file. Input value reset means browser can emit change again.
        assert.equal(await p.locator(input).inputValue(),'');
        await choose('D.png',green);await release('D.png');await settle();after=await snapshot(p);assert.deepEqual(released(after,'D.png'),[1,0]);
        await choose('close.png',red);await close();
        before=await snapshot(p);assert.deepEqual(released(before,'close.png'),[1]);assert.deepEqual(released(before,'D.png'),[1,1]);
        await open();await release('close.png');await settle();after=await snapshot(p);assert.equal(after.state.name,undefined);assert.deepEqual(released(after,'close.png'),[1]);
        await p.locator(input).setInputFiles({name:'not-an-image.txt',mimeType:'text/plain',buffer:Buffer.from('text')});
        await p.waitForFunction(()=>document.querySelector('[data-selection-status]')?.textContent.includes('無法讀取'));
        assert.ok(await p.locator('[data-selection-status]').isVisible());
        await choose('first-invalid.png',Buffer.from('bad'));await release('first-invalid.png');await p.waitForFunction(()=>document.querySelector('[data-selection-status]')?.textContent.includes('無法讀取'));
        assert.equal((await snapshot(p)).state.name,undefined);assert.ok(await p.locator('[data-selection-status]').isVisible());
        await choose('E.png',blue);await release('E.png');await waitName('E.png');await settle();await download('E',96,64,[0,0,255]);
        assert.deepEqual(errors,[]);console.log('PASS invalid-first/replacement, stale error/success, same file, cleanup + reopen',platform);
        const outputs=await p.evaluate(()=>window.outputURLs.length);
        await p.evaluate(()=>{window.holdNextExport=true});await p.locator(image+' [data-export]').click();
        await p.waitForFunction(()=>typeof window.releaseExport==='function');
        await close();after=await snapshot(p);assert.deepEqual(released(after,'E.png'),[1]);
        await p.evaluate(()=>window.releaseExport());await settle();
        assert.equal(await p.evaluate(()=>window.outputURLs.length),outputs,'closed mount must not start a late download');
        if(platform==='desktop'){
          await open();
          const transfer=await p.evaluateHandle(base64=>{
            const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'dropped.png',{type:'image/png'}));return dt;
          },green.toString('base64'));
          await p.locator(image+' [data-drop]').dispatchEvent('drop',{dataTransfer:transfer});
          await p.waitForFunction(()=>window.decodeGates.has('dropped.png'));await release('dropped.png');await waitName('dropped.png');await settle();
          await download('dropped',90,60,[0,255,0]);await close();
          assert.deepEqual(released(await snapshot(p),'dropped.png'),[1]);console.log('PASS native drop handler and download');
        }
        assert.deepEqual(errors,[]);
      }finally{await ctx.close()}
    }
  }finally{await browser.close();server.close()}
})().catch(error=>{console.error(error);server.close();process.exitCode=1});
