"""Build the app's data files from the raw downloads (see tools/fetch_data.py).

  data/trails.json      one record per trail: code, name, kind, km, altitudes, gain, natural areas,
                        municipalities, start point, bounding box, OSM match
  data/trails.geojson   simplified trail lines (id only), loaded by the map
  data/beaches.json     one record per named beach: municipality, position, surface, dogs, lifeguards...
  data/meta.json        when and from what each file was built, plus the Cabildo column mapping
  data/raw/             small raw copies worth keeping in the repo (Cabildo CSV and data dictionary)

Trails come from the Cabildo's "Itinerarios" dataset when it downloaded; its GeoJSON has values shifted
against their field names after the third column, so attributes are taken from the CSV and only the
geometry from the GeoJSON, joined on whichever early GeoJSON field matches a CSV column. Without the
Cabildo files, trails come from OpenStreetMap hiking routes, unless the current files already came from
the Cabildo, in which case they are kept as they are.

Usage:  python3 tools/build_data.py [RAW_DIR]
"""
import csv, io, json, pathlib, re, statistics, sys, time, unicodedata

from pyproj import Geod, Transformer
import numpy as np
from shapely import force_2d
from shapely import transform as shp_transform
from shapely.geometry import LineString, MultiLineString, Point, Polygon, MultiPolygon, mapping, shape
from shapely.ops import linemerge, polygonize, unary_union

ROOT = pathlib.Path(__file__).resolve().parent.parent
RAW = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else 'raw')
OUT = ROOT / 'data'
GEOD = Geod(ellps='WGS84')
BBOX = (-16.95, 27.98, -16.08, 28.62)  # west, south, east, north
SIMPLIFY = 0.00003                     # degrees, about 3 m


# ---------- small helpers ----------

def now():
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def fold(s):
    s = unicodedata.normalize('NFKD', str(s or ''))
    return ''.join(c for c in s if not unicodedata.combining(c)).lower()


def key(s):
    return re.sub(r'[^a-z0-9]+', '_', fold(s)).strip('_')


def slug(s):
    return re.sub(r'[^a-z0-9]+', '-', fold(s)).strip('-')


def codekey(s):
    return re.sub(r'[^A-Z0-9]', '', fold(s).upper())


def num(v, whole=False):
    """'12,5' / '1.234,5' / '12.5 km' / '' -> float or None.
    whole=True only for a column written the Spanish way (decimal commas), where '1.250' means 1250."""
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = re.sub(r'[^0-9,.\-]', '', str(v))
    if not s or s in '-.,':
        return None
    if whole and re.fullmatch(r'-?\d{1,3}(\.\d{3})+', s):
        s = s.replace('.', '')
    elif ',' in s and '.' in s:
        s = s.replace('.', '').replace(',', '.')
    elif ',' in s:
        s = s.replace(',', '.')
    try:
        return float(s)
    except ValueError:
        return None


def rint(x):
    return None if x is None else round(x)


def clean(v):
    v = (str(v).strip() if v is not None else '')
    return v or None


def rnd(coords, nd=5):
    if isinstance(coords, (list, tuple)) and coords and isinstance(coords[0], (int, float)):
        return [round(coords[0], nd), round(coords[1], nd)]
    return [rnd(c, nd) for c in coords]


def km_of(geom):
    return round(GEOD.geometry_length(geom) / 1000, 2) if geom and not geom.is_empty else None


def lines_of(geom):
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom]
    if isinstance(geom, MultiLineString):
        return list(geom.geoms)
    if hasattr(geom, 'geoms'):
        return [l for g in geom.geoms for l in lines_of(g)]
    if isinstance(geom, (Polygon, MultiPolygon)):
        return lines_of(geom.boundary)
    return []


def multiline(lines):
    lines = [l for l in lines if l is not None and not l.is_empty and l.length > 0]
    if not lines:
        return None
    merged = linemerge(MultiLineString(lines))
    return merged if isinstance(merged, MultiLineString) else MultiLineString([merged])


def bbox_of(geom):
    w, s, e, n = geom.bounds
    return [round(s, 5), round(w, 5), round(n, 5), round(e, 5)]


def write(name, obj):
    p = OUT / name
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(obj, ensure_ascii=False, separators=(',', ':')) + '\n')
    print(f'wrote {name}: {p.stat().st_size:,} bytes')


