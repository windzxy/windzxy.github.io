from pathlib import Path
from datetime import datetime, timezone
from urllib.parse import urljoin, urlsplit, urlunsplit, parse_qsl, urlencode
import json, re, time, urllib.request, xml.etree.ElementTree as ET

SOURCE = 'https://www.weather.gov.hk/wxinfo/currwx/tc_list.xml'
OUT = Path('data/typhoon.json')

def fresh_url(url):
    parts = urlsplit(url)
    q = dict(parse_qsl(parts.query, keep_blank_values=True))
    q['_windzxy_ts'] = str(int(time.time()))
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(q), parts.fragment))

def fetch(url):
    req = urllib.request.Request(
        fresh_url(url),
        headers={
            'User-Agent': 'windzxy-webdesk/3.0',
            'Cache-Control': 'no-cache, no-store, max-age=0',
            'Pragma': 'no-cache',
            'Accept': 'application/xml,text/xml,*/*;q=0.8'
        }
    )
    with urllib.request.urlopen(req, timeout=25) as r:
        return r.read().decode('utf-8')

def local_name(tag):
    return str(tag).split('}', 1)[-1].lower()

def text(el):
    return ''.join(el.itertext()).strip() if el is not None else ''

def direct_text(el):
    return ''.join(el.itertext()).strip() if el is not None and len(list(el)) == 0 else ''

def coordinate(value, axis):
    hemispheres, limit = ('NS', 90) if axis == 'lat' else ('EW', 180)
    match = re.fullmatch(r'([+-]?\d+(?:\.\d+)?)\s*([' + hemispheres + r']?)',
                         str(value).strip(), re.I)
    if not match:
        return None
    number, direction = match.groups()
    result = float(number)
    if direction:
        if number.startswith(('-', '+')):
            return None
        if direction.upper() in ('S', 'W'):
            result = -result
    return result if -limit <= result <= limit else None


def child_text(el, names):
    if el is None:
        return ''
    names = [n.lower() for n in names]
    for k, v in el.attrib.items():
        lk = local_name(k)
        if any(n == lk or n in lk for n in names):
            return str(v).strip()
    for c in list(el):
        lc = local_name(c.tag)
        if any(n == lc or n in lc for n in names):
            val = text(c)
            if val:
                return val
    return ''

def point_from(el):
    lat = coordinate(child_text(el, ['lat','latitude','緯度','纬度']), 'lat')
    lon = coordinate(child_text(el, ['lon','lng','longitude','經度','经度']), 'lon')
    if lat is None or lon is None:
        return None
    return {
        'lat': lat,
        'lon': lon,
        'time': child_text(el, ['time','datetime','obsTime','forecastTime','validtime','date']),
        'wind': child_text(el, ['wind','maxwind','windspeed','windSpeed']),
        'pressure': child_text(el, ['pressure','centralPressure','minimumPressure','pres']),
        'movement': child_text(el, ['movement','move','direction','speed']),
        'intensity': child_text(el, ['intensity','class','type','category']),
        'kind': local_name(el.tag).replace('information', '') or 'point'
    }

def valid_name(value):
    value = str(value or '').strip()
    if not value:
        return ''
    low = value.lower()
    if re.search(r'\.(?:xml|xsd|dtd)(?:\?|$)', low):
        return ''
    if low.startswith(('http://','https://')):
        return ''
    if re.search(r'(?:tc[_-]?track|schema)', low):
        return ''
    return value

def name_from(el):
    if el is None:
        return ''
    for names in [
        ['tcname','tropicalcyclonename','cyclonename','stormname'],
        ['cname','ename','chiName','engName'],
        ['name']
    ]:
        val = valid_name(child_text(el, names))
        if val:
            return val
    return ''

