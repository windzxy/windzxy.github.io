import {layers, TIMELINE_HOURS, timelineLabel} from './global-weather-service.js';
import {attachForecastTime} from './forecast-time.js?v=20261218.1';
import {hkoStatusView} from './hko-status.mjs?v=20261230.1';

const platform = new URLSearchParams(location.search).get('platform');
const layout = ['mobile','tablet'].includes(platform) ? platform : 'desktop';
const desktop = layout === 'desktop';
const style = document.createElement('link');
style.rel = 'stylesheet';
style.href = new URL('../' + layout + '/app.css', import.meta.url);
document.head.append(style);
const ui = document.querySelector('#weather-ui');
const cls = (wide, compact) => desktop ? 'gw-' + wide : 'gw-' + layout + '-' + compact;
const baseLabels = {street:'街道',bright:'明亮',terrain:'地形',weather:'氣象',dark:'深色',sat:'衛星底圖'};
const buttons = (attribute, options) => options.map(([key,label]) =>
  `<button type="button" data-${attribute}="${key}">${label}</button>`).join('');
const timeBar = `<nav class="${cls('time-dock','timeline')}" aria-label="時間軸">
  <button type="button" data-play aria-label="播放">▶</button>
  ${buttons('time',TIMELINE_HOURS.map(h => [h,timelineLabel(h)]))}
  <input data-frame type="range" min="0" max="0" value="0" hidden aria-label="實況影像時間">
  <output data-frame-time hidden></output></nav>`;
const bases = `<nav class="${cls('base-dock','bases')}">${buttons('base',Object.entries(baseLabels))}
  <button type="button" data-storm aria-pressed="false" aria-describedby="gw-hko-status">颱風</button></nav>`;
ui.inert = true;
ui.className = 'gw-app gw-' + layout + '-app';
ui.innerHTML = `<button type="button" class="${cls('top-glass','title')}" data-toggle aria-expanded="false">
  <strong>全球天氣</strong><span>氣象地圖</span><b>⌄</b></button>
  <div data-controls class="${desktop ? 'gw-controls' : ''}" hidden>
    <nav class="${cls('layer-dock','layers')}" aria-label="氣象圖層">${buttons('layer',layers.map(l => [l.id,l.label]))}</nav>
    ${desktop ? bases : timeBar + '<div class="gw-' + layout + (layout === 'tablet' ? '-bottom' : '-sheet') + '">' + bases + '<small data-source></small></div>'}
  </div>${desktop ? timeBar + '<small class="gw-source" data-source></small>' : ''}
  <div id="gw-hko-status" data-hko-status role="status" aria-live="polite" aria-atomic="true" hidden><strong></strong><small></small></div>
  <div class="${cls('readout','readout')}" data-readout role="status">正在啟動氣象地圖…</div>`;