def load_json(name):
    p = RAW / name
    if not p.exists():
        return None
    try:
        return json.loads(p.read_bytes())
    except ValueError:
        return None


# ---------- OpenStreetMap ----------

def osm_way_line(member):
    pts = [(g['lon'], g['lat']) for g in member.get('geometry') or [] if g]
    return LineString(pts) if len(pts) >= 2 else None


def osm_polygon(el):
    if el['type'] == 'way':
        pts = [(g['lon'], g['lat']) for g in el.get('geometry') or [] if g]
        if len(pts) >= 4 and pts[0] == pts[-1]:
            p = Polygon(pts)
            return p if p.is_valid else p.buffer(0)
        return None
    if el['type'] == 'relation':
        outer = [osm_way_line(m) for m in el.get('members', []) if m.get('type') == 'way' and m.get('role') in ('outer', '')]
        inner = [osm_way_line(m) for m in el.get('members', []) if m.get('type') == 'way' and m.get('role') == 'inner']
        outer_polys = list(polygonize([l for l in outer if l]))
        if not outer_polys:
            return None
        poly = unary_union(outer_polys)
        inner_polys = list(polygonize([l for l in inner if l]))
        if inner_polys:
            poly = poly.difference(unary_union(inner_polys))
        return poly if poly.is_valid else poly.buffer(0)
    return None


def load_municipalities():
    """Municipal boundaries: OpenStreetMap's when this run downloaded them (then saved over
    data/municipalities.geojson), otherwise the saved file, so places never lose their municipality."""
    js = load_json('osm_municipalities.json')
    saved = OUT / 'municipalities.geojson'
    if not (js or {}).get('elements') and saved.exists():
        fc = json.loads(saved.read_text())
        return [(f['properties']['name'], shape(f['geometry'])) for f in fc['features']]
    out = []
    for el in (js or {}).get('elements', []):
        name = (el.get('tags') or {}).get('name')
        poly = osm_polygon(el) if name else None
        if poly is None or poly.is_empty:
            continue
        c = poly.representative_point()
        if BBOX[0] <= c.x <= BBOX[2] and BBOX[1] <= c.y <= BBOX[3]:
            out.append((name, poly))
    if len(out) >= 25:  # a complete download: keep it for the runs where OSM is slow
        saved.write_text(json.dumps({'type': 'FeatureCollection', 'features': [
            {'type': 'Feature', 'properties': {'name': n},
             'geometry': {'type': mapping(p.simplify(0.0003))['type'], 'coordinates': rnd(mapping(p.simplify(0.0003))['coordinates'])}}
            for n, p in out]}, ensure_ascii=False, separators=(',', ':')) + '\n')
    return out


def muni_of_point(pt, munis):
    best, dist = None, 1e9
    for name, poly in munis:
        if poly.contains(pt):
            return name
        d = poly.distance(pt)
        if d < dist:
            best, dist = name, d
    return best if dist < 0.02 else None  # about 2 km: beach nodes drawn just off the coast


def munis_of_line(geom, munis):
    hits = []
    for name, poly in munis:
        if poly.intersects(geom):
            hits.append((GEOD.geometry_length(poly.intersection(geom)), name))
    return [n for _, n in sorted(hits, reverse=True) if _ > 50]


def load_osm_routes():
    js = load_json('osm_routes.json')
    routes = []
    for el in (js or {}).get('elements', []):
        if el.get('type') != 'relation':
            continue
        t = el.get('tags') or {}
        lines = [osm_way_line(m) for m in el.get('members', []) if m.get('type') == 'way' and m.get('role') not in ('platform', 'stop')]
        geom = multiline([l for l in lines if l])
        if geom is None or not (t.get('name') or t.get('ref')):
            continue
        routes.append({'osm': el['id'], 'tags': t, 'geom': geom})
    return routes


# ---------- Cabildo ----------

def read_csv(path):
    raw = path.read_bytes()
    for enc in ('utf-8-sig', 'cp1252', 'latin-1'):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    # Pick the delimiter from the header line: data rows hold decimal commas ("12,5") that fool csv.Sniffer.
    header = text.split('\n', 1)[0]
    delim = max(';,\t|', key=header.count)
    rows = list(csv.DictReader(io.StringIO(text), delimiter=delim))
    for r in rows:
        r.pop(None, None)  # cells beyond the header (an unquoted delimiter inside a value)
    return (rows[0].keys() if rows else []), rows, enc


