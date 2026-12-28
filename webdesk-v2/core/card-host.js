import {createCardSDK} from './card-sdk.js?v=20261204-shell1';

const mounted=new WeakMap();
const cssCache=new Map();

async function ensureStyle(path){
  if(!path)return;
  if(cssCache.has(path))return cssCache.get(path);
  const link=document.createElement('link');
  link.rel='stylesheet';link.href=new URL(path,location.href).href;link.dataset.webdeskCardStyle=path;
  const ready=new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=()=>reject(new Error(`style load failed: ${path}`))});
  cssCache.set(path,ready);document.head.appendChild(link);
  try{await ready}catch(error){cssCache.delete(path);link.remove();throw error}
}

function errorSurface(host,manifest,error){
  host.innerHTML='<div class="wd-card-error"><strong></strong><small></small><button class="wd-ios-button wd-ios-button-tinted" type="button" data-card-retry>重試</button></div>';
  host.querySelector('strong').textContent=(manifest?.name?.['zh-HK']||manifest?.id||'卡片')+' 載入失敗';
  host.querySelector('small').textContent=String(error?.message||error);
}

export async function mountCard(host,manifest,platform){
  if(!host)return;
  const entry=manifest?.entry?.[platform];
  if(!entry?.card)throw new Error(`${manifest?.id||'card'} missing ${platform} card entry`);
  // Claim the next record before awaiting the previous cleanup. An abort or
  // concurrent re-mount then always sees the current generation.
  const previous=unmountCard(host);
  const sdk=createCardSDK({manifest,platform,host});
  const abort=new AbortController();
  const record={sdk,abort,cleanup:null,manifest,platform};
  mounted.set(host,record);
  host._manifest=manifest;
  host.dataset.cardId=manifest.id;host.dataset.platform=platform;host.setAttribute('aria-busy','true');
  const current=()=>mounted.get(host)===record&&!abort.signal.aborted;
  try{
    await previous;
    if(!current())return;
    if(entry.cardStyle)await ensureStyle(`./cards/${manifest.id}/${entry.cardStyle}?v=${encodeURIComponent(manifest.version)}`);
    if(!current())return;
    const url=new URL(`./cards/${manifest.id}/${entry.card}`,location.href);
    url.searchParams.set('v',manifest.version);
    let timeoutId;
    const mod=await Promise.race([
      import(url.href),
      new Promise((_,reject)=>timeoutId=setTimeout(()=>reject(new Error('card load timeout')),8000))
    ]);
    clearTimeout(timeoutId);
    if(!current())return;
    host.innerHTML='';
    const cleanup=await mod.mount?.({host,sdk,manifest,platform,signal:abort.signal});
    if(!current()){if(typeof cleanup==='function')await cleanup();return}
    record.cleanup=typeof cleanup==='function'?cleanup:null;
  }catch(error){
    if(current()){console.error('[WebDesk V2 card]',manifest.id,error);errorSurface(host,manifest,error)}
  }finally{if(mounted.get(host)===record)host.removeAttribute('aria-busy')}
}

export async function unmountCard(host){
  if(!host)return;
  const rec=mounted.get(host);if(!rec)return;
  mounted.delete(host);
  rec.abort.abort();
  // Clear this generation synchronously, never after an asynchronous cleanup
  // that might otherwise erase a successor's newly mounted content.
  host.replaceChildren();host.removeAttribute('aria-busy');
  try{await rec.cleanup?.()}catch(error){console.warn('[WebDesk V2 cleanup]',error)}
  try{rec.sdk.destroy()}catch{}
}

export async function remountCard(host,manifest,platform){return mountCard(host,manifest,platform)}

export function bindCardRecovery(root,resolvePlatform){
  root.addEventListener('click',e=>{const button=e.target.closest('[data-card-retry]');if(!button)return;const host=button.closest('[data-card-mount]');const manifest=host?._manifest;if(host&&manifest)mountCard(host,manifest,resolvePlatform())});
}
