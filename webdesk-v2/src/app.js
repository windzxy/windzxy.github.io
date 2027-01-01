import {loadRegistry, registryIndex} from '../core/registry.js';
import {createPlatformResolver} from '../core/platform.js?v=20261204-shell1';
import {mountCard, unmountCard, bindCardRecovery} from '../core/card-host.js?v=20261228-shell3';
import {openApp as openHostedApp, closeApp as closeHostedApp} from '../core/app-host.js?v=20261204-shell2';
import {loadShellState, saveShellState} from '../core/storage.js?v=20261204-shell1';
import {loadWorkspaces, getActiveWorkspace, updateActiveWorkspace, createWorkspace,
  renameWorkspace, duplicateWorkspace, switchWorkspace, pruneWorkspaceCards} from '../core/workspace.js?v=20261204-shell1';

const desktop = document.querySelector('#desktop');
const library = document.querySelector('#toolLibrary');
const search = document.querySelector('#toolSearch');
const dock = document.querySelector('#quickDock');
const backdrop = document.querySelector('#drawerBackdrop');
const workspaceList = document.querySelector('#workspaceList');
const workspaceForm = document.querySelector('#workspaceForm');
const workspaceName = document.querySelector('#workspaceName');
const resolver = createPlatformResolver();
const state = {cards: [], registry: null, index: new Map(), platform: resolver.get(), workspaces: null, layout: new Map()};
const EDGE = 24, GAP = 18, MINI_HEIGHT = 76;
let renderQueue = Promise.resolve();
// A freeform workspace has one gesture owner until release or cancellation.
let cancelGesture = null;
let openDrawer = null, drawerTrigger = null, editWorkspace = null, toastTimer;

