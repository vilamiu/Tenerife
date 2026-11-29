"""Download the raw sources for the Tenerife app into a folder (default: raw/).

Runs in the GitHub job (.github/workflows/data.yml), where the internet is open.
Each source is fetched on its own; a source that fails is reported and skipped, and
tools/build_data.py then keeps the last good output for whatever it could not rebuild.

Sources
  OpenStreetMap (Overpass API, ODbL): hiking/foot route relations, beaches, municipalities.
  Cabildo de Tenerife open data (CC BY): "Itinerarios de la isla de Tenerife" CSV + GeoJSON + data dictionary.

Usage:  python3 tools/fetch_data.py [RAW_DIR]
"""
import json, pathlib, sys, time, urllib.parse, urllib.request

RAW = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'raw')
UA = 'tenerife-app-data/1.0 (+https://github.com/vilamiu/tenerife)'
BBOX = '27.98,-16.95,28.62,-16.08'  # south, west, north, east: Tenerife only (La Gomera starts west of -17.0)

OVERPASS = ['https://overpass-api.de/api/interpreter',
            'https://overpass.private.coffee/api/interpreter',
            'https://overpass.kumi.systems/api/interpreter']
QUERIES = {
    'osm_routes.json': f'[out:json][timeout:240];relation["type"="route"]["route"~"^(hiking|foot)$"]({BBOX});out geom;',
    'osm_beaches.json': f'[out:json][timeout:180];nwr["natural"="beach"]({BBOX});out geom;',
    'osm_municipalities.json': f'[out:json][timeout:180];relation["boundary"="administrative"]["admin_level"="8"]({BBOX});out geom;',
}

CKAN = 'https://datos.tenerife.es/ckan'
PACKAGE = 'itinerarios-de-la-isla-de-tenerife'
# Fallbacks if the CKAN API is unreachable (resource ids as published on datos.gob.es, 2026-11).
CABILDO_FALLBACK = {
    'itinerarios.csv': f'{CKAN}/dataset/8d10c221-0910-43c5-9b2f-d9df59efded7/resource/1df413e0-bd75-4357-860e-c7e5135ce9a4/download/itinerarios.csv',
    'itinerarios.geojson': f'{CKAN}/dataset/8d10c221-0910-43c5-9b2f-d9df59efded7/resource/fb1d87f2-49d3-44c2-a9a6-f8a3759e6da0/download/itinerarios.geojson',
    'itinerarios_diccionario.json': f'{CKAN}/dataset/8d10c221-0910-43c5-9b2f-d9df59efded7/resource/c3146298-9bc3-4a75-a41b-865d00d4b28c/download/diccionario-de-datos-de-itinerarios-de-la-isla-de-tenerife.json',
}


def get(url, data=None, timeout=300):
    req = urllib.request.Request(url, data=data, headers={'User-Agent': UA, 'Accept': '*/*'})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        body = r.read()
        ctype = r.headers.get('Content-Type', '')
    return body, ctype


def looks_blocked(body, ctype):
    """The Cabildo's firewall answers blocked requests with an HTML page and status 200."""
    head = body[:2000].lower()
    return 'html' in ctype.lower() and (b'bloqueo' in head or b'<html' in head)


def fetch_overpass(name, query, report):
    last = None
    for ep in OVERPASS:
        for attempt in range(2):
            try:
                body, _ = get(ep, data=urllib.parse.urlencode({'data': query}).encode())
                js = json.loads(body)
                if 'elements' not in js:
                    raise ValueError('no elements in reply')
                (RAW / name).write_bytes(body)
                report[name] = {'ok': True, 'source': ep, 'elements': len(js['elements'])}
                print(f'ok   {name}: {len(js["elements"])} elements from {ep}')
                return
            except Exception as e:  # noqa: BLE001 - any failure means "try the next mirror"
                last = f'{type(e).__name__}: {e}'
                print(f'warn {name} via {ep} (try {attempt + 1}): {last}')
                time.sleep(10)
    report[name] = {'ok': False, 'error': last}


def cabildo_urls(report):
    try:
        body, ctype = get(f'{CKAN}/api/3/action/package_show?id={PACKAGE}', timeout=60)
        if looks_blocked(body, ctype):
            raise ValueError('blocked by the Cabildo firewall')
        res = json.loads(body)['result']['resources']
        urls = {}
        for r in res:
            fmt, url, nm = (r.get('format') or '').lower(), r.get('url') or '', (r.get('name') or '').lower()
            if 'diccionario' in nm or 'diccionario' in url:
                urls['itinerarios_diccionario.json'] = url
            elif fmt == 'csv' and url:
                urls['itinerarios.csv'] = url
            elif fmt == 'geojson' and url:
                urls['itinerarios.geojson'] = url
        report['cabildo_api'] = {'ok': True, 'resources': len(res)}
        return {**CABILDO_FALLBACK, **urls}
    except Exception as e:  # noqa: BLE001
        report['cabildo_api'] = {'ok': False, 'error': f'{type(e).__name__}: {e}'}
        print(f'warn CKAN API: {e}; using the known resource URLs')
        return dict(CABILDO_FALLBACK)


def fetch_cabildo(report):
    for name, url in cabildo_urls(report).items():
        try:
            body, ctype = get(url)
            if looks_blocked(body, ctype):
                raise ValueError('blocked by the Cabildo firewall')
            if name.endswith('json') or name.endswith('geojson'):
                json.loads(body)  # must parse
            (RAW / name).write_bytes(body)
            report[name] = {'ok': True, 'bytes': len(body), 'url': url}
            print(f'ok   {name}: {len(body):,} bytes')
        except Exception as e:  # noqa: BLE001
            report[name] = {'ok': False, 'error': f'{type(e).__name__}: {e}', 'url': url}
            print(f'warn {name}: {e}')


def main():
    RAW.mkdir(parents=True, exist_ok=True)
    report = {'started': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    for name, q in QUERIES.items():
        fetch_overpass(name, q, report)
    fetch_cabildo(report)
    (RAW / 'fetch_report.json').write_text(json.dumps(report, indent=1, ensure_ascii=False))
    if not any(v.get('ok') for k, v in report.items() if isinstance(v, dict)):
        sys.exit('nothing could be downloaded')


if __name__ == '__main__':
    main()
