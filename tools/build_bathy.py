"""Isobathes et fosses des lacs du Québec (GBLQ, MELCCFP, CC BY 4.0) -> tuiles JSON compactes pour Groma.

Tuile = carré de 0,05° : data/bathy/{ix}_{iy}.json, ix = floor(lon/0.05), iy = floor(lat/0.05)
{"l": [[prof, x0, y0, dx1, dy1, ...], ...],   # isobathes, coordonnées entières en 1e-5° depuis le coin SO
 "p": [[prof, x, y], ...]}                      # fosses (profondeur max)
"""
import sys, os, json, math, time
import numpy as np, pyogrio, geopandas as gpd
from shapely import clip_by_rect, simplify, get_parts
from shapely.geometry import LineString, MultiLineString

src, out = sys.argv[1], sys.argv[2]
G = 0.05; Q = 1e5
gpkgs = [os.path.join(r, f) for r, _, fs in os.walk(src) for f in fs if f.lower().endswith(('.gpkg', '.gdb')) or r.lower().endswith('.gdb')]
gpkgs = sorted(set(p if p.lower().endswith('.gpkg') else p[:p.lower().index('.gdb') + 4] for p in gpkgs))
print('Sources :', gpkgs)
path = gpkgs[0]
layers = pyogrio.list_layers(path)
print('Couches :', layers.tolist())
for name, _ in layers:
    info = pyogrio.read_info(path, layer=name)
    print(f'  {name}: {info["features"]} entités, {info["geometry_type"]}, champs {list(info["fields"])} types {list(info["dtypes"])}')

def pick_layer(*keys):
    for name, gt in layers:
        if any(k in name.lower() for k in keys): return name
    return None
import pandas as pd
def pick_depth(df):
    cols = [c for c in df.columns if c != 'geometry']
    for keys in (('profondeur',), ('prof',), ('depth',)):
        for c in cols:
            if any(k in c.lower() for k in keys):
                df[c] = pd.to_numeric(df[c].astype(str).str.replace(',', '.'), errors='coerce'); return c
    raise SystemExit(f'Champ de profondeur introuvable parmi {cols}')

tiles = {}
def tile(ix, iy):
    t = tiles.get((ix, iy))
    if t is None: t = tiles[(ix, iy)] = {'l': [], 'p': []}
    return t

iso_name = pick_layer('isobath')
if not iso_name: raise SystemExit('Couche isobathes introuvable')
t0 = time.time()
iso = gpd.read_file(path, layer=iso_name, engine='pyogrio')
dcol = pick_depth(iso)
print(f'Isobathes : {len(iso)} lignes, champ {dcol}, CRS {iso.crs}')
iso = iso[[dcol, 'geometry']].dropna()
iso = iso.to_crs(4326)
iso['geometry'] = simplify(iso.geometry.values, 0.000006, preserve_topology=False)
n_parts = 0
for d, g in zip(iso[dcol].values, iso.geometry.values):
    if g is None or g.is_empty: continue
    d = float(d); d = abs(d)
    dv = int(d) if abs(d - round(d)) < 1e-6 else round(d, 1)
    x0, y0, x1, y1 = g.bounds
    for ix in range(math.floor(x0 / G), math.floor(x1 / G) + 1):
        for iy in range(math.floor(y0 / G), math.floor(y1 / G) + 1):
            c = g if (x0 >= ix * G and x1 <= (ix + 1) * G and y0 >= iy * G and y1 <= (iy + 1) * G) else clip_by_rect(g, ix * G, iy * G, (ix + 1) * G, (iy + 1) * G)
            if c.is_empty: continue
            for part in get_parts(c):
                if part.geom_type != 'LineString' or len(part.coords) < 2: continue
                a = np.round((np.asarray(part.coords)[:, :2] - [ix * G, iy * G]) * Q).astype(np.int64)
                keep = np.ones(len(a), bool); keep[1:] = np.any(a[1:] != a[:-1], axis=1)
                a = a[keep]
                if len(a) < 2: continue
                flat = np.concatenate([a[:1], np.diff(a, axis=0)]).ravel().tolist()
                tile(ix, iy)['l'].append([dv] + flat); n_parts += 1
print(f'  {n_parts} tronçons en {len(tiles)} tuiles ({time.time() - t0:.0f} s)')

fos_name = pick_layer('fosse')
if fos_name:
    fos = gpd.read_file(path, layer=fos_name, engine='pyogrio')
    try: fcol = pick_depth(fos)
    except SystemExit as e: print(e); fcol = None
    if fcol:
        fos = fos[[fcol, 'geometry']].dropna().to_crs(4326)
        for d, g in zip(fos[fcol].values, fos.geometry.values):
            if g is None or g.is_empty: continue
            p = g if g.geom_type == 'Point' else g.representative_point()
            ix, iy = math.floor(p.x / G), math.floor(p.y / G)
            d = abs(float(d))
            tile(ix, iy)['p'].append([round(d, 1), int(round((p.x - ix * G) * Q)), int(round((p.y - iy * G) * Q))])
        print(f'Fosses : {len(fos)} points, champ {fcol}')

os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if f.endswith('.json'): os.remove(os.path.join(out, f))
size = 0
for (ix, iy), t in tiles.items():
    s = json.dumps(t, separators=(',', ':'))
    with open(os.path.join(out, f'{ix}_{iy}.json'), 'w') as fh: fh.write(s)
    size += len(s)
meta = {'grid': G, 'q': Q, 'tiles': sorted(f'{ix}_{iy}' for ix, iy in tiles), 'source': 'Géobase des bathymétries de lac du Québec (GBLQ), MELCCFP, CC BY 4.0', 'built': time.strftime('%Y-%m-%d')}
with open(os.path.join(out, 'meta.json'), 'w') as fh: json.dump(meta, fh, separators=(',', ':'))
print(f'Écrit : {len(tiles)} tuiles, {size / 1e6:.1f} Mo')