const $ = selector => ui.querySelector(selector);
const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
function press(button, on) {
  button.classList.toggle('on',on);
  button.setAttribute('aria-pressed',String(on));
}
$('[data-toggle]').onclick = event => {
  const controls = $('[data-controls]');
  controls.hidden = !controls.hidden;
  event.currentTarget.setAttribute('aria-expanded',String(!controls.hidden));
  setText(event.currentTarget.querySelector('b'),controls.hidden ? '⌄' : '⌃');
};
function notify(type, message) {
  if (parent !== window) parent.postMessage({type:'webdesk-weather-v1:' + type,message},location.origin);
}
let disconnectControls = null;
function connect(root) {
  disconnectControls?.();
  const lifetime = new AbortController();
  const signal = lifetime.signal;
  const map = root.__tpMap;
  // Keep the V1 renderer's native palette; this adapter owns UI only.
  ui.inert = false;
  const hub = window.WebDeskTyphoonWeatherHub;
  const setHour = attachForecastTime(root,hub);
  const native = selector => root.querySelector(selector);
  let mode = 'temp', hour = 0, generation = 0, playTimer = 0, field = null;
  let loadTimer = 0, imageCleanup = () => {}, observedImage = null;
  let readySent = false;
  const nativeFields = root.__webdeskNativeFields || new WeakMap();
  function markReady() { if (!readySent) { readySent = true; notify('ready'); } }
  let lastError = '', loading = true, visibleTiles = false, lastFrameTime = '';
  const live = () => mode === 'radar' || mode === 'cloud';
  const modeId = () => mode === 'rain' ? 'precip' : mode;
  const label = () => layers.find(l => l.id === mode);
  const frame = $('[data-frame]');
  const play = $('[data-play]');
  const stormButton = $('[data-storm]');
  const hkoStatus = $('[data-hko-status]');
  const weatherHost = document.querySelector('#weather');
  let stormRequested = false;
  // Native data may arrive after the map/core is ready. Synchronize layer
  // visibility in both directions without an additional request or paint fetch.
  function paintStormStatus() {
    const group = root.__tpStormLayer;
    if (group && map.hasLayer(group) !== stormRequested) {
      if (stormRequested) group.addTo(map); else map.removeLayer(group);
    }
    if (hkoStatus.hidden === stormRequested) hkoStatus.hidden = !stormRequested;
    if (!stormRequested) return;
    let lang = document.documentElement.lang;
    try { lang = localStorage.getItem('windzxy-lang') || lang; } catch {}
    const view = hkoStatusView(root.__tpData, lang);
    if (hkoStatus.dataset.state !== view.state) hkoStatus.dataset.state = view.state;
    setText(hkoStatus.querySelector('strong'), view.label);
    setText(hkoStatus.querySelector('small'), view.detail);
  }
  const fieldNames = {temp:'temperature_2m',rain:'precipitation',humidity:'relative_humidity_2m',
    wind:'wind_speed_10m',gust:'wind_gusts_10m',pressure:'pressure_msl'};
  function paint() {
    const image = live();
    const range = native('[data-zoom21-range]');
    const nativeTime = native('[data-zoom21-time]')?.textContent;
    if (nativeTime && nativeTime !== '--:--') lastFrameTime = nativeTime;
    const time = lastFrameTime || '—';
    const timeline = native('.tp-zoom21-timeline.show');
    let reading = '';
    if (image) {
      frame.hidden = false;
      frame.disabled = !timeline || !visibleTiles;
      frame.max = range?.max || '0';
      frame.value = range?.value || '0';
      const stamp = $('[data-frame-time]');
      stamp.hidden = false;
      setText(stamp, visibleTiles ? time : '—');
      reading = visibleTiles ? time : lastError || '載入影像中…';
    } else {
      frame.hidden = true;
      $('[data-frame-time]').hidden = true;
      const center = map.getCenter();
      let value = NaN;
      if (field) {
        try { value = hub.sample(field,center.lat,center.lng,fieldNames[mode]); } catch {}
      }
      reading = lastError || (field
        ? (Number.isFinite(value) ? Number(value.toFixed(1)) + ' ' + label().unit : '中心點暫無資料') + ' · ' + timelineLabel(hour)
        : '讀取預報中…');
    }
    const playing = image ? timeline && native('[data-zoom21-play]')?.textContent === 'Ⅱ' : !!playTimer;
    setText(play,playing ? 'Ⅱ' : '▶');
    play.setAttribute('aria-label',playing ? '暫停' : '播放');
    play.disabled = image && frame.disabled;
    setText($('[data-readout]'),label().label + ' · ' + reading);
    const provider = image ? (mode === 'radar' ? 'RainViewer' : 'JMA Himawari') : field?.providerDetail || '';
    setText($('[data-source]'),[provider,root.dataset.ofmProvider || 'Leaflet'].filter(Boolean).join(' · '));
    ui.querySelectorAll('[data-base]').forEach(b => press(b,b.dataset.base === root.dataset.zeBaseMode));
    paintStormStatus();
  }
  function stop() { clearInterval(playTimer); playTimer = 0; }
  function choose(next, offset) {
    const wasLive = live();
    mode = next;
    hour = live() ? 0 : offset;
    lastFrameTime = ''; field = null; visibleTiles = false; lastError = ''; loading = true;
    const seq = ++generation;
    imageCleanup();
    observedImage = null;
    clearTimeout(loadTimer);
    setHour(hour);
    ui.querySelectorAll('[data-layer]').forEach(b => press(b,b.dataset.layer === mode));
    ui.querySelectorAll('[data-time]').forEach(b => {
      b.hidden = live(); press(b,Number(b.dataset.time) === hour);
    });
    // V1 owns overlay replacement and live-product cleanup.
    if (wasLive || live()) {
      root.querySelectorAll('.tp-zoom21-timeline').forEach(el => el.classList.remove('show'));
    }
    // V1 exposes two live buttons and a six-option forecast select.
    const controller = live()
      ? native('.tp-weather-p0-global [data-p0-mode="' + modeId() + '"]')
      : native('.tp-weather-p0-global [data-p0-select]');
    if (!controller) {
      loading = false;
      lastError = '原生圖層控制未就緒';
      paint();
      return;
    }
    // Use the native remount controller so its active state and all V1
    // renderer listeners receive exactly the same event as in V1.
    if (live()) controller.click();
    else {
      controller.value = modeId();
      controller.dispatchEvent(new Event('change',{bubbles:true}));
    }
    syncNativeField();
    if (live()) map.eachLayer(layer => {
      onLayerAdd({layer});
      if (Object.values(layer._tiles || {}).some(tile => tile.el?.complete && tile.el?.naturalWidth && tile.el?.isConnected)) tileHandlers.get(layer)?.loaded();
    });
    paint();
    clearTimeout(loadTimer);
    if (!loading) return;
    loadTimer = setTimeout(() => {
      if (!signal.aborted && seq === generation && loading) {
        loading = false;
        stop();
        lastError = '資料或氣象影像尚未就緒，可再選此圖層重試';
        paint();
      }
    },18000);
  }
  function syncNativeField() {
    if (signal.aborted || live()) return;
    const overlay = root.__v11Overlay;
    const record = overlay && nativeFields.get(overlay);
    if (!record) return;
    const {grid,mode:selected} = record;
    if (selected !== modeId() || (grid.forecastHour || 0) !== hour) return;
    // The native renderer has already validated the viewport field. A missing
    // sample at the exact map center must not reject an otherwise valid overlay.
    const img = overlay?.getElement?.();
    if (!img || !map.hasLayer(overlay)) return;
    const seq = generation;
    const src = img.currentSrc || img.src;
    if (observedImage?.overlay === overlay && observedImage.img === img &&
        observedImage.grid === grid && observedImage.seq === seq && observedImage.src === src) return;
    imageCleanup();
    observedImage = {overlay,img,grid,seq,src};
    const cleanup = () => {
      img.removeEventListener('load', loaded);
      img.removeEventListener('error', failed);
    };
    const current = () => !signal.aborted && seq === generation &&
      !live() && root.__v11Overlay === overlay && map.hasLayer(overlay) &&
      observedImage?.img === img && observedImage.seq === seq &&
      observedImage.grid === grid && (img.currentSrc || img.src) === src;
    function loaded() {
      if (!current() || !img.complete || !img.naturalWidth || !img.isConnected) return;
      cleanup();
      field = grid; loading = false; lastError = '';
      markReady();
      // Live grids and their events belong exclusively to the V1 broker.
      if (hour) {
        root.__tpSharedWeatherGrid = grid;
        root.dispatchEvent(new CustomEvent('typhoon-shared-weather-update',{detail:{grid}}));
      }
      clearTimeout(loadTimer);
      paint();
    }
    function failed() {
      cleanup();
      if (!current()) return;
      loading = false; lastError = '氣象場影像載入失敗';
      clearTimeout(loadTimer);
      paint();
    }
    imageCleanup = cleanup;
    img.addEventListener('load', loaded);
    img.addEventListener('error', failed);
    if (img.complete) {
      if (img.naturalWidth) loaded(); else failed();
    }
  }
  root.addEventListener('typhoon-weather-layer-ready',event => {
    const {grid,mode:selected} = event.detail || {};
    const overlay = root.__v11Overlay;
    if (!grid || !overlay || !map.hasLayer(overlay)) return;
    nativeFields.set(overlay,{grid,mode:selected});
    syncNativeField();
  }, {signal});
  const tileHandlers = new Map();
  const onLayerAdd = ({layer}) => {
    const pane = layer.options?.pane;
    const product = ['tpZoom21RadarPane','tpRadarFastPane'].includes(pane) ? 'radar' :
      ['tpZoom21SatPane','tpSatFastPane'].includes(pane) ? 'cloud' : null;
    if (!product) return;
    if (tileHandlers.has(layer)) return;
    const loaded = () => { if (!signal.aborted && mode === product && map.hasLayer(layer)) {
      visibleTiles = true; loading = false; lastError = ''; clearTimeout(loadTimer); markReady();
    }};
    const failed = () => { if (mode === product && !visibleTiles) lastError = '影像圖磚暫未取得'; };
    tileHandlers.set(layer, {loaded, failed, product});
    layer.on('tileload',loaded);
    layer.on('tileerror',failed);
    // A native layer can already contain loaded tiles when the adapter attaches.
    if (Object.values(layer._tiles || {}).some(tile => tile.el?.complete && tile.el?.naturalWidth && tile.el?.isConnected)) loaded();
  };
  const onLayerRemove = ({layer}) => {
    if (observedImage?.overlay === layer) {
      imageCleanup();
      observedImage = null;
      if (!live() && root.__v11Overlay === layer) {
        field = null;
        loading = true;
      }
    }
    const handlers = tileHandlers.get(layer);
    if (!handlers) return;
    layer.off('tileload',handlers.loaded);
    layer.off('tileerror',handlers.failed);
    tileHandlers.delete(layer);
    if (live() && handlers.product === mode) {
      visibleTiles = [...tileHandlers].some(([candidate, state]) =>
        state.product === mode && map.hasLayer(candidate) &&
        Object.values(candidate._tiles || {}).some(tile =>
          tile.el?.complete && tile.el?.naturalWidth && tile.el?.isConnected));
      if (!visibleTiles) loading = true;
    }
  };
  map.on('layeradd',onLayerAdd);
  map.on('layerremove',onLayerRemove);
  map.eachLayer(layer => onLayerAdd({layer}));
  ui.addEventListener('click',event => {
    const b = event.target.closest('button');
    if (!b) return;
    if (b.dataset.layer) { stop(); choose(b.dataset.layer,live() ? 0 : hour); }
    else if (b.hasAttribute('data-time')) { stop(); choose(mode,Number(b.dataset.time)); }
    else if (b === play) {
      if (live()) native('[data-zoom21-play]')?.click();
      else if (playTimer) stop();
      else playTimer = setInterval(() => {
        if (!document.hidden && !loading) choose(mode,TIMELINE_HOURS[(TIMELINE_HOURS.indexOf(hour)+1)%TIMELINE_HOURS.length]);
      },1600);
      paint();
    } else if (b.dataset.base) {
      if (!window.WebDeskTyphoonProviderFailover?.useEmbeddedFallback(root,b.dataset.base))
        native('[data-ze-base="' + b.dataset.base + '"]')?.click();
      paint();
    }
    else if (b.hasAttribute('data-storm')) {
      stormRequested = !stormRequested;
      weatherHost.classList.toggle('show-storms', stormRequested);
      press(stormButton, stormRequested);
      paintStormStatus();
    }
  }, {signal});
  frame.oninput = () => {
    const range = native('[data-zoom21-range]');
    if (live() && range) { range.value = frame.value; range.dispatchEvent(new Event('input',{bubbles:true})); }
  };
  weatherHost.classList.remove('show-storms');
  press(stormButton, false);
  paintStormStatus();
  // The parent now knows native controls and map listeners are available,
  // but must still await markReady() after a decoded current weather image.
  notify('core-ready');
  choose(mode,0);
  // V1 owns viewport refresh; the adapter only refreshes its readout.
  map.on('moveend',paint);
  const poll = setInterval(() => { if (!document.hidden) { syncNativeField(); paint(); } },500);
  disconnectControls = () => {
    lifetime.abort();
    setHour.dispose();
    imageCleanup();
    stop();
    clearTimeout(loadTimer);
    clearInterval(poll);
    frame.oninput = null;
    map.off('moveend',paint);
    map.off('layeradd',onLayerAdd);
    map.off('layerremove',onLayerRemove);
    for (const layer of tileHandlers.keys()) onLayerRemove({layer});
    disconnectControls = null;
  };
  window.addEventListener('pagehide',event => { if (!event.persisted) disconnectControls?.(); }, {signal});
}
const deadline = Date.now() + 55000;
function start() {
  const root = document.querySelector('[data-typhoon-root]');
  const lazy = window.WebDeskGlobalWeatherLazy;
  // The isolated host captures native script error events before lazy activation.
  // Resource Timing status is optional and may be unavailable for cached scripts.
  const failures = window.__weatherNativeFailures;
  if (failures?.size) {
    notify('error','原生氣象模組載入失敗：' + [...failures].join(', '));
    return;
  }
  if (lazy?.loaded && !(failures instanceof Set)) {
    notify('error','原生氣象模組載入監聽未初始化');
    return;
  }
  if (lazy?.loaded && root?.__tpMap &&
      window.WebDeskTyphoonWeatherHub && window.WebDeskTyphoonZoomMotion &&
      root.querySelector('.tp-weather-p0-global') && root.querySelector('[data-ze-base]')) {
    try { connect(root); }
    catch (error) { notify('error',error.message); }
  } else if (Date.now() < deadline) setTimeout(start,100);
  else notify('error','氣象核心或 Leaflet 載入逾時');
}
start();