def parse_xml(xml_text, source_url):
    root = ET.fromstring(xml_text)
    parent = {c: p for p in root.iter() for c in list(p)}
    links = []
    for el in root.iter():
        val = direct_text(el)
        if re.search(r'\.xml(?:\?|$)', val, re.I):
            if not re.match(r'https?://', val):
                val = urljoin(source_url, val)
            val = val.replace('http://www.weather.gov.hk/', 'https://www.weather.gov.hk/')
            links.append(val)
    links = list(dict.fromkeys(links))[:12]
    bulletin_time = child_text(root.find('.//BulletinHeader'), ['BulletinTime']) or child_text(root, ['BulletinTime'])
    groups = {}
    for el in root.iter():
        p = point_from(el)
        if not p:
            continue
        holder = el
        cur = el
        while cur in parent:
            cur = parent[cur]
            lname = local_name(cur.tag)
            if re.search(r'(cyclone|typhoon|storm|tropical|^tc$)', lname):
                holder = cur
                break
        sid = child_text(holder, ['tcid','id','identifier','stormid']) or child_text(parent.get(el), ['tcid','id','identifier','stormid']) or 'TC'
        name = name_from(holder) or name_from(parent.get(el)) or name_from(root)
        if not name:
            name = f'Tropical Cyclone {sid}' if sid != 'TC' else 'Tropical Cyclone'
        key = f'{sid}-{name}'
        group = groups.setdefault(key, {'id': sid, 'name': name, 'sourceUrl': source_url, 'bulletinTime': bulletin_time, 'points': []})
        group['points'].append(p)
    storms = []
    for s in groups.values():
        seen = set(); pts = []
        for p in s['points']:
            key = (round(p['lat'], 3), round(p['lon'], 3), p.get('time',''))
            if key in seen:
                continue
            seen.add(key)
            pts.append({k: v for k, v in p.items() if v not in ('', None)})
        if pts:
            s['points'] = pts
            storms.append(s)
    storms.sort(key=lambda s: str(s.get('id','')))
    return storms, links

def stamp(value):
    if not value:
        return float('-inf')
    try:
        return datetime.fromisoformat(str(value).replace('Z','+00:00')).timestamp()
    except Exception:
        return float('-inf')

def freshness(storm):
    times = [stamp(storm.get('bulletinTime'))]
    for p in storm.get('points', []):
        if p.get('kind') in ('analysis','current','analyse','analyzed','analysed'):
            times.append(stamp(p.get('time')))
    return max(times or [float('-inf')])


# Publish a success heartbeat at most hourly when the bulletin is unchanged.
# Data content changes and failed/recovered fetches are published immediately.
CHECK_INTERVAL_SECONDS = 3600
TRACK_HOSTS = {'www.weather.gov.hk', 'weather.gov.hk', 'www.hko.gov.hk', 'hko.gov.hk'}


def exactly_one(parent, tag):
    matches = [el for el in parent if local_name(el.tag) == tag.lower()]
    if len(matches) != 1:
        raise ValueError(f'Expected exactly one {tag}')
    return matches[0]


def required_text(parent, tag):
    value = direct_text(exactly_one(parent, tag))
    if not value:
        raise ValueError(f'Missing {tag} value')
    return value


def parse_list(xml_text):
    """A well-formed, recognized empty HKO list is the only proof of no storms."""
    root = ET.fromstring(xml_text)
    if local_name(root.tag) != 'tropicalcyclonelist' or (root.text or '').strip():
        raise ValueError('Unrecognized HKO cyclone list')
    entries = {}
    for entry in root:
        if local_name(entry.tag) != 'tropicalcyclone' or (entry.tail or '').strip():
            raise ValueError('Unexpected cyclone list entry')
        sid = required_text(entry, 'TropicalCycloneID')
        if not re.fullmatch(r'[0-9]+', sid) or sid in entries:
            raise ValueError('Invalid or duplicate cyclone ID')
        raw_url = required_text(entry, 'TropicalCycloneURL')
        parts = urlsplit(urljoin(SOURCE, raw_url))
        if (parts.scheme not in ('http', 'https') or parts.netloc.lower() not in TRACK_HOSTS
                or parts.path != f'/wxinfo/currwx/hko_tctrack_{sid}.xml'
                or parts.query or parts.fragment):
            raise ValueError(f'Invalid track URL for cyclone {sid}')
        entries[sid] = urlunsplit(('https', parts.netloc, parts.path, '', ''))
    return entries


def valid_timestamp(value):
    try:
        time_value = datetime.fromisoformat(str(value).replace('Z', '+00:00'))
        return time_value.tzinfo is not None and time_value.utcoffset() is not None
    except (TypeError, ValueError):
        return False


