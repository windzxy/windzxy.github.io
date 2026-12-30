import {mountV1Runtime} from './v1-runtime-adapter.js?v=20261228.1';

const legacyApps = {
  desktop: () => import('../desktop/app.js'),
  tablet: () => import('../tablet/app.js'),
  mobile: () => import('../mobile/app.js')
};

export async function mount(context) {
  const {host, platform, signal} = context;
  if (new URLSearchParams(location.search).get('weatherEngine') === 'legacy') {
    return (await legacyApps[platform]()).mount(context);
  }
  const url = new URL('../../../../webdesk-weather-runtime.html', import.meta.url);
  url.searchParams.set('platform', platform);
  url.searchParams.set('v', context.manifest.version);
  // Version the isolated host independently of the card manifest.
  url.searchParams.set('runtime', '20261230.1');
  let runtime, disposed = false, generation = 0;
  const destroy = () => {
    disposed = true;
    generation++;
    runtime?.destroy();
    signal?.removeEventListener('abort', destroy);
  };
  signal?.addEventListener('abort', destroy, {once:true});
  async function launch() {
    if (disposed || signal?.aborted) return;
    const attempt = ++generation;
    runtime?.destroy();
    host.replaceChildren();
    try {
      runtime = mountV1Runtime({host, url, signal, timeout: 60000, firstLayerTimeout: 20000});
      await runtime.ready;
    } catch (error) {
      if (disposed || signal?.aborted || attempt !== generation) return;
      runtime?.destroy();
      const message = document.createElement('p');
      message.textContent = '氣象地圖未能啟動。' + (error?.message ? ' ' + error.message : '');
      const retry = document.createElement('button');
      retry.textContent = '重新載入';
      retry.onclick = () => { retry.disabled = true; void launch(); };
      const backup = document.createElement('a');
      const link = new URL(location.href);
      link.searchParams.set('weatherEngine', 'legacy');
      backup.href = link.href;
      backup.textContent = '使用備援地圖';
      host.replaceChildren(message, retry, document.createTextNode(' · '), backup);
    }
  }
  await launch();
  return destroy;
}
