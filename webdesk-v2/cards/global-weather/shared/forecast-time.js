// Present a selected hourly forecast in the grid shape shared by V1's field,
// vector and city renderers. Reuse each viewport's series across time steps.
export function attachForecastTime(root, hub) {
  const current = hub.get;
  let displayed = null;
  const currentState = hub.state;
  let disposed = false;
  const stateAdapter = target => {
    const state = currentState(target);
    return hour && displayed && displayed.pts === state?.grid?.pts ? {...state,grid:displayed} : state;
  };
  const cache = new Map();
  let hour = 0;
  let generation = 0;
  async function hourly(grid) {
    const coords = axis => grid.pts.map(p => p[axis].toFixed(3)).join(',');
    const query = new URLSearchParams({latitude:coords('lat'), longitude:coords('lon'),
      hourly:hub.fields.join(','), forecast_days:'3', timezone:'GMT', wind_speed_unit:'kmh'});
    const key = query.toString();
    let entry = cache.get(key);
    if (!entry || Date.now() - entry.at > 300000) {
      async function load(model) {
        const res = await fetch('https://api.open-meteo.com/v1/' + model + '?' + query,
          {signal:AbortSignal.timeout(9000)});
        if (!res.ok) throw new Error('Open-Meteo ' + res.status);
        const rows = await res.json();
        if (!Array.isArray(rows) || rows.length !== grid.pts.length) throw new Error('預報資料不完整');
        return {rows,provider:model === 'gfs' ? 'Open-Meteo GFS' : 'Open-Meteo'};
      }
      const series = load('forecast').catch(() => load('gfs'));
      entry = {series, at:Date.now()};
      cache.set(key, entry);
      if (cache.size > 6) cache.delete(cache.keys().next().value);
      series.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
    }
    return entry.series;
  }
  const getAdapter = async (target, force) => {
    const offset = hour;
    const requestGeneration = generation;
    const grid = await current(target, force);
    if (!offset || disposed || target !== root || requestGeneration !== generation) return grid;
    // A single centre sample cannot colour an entire viewport. Recover the nine
    // actual locations from hourly data, including when the current API is slow.
    let forecast;
    try {
      forecast = await hourly(grid);
    } catch (error) {
      if (requestGeneration !== generation) return grid;
      throw error;
    }
    if (requestGeneration !== generation) return grid;
    const {rows,provider} = forecast;
    const targetTime = Math.round(Date.now()/3600000 + offset)*3600000;
    const stamp = new Date(targetTime).toISOString().slice(0,16);
    const data = rows.map(row => {
      const i = row.hourly?.time?.indexOf(stamp) ?? -1;
      if (i < 0) throw new Error('預報時段不可用');
      return {current:{time:stamp,...Object.fromEntries(hub.fields.map(k => [k,row.hourly[k]?.[i] ?? NaN]))}};
    });
    return {...grid,data,degraded:false,provider,providerDetail:provider + (offset ? ' · +' + offset + 'h' : ' 3×3'),forecastHour:offset};
  };
  const onUpdate = event => {
    const grid = event.detail.grid;
    if (!hour) {
      displayed = null;
      if (grid.forecastHour) event.stopImmediatePropagation();
      return;
    }
    if (grid.degraded || (grid.forecastHour || 0) !== hour) event.stopImmediatePropagation();
    else displayed = grid;
  };
  root.addEventListener('typhoon-shared-weather-update', onUpdate, true);
  const setHour = value => {
    if (disposed) return;
    if (hour !== value) generation++;
    hour = value;
    displayed = null;
    if (hour) {
      hub.get = getAdapter;
      hub.state = stateAdapter;
    } else {
      if (hub.get === getAdapter) hub.get = current;
      if (hub.state === stateAdapter) hub.state = currentState;
    }
  };
  setHour.dispose = () => {
    if (disposed) return;
    disposed = true; generation++; hour = 0; displayed = null;
    cache.clear();
    root.removeEventListener('typhoon-shared-weather-update', onUpdate, true);
    if (hub.get === getAdapter) hub.get = current;
    if (hub.state === stateAdapter) hub.state = currentState;
  };
  return setHour;
}
