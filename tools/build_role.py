"""Découpe le rôle d'évaluation foncière géoréférencé (MAMH, GeoPackage) en tuiles JSON légères
pour GeoPDF Terrain. Structure du GeoPackage 2026 : une couche de points (rol_unite_p_AAAA) et des
tables d'attributs (b05v_unite_evaln_AAAA, b05v_adr_unite_evaln_AAAA, b05v_lot_cadst_AAAA) liées par
id_provinc. Une tuile = 0,05° x 0,05°. Les noms et adresses postales des propriétaires sont absents
de la source (caviardés par le MAMH)."""
import sys, os, glob, json, math, collections
import pyogrio, shapely, numpy as np, pandas as pd
from pyproj import Transformer

src_dir, out_dir = sys.argv[1], sys.argv[2]
TILE = 0.05
gpkgs = glob.glob(os.path.join(src_dir, '**', '*.gpkg'), recursive=True)
if not gpkgs: sys.exit('Aucun GeoPackage trouvé')
src = max(gpkgs, key=os.path.getsize)
layers = {name: gtype for name, gtype in pyogrio.list_layers(src)}
os.makedirs(out_dir, exist_ok=True)
schema = {'source': os.path.basename(src), 'layers': []}
for name, gtype in layers.items():
    info = pyogrio.read_info(src, layer=name)
    schema['layers'].append({'name': name, 'geometry': gtype, 'crs': info.get('crs'), 'features': int(info['features']), 'fields': list(info['fields'])})
json.dump(schema, open(os.path.join(out_dir, 'schema.json'), 'w'), ensure_ascii=False, indent=1)

def find(prefix, geom):
    c = [n for n, g in layers.items() if n.lower().startswith(prefix) and ((g is not None) == geom)]
    return c[0] if c else None
L_PT = find('rol_unite_p', True) or next(n for n, g in layers.items() if g)
L_EV = find('b05v_unite_evaln', False)
L_ADR = find('b05v_adr_unite_evaln', False)
L_LOT = find('b05v_lot_cadst', False)
print('Couches :', L_PT, L_EV, L_ADR, L_LOT, flush=True)

def cols_of(layer, wanted):
    have = {f.lower(): f for f in pyogrio.read_info(src, layer=layer)['fields']}
    return [have[w] for w in wanted if w in have]
def table(layer, wanted):
    cols = cols_of(layer, wanted)
    df = pyogrio.read_dataframe(src, layer=layer, columns=cols, read_geometry=False)
    df.columns = [c.lower() for c in df.columns]
    return df
KEY = 'id_provinc'

# Points
info = pyogrio.read_info(src, layer=L_PT)
pts = pyogrio.read_dataframe(src, layer=L_PT, columns=cols_of(L_PT, [KEY, 'mat18', 'code_mun']))
pts.columns = [c.lower() if c != 'geometry' else c for c in pts.columns]
g = pts.geometry.values
ok = ~(shapely.is_missing(g) | shapely.is_empty(g))
pts = pts[ok]; g = g[ok]
p = shapely.get_point(g, 0) if 'multi' in str(layers[L_PT]).lower() else g
p = np.where(shapely.get_type_id(p) == 0, p, shapely.point_on_surface(g))
lon, lat = Transformer.from_crs(info['crs'], 'EPSG:4326', always_xy=True).transform(shapely.get_x(p), shapely.get_y(p))
pts = pd.DataFrame({KEY: pts[KEY].values, 'mat18': pts.get('mat18', pd.Series([''] * len(pts))).values, 'lon': np.round(lon, 6), 'lat': np.round(lat, 6)})
print('Points :', len(pts), flush=True)

