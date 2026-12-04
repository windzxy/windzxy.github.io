import {mountV1Runtime} from './v1-runtime-adapter.js';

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
  const runtime = mountV1Runtime({host, url, signal, timeout: 60000});
  try {
    await runtime.ready;
  } catch (error) {
    if (signal.aborted) return;
    const message = document.createElement('p');
    message.textContent = '氣象地圖未能啟動。';
    const retry = document.createElement('button');
    retry.textContent = '重新載入';
    retry.onclick = () => { host.replaceChildren(); mount(context); };
    const backup = document.createElement('a');
    const link = new URL(location.href);
    link.searchParams.set('weatherEngine', 'legacy');
    backup.href = link.href;
    backup.textContent = '使用備援地圖';
    host.replaceChildren(message, retry, document.createTextNode(' · '), backup);
  }
  return runtime.destroy;
}