function title(card) { return card?.name?.['zh-HK'] || card?.name?.['zh-CN'] || card?.id || '卡片'; }
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]));
}
function notify(message) {
  const status = document.querySelector('#shellStatus');
  clearTimeout(toastTimer);
  status.textContent = message;
  status.classList.add('visible');
  toastTimer = setTimeout(() => status.classList.remove('visible'), 2600);
}
function persist() {
  saveShellState({cards: state.cards});
  state.workspaces = updateActiveWorkspace(state.workspaces, {cards: state.cards});
}
function freeform() { return state.platform.name !== 'mobile'; }
function sizeFor(card) { return card.defaultSize?.[state.platform.name] || {w:320, h:180}; }
function boundsFor(card) {
  const base = sizeFor(card);
  return {min: card.minSize?.[state.platform.name] || {w:280, h:76},
    max: card.maxSize?.[state.platform.name] || {w:980, h:900}, base};
}
function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }
function initialSize(card) {
  const bounds = boundsFor(card);
  return bounds.min.h <= MINI_HEIGHT ? {w:bounds.min.w, h:MINI_HEIGHT} : bounds.base;
}
function rectFor(item) {
  const card = state.index.get(item.id), bounds = boundsFor(card);
  const base = item.userSized ? bounds.base : initialSize(card);
  const available = Math.max(160, desktop.clientWidth - EDGE * 2 - 72);
  return {x: Number.isFinite(item.x) ? item.x : EDGE, y: Number.isFinite(item.y) ? item.y : EDGE,
    w: Math.min(available, clamp(item.w || base.w, bounds.min.w, bounds.max.w)),
    h: clamp(item.h || base.h, bounds.min.h, bounds.max.h)};
}
function overlaps(a, b) {
  return a.x < b.x + b.w + GAP && a.x + a.w + GAP > b.x && a.y < b.y + b.h + GAP && a.y + a.h + GAP > b.y;
}
function collides(rect, id, layout = state.layout) {
  return [...layout].some(([otherId, other]) => otherId !== id && overlaps(rect, other));
}
function openPosition(rect, id, settled) {
  const usable = desktop.clientWidth - EDGE - 72;
  const xs = [EDGE], ys = [EDGE];
  for (const r of settled.values()) {
    xs.push(r.x + r.w + GAP);
    ys.push(r.y + r.h + GAP);
  }
  xs.sort((a,b) => a-b);
  ys.sort((a,b) => a-b);
  for (const y of ys) for (const x of xs) {
    if (x + rect.w <= usable && !collides({...rect, x, y}, id, settled)) return {x,y};
  }
  return {x:EDGE, y:Math.max(EDGE, ...[...settled.values()].map(r => r.y+r.h+GAP))};
}
// Viewport adaptation is a projection, not an edit to the saved workspace.
function projectLayout(arrange = false, cards = state.cards) {
  const settled = new Map();
  for (const item of cards) {
    const r = rectFor(item);
    if (freeform() && (arrange || r.x < EDGE || r.x+r.w > desktop.clientWidth-72 || collides(r,item.id,settled))) {
      Object.assign(r, openPosition(r,item.id,settled));
    }
    settled.set(item.id,r);
  }
  return settled;
}
function displayRect(item) {
  return state.layout.get(item.id) || rectFor(item);
}
function applyGeometry(shell, item) {
  const card = state.index.get(item.id), r = displayRect(item);
  if (freeform()) Object.assign(shell.style, {left:r.x+'px', top:r.y+'px', width:r.w+'px', height:r.h+'px'});
  else shell.removeAttribute('style');
  shell.dataset.userSized = '1';
  const tiers = card.sizeTiers?.[state.platform.name];
  let tier = r.h <= MINI_HEIGHT ? 'mini' : 'standard';
  if (tier !== 'mini' && tiers) {
    if (r.w <= tiers.compact.w && r.h <= tiers.compact.h) tier = 'compact';
    if (r.w >= tiers.large.w || r.h >= tiers.large.h) tier = 'large';
  }
  shell.dataset.sizeTier = tier;
}
function updateDesktopHeight() {
  const bottom = Math.max(0, ...state.cards.map(item => {const r=displayRect(item); return r.y+r.h;}));
  desktop.style.minHeight = freeform() ? Math.max(innerHeight-58,bottom+120)+'px' : '';
}
function createHost(item, card) {
  const shell = document.createElement('article');
  shell.className = 'wd-card';
  shell.dataset.cardHost = '1';
  shell.dataset.id = card.id;
  shell.setAttribute('aria-label',title(card));
  shell.innerHTML = `<header class="wd-card-head"><div class="wd-card-title"><span class="wd-card-icon">${escapeHTML(card.icon||'•')}</span><span>${escapeHTML(title(card))}</span></div><button data-remove aria-label="移除 ${escapeHTML(title(card))}">×</button></header>
    <button class="wd-card-grip" data-drag-card aria-label="移動 ${escapeHTML(title(card))}，使用方向鍵" title="拖曳移動"></button>
    <div class="wd-card-mount" data-card-mount></div>
    <button class="wd-card-resize" data-resize-card aria-label="調整 ${escapeHTML(title(card))} 大小，使用方向鍵"></button>`;
  shell.querySelector('[data-card-mount]')._manifest = card;
  applyGeometry(shell,item);
  bindGestures(shell,item.id);
  return shell;
}
// Preview I/O must never block the structural queue, dock, other tools or workspace switches.
function mountPreview(host, card, platform) {
  return mountCard(host,card,platform).catch(error => console.error('[WebDesk V2 preview]',card?.id,error));
}
// Serialize structural updates, preserving every unaffected card and open application.
function renderDesktop(saveChanges = false) {
  cancelGesture?.();
  renderQueue = renderQueue.catch(error => console.error(error)).then(async () => {
    cancelGesture?.();
    const platform = state.platform.name;
    state.layout = projectLayout();
    for (const shell of desktop.querySelectorAll('.wd-card')) {
      if (!state.cards.some(item => item.id === shell.dataset.id) || shell.dataset.platform !== platform) {
        await closeHostedApp(shell,{notify:false});
        await unmountCard(shell.querySelector('[data-card-mount]'));
        shell.remove();
      }
    }
    for (const item of state.cards) {
      let shell = desktop.querySelector(`[data-id="${CSS.escape(item.id)}"]`);
      if (shell) { if (!shell.dataset.detailOpen) applyGeometry(shell,item); continue; }
      const card = state.index.get(item.id);
      shell = createHost(item,card);
      shell.dataset.platform = platform;
      desktop.append(shell);
      void mountPreview(shell.querySelector('[data-card-mount]'),card,platform);
    }
    updateDesktopHeight();
    if (saveChanges) persist();
    renderDock();
    if (!state.cards.length) {
      const empty = document.createElement('button');
      empty.className = 'wd-desktop-empty wd-ios-button';
      empty.dataset.action = 'library';
      empty.textContent = '加入工具卡片';
      desktop.replaceChildren(empty);
    } else desktop.querySelector('.wd-desktop-empty')?.remove();
  });
  return renderQueue;
}
function renderLibrary() {
  const query = search.value.trim().toLocaleLowerCase();
  const cards = state.registry.cards.filter(card => `${title(card)} ${card.id} ${Object.values(card.description||{}).join(' ')} ${card.category}`.toLocaleLowerCase().includes(query));
  library.innerHTML = cards.map(card => {
    const added = state.cards.some(item => item.id===card.id);
    return `<div class="wd-tool"><span class="wd-card-icon">${escapeHTML(card.icon||'•')}</span><div><strong>${escapeHTML(title(card))}</strong><small>${escapeHTML(card.description?.['zh-HK']||'')}</small></div><button class="wd-tool-add" data-add="${card.id}" aria-label="${added?'前往':'加入'} ${escapeHTML(title(card))}">${added?'開啟':'＋'}</button></div>`;
  }).join('') || '<p class="wd-empty">沒有符合的工具</p>';
}
function renderDock() {
  dock.innerHTML = state.registry.cards.slice(0,3).map(card => `<button data-quick-add="${card.id}" aria-label="${escapeHTML(title(card))}" title="${escapeHTML(title(card))}" aria-pressed="${state.cards.some(item=>item.id===card.id)}">${escapeHTML(card.icon||'•')}</button>`).join('') + '<button data-action="library" aria-label="功能中心" title="功能中心">＋</button>';
}
async function addCard(id) {
  if (!state.cards.some(item => item.id===id)) {
    const card=state.index.get(id);
    const item={id,...initialSize(card),userSized:false};
    state.cards.push(item);
    if (freeform()) Object.assign(item,projectLayout().get(id));
    await renderDesktop(true);
    notify(`已加入${title(card)}`);
  }
  const shell=desktop.querySelector(`[data-id="${CSS.escape(id)}"]`);
  shell?.scrollIntoView({block:'nearest',behavior:'smooth'});
  shell?.querySelector('button:not([data-remove]):not([data-drag-card])')?.focus({preventScroll:true});
  renderLibrary();
}
function setDrawer(id, trigger = null) {
  if(id)cancelGesture?.();
  if (openDrawer) {
    const previous=document.getElementById(openDrawer);
    previous.classList.remove('open'); previous.inert=true; previous.setAttribute('aria-hidden','true');
  }
  openDrawer=id;
  backdrop.hidden=!id;
  desktop.inert=!!id; dock.inert=!!id;
  document.querySelector('.wd-topbar').inert=!!id;
  document.body.classList.toggle('wd-panel-open',!!id);
  document.querySelectorAll('[aria-controls]').forEach(button => button.setAttribute('aria-expanded',String(button.getAttribute('aria-controls')===id)));
  if (!id) {drawerTrigger?.focus(); drawerTrigger=null; return;}
  drawerTrigger=trigger || document.activeElement;
  const panel=document.getElementById(id);
  panel.inert=false;panel.setAttribute('aria-hidden','false');panel.classList.add('open');
  if(id==='drawer') {renderLibrary();search.focus();}
  else {renderWorkspaces();panel.querySelector('button').focus();}
}
function renderWorkspaces() {
  workspaceList.replaceChildren();
  for (const workspace of state.workspaces.items) {
    const row=document.createElement('div'); row.className='wd-workspace-row';
    const select=document.createElement('button');select.className='wd-workspace-select';
    select.textContent=workspace.name;select.setAttribute('aria-pressed',String(workspace.id===state.workspaces.activeId));
    const count=document.createElement('small');count.textContent=`${workspace.cards.length} 張卡片`;select.append(count);
    select.onclick=async()=>{
      await renderQueue;persist();
      state.workspaces=switchWorkspace(state.workspaces,workspace.id);
      state.cards=getActiveWorkspace(state.workspaces).cards;
      // A workspace switch owns new card instances even when the IDs match.
      for(const shell of desktop.querySelectorAll('.wd-card')) shell.dataset.platform='';
      await renderDesktop(true);setDrawer(null);notify(`已切換至${workspace.name}`);
    };
    const rename=document.createElement('button');rename.textContent='重新命名';rename.className='wd-ios-button';
    rename.onclick=()=>showWorkspaceForm(workspace);
    const copy=document.createElement('button');copy.textContent='複製';copy.className='wd-ios-button';
    copy.onclick=async()=>{
      await renderQueue;persist();state.workspaces=duplicateWorkspace(state.workspaces,workspace.id);
      state.cards=getActiveWorkspace(state.workspaces).cards;
      for(const shell of desktop.querySelectorAll('.wd-card')) shell.dataset.platform='';
      await renderDesktop(true);renderWorkspaces();
    };
    row.append(select,rename,copy);workspaceList.append(row);
  }
}
function showWorkspaceForm(workspace=null) {
  editWorkspace=workspace?.id||null;workspaceForm.hidden=false;
  workspaceName.value=workspace?.name||'';workspaceName.focus();
}
workspaceForm.onsubmit=async event=>{
  event.preventDefault();const name=workspaceName.value.trim();if(!name)return;
  await renderQueue;persist();
  if(editWorkspace)state.workspaces=renameWorkspace(state.workspaces,editWorkspace,name);
  else {
    state.workspaces=createWorkspace(state.workspaces,name);state.cards=[];
    await renderDesktop(true);
  }
  workspaceForm.hidden=true;renderWorkspaces();
};
function bindGestures(shell,id) {
  const workspaceId = state.workspaces.activeId;
  const currentItem = () => shell.isConnected && !shell.dataset.detailOpen &&
    shell.dataset.platform === state.platform.name && workspaceId === state.workspaces.activeId
    ? state.cards.find(item=>item.id===id) : null;
  for(const handle of shell.querySelectorAll('.wd-card-head,[data-drag-card],[data-resize-card]')) {
    const resize=handle.hasAttribute('data-resize-card');
    const change=(dx,dy,base,layout)=>{
      const item=currentItem();
      if(!item||!freeform()||state.layout!==layout)return false;
      const bounds=boundsFor(state.index.get(id));
      const candidate=resize?{...base,w:clamp(base.w+dx,Math.min(bounds.min.w,base.w),Math.min(bounds.max.w,desktop.clientWidth-base.x-72)),h:clamp(base.h+dy,bounds.min.h,bounds.max.h)}:
        {...base,x:clamp(base.x+dx,EDGE,Math.max(EDGE,desktop.clientWidth-base.w-72)),y:Math.max(EDGE,base.y+dy)};
      if(collides(candidate,id,layout))return false;
      layout.set(id,candidate);
      applyGeometry(shell,item);updateDesktopHeight();
      return true;
    };
    const commit=(base,layout)=>{
      const item=currentItem(), next=layout.get(id);
      if(!item||state.layout!==layout||!next)return;
      // Save only the explicitly edited card and dimensions, never a responsive
      // width/height or a relocated neighbour merely because it was displayed.
      const keys=resize?['w','h']:['x','y'];
      if(!keys.some(key=>next[key]!==base[key]))return;
      for(const key of keys)if(!resize||next[key]!==base[key])item[key]=next[key];
      if(resize)item.userSized=true;
      persist();
      void renderDesktop();
    };
    handle.onpointerdown=event=>{
      const item=currentItem();
      if(!item||!freeform()||event.button!==0||(!resize&&event.target.closest('[data-remove]')))return;
      event.preventDefault();
      if(cancelGesture)return;
      const layout=state.layout,base=displayRect(item),x=event.clientX,y=event.clientY,width=desktop.clientWidth;
      const pointerId=event.pointerId;
      try{handle.setPointerCapture(pointerId);}catch{return;}
      shell.classList.add('is-moving');
      const valid=()=>currentItem()&&state.layout===layout&&desktop.clientWidth===width&&freeform();
      const move=e=>{if(e.pointerId===pointerId&&valid())change(e.clientX-x,e.clientY-y,base,layout);};
      const end=save=>{
        if(cancelGesture!==cancel)return;
        cancelGesture=null;
        shell.classList.remove('is-moving');handle.removeEventListener('pointermove',move);
        handle.removeEventListener('pointerup',finish);handle.removeEventListener('pointercancel',finish);
        handle.removeEventListener('lostpointercapture',finish);
        if(handle.hasPointerCapture(pointerId))handle.releasePointerCapture(pointerId);
        if(save&&valid()){commit(base,layout);return;}
        // Cancellation restores only the owner's transient projection, never storage.
        const current=currentItem();
        if(current&&state.layout===layout){layout.set(id,base);applyGeometry(shell,current);updateDesktopHeight();}
      };
      const cancel=()=>end(false);
      const finish=e=>{if(e.pointerId===pointerId)end(e.type==='pointerup');};
      cancelGesture=cancel;
      handle.addEventListener('pointermove',move);handle.addEventListener('pointerup',finish);
      handle.addEventListener('pointercancel',finish);handle.addEventListener('lostpointercapture',finish);
    };
    handle.onkeydown=event=>{
      const delta={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[event.key];
      const item=currentItem();
      if(!item||!delta||!freeform())return;event.preventDefault();
      if(cancelGesture)return;
      const base=displayRect(item),layout=state.layout;
      if(change(...delta,base,layout))commit(base,layout);
    };
  }
}
async function openApp(id,shell) {
  await renderQueue;
  const card=state.index.get(id), platform=state.platform.name;
  if(!card?.entry?.[platform]?.app||card.interaction?.mode==='card-only'||!shell?.isConnected||shell.dataset.detailOpen)return;
  cancelGesture?.();
  shell.dataset.detailOpen='1';
  await unmountCard(shell.querySelector('[data-card-mount]'));
  // A workspace or platform change can retire this shell while preview cleanup runs.
  if(!shell.isConnected||shell.dataset.platform!==platform||state.platform.name!==platform||!state.cards.some(item=>item.id===id))return;
  shell.removeAttribute('data-size-tier');
  if(freeform()) {
    const width=Math.min(card.maxSize?.[state.platform.name]?.w||980,desktop.clientWidth-120);
    Object.assign(shell.style,{left:Math.max(EDGE,(desktop.clientWidth-width)/2)+'px',top:Math.max(EDGE,scrollY+24)+'px',width:width+'px',height:Math.min(card.maxSize?.[state.platform.name]?.h||760,Math.max(360,innerHeight-140))+'px',zIndex:'70'});
  }
  await openHostedApp(shell,card,platform,{inline:true,onClose:()=>{
    const item=state.cards.find(item=>item.id===id);
    if(!shell.isConnected||shell.dataset.platform!==platform||state.platform.name!==platform||!item)return;
    shell.classList.remove('wd-card-detail','wd-card-detail-mobile');delete shell.dataset.detailOpen;
    document.body.classList.toggle('wd-app-open',!!desktop.querySelector('[data-detail-open]'));
    applyGeometry(shell,item);
    shell.style.zIndex='';
    const fresh=createHost(item,card);
    shell.replaceChildren(...fresh.childNodes);bindGestures(shell,item.id);
    const preview=shell.querySelector('[data-card-mount]');
    shell.tabIndex=-1;shell.focus({preventScroll:true});
    void mountPreview(preview,card,platform).then(()=>{
      // Restore preview focus only if the user has not moved elsewhere while waiting.
      if(preview.isConnected&&!shell.dataset.detailOpen&&document.activeElement===shell)
        preview.querySelector('button,[role=button][tabindex]')?.focus({preventScroll:true});
    });
  }});
}
document.addEventListener('webdesk:open-app',event=>openApp(event.detail?.id,event.target.closest('.wd-card')));
document.addEventListener('webdesk:open-card',async event=>{
  const id=event.detail?.cardId;if(!state.index.has(id))return;
  const source=event.target.closest?.('.wd-card[data-detail-open]');
  if(source){await closeHostedApp(source);}
  await addCard(id);
  await openApp(id,desktop.querySelector(`[data-id="${CSS.escape(id)}"]`));
});
document.addEventListener('webdesk:notify',event=>notify(event.detail?.message||''));
document.addEventListener('click',async event=>{
  const button=event.target.closest('button');if(!button)return;
  const action=button.dataset.action;
  if(action==='library')setDrawer('drawer',button);
  if(action==='workspace')setDrawer('workspaceDrawer',button);
  if(action==='close-drawer'||action==='close-workspace'||button===backdrop)setDrawer(null);
  if(action==='arrange'&&freeform()){
    await renderQueue;
    const arranged=projectLayout(true);
    for(const item of state.cards){const {x,y}=arranged.get(item.id);Object.assign(item,{x,y});}
    await renderDesktop(true);notify('已整理卡片位置');
  }
  if(button.hasAttribute('data-add')){setDrawer(null);await addCard(button.dataset.add);}
  if(button.hasAttribute('data-quick-add'))await addCard(button.dataset.quickAdd);
  if(button.hasAttribute('data-remove')) {
    const shell=button.closest('.wd-card');state.cards=state.cards.filter(item=>item.id!==shell.dataset.id);
    await renderDesktop(true);renderLibrary();notify('已移除卡片，可從功能中心重新加入');
  }
  if(button.dataset.workspaceAction==='create')showWorkspaceForm();
  if(button.dataset.workspaceAction==='cancel')workspaceForm.hidden=true;
});
document.addEventListener('keydown',event=>{
  if(openDrawer) {
    if(event.key==='Escape'){event.preventDefault();setDrawer(null);}
    if(event.key==='Tab') {
      const focusable=[...document.getElementById(openDrawer).querySelectorAll('button,input')].filter(el=>!el.disabled&&el.getClientRects().length);
      const first=focusable[0],last=focusable.at(-1);
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    }
  } else if(event.key==='Escape') {
    const shell=document.activeElement.closest?.('.wd-card[data-detail-open]')||desktop.querySelector('.wd-card[data-detail-open]');
    if(shell)closeHostedApp(shell);
  }
});
search.addEventListener('input',renderLibrary);
bindCardRecovery(document,()=>state.platform.name);
resolver.subscribe(next=>{state.platform=next;renderDesktop();});
let resizeFrame;
addEventListener('blur',()=>cancelGesture?.());
document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelGesture?.();});
addEventListener('resize',()=>{
  cancelGesture?.();
  cancelAnimationFrame(resizeFrame);
  resizeFrame=requestAnimationFrame(()=>{if(state.registry)renderDesktop();});
},{passive:true});
async function boot() {
  try {
    state.registry=await loadRegistry();state.index=registryIndex(state.registry);
    state.workspaces=loadWorkspaces();
    // Migrate the original desktop once. Empty saved workspaces stay empty.
    let savedWorkspace=false;
    try{savedWorkspace=!!localStorage.getItem('webdesk:v2:workspaces:v1')}catch{}
    if(!savedWorkspace) {
      const cards=loadShellState().cards;
      if(!cards.length&&state.registry.cards[0])cards.push({id:state.registry.cards[0].id,...initialSize(state.registry.cards[0])});
      state.workspaces=updateActiveWorkspace(state.workspaces,{cards});
    }
    state.workspaces=pruneWorkspaceCards(state.workspaces,state.index);
    state.cards=getActiveWorkspace(state.workspaces).cards;
    renderLibrary();await renderDesktop(true);
  } catch(error) {
    console.error('[WebDesk V2]',error);notify('桌面載入失敗，請重新整理頁面');
  }
}
boot();