COLUMNS = {  # field -> regexes tried in order against the normalised header (Cabildo headers look like itinerario_nombre)
    'code': [r'(^|_)(matricula|codigo_sendero|cod_sendero|codigo|cod|ref|referencia)$', r'matricula'],
    'name': [r'(^|_)(nombre|denominacion|nombre_sendero|titulo|name)$', r'denominacion'],
    'km': [r'(^|_)(distancia|longitud)(_km)?$', r'distancia', r'longitud'],
    'alt_min': [r'(altitud|cota|altura).*min', r'min.*(altitud|cota|altura)'],
    'alt_max': [r'(altitud|cota|altura).*max', r'max.*(altitud|cota|altura)'],
    'gain': [r'desnivel_positivo', r'desnivel(?!_negativo)'],
    'loss': [r'desnivel_negativo'],
    'type': [r'(^|_)(clase|tipo|tipologia|categoria)$'],
    'shape': [r'(^|_)modalidad$'],
    'areas': [r'espacio', r'(^|_)enp$'],
    'munis': [r'municipio'],
    'difficulty': [r'dificultad'],
    'duration': [r'duracion', r'tiempo'],
    'description': [r'descripcion', r'observacion'],
    'start_name': [r'(^|_)(inicio|origen|salida)$'],
    'end_name': [r'(^|_)(fin|final|llegada|destino)$'],
}


def map_columns(headers):
    normed = {h: key(h) for h in headers}
    used, out = set(), {}
    for field, pats in COLUMNS.items():
        for pat in pats:
            hit = next((h for h, k in normed.items() if h not in used and re.search(pat, k)), None)
            if hit:
                out[field] = hit
                used.add(hit)
                break
    return out


def kind_of(code, typ, name):
    t, c = fold(f'{typ or ""} {name or ""}'), codekey(code)
    if re.match(r'^(PR|SL|GR)', c):
        return 'walk'
    if 'bici' in t or 'btt' in t or 'cicl' in t or c.startswith('BC'):
        return 'bike'
    if 'caball' in t or 'ecuestre' in t or 'hipic' in t:
        return 'horse'
    if 'motor' in t or 'vehicul' in t:
        return 'motor'
    return 'walk'


def cabildo_geometry(rows, cols, report):
    """Geometry per CSV row index, joined through the first reliable GeoJSON fields."""
    js = load_json('itinerarios.geojson')
    if not js:
        return None
    feats = js.get('features') or []
    crs = ((js.get('crs') or {}).get('properties') or {}).get('name', '')
    sample = next((f['geometry'] for f in feats if f.get('geometry')), None)
    first = sample['coordinates'] if sample else [0, 0]
    while isinstance(first, list) and first and isinstance(first[0], list):
        first = first[0]
    tf = None
    if abs(first[0]) > 180 or abs(first[1]) > 90:
        m = re.search(r'(\d{4,5})\s*$', crs)
        epsg = int(m.group(1)) if m and m.group(1) not in ('4326', '84') else 32628  # REGCAN95 / UTM 28N
        proj = Transformer.from_crs(epsg, 4326, always_xy=True)
        tf = lambda c: np.column_stack(proj.transform(c[:, 0], c[:, 1]))  # noqa: E731
        report['geojson_crs'] = f'EPSG:{epsg} reprojected'
    else:
        report['geojson_crs'] = crs or 'lon/lat'
    gkeys = list((feats[0].get('properties') or {}).keys())[:3] if feats else []
    report['geojson_keys'] = list((feats[0].get('properties') or {}).keys()) if feats else []
    report['geojson_first_props'] = (feats[0].get('properties') or {}) if feats else {}

    # Find the (GeoJSON key, CSV column) pair whose values overlap most.
    best = (0, None, None)
    for gk in gkeys:
        gvals = [codekey(f.get('properties', {}).get(gk)) for f in feats]
        gset = {v for v in gvals if v}
        if len(gset) < 0.5 * len(feats):
            continue
        for h in rows[0].keys():
            cset = {codekey(r.get(h)) for r in rows if codekey(r.get(h))}
            score = len(gset & cset) / max(1, len(gset))
            if score > best[0]:
                best = (score, gk, h)
    geoms = {}
    if best[0] >= 0.6:
        score, gk, h = best
        # Many trails have no code (the 'Accesible...' paths): join on code AND name, so they don't all
        # share the empty code. The name field is whichever other early GeoJSON field matches the CSV name.
        nh = cols.get('name')
        ngk = None
        if nh:
            cnames = {codekey(r.get(nh)) for r in rows if codekey(r.get(nh))}
            cands = [(len({codekey((f.get('properties') or {}).get(k)) for f in feats} & cnames), k) for k in gkeys if k != gk]
            ngk = max(cands)[1] if cands and max(cands)[0] >= 0.6 * len(cnames) else None
        report['join'] = {'geojson': gk, 'csv': h, 'match': round(score, 3), 'name': [ngk, nh]}
        by_pair, by_code = {}, {}
        for i, r in enumerate(rows):
            c = codekey(r.get(h))
            if ngk:
                by_pair.setdefault((c, codekey(r.get(nh))), []).append(i)
            if c:
                by_code.setdefault(c, []).append(i)
        unmatched = 0
        for f in feats:
            props = f.get('properties') or {}
            c = codekey(props.get(gk))
            idx = by_pair.get((c, codekey(props.get(ngk)))) if ngk else None
            if not idx and c:
                idx = by_code.get(c)  # same code, name spelt differently
            if not idx:
                unmatched += 1
            if idx and f.get('geometry'):
                g = force_2d(shape(f['geometry']))
                if tf:
                    g = shp_transform(g, tf)
                for i in idx:
                    geoms.setdefault(i, []).extend(lines_of(g))
        report['join']['unmatched_features'] = unmatched
    elif len(feats) == len(rows):
        report['join'] = {'by': 'row order', 'warning': 'no matching id field; check a few trails on the map'}
        for i, f in enumerate(feats):
            if f.get('geometry'):
                g = force_2d(shape(f['geometry']))
                geoms[i] = lines_of(shp_transform(g, tf) if tf else g)
    else:
        report['join'] = {'by': None, 'warning': f'{len(feats)} features vs {len(rows)} rows and no id match'}
    return {i: multiline(ls) for i, ls in geoms.items()}


