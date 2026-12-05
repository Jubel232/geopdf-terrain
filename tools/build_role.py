"""Découpe le rôle d'évaluation foncière géoréférencé (MAMH, GeoPackage) en tuiles JSON légères
pour GeoPDF Terrain. Une tuile = 0,05° x 0,05° ; chaque unité d'évaluation = un point à l'intérieur
de son polygone + les valeurs du rôle. Les noms et adresses postales des propriétaires sont absents
de la source (caviardés par le MAMH) et ne sont pas recherchés."""
import sys, os, glob, json, math, collections
import pyogrio, shapely, numpy as np
from pyproj import Transformer

src_dir, out_dir = sys.argv[1], sys.argv[2]
TILE = 0.05
gpkgs = glob.glob(os.path.join(src_dir, '**', '*.gpkg'), recursive=True)
if not gpkgs:
    sys.exit('Aucun GeoPackage trouvé')
src = max(gpkgs, key=os.path.getsize)
layers = pyogrio.list_layers(src)
schema = {'source': os.path.basename(src), 'layers': []}
best, best_n = None, -1
for name, gtype in layers:
    info = pyogrio.read_info(src, layer=name)
    schema['layers'].append({'name': name, 'geometry': gtype, 'crs': info.get('crs'), 'features': int(info['features']), 'fields': list(info['fields'])})
    if gtype and info['features'] > best_n:
        best, best_n = name, info['features']
os.makedirs(out_dir, exist_ok=True)
json.dump(schema, open(os.path.join(out_dir, 'schema.json'), 'w'), ensure_ascii=False, indent=1)
print('Couche :', best, best_n)

info = pyogrio.read_info(src, layer=best)
fields = list(info['fields'])
low = {f.lower(): f for f in fields}
def fld(code):
    return low.get(code.lower())
ADR = [fld('rl0101' + c) for c in 'abcdefghij']
ADR = [a for a in ADR if a]
WANT = {'cubf': 'rl0105a', 'sup': 'rl0302a', 'vt': 'rl0402a', 'vb': 'rl0403a', 'vi': 'rl0404a', 'vprev': 'rl0405a',
        'annee': 'rl0307a', 'anneeType': 'rl0307b', 'log': 'rl0311a', 'muni': 'rlm01a', 'mil': 'rlm02a', 'dref': 'rl0401a'}
MAT = [fld('rl0104' + c) for c in 'abcdef']
MAT = [m for m in MAT if m]
cols = sorted(set([c for c in [fld(v) for v in WANT.values()] if c] + ADR + MAT))
print('Champs retenus :', cols)
tf = Transformer.from_crs(info['crs'], 'EPSG:4326', always_xy=True)

def num(v):
    if v is None: return None
    try:
        f = float(v)
        if math.isnan(f): return None
        return int(f) if f.is_integer() else round(f, 2)
    except Exception:
        s = str(v).strip(); return s or None
def txt(v):
    if v is None: return ''
    if isinstance(v, float) and math.isnan(v): return ''
    s = str(v).strip()
    return '' if s.lower() in ('nan', 'none') else s

tiles = collections.defaultdict(list)
CH = 200000
meta_year = None
for off in range(0, best_n, CH):
    df = pyogrio.read_dataframe(src, layer=best, columns=cols, skip_features=off, max_features=CH)
    geom = df.geometry.values
    ok = ~shapely.is_empty(geom) & ~shapely.is_missing(geom)
    pts = shapely.point_on_surface(geom[ok])
    xs, ys = shapely.get_x(pts), shapely.get_y(pts)
    lon, lat = tf.transform(xs, ys)
    sub = df[ok]
    recs = sub.to_dict('records')
    for i, r in enumerate(recs):
        lo, la = float(lon[i]), float(lat[i])
        if not (math.isfinite(lo) and math.isfinite(la)): continue
        adr = ' '.join(x for x in (txt(r.get(a)) for a in ADR) if x)
        mat = '-'.join(x for x in (txt(r.get(m)) for m in MAT) if x)
        g = lambda k: num(r.get(fld(WANT[k]))) if fld(WANT[k]) else None
        if meta_year is None and g('mil'): meta_year = g('mil')
        row = [round(lo, 6), round(la, 6), adr, txt(r.get(fld('rl0105a'))) if fld('rl0105a') else '',
               g('sup'), g('vt'), g('vb'), g('vi'), g('vprev'), g('annee'), txt(r.get(fld('rl0307b'))) if fld('rl0307b') else '',
               g('log'), mat, txt(r.get(fld('rlm01a'))) if fld('rlm01a') else '', g('dref')]
        tiles[(math.floor(lo / TILE), math.floor(la / TILE))].append(row)
    print(f'{min(off + CH, best_n)} / {best_n}', flush=True)

FIELDS = ['lon', 'lat', 'adresse', 'cubf', 'superficie', 'valeur_terrain', 'valeur_batiment', 'valeur_immeuble', 'valeur_anterieure',
          'annee_construction', 'annee_type', 'logements', 'matricule', 'municipalite', 'date_reference']
for f in glob.glob(os.path.join(out_dir, '*_*.json')): os.remove(f)
for (ix, iy), rows in tiles.items():
    with open(os.path.join(out_dir, f'{ix}_{iy}.json'), 'w') as fh:
        json.dump(rows, fh, ensure_ascii=False, separators=(',', ':'))
json.dump({'tile': TILE, 'fields': FIELDS, 'year': meta_year, 'source': os.path.basename(src), 'units': sum(len(v) for v in tiles.values()),
           'tiles': len(tiles)}, open(os.path.join(out_dir, 'meta.json'), 'w'), ensure_ascii=False)
print('Tuiles :', len(tiles))
