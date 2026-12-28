// Isolated V1 runtime lifecycle.
// A separate browsing context is required: V1 patches global shell functions and owns timers.
const sessions = new WeakMap();
export function mountV1Runtime({host, url, signal, timeout = 15000, firstLayerTimeout = timeout}) {
  if (!host || !url) throw new TypeError('Missing V1 runtime host or URL');
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  sessions.get(host)?.destroy();
  const target = new URL(url, location.href);
  if (target.origin !== location.origin) throw new Error('V1 runtime must be same-origin');
  const frame = document.createElement('iframe');
  frame.title = 'Global Weather V1 runtime';
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0';
  let timer, settled = false, coreConnected = false, usable = false, resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const cleanup = () => {
    usable = false;
    clearTimeout(timer);
    window.removeEventListener('message', onMessage);
    signal?.removeEventListener('abort', cleanup);
    frame.removeEventListener('error', onError);
    frame.remove();
    if (sessions.get(host) === handle) sessions.delete(host);
    if (!settled) { settled = true; rejectReady(new DOMException('Runtime disposed', 'AbortError')); }
  };
  const fail = error => {
    if (!settled) { settled = true; rejectReady(error); }
    cleanup();
  };
  const onError = () => fail(new Error('V1 runtime frame failed'));
  const onMessage = event => {
    if (event.origin !== target.origin || event.source !== frame.contentWindow) return;
    if (event.data?.type === 'webdesk-weather-v1:error') {
      fail(new Error(String(event.data.message || '原生氣象模組初始化失敗')));
      return;
    }
    // Core connection is NOT a rendered field. Allow exactly one bounded
    // first-layer window, even if core initialization used almost all its time.
    if (event.data?.type === 'webdesk-weather-v1:core-ready' && !settled && !coreConnected) {
      coreConnected = true;
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error('首個氣象圖層載入逾時')), firstLayerTimeout);
    }
    if (event.data?.type === 'webdesk-weather-v1:ready' && !settled) {
      settled = true;
      usable = true;
      clearTimeout(timer);
      resolveReady(handle);
    }
  };
  const handle = {ready, destroy: cleanup, post(message) {
    if (sessions.get(host) !== handle || !usable || !frame.contentWindow) throw new Error('V1 runtime unavailable');
    frame.contentWindow.postMessage(message, target.origin);
  }};
  sessions.set(host, handle);
  window.addEventListener('message', onMessage);
  signal?.addEventListener('abort', cleanup, {once:true});
  frame.addEventListener('error', onError);
  timer = setTimeout(() => fail(new Error('氣象核心或 Leaflet 載入逾時')), timeout);
  try { frame.src = target.href; host.appendChild(frame); } catch (error) { fail(error); }
  return handle;
}