def cabildo_trails(osm_routes, munis, report):
    p = RAW / 'itinerarios.csv'
    if not p.exists():
        return None
    headers, rows, enc = read_csv(p)
    if not rows:
        return None
    cols = map_columns(headers)
    report.update({'csv_encoding': enc, 'csv_rows': len(rows), 'csv_headers': list(headers), 'columns': cols,
                   'csv_sample': rows[:2]})
    geoms = cabildo_geometry(rows, cols, report) or {}
    v = lambda r, f: clean(r.get(cols[f])) if f in cols else None  # noqa: E731
    # Columns with decimal commas ("1.250,5") read dots as thousands; others ("1236.206") as decimals.
    spanish = {f: any(',' in (r.get(c) or '') for r in rows) for f, c in cols.items()}
    n = lambda r, f: num(v(r, f), spanish.get(f, False))  # noqa: E731
    kms = [n(r, 'km') for r in rows if n(r, 'km')]
    metres = bool(kms) and statistics.median(kms) > 300
    osm_by_code = {codekey(r['tags'].get('ref')): r for r in osm_routes if r['tags'].get('ref')}
    out, seen = [], set()
    for i, r in enumerate(rows):
        code, name = v(r, 'code'), v(r, 'name')
        if not (code or name):
            continue
        geom = geoms.get(i)
        match = osm_by_code.get(codekey(code)) if code else None
        if geom is None and match:
            geom = match['geom']
        km = n(r, 'km')
        km = round(km / 1000, 2) if (km and metres) else (round(km, 2) if km else km_of(geom))
        rec = {
            'id': None, 'code': code, 'name': name or code, 'kind': kind_of(code, v(r, 'type'), name),
            'type': v(r, 'type'), 'shape': v(r, 'shape'), 'km': km,
            'alt_min': rint(n(r, 'alt_min')), 'alt_max': rint(n(r, 'alt_max')),
            'gain': rint(n(r, 'gain')), 'loss': rint(n(r, 'loss')),
            'difficulty': v(r, 'difficulty'), 'duration': v(r, 'duration'),
            'areas': [a.strip() for a in re.split(r'[;,|/]', v(r, 'areas') or '') if a.strip()],
            'from': v(r, 'start_name'), 'to': v(r, 'end_name'), 'description': v(r, 'description'),
            'munis': [m.strip() for m in re.split(r'[;,|]', v(r, 'munis') or '') if m.strip()],
            'osm': match['osm'] if match else None, 'src': 'cabildo', '_geom': geom,
        }
        rec['id'] = unique(slug(code or name), seen)
        out.append(rec)
    finish_trails(out, munis)
    return out