# Valeurs
ev = table(L_EV, [KEY, 'anrole', 'code_mun', 'rl0105a', 'rl0302a', 'rl0307a', 'rl0307b', 'rl0311a', 'rl0402a', 'rl0403a', 'rl0404a', 'rl0405a', 'dat_cond_mrche'])
ev = ev.drop_duplicates(KEY)
# Adresses (première adresse de chaque unité)
if L_ADR:
    ad = table(L_ADR, [KEY, 'no_seq_adr'] + ['rl0101' + c for c in 'abcdefghij'])
    if 'no_seq_adr' in ad: ad = ad.sort_values('no_seq_adr')
    ad = ad.drop_duplicates(KEY)
    parts = [c for c in ['rl0101' + c for c in 'abcdefghij'] if c in ad]
    ad['adresse'] = ad[parts].astype('string').fillna('').agg(lambda r: ' '.join(x.strip() for x in r if x and x.strip() and x.strip().lower() != 'nan'), axis=1)
    ad = ad[[KEY, 'adresse']]
else:
    ad = pd.DataFrame(columns=[KEY, 'adresse'])
# Lots (numéros de lot liés à chaque unité)
if L_LOT:
    lt = table(L_LOT, [KEY] + ['rl0103' + c for c in 'abcdef'])
    parts = [c for c in ['rl0103' + c for c in 'abcdef'] if c in lt]
    lt['lot'] = lt[parts].astype('string').fillna('').agg(lambda r: ' '.join(x.strip() for x in r if x and x.strip() and x.strip().lower() != 'nan'), axis=1)
    lt = lt[lt['lot'] != ''].groupby(KEY)['lot'].agg(lambda s: '|'.join(dict.fromkeys(s))).reset_index()
else:
    lt = pd.DataFrame(columns=[KEY, 'lot'])
df = pts.merge(ev, on=KEY, how='left').merge(ad, on=KEY, how='left').merge(lt, on=KEY, how='left')
print('Unités jointes :', len(df), flush=True)

def num(v):
    if v is None or (isinstance(v, float) and math.isnan(v)) or v is pd.NA: return None
    try:
        f = float(v); return int(f) if f.is_integer() else round(f, 2)
    except Exception:
        s = str(v).strip(); return s or None
def txt(v):
    if v is None or v is pd.NA or (isinstance(v, float) and math.isnan(v)): return ''
    s = str(v).strip(); return '' if s.lower() in ('nan', 'none', '<na>') else s
def fmt_mat(m):
    m = txt(m); return m

year = None
tiles = collections.defaultdict(list)
get = lambda r, k: r.get(k)
for r in df.to_dict('records'):
    lo, la = r['lon'], r['lat']
    if not (math.isfinite(lo) and math.isfinite(la)): continue
    if year is None and num(get(r, 'anrole')): year = num(get(r, 'anrole'))
    row = [lo, la, txt(get(r, 'adresse')), txt(get(r, 'rl0105a')), num(get(r, 'rl0302a')), num(get(r, 'rl0402a')), num(get(r, 'rl0403a')),
           num(get(r, 'rl0404a')), num(get(r, 'rl0405a')), num(get(r, 'rl0307a')), txt(get(r, 'rl0307b')), num(get(r, 'rl0311a')),
           fmt_mat(get(r, 'mat18')), txt(get(r, 'code_mun')), txt(get(r, 'dat_cond_mrche'))[:10], txt(get(r, 'lot'))]
    tiles[(math.floor(lo / TILE), math.floor(la / TILE))].append(row)

FIELDS = ['lon', 'lat', 'adresse', 'cubf', 'superficie', 'valeur_terrain', 'valeur_batiment', 'valeur_immeuble', 'valeur_anterieure',
          'annee_construction', 'annee_type', 'logements', 'matricule', 'municipalite', 'date_reference', 'lots']
for f in glob.glob(os.path.join(out_dir, '*_*.json')): os.remove(f)
for (ix, iy), rows in tiles.items():
    with open(os.path.join(out_dir, f'{ix}_{iy}.json'), 'w') as fh:
        json.dump(rows, fh, ensure_ascii=False, separators=(',', ':'))
json.dump({'tile': TILE, 'fields': FIELDS, 'year': year, 'source': os.path.basename(src), 'units': int(sum(len(v) for v in tiles.values())),
           'tiles': len(tiles), 'with_values': int(df['rl0404a'].notna().sum()) if 'rl0404a' in df else 0},
          open(os.path.join(out_dir, 'meta.json'), 'w'), ensure_ascii=False)
print('Tuiles :', len(tiles), flush=True)
