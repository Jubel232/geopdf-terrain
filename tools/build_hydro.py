"""Noms des lacs et rivières pour Groma : toponymes officiels (Commission de toponymie, CC BY 4.0)
+ priorité selon la taille (superficie / longueur tirées des attributs de la GRHQ, MRNF, CC BY 4.0).

Sortie : data/hydro/{ix}_{iy}.json (carrés de 0,1°) = [[nom, lon, lat, genre (0 lac, 1 rivière), zoom minimal], ...]
"""
import sys, os, io, csv, json, math, time, re, urllib.request, urllib.parse, unicodedata

out = sys.argv[2]; src = sys.argv[1]
G = 0.1
raw = open(src, 'rb').read()
for enc in ('utf-8-sig', 'cp1252', 'latin-1'):
    try: txt = raw.decode(enc); break
    except UnicodeDecodeError: pass
dialect = csv.Sniffer().sniff(txt[:20000], delimiters=',;\t|')
rows = list(csv.DictReader(io.StringIO(txt), dialect=dialect))
cols = list(rows[0].keys())
print('Encodage', enc, 'séparateur', repr(dialect.delimiter), len(rows), 'lignes')
print('Colonnes :', cols)
print('Exemple :', rows[0])
norm = lambda s: unicodedata.normalize('NFD', s or '').encode('ascii', 'ignore').decode().lower()
def col(*keys, exclude=()):
    for c in cols:
        n = norm(c)
        if all(k in n for k in keys) and not any(x in n for x in exclude): return c
    return None
c_name = col('toponymeredresse') or col('toponyme', exclude=('id', 'date', 'specif', 'generique')) or col('nom')
c_lat = col('lat'); c_lon = col('long')
c_type = col('type', 'entit') or col('generique') or col('type')
c_id = col('identifiant') or col('id')
print('Champs retenus :', c_name, c_lat, c_lon, c_type, c_id)
from collections import Counter
print('Types fréquents :', Counter(r.get(c_type, '') for r in rows).most_common(60))

LAKE = re.compile(r'^(lac|lacs|etang|etangs|reservoir|partie de reservoir|bassin|lagune|plan d.eau)', re.I)
RIVER = re.compile(r'^(riviere|fleuve)', re.I)
def kind(r):
    t = norm(r.get(c_type, '')); n = norm(r.get(c_name, ''))
    if LAKE.match(t) or (not t and LAKE.match(n)): return 0
    if RIVER.match(t) or (not t and RIVER.match(n)): return 1
    return None
def num(v):
    try: return float(str(v).replace(',', '.'))
    except: return None

# Taille par identifiant de la Commission (attributs GRHQ, sans géométrie)
GRHQ = 'https://servicescarto.mern.gouv.qc.ca/pes/rest/services/Territoire/GRHQ_HR_WMS/MapServer'
def q(layer, params):
    url = f'{GRHQ}/{layer}/query?' + urllib.parse.urlencode({**params, 'f': 'json'})
    for k in range(5):
        try:
            with urllib.request.urlopen(url, timeout=120) as r: j = json.load(r)
            if 'error' in j: raise RuntimeError(j['error'])
            return j
        except Exception as e:
            print('  nouvel essai', k, e); time.sleep(3 + 5 * k)
    raise SystemExit('GRHQ injoignable')
def harvest(layer, where, fields, agg):
    try: mx = q(layer, {'where': '1=1', 'outStatistics': json.dumps([{'statisticType': 'max', 'onStatisticField': 'OBJECTID', 'outStatisticFieldName': 'm'}])})['features'][0]['attributes']['m'] or 0
    except Exception as e: print('  statistique max impossible', repr(e)); mx = 4000000
    print(f'  couche {layer} : OBJECTID max {mx}')
    lo, n, step = 0, 0, 2000
    while lo < mx:
        j = q(layer, {'where': f'({where}) AND OBJECTID > {lo} AND OBJECTID <= {lo + step}', 'outFields': fields, 'returnGeometry': 'false'})
        fs = j.get('features', [])
        if time.time() - t0 > 2400: print('  temps écoulé, arrêt de la lecture'); break
        if j.get('exceededTransferLimit') and step > 250: step //= 2; continue
        for f in fs: agg(f['attributes']); n += 1
        lo += step
        if step < 2000 and not j.get('exceededTransferLimit'): step = min(2000, step * 2)
    print(f'  {n} entités lues')