def osm_trails(osm_routes, munis):
    out, seen = [], set()
    for r in osm_routes:
        t = r['tags']
        name, ref = t.get('name'), t.get('ref')
        out.append({
            'id': unique(slug(ref or name), seen), 'code': ref, 'name': name or ref, 'kind': 'walk',
            'type': t.get('network'), 'shape': t.get('roundtrip') == 'yes' and 'Circular' or None,
            'km': num(t.get('distance')) or km_of(r['geom']),
            'alt_min': None, 'alt_max': None, 'gain': rint(num(t.get('ascent'))), 'loss': rint(num(t.get('descent'))),
            'difficulty': t.get('sac_scale') or t.get('difficulty'), 'duration': t.get('duration'),
            'areas': [], 'from': t.get('from'), 'to': t.get('to'), 'description': t.get('description'),
            'munis': [], 'osm': r['osm'], 'src': 'osm', '_geom': r['geom'],
        })
    finish_trails(out, munis)
    return out


def unique(base, seen):
    base = base or 'item'
    s, n = base, 2
    while s in seen:
        s, n = f'{base}-{n}', n + 1
    seen.add(s)
    return s


def finish_trails(trails, munis):
    for t in trails:
        g = t['_geom']
        if g is not None and not g.is_empty:
            first = g.geoms[0].coords[0]
            last = g.geoms[-1].coords[-1]
            t['start'] = [round(first[1], 5), round(first[0], 5)]
            t['end'] = [round(last[1], 5), round(last[0], 5)]
            t['bbox'] = bbox_of(g)
            if not t['munis'] and munis:
                t['munis'] = munis_of_line(g, munis)
        else:
            t['start'] = t['end'] = t['bbox'] = None


def trails_geojson(trails):
    feats = []
    for t in trails:
        g = t.pop('_geom')
        if g is None or g.is_empty:
            continue
        s = g.simplify(SIMPLIFY, preserve_topology=False)
        s = multiline(lines_of(s)) or g
        feats.append({'type': 'Feature', 'id': t['id'], 'properties': {'id': t['id'], 'kind': t['kind']},
                      'geometry': {'type': 'MultiLineString', 'coordinates': rnd(mapping(s)['coordinates'])}})
    return {'type': 'FeatureCollection', 'features': feats}


# ---------- beaches ----------

SURFACE = {'sand': 'sand', 'fine_gravel': 'gravel', 'gravel': 'gravel', 'pebblestone': 'pebbles', 'pebbles': 'pebbles',
           'shingle': 'pebbles', 'stone': 'rocks', 'rock': 'rocks', 'rocks': 'rocks', 'concrete': 'concrete',
           'paving_stones': 'concrete', 'cobblestone': 'pebbles', 'paved': 'concrete', 'boulders': 'rocks'}


