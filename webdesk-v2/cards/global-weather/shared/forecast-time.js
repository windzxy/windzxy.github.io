// Present a selected hourly forecast in the grid shape shared by V1's field,
// vector and city renderers. Reuse each viewport's series across time steps.
export function attachForecastTime(root, hub) {
  const current = hub.get;
  const currentState = hub.state;
  hub.state = target => {
    const state = currentState(target);
    const selected = target.__tpSharedWeatherGrid;
    return hour && selected?.forecastHour === hour ? {...state,grid:selected} : state;
  };
  const cache = new Map();
  let hour = 0;
  async function hourly(grid) {
    const coords = axis => grid.pts.map(p => p[axis].toFixed(3)).join(',');
    const query = new URLSearchParams({latitude:coords('lat'), longitude:coords('lon'),
      hourly:hub.fields.join(','), forecast_days:'3', timezone:'GMT', wind_speed_unit:'kmh'});
    const key = query.toString();
    let entry = cache.get(key);
    if (!entry || Date.now() - entry.at > 300000) {
      const series = fetch('https://api.open-meteo.com/v1/forecast?' + query,
        {signal:AbortSignal.timeout(15000)}).then(async res => {
        if (!res.ok) throw new Error('Open-Meteo ' + res.status);
        const rows = await res.json();
        if (!Array.isArray(rows) || rows.length !== grid.pts.length) throw new Error('預報資料不完整');
        return rows;
      });
      entry = {series, at:Date.now()};
      cache.set(key, entry);
      if (cache.size > 6) cache.delete(cache.keys().next().value);
      series.catch(() => { if (cache.get(key) === entry) cache.delete(key); });
    }
    return entry.series;
  }
  hub.get = async (target, force) => {
    const offset = hour;
    const grid = await current(target, force);
    if (!offset) return grid;
    const rows = await hourly(grid);
    const targetTime = Math.round(Date.now()/3600000 + offset)*3600000;
    const stamp = new Date(targetTime).toISOString().slice(0,16);
    const data = rows.map(row => {
      const i = row.hourly?.time?.indexOf(stamp) ?? -1;
      if (i < 0) throw new Error('預報時段不可用');
      return {current:{time:stamp,...Object.fromEntries(hub.fields.map(k => [k,row.hourly[k]?.[i] ?? NaN]))}};
    });
    return {...grid,data,degraded:false,provider:'Open-Meteo',providerDetail:'Open-Meteo · +' + offset + 'h',forecastHour:offset};
  };
  root.addEventListener('typhoon-shared-weather-update', event => {
    if (hour && event.detail.grid.forecastHour !== hour) event.stopImmediatePropagation();
  }, true);
  return value => { hour = value; };
}