def parse_track(xml_text, source_url, expected_id):
    """Validate the required child track before accepting the existing normalizer's output."""
    root = ET.fromstring(xml_text)
    if local_name(root.tag) != 'tropicalcyclonetrack' or root.get('tcid') != expected_id:
        raise ValueError(f'Wrong track identity for cyclone {expected_id}')
    header = exactly_one(root, 'BulletinHeader')
    if not valid_timestamp(required_text(header, 'BulletinTime')):
        raise ValueError(f'Invalid bulletin time for cyclone {expected_id}')
    report = exactly_one(root, 'WeatherReport')
    # HKO can report an unnamed tropical depression, but the track still has a
    # name field and timed locations. An unknown or malformed location is not
    # proof of a complete bulletin.
    exactly_one(report, 'TropicalCycloneName')
    rows = [el for el in report if local_name(el.tag) in
            ('pastinformation', 'analysisinformation', 'forecastinformation')]
    if not rows:
        raise ValueError(f'No location rows for cyclone {expected_id}')
    for row in rows:
        point = point_from(row)
        if (not point or point['lat'] != coordinate(required_text(row, 'Latitude'), 'lat')
                or point['lon'] != coordinate(required_text(row, 'Longitude'), 'lon')
                or not valid_timestamp(required_text(row, 'Time'))):
            raise ValueError(f'Invalid location row for cyclone {expected_id}')
    storms, _ = parse_xml(xml_text, source_url)
    if len(storms) != 1 or str(storms[0]['id']) != expected_id or not storms[0]['points']:
        raise ValueError(f'Incomplete normalized track for cyclone {expected_id}')
    return storms[0]


def snapshot(old, fetcher, now):
    """Return the complete, last-known snapshot. Never promote partial data."""
    now_text = now.isoformat()
    errors = []
    observed = []
    try:
        entries = parse_list(fetcher(SOURCE))
        for sid, url in entries.items():
            try:
                observed.append(parse_track(fetcher(url), url, sid))
            except Exception as error:
                errors.append(f'{sid}: {error}')
    except Exception as error:
        errors.append(str(error))
    if errors:
        prior_storms = old.get('storms')
        retained = prior_storms if isinstance(prior_storms, list) else []
        # Retain the prior complete result and its timestamps as last-known.
        # Neither an invalid list nor one failed child may erase good tracks.
        return {
            'type': 'hko-typhoon-track', 'version': 4, 'source': SOURCE,
            'status': old.get('status', 'unknown') if isinstance(prior_storms, list) else 'unknown',
            'storms': retained, 'errors': errors[:5], 'ok': False,
            'sourceUpdatedAt': old.get('sourceUpdatedAt'),
            'updatedAt': old.get('updatedAt'),
            'lastSuccessfulCheckAt': old.get('lastSuccessfulCheckAt'),
        }

    storms = sorted(observed, key=lambda storm: str(storm['id']))
    dated = [(freshness(storm), storm['bulletinTime']) for storm in storms if storm.get('bulletinTime')]
    source_updated = max(dated, key=lambda pair: pair[0])[1] if dated else None
    content = {
        'type': 'hko-typhoon-track', 'version': 4, 'source': SOURCE,
        'status': 'active' if storms else 'no-active-system',
        'storms': storms, 'sourceUpdatedAt': source_updated,
    }
    changed = any(old.get(key) != value for key, value in content.items())
    checked = old.get('lastSuccessfulCheckAt')
    due = (not valid_timestamp(checked) or now.timestamp() - stamp(checked) >= CHECK_INTERVAL_SECONDS
           or stamp(checked) > now.timestamp())
    if not (changed or due or old.get('ok') is not True or old.get('errors')):
        return old
    return {
        **content, 'errors': [], 'ok': True,
        'updatedAt': now_text if changed or not old.get('updatedAt') else old['updatedAt'],
        'lastSuccessfulCheckAt': now_text,
    }


def main():
    try:
        old = json.loads(OUT.read_text(encoding='utf-8'))
        if not isinstance(old, dict):
            old = {}
    except (OSError, ValueError):
        old = {}
    result = snapshot(old, fetch, datetime.now(timezone.utc))
    if result == old:
        print('HKO snapshot unchanged; no commit required.')
        return
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f"HKO validated={result['ok']}, retained {len(result['storms'])} system(s); "
          f"bulletin={result['sourceUpdatedAt']}, last check={result['lastSuccessfulCheckAt']}.")


if __name__ == '__main__':
    main()