def beaches(munis, report):
    js = load_json('osm_beaches.json')
    if not js:
        return None
    island = unary_union([p for _, p in munis]) if munis else None
    items, unnamed, outside = [], 0, 0
    for el in js.get('elements', []):
        t = el.get('tags') or {}
        name = t.get('name')
        if not name:
            unnamed += 1
            continue
        if el['type'] == 'node':
            poly, pt = None, Point(el['lon'], el['lat'])
        else:
            poly = osm_polygon(el)
            if poly is not None and not poly.is_empty:
                pt = poly.representative_point()
            else:
                pts = [(g['lon'], g['lat']) for g in el.get('geometry') or [] if g]
                if not pts:
                    continue
                pt = LineString(pts).centroid if len(pts) > 1 else Point(pts[0])
        if island is not None and island.distance(pt) > 0.02:
            outside += 1
            continue
        items.append({
            'name': name, 'name_en': t.get('name:en'), 'alt_name': t.get('alt_name'),
            'muni': muni_of_point(pt, munis) if munis else None,
            'lat': round(pt.y, 5), 'lon': round(pt.x, 5),
            'area': round(abs(GEOD.geometry_area_perimeter(poly)[0])) if poly is not None and not poly.is_empty else None,
            'surface': SURFACE.get((t.get('surface') or '').split(';')[0], t.get('surface')),
            'dog': t.get('dog'), 'lifeguard': t.get('supervised') or t.get('lifeguard'),
            'nudism': t.get('nudism'), 'access': t.get('access'), 'wheelchair': t.get('wheelchair'),
            'wikidata': t.get('wikidata'), 'wikipedia': t.get('wikipedia'), 'website': t.get('website'),
            'osm': f"{el['type']}/{el['id']}",
        })
    # One record per beach: the same name drawn as both a point and an area, or split in pieces.
    merged = []
    for b in sorted(items, key=lambda x: -(x['area'] or 0)):
        twin = next((m for m in merged if fold(m['name']) == fold(b['name'])
                     and GEOD.inv(m['lon'], m['lat'], b['lon'], b['lat'])[2] < 400), None)
        if twin:
            for k, val in b.items():
                if twin.get(k) is None and val is not None:
                    twin[k] = val
            continue
        merged.append(b)
    seen = set()
    for b in sorted(merged, key=lambda x: (x['muni'] or '', x['name'], x['lon'])):
        b['id'] = unique(slug(f"{b['name']} {b['muni'] or ''}"), seen)
    report.update({'named': len(merged), 'unnamed_skipped': unnamed, 'outside_skipped': outside})
    return sorted(merged, key=lambda x: x['id'])


# ---------- places: recreation areas and camping ----------

PLACE_COLS = {
    'name': [r'(^|_)(nombre|denominacion|toponimia)$', r'nombre'],
    'type': [r'(^|_)(tipo|tipologia|clase|categoria)(_equipamiento)?$', r'tipo'],
    'muni': [r'municipio'],
    'lat': [r'(^|_)(lat|latitud)$', r'latitud'],
    'lon': [r'(^|_)(lon|lng|longitud)$', r'longitud'],
    'x': [r'(^|_)(x|utm_x|coord_x|coordenada_x)$'],
    'y': [r'(^|_)(y|utm_y|coord_y|coordenada_y)$'],
    'area': [r'espacio'],
    'capacity': [r'(capacidad|aforo|plazas)'],
}


def place_cats(text):
    t = fold(text)
    cats = []
    if 'acampada' in t or 'campamento' in t or 'autocaravana' in t or 'camping' in t or 'vivac' in t:
        cats.append('camp')
    if 'recreativ' in t:
        cats.append('picnic')
    return cats


def label_of(h):
    k = re.sub(r'^(equipamiento|equip)_', '', key(h)).replace('_', ' ').strip()
    return k[:1].upper() + k[1:]


def nearest_muni(lat, lon, extra=()):
    """Municipality of the nearest place we already know one for (beaches, Cabildo places), within 3 km.
    Only used when no municipal boundaries were downloaded this run."""
    known = [(b['lat'], b['lon'], b['muni']) for b in (json.loads((OUT / 'beaches.json').read_text()).get('items', [])
             if (OUT / 'beaches.json').exists() else []) if b.get('muni')]
    known += [(x['lat'], x['lon'], x['muni']) for x in extra if x.get('muni')]
    best = min(known, key=lambda k: GEOD.inv(lon, lat, k[1], k[0])[2], default=None)
    return best[2] if best and GEOD.inv(lon, lat, best[1], best[0])[2] < 3000 else None