size = {}
def agg_lake(a):
    i = a.get('ID_COMMI_TOPON'); 
    if i: size[str(i).strip()] = max(size.get(str(i).strip(), 0), a.get('SUP_HA') or 0)
length = {}
def agg_riv(a):
    i = a.get('ID_COMMI_TOPON')
    if i: length[str(i).strip()] = length.get(str(i).strip(), 0) + (a.get('LONGUEUR_M') or 0)
t0 = time.time()
for args in ((1, "ID_COMMI_TOPON IS NOT NULL AND ID_COMMI_TOPON <> ''", 'ID_COMMI_TOPON,SUP_HA', agg_lake),
             (0, "ID_COMMI_TOPON IS NOT NULL AND ID_COMMI_TOPON <> '' AND O_STRAHLER >= 3", 'ID_COMMI_TOPON,LONGUEUR_M', agg_riv)):
    try: harvest(*args)
    except (SystemExit, Exception) as e: print('GRHQ couche', args[0], ':', repr(e))
print(f'GRHQ : {len(size)} plans d\'eau, {len(length)} cours d\'eau ({time.time() - t0:.0f} s)')
ex = list(size.items())[:5]; print('  exemples', ex, list(length.items())[:5]); print('  identifiants CTQ', [r.get(c_id) for r in rows[:5]])

def zmin_lake(ha):
    if ha is None: return 13
    for lim, z in ((20000, 7), (3000, 8), (800, 9), (200, 10), (50, 11), (12, 12), (3, 13)):
        if ha >= lim: return z
    return 14
def zmin_riv(m):
    if m is None: return 12
    km = m / 1000
    for lim, z in ((300, 7), (100, 8), (40, 9), (15, 10), (5, 11), (2, 12)):
        if km >= lim: return z
    return 13
tiles = {}; nl = nr = joined = 0
for r in rows:
    k = kind(r)
    if k is None: continue
    lat, lon = num(r.get(c_lat)), num(r.get(c_lon))
    if lat is None or lon is None or not (40 < lat < 64 and -82 < lon < -55): continue
    i = str(r.get(c_id, '')).strip()
    if k == 0:
        ha = size.get(i); joined += ha is not None; z = zmin_lake(ha); nl += 1
    else:
        m = length.get(i); ha = size.get(i)
        if m is None and ha is not None: m = ha * 1000  # rivière large : superficie (ha) ≈ longueur (m) / 1000 pour ~10 m de large
        joined += m is not None; z = zmin_riv(m); nr += 1
    key = (math.floor(lon / G), math.floor(lat / G))
    tiles.setdefault(key, []).append([r[c_name].strip(), round(lon, 5), round(lat, 5), k, z])
print(f'{nl} lacs, {nr} rivières, {joined} avec taille connue, {len(tiles)} tuiles')
os.makedirs(out, exist_ok=True)
for f in os.listdir(out):
    if f.endswith('.json'): os.remove(os.path.join(out, f))
tot = 0
for (ix, iy), L in tiles.items():
    L.sort(key=lambda a: a[4])
    s = json.dumps(L, ensure_ascii=False, separators=(',', ':'))
    open(os.path.join(out, f'{ix}_{iy}.json'), 'w', encoding='utf-8').write(s); tot += len(s.encode())
low = sorted((e for L in tiles.values() for e in L if e[4] <= 10), key=lambda a: a[4])
open(os.path.join(out, 'low.json'), 'w', encoding='utf-8').write(json.dumps(low, ensure_ascii=False, separators=(',', ':')))
print(f'Vue d\'ensemble : {len(low)} noms (zoom ≤ 10)')
json.dump({'grid': G, 'tiles': sorted(f'{ix}_{iy}' for ix, iy in tiles), 'source': 'Toponymes officiels © Commission de toponymie du Québec; tailles GRHQ © MRNF (CC BY 4.0)', 'built': time.strftime('%Y-%m-%d')},
          open(os.path.join(out, 'meta.json'), 'w'), separators=(',', ':'))
print(f'Écrit : {len(tiles)} tuiles, {tot / 1e6:.1f} Mo')