def places(munis, report):
    """Cabildo recreation areas and camping zones, plus OpenStreetMap campsites the Cabildo list lacks."""
    items, seen = [], set()
    p = RAW / 'equipamientos.csv'
    if not p.exists():
        p = OUT / 'raw' / 'equipamientos.csv'  # last good download, kept in the repo
    if not p.exists():
        return None
    if p.exists():
        headers, rows, enc = read_csv(p)
        normed = {h: key(h) for h in headers}
        cols, used = {}, set()
        for field, pats in PLACE_COLS.items():
            for pat in pats:
                hit = next((h for h, k in normed.items() if h not in used and re.search(pat, k)), None)
                if hit:
                    cols[field] = hit
                    used.add(hit)
                    break
        report.update({'cabildo_headers': list(headers), 'cabildo_columns': cols, 'cabildo_rows': len(rows),
                       'cabildo_sample': rows[:2]})
        tf = None
        if 'lat' not in cols and 'x' in cols:
            proj = Transformer.from_crs(32628, 4326, always_xy=True)
            tf = lambda x, y: proj.transform(x, y)  # noqa: E731
        types = {}
        for r in rows:
            g = lambda f: clean(r.get(cols[f])) if f in cols else None  # noqa: E731
            name, typ = g('name'), g('type')
            types[typ] = types.get(typ, 0) + 1
            cats = place_cats(f"{typ or ''} {name or ''}")
            if not (name and cats):
                continue
            if 'lat' in cols:
                lat, lon = num(g('lat')), num(g('lon'))
            elif tf and num(g('x')) and num(g('y')):
                lon, lat = tf(num(g('x')), num(g('y')))
            else:
                lat = lon = None
            if lat is None or lon is None or not (BBOX[1] <= lat <= BBOX[3] and BBOX[0] <= lon <= BBOX[2]):
                continue
            info = {label_of(h): clean(v) for h, v in r.items()
                    if h not in cols.values() and clean(v) and key(h) not in ('id', 'objectid', 'fid', 'gid')}
            items.append({
                'id': unique(slug(f'{name} {g("muni") or ""}'), seen), 'cats': cats, 'type': typ, 'name': name,
                'muni': g('muni') or (muni_of_point(Point(lon, lat), munis) if munis else None),
                'lat': round(lat, 5), 'lon': round(lon, 5), 'area': g('area'), 'capacity': g('capacity'),
                'info': info, 'src': 'cabildo', 'osm': None,
            })
        report['cabildo_types'] = types
    cabildo_camps = [i for i in items if 'camp' in i['cats']]
    js = load_json('osm_campsites.json')
    saved = OUT / 'raw' / 'osm_campsites.json'
    if js:
        saved.parent.mkdir(parents=True, exist_ok=True)
        saved.write_text(json.dumps(js, ensure_ascii=False, separators=(',', ':')))
    elif saved.exists():
        js = json.loads(saved.read_text())  # OSM was slow this run: use the last good download
        report['osm_campsites_from'] = 'saved copy'
    added, skipped = 0, []
    osm_seen = []  # (core name, lon, lat) of OSM campsites already taken
    for el in (js or {}).get('elements', []):
        t = el.get('tags') or {}
        name = t.get('name')
        lat = el.get('lat') or (el.get('center') or {}).get('lat')
        lon = el.get('lon') or (el.get('center') or {}).get('lon')
        if not (name and lat and lon):
            continue
        f = fold(name)
        # Caravan "sites" on Tenerife are mostly car parks travellers tagged; generic or entrance names aren't campsites.
        if t.get('tourism') == 'caravan_site' or re.search(r'entrance|entrada|parkplatz|parking|aparcamiento', f) \
                or re.fullmatch(r'(campsite|camping|campamento)( bivouac)?|zonas? de acampada.*', f):
            skipped.append(name)
            continue
        # Already in the Cabildo list: close by, or the Cabildo name appears in the OSM name.
        if any(GEOD.inv(c['lon'], c['lat'], lon, lat)[2] < 800 or (len(c['name']) >= 5 and fold(c['name']) in f)
               for c in cabildo_camps) or 'acampada' in f or 'area recreativa' in f:
            skipped.append(name)
            continue
        core = re.sub(r'\b(agro|camping|campamento|campsite|camp|juvenil|de|del|la|el)\b', ' ', f).split()
        core = ' '.join(core)
        if any((core and core == c0) and GEOD.inv(x0, y0, lon, lat)[2] < 3000 for c0, x0, y0 in osm_seen):
            skipped.append(name)
            continue  # the same campsite mapped twice
        osm_seen.append((core, lon, lat))
        info = {k: v for k, v in {
            'Website': t.get('website') or t.get('contact:website'), 'Phone': t.get('phone') or t.get('contact:phone'),
            'Fee': t.get('fee'), 'Tents': t.get('tents'), 'Caravans': t.get('caravans'), 'Toilets': t.get('toilets'),
            'Drinking water': t.get('drinking_water'), 'Showers': t.get('shower'), 'Power': t.get('power_supply'),
            'Opening hours': t.get('opening_hours'), 'Operator': t.get('operator'),
        }.items() if v}
        muni = (muni_of_point(Point(lon, lat), munis) if munis else None) or t.get('addr:city') or t.get('addr:municipality') \
            or nearest_muni(lat, lon, items)
        items.append({
            'id': unique(slug(f'{name} {muni or ""}'), seen), 'cats': ['camp'],
            'type': 'Caravan site' if t.get('tourism') == 'caravan_site' else 'Campsite', 'name': name,
            'muni': muni,
            'lat': round(lat, 5), 'lon': round(lon, 5), 'area': None, 'capacity': t.get('capacity'),
            'info': info, 'src': 'osm', 'osm': f"{el['type']}/{el['id']}",
        })
        added += 1
    report['osm_campsites_added'] = added
    report['osm_campsites_skipped'] = skipped
    return sorted(items, key=lambda x: x['id']) or None


# ---------- main ----------

def main():
    meta_path = OUT / 'meta.json'
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    fetch = load_json('fetch_report.json') or {}
    meta['fetch'] = fetch
    munis = load_municipalities()
    meta['municipalities'] = len(munis)
    routes = load_osm_routes()

    # Trails
    rep = {}
    prev_src = (meta.get('trails') or {}).get('source')
    trails = cabildo_trails(routes, munis, rep)
    if trails and not routes and (OUT / 'trails.json').exists():
        # No OSM routes this run: keep the OSM links the current file already has.
        old = {t['id']: t.get('osm') for t in json.loads((OUT / 'trails.json').read_text()).get('items', [])}
        for t in trails:
            t['osm'] = t['osm'] or old.get(t['id'])
    if trails:
        src = 'cabildo'
    elif prev_src == 'cabildo':
        trails, src = None, None
        print('Cabildo files missing this run; keeping the current Cabildo-based trails')
    elif routes:
        trails, src = osm_trails(routes, munis), 'osm'
    else:
        trails, src = None, None
    if trails:
        geo = trails_geojson(trails)
        trails.sort(key=lambda t: (t['kind'] != 'walk', codekey(t['code'] or 'ZZZ'), fold(t['name'])))
        write('trails.json', {'updated': now(), 'source': src, 'items': trails})
        write('trails.geojson', geo)
        meta['trails'] = {'updated': now(), 'source': src, 'count': len(trails),
                          'with_geometry': len(geo['features']), 'osm_routes': len(routes), 'cabildo': rep or None}
        for f in ('itinerarios.csv', 'itinerarios_diccionario.json'):
            if (RAW / f).exists():
                (OUT / 'raw').mkdir(parents=True, exist_ok=True)
                (OUT / 'raw' / f).write_bytes((RAW / f).read_bytes())

    # Beaches
    brep = {}
    bs = beaches(munis, brep)
    if bs:
        write('beaches.json', {'updated': now(), 'source': 'osm', 'items': bs})
        meta['beaches'] = {'updated': now(), 'source': 'osm', 'count': len(bs), **brep}
    elif munis and (OUT / 'beaches.json').exists():
        # No new beach download: fill in municipalities the current file lacks (and their ids, which include it).
        cur = json.loads((OUT / 'beaches.json').read_text())
        fixed = 0
        for b in cur['items']:
            if not b.get('muni'):
                b['muni'] = muni_of_point(Point(b['lon'], b['lat']), munis)
                fixed += 1
        if fixed:
            seen = set()
            for b in sorted(cur['items'], key=lambda x: (x['muni'] or '', x['name'], x['lon'])):
                b['id'] = unique(slug(f"{b['name']} {b['muni'] or ''}"), seen)
            cur['items'].sort(key=lambda x: x['id'])
            write('beaches.json', cur)
            meta.setdefault('beaches', {})['municipalities_filled'] = fixed
        print(f'No beach download this run; filled {fixed} missing municipalities')
    else:
        print('No beach data this run; keeping the current file')

    # Places: recreation areas and camping
    prep = {}
    ps = places(munis, prep)
    if ps:
        write('places.json', {'updated': now(), 'items': ps})
        meta['places'] = {'updated': now(), 'count': len(ps), **prep}
        for f in ('equipamientos.csv', 'equipamientos_diccionario.json'):
            if (RAW / f).exists():
                (OUT / 'raw').mkdir(parents=True, exist_ok=True)
                (OUT / 'raw' / f).write_bytes((RAW / f).read_bytes())
    else:
        print('No recreation or camping data this run; keeping the current file')

    meta['built'] = now()
    write('meta.json', meta)
    if not (OUT / 'trails.json').exists() and not (OUT / 'beaches.json').exists():
        sys.exit('no data could be built')


if __name__ == '__main__':
    main()
