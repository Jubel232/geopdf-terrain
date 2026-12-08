// Groma v2 — PDF géoréférencés, fonds de carte, calques, traces, mesure, hors ligne
import * as pdfjsLib from './lib/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';
const PDF_OPTS = { cMapUrl: './lib/cmaps/', cMapPacked: true, standardFontDataUrl: './lib/standard_fonts/' };
const { PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString, PDFArray, PDFDict, PDFRef, PDFBool } = window.PDFLib;

const APP_VERSION = '3.2';
const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180, R2D = 180 / Math.PI;
const DPR = () => Math.min(window.devicePixelRatio || 1, 3);
const IS_IOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const WORLD = 256 * 2 ** 20; // fond de carte : pixels Web Mercator au zoom 20

// ============================================================ Stockage (IndexedDB)
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('geopdf-terrain', 3);
  r.onupgradeneeded = (ev) => {
    const db = r.result, t = r.transaction;
    if (ev.oldVersion < 1) {
      db.createObjectStore('maps', { keyPath: 'id' });
      db.createObjectStore('files', { keyPath: 'id' });
    }
    if (ev.oldVersion < 2) {
      db.createObjectStore('layers', { keyPath: 'id' });
      db.createObjectStore('feats', { keyPath: 'id' }).createIndex('layerId', 'layerId');
      db.createObjectStore('tiles', { keyPath: 'k' });
      db.createObjectStore('zones', { keyPath: 'id' });
      if (db.objectStoreNames.contains('features')) {
        // Migration v1 : points et traces -> calque « Importé (v1) »
        const old = t.objectStore('features').getAll();
        old.onsuccess = () => {
          const rows = old.result || [];
          if (rows.length) {
            const lid = 'v1-' + Date.now();
            t.objectStore('layers').put({ id: lid, name: 'Importé (v1)', color: '#e07b00', visible: true, created: Date.now() });
            for (const f of rows) {
              const coords = f.type === 'wpt' ? [[f.lon, f.lat, f.alt ?? null, f.t]] : (f.pts || []);
              t.objectStore('feats').put({ id: f.id, layerId: lid, geom: f.type === 'wpt' ? 'point' : 'line', coords, name: f.name, note: '', t: f.t, acc: f.acc ?? null, track: f.type === 'trk' });
            }
          }
          db.deleteObjectStore('features');
        };
      }
    }
    if (ev.oldVersion < 3) db.createObjectStore('vcache', { keyPath: 'id' });
  };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
function tx(store, mode, fn) {
  return dbp.then(db => new Promise((res, rej) => {
    const t = db.transaction(store, mode); const s = t.objectStore(store);
    let out; const req = fn(s); if (req) req.onsuccess = () => { out = req.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  }));
}
const dbPut = (st, v) => tx(st, 'readwrite', s => s.put(v));
const dbGet = (st, k) => tx(st, 'readonly', s => s.get(k));
const dbAll = (st) => tx(st, 'readonly', s => s.getAll());
const dbDel = (st, k) => tx(st, 'readwrite', s => s.delete(k));
const dbCount = (st) => tx(st, 'readonly', s => s.count());
const dbClear = (st) => tx(st, 'readwrite', s => s.clear());
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

const settings = Object.assign({ fmt: 'dd', decl: 0, rot: true, labels: true, cache: true, base: 'osm', overlays: [], activeLayer: null, underPdf: false, pdfOpacity: 1, panelMin: false, showZones: true, theme: 'light' },
  JSON.parse(localStorage.getItem('gpt-settings') || '{}'));
const saveSettings = () => localStorage.setItem('gpt-settings', JSON.stringify(settings));
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && darkMQ.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1c1f24' : '#ffffff');
}
darkMQ.addEventListener?.('change', applyTheme); applyTheme();

// ============================================================ Icônes (traits fins, monochromes)
const IC = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  locate: '<circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3"/>',
  heading: '<path d="M12 3.5l6.5 16.5-6.5-3.8-6.5 3.8z"/>',
  record: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3.6" fill="currentColor" stroke="none"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" stroke="none"/>',
  layers: '<path d="M12 3.5l8.5 4.8-8.5 4.8-8.5-4.8z"/><path d="M3.5 12.2l8.5 4.8 8.5-4.8"/><path d="M3.5 16l8.5 4.8 8.5-4.8"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  pin: '<path d="M12 21s-6-5.6-6-10.6a6 6 0 0 1 12 0C18 15.4 12 21 12 21z"/><circle cx="12" cy="10.4" r="2.1"/>',
  cross: '<path d="M12 3v6.5M12 14.5V21M3 12h6.5M14.5 12H21"/><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>',
  line: '<path d="M4.5 18l5-7 4.5 3.5 5.5-8.5"/><circle cx="4.5" cy="18" r="1.4" fill="currentColor"/><circle cx="19.5" cy="6" r="1.4" fill="currentColor"/>',
  polygon: '<path d="M12 3.5l8 6-3 10.5H7L4 9.5z"/>',
  ruler: '<path d="M3.5 16.5L16.5 3.5l4 4-13 13z"/><path d="M7.5 12.5l2 2M10.5 9.5l2 2M13.5 6.5l2 2"/>',
  undo: '<path d="M9 6L4 11l5 5"/><path d="M4 11h10.5a5 5 0 0 1 0 10H12"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  trash: '<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7"/><path d="M10.2 10.5v6M13.8 10.5v6"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 20h14"/>',
  share: '<path d="M12 14V4M8 8l4-4 4 4"/><path d="M6 11v8.5h12V11"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  style: '<path d="M14.5 4.5l5 5-8.5 8.5-5-5z"/><path d="M6 13l-2 7 7-2"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M5.6 18.4l1.8-1.8M16.6 7.4l1.8-1.8"/>',
  map: '<path d="M3.5 6.5l5.5-2 6 2 5.5-2v13l-5.5 2-6-2-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.8 3.2 2.8 13.8 0 17M12 3.5c-2.8 3.2-2.8 13.8 0 17"/>',
  frame: '<path d="M4 8.5V4h4.5M15.5 4H20v4.5M20 15.5V20h-4.5M8.5 20H4v-4.5"/>',
  chevD: '<path d="M6 9.5l6 6 6-6"/>',
  chevU: '<path d="M6 14.5l6-6 6 6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6"/><path d="M15 15l5 5"/>',
  link: '<path d="M10 14l4-4"/><path d="M8.5 11.5l-2 2a3.2 3.2 0 0 0 4.5 4.5l2-2M15.5 12.5l2-2A3.2 3.2 0 0 0 13 6l-2 2"/>',
  addto: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M12 8v8M8 12h8"/>',
};
const icon = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${IC[n] || ''}</svg>`;
function fillIcons(root = document) {
  for (const el of root.querySelectorAll('[data-i]')) { if (el.dataset.done) continue; el.insertAdjacentHTML('afterbegin', icon(el.dataset.i)); el.dataset.done = 1; }
}
function setIcon(el, n) { el.dataset.i = n; el.querySelector('svg.i')?.remove(); delete el.dataset.done; fillIcons(el.parentElement); }
fillIcons();
// ============================================================ Systèmes de coordonnées
let EPSG = null;
async function epsgLookup(code) {
  if (!EPSG) EPSG = await (await fetch('./lib/epsg.json')).json();
  return EPSG[String(code)] || null; // [nom, proj4]
}
function sanitizeDef(def) {
  if (!def.startsWith('+')) return def; // WKT
  def = def.replace(/\s*\+nadgrids=\S+/g, '').replace(/\s*\+type=crs/g, '');
  // Certaines définitions EPSG ont les rotations du towgs84 en radians : on les remet en secondes d'arc
  def = def.replace(/\+towgs84=([^\s]+)/, (m, v) => {
    const p = v.split(',').map(Number);
    if (p.length === 7) for (let i = 3; i < 6; i++) if (p[i] !== 0 && Math.abs(p[i]) < 1e-4) p[i] = p[i] * R2D * 3600;
    return '+towgs84=' + p.join(',');
  });
  return def;
}
function geogOf(def) {
  if (!def.startsWith('+')) return 'WGS84';
  const keep = def.split(/\s+/).filter(t => /^\+(ellps|a|b|rf|datum|towgs84|pm)=/.test(t));
  return ['+proj=longlat', ...keep, '+no_defs'].join(' ');
}
const wktName = (w) => (w && (w.match(/^\s*\w+\s*\[\s*"([^"]+)"/) || [])[1]) || null;
async function resolveCRS({ epsg, wkt, def, name }) {
  let code = epsg ? parseInt(epsg, 10) : null;
  if (!code && wkt) { const m = wkt.match(/AUTHORITY\s*\[\s*"EPSG"\s*,\s*"?(\d+)"?\s*\]\s*\]\s*\)?\s*$/i); if (m) code = +m[1]; }
  let nm = name || null, d = def || null;
  if (!d && code) { const e = await epsgLookup(code); if (e) { d = e[1]; nm = nm || e[0]; } }
  if (!d && wkt) { d = wkt.trim().replace(/^\(|\)$/g, ''); nm = nm || wktName(wkt); }
  if (!d) throw new Error('Système de coordonnées non reconnu');
  d = sanitizeDef(d);
  proj4('WGS84', d).forward([-73, 45]); // validation
  return { code, name: nm || (code ? 'EPSG:' + code : 'CRS'), def: d, geogDef: geogOf(d) };
}
const isGeographic = (def) => /\+proj=longlat/.test(def) || /^\s*GEOGCS/i.test(def);

// ============================================================ Lecture du géoréférencement PDF
function makeReader(doc) {
  const L = (o) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const V = (o) => {
    o = L(o); if (o == null) return undefined;
    if (o instanceof PDFNumber) return o.asNumber();
    if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText();
    if (o instanceof PDFName) return o.decodeText();
    if (o instanceof PDFArray) return o.asArray().map(V);
    if (PDFBool && o instanceof PDFBool) return o.asBoolean();
    return o;
  };
  const G = (dict, key) => (dict instanceof PDFDict ? V(dict.get(PDFName.of(key))) : undefined);
  return { L, V, G };
}
const num = (x) => (typeof x === 'string' ? parseFloat(x) : x);

async function extractGeoref(buf) {
  const doc = await PDFDocument.load(buf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const R = makeReader(doc);
  const pages = doc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const node = pages[i].node;
    try {
      const vp = R.G(node, 'VP');
      if (Array.isArray(vp)) { const g = await parseVP(vp, R); if (g) { g.page = i + 1; return g; } }
    } catch (e) { console.warn('VP', e); }
    try {
      const lgi = R.G(node, 'LGIDict');
      if (lgi) { const g = await parseLGI(lgi, R); if (g) { g.page = i + 1; return g; } }
    } catch (e) { console.warn('LGIDict', e); }
  }
  return null;
}

// Norme ISO 32000 (Adobe) : /VP > /Measure /GEO
async function parseVP(vps, R) {
  let best = null;
  for (const vd of vps) {
    if (!(vd instanceof PDFDict)) continue;
    const bbox = R.G(vd, 'BBox'); const m = R.G(vd, 'Measure');
    if (!bbox || !(m instanceof PDFDict)) continue;
    const sub = R.G(m, 'Subtype'); if (sub && sub !== 'GEO') continue;
    const b = bbox.map(num);
    const area = Math.abs((b[2] - b[0]) * (b[3] - b[1]));
    if (!best || area > best.area) best = { b, m, area };
  }
  if (!best) return null;
  const { b, m } = best;
  const gpts = (R.G(m, 'GPTS') || []).map(num);
  const bounds = (R.G(m, 'Bounds') || [0, 0, 0, 1, 1, 1, 1, 0]).map(num);
  const lpts = (R.G(m, 'LPTS') || bounds).map(num);
  const gcs = R.G(m, 'GCS');
  const crs = await resolveCRS({ epsg: R.G(gcs, 'EPSG'), wkt: R.G(gcs, 'WKT') });
  const x1 = Math.min(b[0], b[2]), x2 = Math.max(b[0], b[2]), y1 = Math.min(b[1], b[3]), y2 = Math.max(b[1], b[3]);
  const toProj = proj4(crs.geogDef, crs.def);
  const src = [], dst = [];
  const n = Math.min(gpts.length, lpts.length) >> 1;
  for (let i = 0; i < n; i++) {
    const lat = gpts[2 * i], lon = gpts[2 * i + 1];
    src.push(toProj.forward([lon, lat]));
    dst.push([x1 + lpts[2 * i] * (x2 - x1), y1 + lpts[2 * i + 1] * (y2 - y1)]);
  }
  const M = fitAffine(src, dst);
  const neat = [];
  for (let i = 0; i + 1 < bounds.length; i += 2) neat.push([x1 + bounds[i] * (x2 - x1), y1 + bounds[i + 1] * (y2 - y1)]);
  return { kind: 'ISO 32000', crs, M, neat };
}

// Ancien format OGC Best Practice / TerraGo : /LGIDict (prise en charge partielle)
async function parseLGI(o, R) {
  const dicts = Array.isArray(o) ? o : [o];
  for (const d of dicts) {
    if (!(d instanceof PDFDict)) continue;
    const pj = R.G(d, 'Projection'); if (!(pj instanceof PDFDict)) continue;
    const def = lgiProjDef(pj, R);
    const crs = await resolveCRS({ def, name: 'LGI ' + (R.G(pj, 'ProjectionType') || '') });
    const src = [], dst = [];
    const reg = R.G(d, 'Registration');
    const ctm = R.G(d, 'CTM');
    if (Array.isArray(reg) && reg.length >= 3) {
      for (const r of reg) { const v = r.map(num); dst.push([v[0], v[1]]); src.push([v[2], v[3]]); }
    } else if (Array.isArray(ctm) && ctm.length === 6) {
      const c = ctm.map(num);
      for (const [x, y] of [[0, 0], [1000, 0], [0, 1000], [1000, 1000]]) { dst.push([x, y]); src.push([c[0] * x + c[2] * y + c[4], c[1] * x + c[3] * y + c[5]]); }
    } else continue;
    if (isGeographic(def) && src.every(p => Math.abs(p[0]) <= Math.PI * 1.01 && Math.abs(p[1]) <= Math.PI / 2)) src.forEach(p => { p[0] *= R2D; p[1] *= R2D; });
    const M = fitAffine(src, dst);
    const nl = (R.G(d, 'Neatline') || []).map(num); const neat = [];
    for (let i = 0; i + 1 < nl.length; i += 2) neat.push([nl[i], nl[i + 1]]);
    return { kind: 'OGC/LGIDict', crs, M, neat };
  }
  return null;
}
function lgiProjDef(pj, R) {
  const t = String(R.G(pj, 'ProjectionType') || '').toUpperCase();
  let dat = R.G(pj, 'Datum'); dat = typeof dat === 'string' ? dat.toUpperCase() : 'WGE';
  const dd = dat.startsWith('NAR') ? '+ellps=GRS80 +towgs84=0,0,0' : dat.startsWith('NAS') ? '+ellps=clrk66 +towgs84=-8,160,176' : '+datum=WGS84';
  const g = (k, def = 0) => num(R.G(pj, k) ?? def);
  switch (t) {
    case 'UT': return `+proj=utm +zone=${g('Zone')} ${String(R.G(pj, 'Hemisphere') || 'N').toUpperCase() === 'S' ? '+south ' : ''}${dd} +units=m`;
    case 'TC': return `+proj=tmerc +lat_0=${g('OriginLatitude')} +lon_0=${g('CentralMeridian')} +k=${g('ScaleFactor', 1)} +x_0=${g('FalseEasting')} +y_0=${g('FalseNorthing')} ${dd} +units=m`;
    case 'LE': return `+proj=lcc +lat_1=${g('StandardParallelOne')} +lat_2=${g('StandardParallelTwo')} +lat_0=${g('OriginLatitude')} +lon_0=${g('CentralMeridian')} +x_0=${g('FalseEasting')} +y_0=${g('FalseNorthing')} ${dd} +units=m`;
    case 'GEOGRAPHIC': case 'GEODETIC': case 'GEO': return `+proj=longlat ${dd}`;
    default: throw new Error('Projection LGI non prise en charge : ' + t);
  }
}

// Ajustement affine par moindres carrés : (E,N) -> (x,y) page PDF
function fitAffine(src, dst) {
  const n = src.length; if (n < 3) throw new Error('Points de calage insuffisants');
  const mE = src.reduce((a, p) => a + p[0], 0) / n, mN = src.reduce((a, p) => a + p[1], 0) / n;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], bx = [0, 0, 0], by = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const r = [1, src[i][0] - mE, src[i][1] - mN];
    for (let j = 0; j < 3; j++) { for (let k = 0; k < 3; k++) A[j][k] += r[j] * r[k]; bx[j] += r[j] * dst[i][0]; by[j] += r[j] * dst[i][1]; }
  }
  const p = solve3(A, bx), q = solve3(A, by);
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const e = src[i][0] - mE, nn = src[i][1] - mN;
    ss += (p[0] + p[1] * e + p[2] * nn - dst[i][0]) ** 2 + (q[0] + q[1] * e + q[2] * nn - dst[i][1]) ** 2;
  }
  return { mE, mN, p, q, rmsPt: Math.sqrt(ss / n) };
}
function solve3(A, b) {
  const det = (m) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const d = det(A); if (Math.abs(d) < 1e-18) throw new Error('Points de calage dégénérés');
  return [0, 1, 2].map(c => det(A.map((row, i) => row.map((v, j) => (j === c ? b[i] : v)))) / d);
}
const affFwd = (M, E, N) => { const e = E - M.mE, n = N - M.mN; return [M.p[0] + M.p[1] * e + M.p[2] * n, M.q[0] + M.q[1] * e + M.q[2] * n]; };
function affInv(M, x, y) {
  const a = M.p[1], b = M.p[2], c = M.q[1], d = M.q[2], det = a * d - b * c;
  const X = x - M.p[0], Y = y - M.q[0];
  return [(d * X - b * Y) / det + M.mE, (-c * X + a * Y) / det + M.mN];
}
function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371008.8, dLat = (lat2 - lat1) * D2R, dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function bearing(lat1, lon1, lat2, lon2) {
  const y = Math.sin((lon2 - lon1) * D2R) * Math.cos(lat2 * D2R);
  const x = Math.cos(lat1 * D2R) * Math.sin(lat2 * D2R) - Math.sin(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.cos((lon2 - lon1) * D2R);
  return (Math.atan2(y, x) * R2D + 360) % 360;
}


// ============================================================ Formatage
const fmtDist = (m) => (m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 1 : 2).replace('.', ',') + ' km' : (m < 10 ? m.toFixed(1).replace('.', ',') : Math.round(m)) + ' m');
const fmtArea = (a) => (a >= 1e6 ? (a / 1e6).toFixed(3).replace('.', ',') + ' km²' : a >= 1e4 ? (a / 1e4).toFixed(2).replace('.', ',') + ' ha' : Math.round(a) + ' m²');
function fmtDMS(v, pos, neg) {
  const s = v < 0 ? neg : pos; v = Math.abs(v);
  let d = Math.floor(v), m = Math.floor((v - d) * 60), sec = ((v - d) * 60 - m) * 60;
  if (sec >= 59.995) { sec = 0; m++; } if (m >= 60) { m = 0; d++; }
  return `${d}°${String(m).padStart(2, '0')}′${sec.toFixed(2).padStart(5, '0').replace('.', ',')}″${s}`;
}
const grp = (v, d) => v.toFixed(d).replace(/\B(?=(\d{3})+(?!\d))/g, ' ').replace('.', ',');
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Système projeté d'affichage : celui du PDF s'il est projeté, sinon MTM NAD83(CSRS) (ou UTM hors Québec)
const projCache = new Map();
function autoProj(lon) {
  const n = Math.round((-lon - 49.5) / 3);
  let key, name, def;
  if (lon <= -57 && lon >= -81 && n >= 3 && n <= 10) {
    key = 'mtm' + n; name = `NAD83(CSRS) MTM ${n}`;
    def = `+proj=tmerc +lat_0=0 +lon_0=${-(49.5 + 3 * n)} +k=0.9999 +x_0=304800 +y_0=0 +ellps=GRS80 +towgs84=-0.991,1.9072,0.5129,-0.02579,-0.00965,-0.01166,0 +units=m +no_defs`;
  } else {
    const z = Math.floor((lon + 180) / 6) + 1;
    key = 'utm' + z; name = `WGS84 UTM ${z}N`; def = `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`;
  }
  if (!projCache.has(key)) projCache.set(key, { name, conv: proj4('WGS84', def) });
  return projCache.get(key);
}
function dispProj(lon) {
  if (G && !isGeographic(G.crs.def)) return { name: G.crs.name, conv: G.wgsToProj };
  return autoProj(lon);
}
function fmtCoord(lon, lat, withName) {
  if (settings.fmt === 'proj') {
    const p = dispProj(lon); const [E, N] = p.conv.forward([lon, lat]);
    return `E ${grp(E, 1)}  N ${grp(N, 1)}` + (withName ? ` · ${p.name}` : '');
  }
  if (settings.fmt === 'dms') return `${fmtDMS(lat, 'N', 'S')} ${fmtDMS(lon, 'E', 'O')}`;
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}
function fmtCoordFull(lon, lat) {
  const p = dispProj(lon); const [E, N] = p.conv.forward([lon, lat]);
  return `${lat.toFixed(7)}, ${lon.toFixed(7)}<br>${fmtDMS(lat, 'N', 'S')} ${fmtDMS(lon, 'E', 'O')}<br>E ${grp(E, 2)}  N ${grp(N, 2)} · ${escapeHtml(p.name)}`;
}
function lineLen(c) { let s = 0; for (let i = 1; i < c.length; i++) s += haversine(c[i - 1][1], c[i - 1][0], c[i][1], c[i][0]); return s; }
function polyArea(c) { // aire sphérique (m²)
  if (c.length < 3) return 0; const R = 6371008.8; let s = 0;
  for (let i = 0; i < c.length; i++) { const p1 = c[i], p2 = c[(i + 1) % c.length]; s += (p2[0] - p1[0]) * D2R * (2 + Math.sin(p1[1] * D2R) + Math.sin(p2[1] * D2R)); }
  return Math.abs(s * R * R / 2);
}

// ============================================================ UI générale
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function busy(on, txt) { $('busy').classList.toggle('hidden', !on); if (txt) $('busyText').textContent = txt; }
function updateNet() { const p = $('netState'); p.textContent = navigator.onLine ? 'En ligne' : 'Hors ligne'; p.classList.toggle('off', !navigator.onLine); }
addEventListener('online', updateNet); addEventListener('offline', updateNet); updateNet();

// Formulaire modal générique -> Promise<{action, values}|null>
const PALETTE = ['#c62828', '#e65100', '#f9a825', '#2e7d32', '#00897b', '#1565c0', '#5e35b1', '#ad1457', '#6d4c41', '#37474f', '#000000', '#ffffff'];
function form({ title, fields = [], buttons = [{ label: 'OK', value: 'ok', cls: 'pri' }], html = '', onChange = null }) {
  return new Promise((resolve) => {
    $('mTitle').textContent = title; const body = $('mBody'); body.innerHTML = html;
    const read = () => {
      const values = {};
      for (const w of body.querySelectorAll('[data-id]')) {
        const inp = w.querySelector('input,select,textarea');
        values[w.dataset.id] = inp.type === 'checkbox' ? inp.checked : inp.value;
      }
      return values;
    };
    for (const f of fields) {
      const w = document.createElement('label');
      if (f.type === 'check') {
        w.className = 'chkl'; w.innerHTML = `<input type="checkbox" ${f.value ? 'checked' : ''} ${f.disabled ? 'disabled' : ''}> <span></span>`;
        w.querySelector('span').textContent = f.label;
      } else {
        w.className = 'fld'; w.append(f.label);
        let el;
        if (f.type === 'select') { el = document.createElement('select'); for (const [v, l] of f.options) { const o = document.createElement('option'); o.value = v; o.textContent = l; el.appendChild(o); } el.value = f.value ?? ''; }
        else if (f.type === 'textarea') { el = document.createElement('textarea'); el.value = f.value ?? ''; }
        else if (f.type === 'color') {
          el = document.createElement('input'); el.type = 'hidden'; el.value = f.value || PALETTE[0];
          const sw = document.createElement('div'); sw.className = 'swatches';
          const custom = document.createElement('input'); custom.type = 'color'; custom.value = el.value; custom.title = 'Autre couleur';
          const mark = () => sw.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.c.toLowerCase() === el.value.toLowerCase()));
          for (const c of PALETTE) { const b = document.createElement('button'); b.type = 'button'; b.dataset.c = c; b.style.background = c; b.onclick = (e) => { e.preventDefault(); el.value = c; custom.value = c; mark(); body.onchange?.(); }; sw.appendChild(b); }
          custom.oninput = (e) => { e.stopPropagation(); el.value = custom.value; mark(); body.onchange?.(); };
          sw.appendChild(custom); w.appendChild(el); w.appendChild(sw); mark();
          w.dataset.id = f.id; body.appendChild(w); continue;
        }
        else { el = document.createElement('input'); el.type = 'text'; el.value = f.value ?? ''; if (f.placeholder) el.placeholder = f.placeholder; }
        w.appendChild(el);
      }
      w.dataset.id = f.id; body.appendChild(w);
    }
    const h = onChange ? () => onChange(read(), body) : null; body.onchange = h; body.oninput = h; if (h) setTimeout(h, 0);
    const bb = $('mBtns'); bb.innerHTML = '';
    const close = (action) => { const values = read(); $('modal').classList.add('hidden'); resolve(action ? { action, values } : null); };
    for (const b of [...buttons, { label: 'Annuler', value: null }]) {
      const el = document.createElement('button'); el.innerHTML = (b.icon ? icon(b.icon) : '') + escapeHtml(b.label); if (b.cls) el.className = b.cls;
      el.onclick = () => close(b.value); bb.appendChild(el);
    }
    $('modal').classList.remove('hidden');
  });
}
const confirmBox = async (msg, yes = 'Supprimer') => !!(await form({ title: msg, buttons: [{ label: yes, value: 'ok', cls: 'danger', icon: yes === 'Supprimer' ? 'trash' : null }] }));

// ============================================================ Sources de tuiles (fonds et superpositions)
const CAD_URL = 'https://geo.environnement.gouv.qc.ca/donnees/rest/services/Reference/Cadastre_allege/MapServer';
const GEOD_URL = 'https://servicescarto.mern.gouv.qc.ca/pes/rest/services/Territoire/RESEAU_GEODESIQUE_WMS/MapServer';
const TRQ_URL = 'https://servicescarto.mffp.gouv.qc.ca/pes/rest/services/Territoire/TRQ_WMS/MapServer';
const QC_WMTS = 'https://servicesmatriciels.mern.gouv.qc.ca/erdas-iws/ogc/wmts';
const SOURCES = {
  osm: { short: 'OSM', zc: '#6d4c41', name: 'OpenStreetMap', group: 'Rues et sentiers', kind: 'base', zmin: 0, zmax: 19, dl: false,
    attr: '© contributeurs OpenStreetMap', urls: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'] },
  esri: { short: 'Satellite', zc: '#5e35b1', name: 'Satellite (Esri World Imagery)', group: 'Satellite', kind: 'base', zmin: 0, zmax: 19, dl: false,
    attr: 'Imagerie © Esri, Maxar, Earthstar Geographics', urls: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'] },
  orthoqc: { short: 'Ortho QC', zc: '#00897b', name: 'Orthophotos du Québec', group: 'Satellite', kind: 'base', zmin: 5, zmax: 19, dl: true,
    attr: '© Gouvernement du Québec (CC BY 4.0)', urls: [QC_WMTS + '/Imagerie_Continue/Imagerie_GQ/default/GoogleMapsCompatibleExt2:epsg:3857/{z}/{y}/{x}.jpg'] },
  bdtq: { short: 'Topo QC', zc: '#e65100', name: 'Topo Québec 1:20 000 (BDTQ)', group: 'Topographique', kind: 'base', zmin: 5, zmax: 17, dl: true,
    attr: '© Gouvernement du Québec (CC BY 4.0)', urls: [QC_WMTS + '/Cartes_Images/BDTQ-20K/default/GoogleMapsCompatibleExt2:epsg:3857/{z}/{y}/{x}.jpg'] },
  otm: { short: 'OpenTopoMap', zc: '#795548', name: 'OpenTopoMap', group: 'Topographique', kind: 'base', zmin: 0, zmax: 17, dl: false,
    attr: '© OpenStreetMap, SRTM · style © OpenTopoMap (CC BY-SA)', urls: ['https://tile.opentopomap.org/{z}/{x}/{y}.png'] },
  cbct: { short: 'Canada', zc: '#1565c0', name: 'Carte de base du Canada (RNCan)', group: 'Topographique', kind: 'base', zmin: 2, zmax: 17, dl: true,
    attr: '© Ressources naturelles Canada (Licence du gouvernement ouvert)',
    urls: ['https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBMT_CBCT_GEOM_3857/MapServer/tile/{z}/{y}/{x}',
           'https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBCT_TXT_3857/MapServer/tile/{z}/{y}/{x}'] },
  cadastre: { short: 'Cadastre', zc: '#c62828', name: 'Cadastre du Québec (lots)', kind: 'overlay', zmin: 15, zmax: 20, dlMax: 18, dl: true, query: true, kv: '2',
    attr: 'Cadastre © Gouvernement du Québec', export: CAD_URL,
    dyn: [{ id: 0, source: { type: 'mapLayer', mapLayerId: 0 }, drawingInfo: { showLabels: false, renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSNull', outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [198, 40, 40, 255], width: 1.1 } } } } }] },
  cadl: { short: 'Nos de lots', name: 'Numéros de lots', kind: 'aux', hidden: true, zmin: 16, zmax: 16, dl: false, vector: true, urls: [''], vurl: (z, x, y) => cadlUrl(z, x, y) },
  trq: { short: 'Zecs/Sépaq', zc: '#6a1b9a', name: 'Zecs, réserves fauniques et parcs', kind: 'overlay', zmin: 5, zmax: 11, dlMax: 11, printMax: 11, dl: true, query: true, vector: true,
    attr: 'Territoires récréatifs © Gouvernement du Québec (CC BY 4.0)', urls: [''] },
  geod: { short: 'Géodésie', zc: '#2e7d32', name: 'Points géodésiques du Québec', kind: 'overlay', zmin: 11, zmax: 20, dlMax: 17, printMax: 15, dl: true, query: true,
    attr: 'Réseau géodésique © Gouvernement du Québec (CC BY 4.0)', export: GEOD_URL, layers: 'show:0,1,2,3,4,5,6,7,8' },
};
const nUrls = (S) => (S.export ? 1 : S.urls.length);
const tLon = (x, n) => (x / n) * 360 - 180;
const tLat = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * R2D;
function tileUrl(S, i, z, x, y) {
  if (S.vector) return S.vurl ? S.vurl(z, x, y) : trqUrl(z, x, y);
  if (S.export) {
    const R = 20037508.342789244, size = (2 * R) / 2 ** z;
    const minx = -R + x * size, maxy = R - y * size;
    return `${S.export}/export?bbox=${minx},${maxy - size},${minx + size},${maxy}&bboxSR=3857&imageSR=3857&size=256,256&format=png32&transparent=true&dpi=96${S.layers ? '&layers=' + S.layers : ''}${S.dyn ? '&dynamicLayers=' + encodeURIComponent(JSON.stringify(S.dyn)) : ''}&f=image`;
  }
  return S.urls[i].replace('{z}', z).replace('{x}', x).replace('{y}', y);
}
function lonLatToTile(lon, lat, z) {
  const n = 2 ** z, s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R);
  return [Math.floor(((lon + 180) / 360) * n), Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n)];
}
function tileRange(b, z) {
  const n = 2 ** z;
  const [x0, y0] = lonLatToTile(b.w, b.n, z), [x1, y1] = lonLatToTile(b.e, b.s, z);
  return { x0: Math.max(0, x0), y0: Math.max(0, y0), x1: Math.min(n - 1, x1), y1: Math.min(n - 1, y1) };
}

// Cache mémoire + chargement (IndexedDB d'abord, puis réseau)
const tcache = new Map(); let tq = [], tInflight = 0;
const tkey = (id, i, z, x, y) => `${id}${SOURCES[id]?.kv || ''}:${i}/${z}/${x}/${y}`;
function getTile(id, i, z, x, y, load = true) {
  const k = tkey(id, i, z, x, y);
  let e = tcache.get(k);
  if (e) { e.t = performance.now(); return e; }
  if (!load) return null;
  e = { st: 'load', t: performance.now() }; tcache.set(k, e);
  tq.push({ e, k, id, i, z, x, y }); if (tq.length > 160) { const d = tq.shift(); tcache.delete(d.k); }
  pumpTiles(); pruneTiles();
  return e;
}
function pruneTiles() {
  if (tcache.size < 450) return;
  const arr = [...tcache.entries()].filter(([, e]) => e.st !== 'load').sort((a, b) => a[1].t - b[1].t);
  for (const [k, e] of arr.slice(0, tcache.size - 350)) { try { e.img?.close?.(); } catch {} tcache.delete(k); }
}
function pumpTiles() {
  while (tInflight < 6 && tq.length) { const j = tq.pop(); tInflight++; loadTile(j).finally(() => { tInflight--; pumpTiles(); requestDraw(); }); }
}
// Contours seulement : garde les pixels où la couleur change (limites, étiquettes), remplissage très léger ailleurs
async function outlineBitmap(blob, fillAlpha = 0.16) {
  const bm = await createImageBitmap(blob); const w = bm.width, h = bm.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(bm, 0, 0); bm.close?.();
  const im = x.getImageData(0, 0, w, h), d = im.data, o = new Uint8ClampedArray(d);
  const diff = (i, j) => Math.abs(d[i] - d[j]) + Math.abs(d[i + 1] - d[j + 1]) + Math.abs(d[i + 2] - d[j + 2]) + Math.abs(d[i + 3] - d[j + 3]) > 40;
  for (let y = 0; y < h; y++) for (let X = 0; X < w; X++) {
    const i = (y * w + X) * 4; if (!d[i + 3]) continue;
    const edge = (X > 0 && diff(i, i - 4)) || (X < w - 1 && diff(i, i + 4)) || (y > 0 && diff(i, i - 4 * w)) || (y < h - 1 && diff(i, i + 4 * w));
    if (!edge) o[i + 3] = d[i + 3] * fillAlpha;
  }
  return createImageBitmap(new ImageData(o, w, h));
}
const loadImg = (url) => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
async function loadTile({ e, k, id, i, z, x, y }) {
  const S = SOURCES[id];
  try {
    let blob = (await dbGet('tiles', k))?.blob;
    if (!blob && S.local) { e.st = 'none'; return; }
    if (!blob && navigator.onLine) {
      const url = tileUrl(S, i, z, x, y);
      if (!S.noCors) {
        try {
          const r = await fetch(url, { mode: 'cors' });
          if (r.ok) { blob = await r.blob(); if (settings.cache && blob.size > 0) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {}); }
          else { e.st = 'none'; return; }
        } catch { S.noCors = true; }
      }
      if (!blob && S.noCors) { e.img = await loadImg(url); e.st = 'ok'; return; }
    }
    if (blob) { e.img = S.outline ? await outlineBitmap(blob) : await createImageBitmap(blob); e.st = 'ok'; } else e.st = 'none';
  } catch { e.st = 'err'; }
}

// ============================================================ Accueil
let lastFix = null;
async function renderList() {
  const maps = (await dbAll('maps')).sort((a, b) => b.added - a.added);
  const list = $('mapList'); list.innerHTML = '';
  const bc = document.createElement('div'); bc.className = 'card';
  bc.innerHTML = `<div class="ic">${icon('globe')}</div><div class="meta"><div class="name">Carte de base</div><div class="sub">Satellite, OpenStreetMap, topo Québec/Canada, cadastre, points géodésiques · zones hors ligne · création de cartes</div></div>`;
  bc.onclick = () => openBase(); list.appendChild(bc);
  const t = document.createElement('div'); t.className = 'section-t'; t.textContent = 'Mes cartes'; list.appendChild(t);
  if (!maps.length) { const e = document.createElement('div'); e.className = 'empty'; e.textContent = 'Aucune carte PDF. Importe un PDF géoréférencé (GeoPDF ISO 32000 : ArcGIS, QGIS, Global Mapper, GDAL…). Il reste sur le téléphone, utilisable hors réseau.'; list.appendChild(e); }
  for (const m of maps) {
    const el = document.createElement('div'); el.className = 'card';
    let here = '';
    if (m.geo && lastFix && m.kind !== 'tiles') {
      try { const g = buildGeo(m.geo); const p = g.wgsToPage(lastFix.lon, lastFix.lat); if (g.neat.length >= 3 && pointInPoly(p, g.neat)) here = '<span class="badge here">Vous êtes ici</span>'; } catch {}
    }
    el.innerHTML = `<img alt="" src="${m.thumb || ''}"><div class="meta"><div class="name"></div>
      <div class="sub">${(m.size / 1048576).toFixed(1).replace('.', ',')} Mo · ${new Date(m.added).toLocaleDateString('fr-CA')}${m.kind === 'tiles' ? ` · carte perso, zoom ${m.zmin}–${m.zmax}` : ''}</div>
      ${m.geo ? `<span class="badge ok">Géoréférencée · ${escapeHtml(m.geo.crs.name)}</span>` : '<span class="badge no">Non géoréférencée</span>'}${here}</div>
      <button class="ib ren" aria-label="Renommer">${icon('edit')}</button><button class="ib shr" aria-label="Partager">${icon('share')}</button><button class="ib del" aria-label="Supprimer">${icon('trash')}</button>`;
    el.querySelector('.name').textContent = m.name;
    el.addEventListener('click', (e) => { if (!e.target.closest('.ib')) (m.kind === 'tiles' ? openTileMap(m) : openMap(m.id)); });
    el.querySelector('.ren').addEventListener('click', async () => {
      const r = await form({ title: 'Renommer la carte', fields: [{ id: 'name', label: 'Nom', value: m.name }] });
      if (!r || !r.values.name.trim()) return;
      m.name = r.values.name.trim(); await dbPut('maps', m); if (m.kind === 'tiles') registerCustomSource(m); renderList();
    });
    el.querySelector('.shr').addEventListener('click', async () => { if (m.kind === 'tiles') return exportTileMapPdf(m); const f = await dbGet('files', m.id); shareBlob(m.name.replace(/[^\p{L}\p{N} ._-]/gu, '_') + '.pdf', new Blob([f.data], { type: 'application/pdf' })); });
    el.querySelector('.del').addEventListener('click', async () => {
      if (!(await confirmBox(`Supprimer « ${m.name} » ?`))) return;
      await dbDel('maps', m.id); await dbDel('files', m.id); if (m.kind === 'tiles') await dbDelPrefix('tiles', 'cm_' + m.id + ':'); renderList();
    });
    list.appendChild(el);
  }
}
$('fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  for (const f of files) await importFile(f);
  renderList();
});
async function importFile(file) {
  busy(true, `Import de ${file.name}…`);
  try {
    let buf = await file.arrayBuffer();
    if (/\.zip$/i.test(file.name) || file.type === 'application/zip') { const z = await unzipPdf(buf); buf = z.bytes; file = { name: z.name.replace(/^.*\//, '') }; }
    let geo = null, geoErr = null;
    try { geo = await extractGeoref(buf.slice(0)); } catch (e) { geoErr = e.message; }
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)), ...PDF_OPTS }).promise;
    const pageNum = geo?.page || 1;
    const page = await pdf.getPage(pageNum);
    const v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 220 / Math.max(v1.width, v1.height) });
    const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    const id = uid();
    await dbPut('files', { id, data: buf });
    await dbPut('maps', { id, name: file.name.replace(/\.pdf$/i, ''), size: buf.byteLength, added: Date.now(), page: pageNum, numPages: pdf.numPages, geo, thumb: c.toDataURL('image/jpeg', 0.7) });
    pdf.destroy();
    toast(geo ? `Importée : ${geo.crs.name}` : `Importée sans géoréférencement${geoErr ? ' (' + geoErr + ')' : ''}`, 3500);
  } catch (e) { console.error(e); toast('Échec de l\'import : ' + e.message, 4000); }
  finally { busy(false); }
}

// ============================================================ Cadres (PDF ou fond de carte) et vue
let G = null;          // géoréf du PDF ouvert
let cur = null;        // {meta, pdf, page} pour un PDF
let frame = null;      // {type:'pdf'|'base', wgsToBase, baseToWgs}
let frameGen = 0;
let baseVP = null, baseScale = 1, W0 = 0, H0 = 0;
const view = { z: 1, rot: 0, tx: 0, ty: 0 };
let minZ = 0.1, maxZ = 50;
let follow = false, fix = null, heading = null, compassOn = false;

function buildGeo(g) {
  const wgsToProj = proj4('WGS84', g.crs.def);
  return { ...g, wgsToProj,
    wgsToPage(lon, lat) { const [E, N] = wgsToProj.forward([lon, lat]); return affFwd(g.M, E, N); },
    pageToWgs(x, y) { const [E, N] = affInv(g.M, x, y); return wgsToProj.inverse([E, N]); } };
}
function pdfFrame() {
  return { type: 'pdf',
    wgsToBase: (lon, lat) => { const [px, py] = G.wgsToPage(lon, lat); return baseVP.convertToViewportPoint(px, py); },
    baseToWgs: (x, y) => { const [px, py] = baseVP.convertToPdfPoint(x, y); return G.pageToWgs(px, py); } };
}
function mercFrame() {
  return { type: 'base',
    wgsToBase: (lon, lat) => { const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R); return [((lon + 180) / 360) * WORLD, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * WORLD]; },
    baseToWgs: (x, y) => [(x / WORLD) * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / WORLD))) * R2D] };
}
const geoOK = () => !!(frame && (frame.type === 'base' || G));
function b2s(bx, by) { const c = Math.cos(view.rot), s = Math.sin(view.rot); return [view.z * (c * bx - s * by) + view.tx, view.z * (s * bx + c * by) + view.ty]; }
function s2b(sx, sy) { const c = Math.cos(view.rot), s = Math.sin(view.rot), dx = sx - view.tx, dy = sy - view.ty; return [(c * dx + s * dy) / view.z, (-s * dx + c * dy) / view.z]; }
const w2s = (lon, lat) => { const b = frame.wgsToBase(lon, lat); return b2s(b[0], b[1]); };
const s2w = (sx, sy) => { const b = s2b(sx, sy); return frame.baseToWgs(b[0], b[1]); };
function centerPt() {
  const top = $('topBar').getBoundingClientRect().bottom, bot = $('infoPanel').getBoundingClientRect().top;
  return [innerWidth / 2, (top + bot) / 2];
}
function northAngle(lon, lat) { const p0 = w2s(lon, lat), p1 = w2s(lon, lat + 0.0005); return Math.atan2(p1[0] - p0[0], -(p1[1] - p0[1])); }

async function openMap(id) {
  busy(true, 'Ouverture…');
  try {
    const meta = await dbGet('maps', id); const f = await dbGet('files', id);
    if (meta.custom && meta.size > 25 * 1048576) {
      busy(false);
      const r = await form({ title: 'Carte trop lourde', html: `<p>Cette ancienne carte perso (${Math.round(meta.size / 1048576)} Mo) dépasse ce qu'un téléphone peut afficher en PDF. Recrée-la depuis la Carte de base : les nouvelles cartes perso sont stockées en tuiles et s'ouvrent même au détail maximal.</p>`, buttons: [{ label: 'Supprimer cette carte', value: 'del', cls: 'danger', icon: 'trash' }, { label: 'Essayer quand même', value: 'try' }] });
      if (r?.action === 'del') { await dbDel('maps', id); await dbDel('files', id); }
      if (r?.action !== 'try') { renderList(); return; }
      busy(true, 'Ouverture…');
    }
    showMapView(meta.name, false);
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(f.data), ...PDF_OPTS }).promise;
    const page = await pdf.getPage(meta.page || 1);
    cur = { meta, pdf, page };
    G = meta.geo ? buildGeo(meta.geo) : null;
    const v1 = page.getViewport({ scale: 1 });
    const target = IS_IOS ? 4.5e6 : 6e6;
    baseScale = Math.min(Math.sqrt(target / (v1.width * v1.height)), 8000 / Math.max(v1.width, v1.height));
    baseVP = page.getViewport({ scale: baseScale });
    W0 = Math.floor(baseVP.width); H0 = Math.floor(baseVP.height);
    const bc = $('baseCanvas'); bc.width = W0; bc.height = H0; bc.style.width = W0 + 'px'; bc.style.height = H0 + 'px';
    busy(true, 'Rendu de la carte…');
    await page.render({ canvasContext: bc.getContext('2d'), viewport: baseVP }).promise;
    frame = G ? pdfFrame() : { type: 'pdf', wgsToBase: null, baseToWgs: null }; frameGen++;
    resize();
    const [cx, cy] = centerPt(), h = $('infoPanel').getBoundingClientRect().top - $('topBar').getBoundingClientRect().bottom;
    const z = Math.min(innerWidth / W0, h / H0);
    minZ = z * 0.5; maxZ = Math.max(40 / baseScale, z * 4);
    view.z = z; view.rot = 0; view.tx = cx - (W0 * z) / 2; view.ty = cy - (H0 * z) / 2;
    applyView();
    if (!G) toast('Carte non géoréférencée : la position ne peut pas être affichée.', 4000);
    startGps();
  } catch (e) { console.error(e); toast('Erreur : ' + e.message, 4000); closeMap(); }
  finally { busy(false); }
}
function openBase() {
  showMapView('Carte de base', true);
  cur = null; G = null; frame = mercFrame(); frameGen++;
  resize();
  minZ = 2 ** (2 - 20); maxZ = 2 ** (21 - 20);
  const st = JSON.parse(localStorage.getItem('gpt-baseview') || 'null');
  const ll = st ? [st.lon, st.lat] : lastFix ? [lastFix.lon, lastFix.lat] : [-72.5, 47.5];
  const zoom = st ? st.zoom : lastFix ? 15 : 5;
  view.rot = st?.rot || 0; view.z = 2 ** (zoom - 20); view.tx = 0; view.ty = 0;
  centerOn(ll[0], ll[1]);
  startGps();
}
function showMapView(title, isBase) {
  $('home').classList.add('hidden'); $('mapview').classList.remove('hidden');
  $('mapTitle').textContent = title;
  $('viewport').classList.toggle('basemode', isBase);
  $('stage').classList.toggle('hidden', isBase); $('sharpCanvas').classList.toggle('hidden', isBase); $('underCanvas').classList.toggle('hidden', isBase);
  sharpView = null; $('sharpCanvas').style.opacity = 0;
  hidePopup(); $('sheet').classList.add('hidden'); syncPanelH();
}
function closeMap() {
  if (recording) stopTrack();
  cancelEdit();
  saveBaseView();
  if (cur?.pdf) cur.pdf.destroy();
  cur = null; G = null; frame = null; sharpTask?.cancel(); sharpTask = null;
  $('mapview').classList.add('hidden'); $('home').classList.remove('hidden');
  hidePopup(); $('sheet').classList.add('hidden');
  renderList();
}
function saveBaseView() {
  if (frame?.type !== 'base' || frame.baseOverride) return;
  const [cx, cy] = centerPt(); const [lon, lat] = s2w(cx, cy);
  localStorage.setItem('gpt-baseview', JSON.stringify({ lon, lat, zoom: Math.log2(view.z) + 20, rot: view.rot }));
}
$('btnBack').onclick = closeMap;

function resize() {
  const dpr = DPR(), w = innerWidth, h = innerHeight;
  for (const id of ['overlay', 'tileCanvas', 'underCanvas']) { const c = $(id); c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); c.style.width = w + 'px'; c.style.height = h + 'px'; }
  const [cx, cy] = centerPt(); $('cross').style.left = cx + 'px'; $('cross').style.top = cy + 'px';
  sharpView = null; $('sharpCanvas').style.opacity = 0; syncPanelH();
  if (frame) applyView();
}
addEventListener('resize', () => { if (frame) resize(); });

function cssMatrix(k, rot, e, f) { const c = Math.cos(rot) * k, s = Math.sin(rot) * k; return `matrix(${c},${s},${-s},${c},${e},${f})`; }
function applyView() {
  if (frame?.type === 'pdf') {
    $('stage').style.transform = cssMatrix(view.z, view.rot, view.tx, view.ty);
    const op = settings.underPdf && settings.base ? settings.pdfOpacity : 1;
    $('stage').style.opacity = op; $('sharpCanvas').style.opacity = sharpView ? op : 0;
    placeSharp(); scheduleSharp();
  }
  if (frame?.type === 'base') { clearTimeout(applyView._s); applyView._s = setTimeout(saveBaseView, 800); }
  requestDraw();
}
function zoomRotAt(sx, sy, k, dr) {
  const nz = Math.min(maxZ, Math.max(minZ, view.z * k)); k = nz / view.z;
  const c = Math.cos(dr) * k, s = Math.sin(dr) * k, dx = view.tx - sx, dy = view.ty - sy;
  view.tx = sx + c * dx - s * dy; view.ty = sy + s * dx + c * dy; view.z = nz; view.rot = (view.rot + dr) % (2 * Math.PI);
}
function centerOn(lon, lat) { const [sx, sy] = w2s(lon, lat), [cx, cy] = centerPt(); view.tx += cx - sx; view.ty += cy - sy; applyView(); }
function animateRot(target) {
  const start = view.rot; let d = ((target - start) % (2 * Math.PI) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  const [cx, cy] = centerPt(); const t0 = performance.now(); let last = 0;
  const step = (t) => { const p = Math.min(1, (t - t0) / 260), e = 1 - (1 - p) ** 3; zoomRotAt(cx, cy, 1, d * (e - last)); last = e; applyView(); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

// ---- Rendu net du PDF (zone visible), compatible rotation
let sharpTimer = null, sharpTask = null, sharpView = null, sharpGen = 0;
const sharpBuf = document.createElement('canvas');
function scheduleSharp() { clearTimeout(sharpTimer); sharpTimer = setTimeout(renderSharp, 220); }
function placeSharp() {
  if (!sharpView) return;
  const k = view.z / sharpView.z; const [e, f] = b2s(sharpView.bx0, sharpView.by0);
  $('sharpCanvas').style.transform = cssMatrix(k, view.rot, e, f);
}
async function renderSharp() {
  if (!cur || gesture.active || frame?.type !== 'pdf') return;
  const dpr = DPR();
  if (view.z * dpr <= 1.05) { sharpView = null; $('sharpCanvas').style.opacity = 0; return; }
  sharpTask?.cancel();
  const gen = ++sharpGen, v = { ...view };
  const pts = [[0, 0], [innerWidth, 0], [0, innerHeight], [innerWidth, innerHeight]].map(([x, y]) => s2b(x, y));
  let bx0 = Math.max(0, Math.min(...pts.map(p => p[0]))), by0 = Math.max(0, Math.min(...pts.map(p => p[1])));
  let bx1 = Math.min(W0, Math.max(...pts.map(p => p[0]))), by1 = Math.min(H0, Math.max(...pts.map(p => p[1])));
  if (bx1 <= bx0 || by1 <= by0) return;
  const k = v.z * dpr; const w = Math.ceil((bx1 - bx0) * k), h = Math.ceil((by1 - by0) * k);
  if (w * h > 24e6) return;
  sharpBuf.width = w; sharpBuf.height = h;
  const ctx = sharpBuf.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  const vp = cur.page.getViewport({ scale: baseScale * k, offsetX: -bx0 * k, offsetY: -by0 * k });
  sharpTask = cur.page.render({ canvasContext: ctx, viewport: vp });
  try { await sharpTask.promise; } catch { return; }
  if (gen !== sharpGen) return;
  const sc = $('sharpCanvas'); sc.width = w; sc.height = h; sc.style.width = w / dpr + 'px'; sc.style.height = h / dpr + 'px';
  sc.getContext('2d').drawImage(sharpBuf, 0, 0);
  sharpView = { z: v.z, bx0, by0 }; sc.style.opacity = settings.underPdf && settings.base ? settings.pdfOpacity : 1; placeSharp();
}

// ---- Gestes : 1 doigt = déplacer, 2 doigts = zoom + rotation, double-tap = zoom, appui long = coordonnées, tap = sélection
const ptrs = new Map();
const gesture = { active: false, moved: 0, lastTap: 0, press: null, rotAcc: 0, rotOn: false };
const vpEl = $('viewport');
vpEl.addEventListener('pointerdown', (e) => {
  vpEl.setPointerCapture(e.pointerId);
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size === 1) { gesture.moved = 0; gesture.rotAcc = 0; gesture.rotOn = false; }
  gesture.active = true; sharpTask?.cancel(); sharpGen++;
  clearTimeout(gesture.press);
  if (ptrs.size === 1) gesture.press = setTimeout(() => { if (gesture.moved < 10) longPress(e.clientX, e.clientY); }, 550);
  $('addMenu').classList.add('hidden');
});
vpEl.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId); if (!p) return;
  if (ptrs.size === 1) {
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    view.tx += dx; view.ty += dy; gesture.moved += Math.abs(dx) + Math.abs(dy);
  } else {
    const o = [...ptrs.entries()].find(([id]) => id !== e.pointerId)[1];
    const v0x = p.x - o.x, v0y = p.y - o.y, v1x = e.clientX - o.x, v1y = e.clientY - o.y;
    const d0 = Math.hypot(v0x, v0y), d1 = Math.hypot(v1x, v1y);
    let dr = Math.atan2(v1y, v1x) - Math.atan2(v0y, v0x); if (dr > Math.PI) dr -= 2 * Math.PI; if (dr < -Math.PI) dr += 2 * Math.PI;
    const m0 = [(p.x + o.x) / 2, (p.y + o.y) / 2], m1 = [(e.clientX + o.x) / 2, (e.clientY + o.y) / 2];
    let applyR = 0;
    if (settings.rot) {
      if (gesture.rotOn) applyR = dr;
      else { gesture.rotAcc += dr; if (Math.abs(gesture.rotAcc) > 0.17) { gesture.rotOn = true; applyR = gesture.rotAcc; } }
    }
    view.tx += m1[0] - m0[0]; view.ty += m1[1] - m0[1];
    if (d0 > 0) zoomRotAt(m1[0], m1[1], d1 / d0, applyR);
    gesture.moved += 20;
  }
  p.x = e.clientX; p.y = e.clientY;
  if (gesture.moved > 10) { clearTimeout(gesture.press); if (follow) setFollow(false); }
  applyView();
});
function endPtr(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId); clearTimeout(gesture.press);
  if (ptrs.size === 0) {
    gesture.active = false;
    if (gesture.moved < 10 && !gesture.long) {
      const now = Date.now();
      if (now - gesture.lastTap < 300) { zoomRotAt(e.clientX, e.clientY, 2, 0); applyView(); gesture.lastTap = 0; clearTimeout(gesture.tapT); }
      else { gesture.lastTap = now; const x = e.clientX, y = e.clientY; gesture.tapT = setTimeout(() => tapAt(x, y), 280); }
    }
    gesture.long = false;
    scheduleSharp();
  }
}
vpEl.addEventListener('pointerup', endPtr); vpEl.addEventListener('pointercancel', endPtr);
vpEl.addEventListener('wheel', (e) => { e.preventDefault(); zoomRotAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015), 0); applyView(); }, { passive: false });
vpEl.addEventListener('contextmenu', (e) => e.preventDefault());

// ============================================================ GNSS
let watchId = null, gpsErr = '';
function startGps() {
  if (!('geolocation' in navigator)) { gpsErr = 'Géolocalisation non disponible'; return; }
  if (watchId != null) return;
  watchId = navigator.geolocation.watchPosition(onFix, (err) => {
    gpsErr = err.code === 1 ? 'Position refusée (réglages de localisation)' : 'Signal GNSS indisponible…'; requestDraw();
  }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}
function onFix(p) {
  const c = p.coords;
  gpsErr = '';
  fix = { altAcc: c.altitudeAccuracy, lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude, hdg: c.heading, spd: c.speed, t: p.timestamp };
  lastFix = fix;
  if (!frame) return;
  if (G && frame.type === 'pdf') {
    const pg = G.wgsToPage(fix.lon, fix.lat);
    const inside = G.neat.length >= 3 ? pointInPoly(pg, G.neat) : true;
    const ob = $('outBanner');
    if (!inside) {
      const [clon, clat] = G.pageToWgs(...centroid(G.neat));
      ob.textContent = `Hors de la carte · centre à ${fmtDist(haversine(fix.lat, fix.lon, clat, clon))} (${Math.round(bearing(fix.lat, fix.lon, clat, clon))}°)`;
      ob.classList.remove('hidden');
    } else ob.classList.add('hidden');
  } else $('outBanner').classList.add('hidden');
  if (follow && !gesture.active && geoOK()) centerOn(fix.lon, fix.lat);
  if (recording) recordPoint();
  requestDraw();
}
const centroid = (poly) => [poly.reduce((a, p) => a + p[0], 0) / poly.length, poly.reduce((a, p) => a + p[1], 0) / poly.length];
function setFollow(on) { follow = on; $('btnLocate').classList.toggle('on', on); }
$('btnLocate').onclick = () => {
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (!fix) return toast('Position pas encore disponible');
  setFollow(true); if (frame.type === 'base' && view.z < 2 ** (14 - 20)) { const [cx, cy] = centerPt(); zoomRotAt(cx, cy, 2 ** (15 - 20) / view.z, 0); }
  centerOn(fix.lon, fix.lat);
};
$('btnNorth').onclick = () => {
  if (!geoOK()) { animateRot(0); return; }
  const [cx, cy] = centerPt(); const [lon, lat] = s2w(cx, cy);
  animateRot(view.rot - northAngle(lon, lat));
};
function onOrient(e) {
  let h = null;
  if (typeof e.webkitCompassHeading === 'number') h = e.webkitCompassHeading;
  else if (e.absolute && e.alpha != null) h = (360 - e.alpha) % 360;
  if (h == null) return;
  const so = (screen.orientation && screen.orientation.angle) || window.orientation || 0;
  heading = (h + so + Number(settings.decl || 0) + 360) % 360;
  requestDraw();
}
$('btnHeading').onclick = async () => {
  if (compassOn) {
    compassOn = false; heading = null; $('btnHeading').classList.remove('on');
    removeEventListener('deviceorientationabsolute', onOrient); removeEventListener('deviceorientation', onOrient); requestDraw(); return;
  }
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted') return toast('Accès à la boussole refusé');
    }
  } catch { return toast('Boussole indisponible'); }
  compassOn = true; $('btnHeading').classList.add('on');
  if ('ondeviceorientationabsolute' in window) addEventListener('deviceorientationabsolute', onOrient);
  else addEventListener('deviceorientation', onOrient);
};

// ============================================================ Dessin des tuiles
function viewBounds() {
  const W = innerWidth, H = innerHeight;
  const c = [[0, 0], [W, 0], [0, H], [W, H], [W / 2, 0], [W / 2, H], [0, H / 2], [W, H / 2]].map(([x, y]) => s2w(x, y)).filter(p => isFinite(p[0]) && isFinite(p[1]));
  return { w: Math.min(...c.map(p => p[0])), e: Math.max(...c.map(p => p[0])), s: Math.max(-85, Math.min(...c.map(p => p[1]))), n: Math.min(85, Math.max(...c.map(p => p[1]))) };
}
function idealZoom() {
  const [cx, cy] = centerPt(); const a = s2w(cx, cy), b = s2w(cx + 100, cy);
  const mpp = haversine(a[1], a[0], b[1], b[0]) / 100;
  return Math.log2((156543.034 * Math.cos(a[1] * D2R)) / mpp) + (DPR() >= 2 ? 0.6 : 0.2);
}
function drawTiles() {
  const dpr = DPR(), under = $('underCanvas'), over = $('tileCanvas');
  for (const c of [under, over]) { const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height); }
  if (!geoOK()) { $('attrib').textContent = ''; return; }
  const baseId = frame.baseOverride || (settings.base && SOURCES[settings.base] && (frame.type === 'base' || settings.underPdf) ? settings.base : null);
  const ovs = settings.overlays.filter(id => SOURCES[id]);
  const attr = [];
  if (baseId || ovs.length) {
    const B = viewBounds(), zi = idealZoom();
    if (baseId) drawSource((frame.type === 'base' ? over : under).getContext('2d'), baseId, B, zi, dpr, attr);
    for (const id of ovs) { if (SOURCES[id].vector) { attr.push(SOURCES[id].attr); continue; } drawSource(over.getContext('2d'), id, B, zi, dpr, attr); }
  }
  $('attrib').textContent = [...new Set(attr.flatMap(a => String(a).split(' · ')))].join(' · ');
}
function drawSource(ctx, id, B, zi, dpr, attr) {
  const S = SOURCES[id]; let z = Math.round(zi);
  if (z < S.zmin) { if (S.kind === 'overlay') return; z = S.zmin; }
  z = Math.min(z, S.zmax);
  let r; for (;;) { r = tileRange(B, z); if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) <= 140 || z <= Math.max(0, S.zmin)) break; z--; }
  attr.push(S.attr);
  for (let i = 0; i < nUrls(S); i++) {
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
      const e = getTile(id, i, z, x, y);
      if (e.st === 'ok') { drawTileImg(ctx, e.img, z, x, y, 0, 0, e.img.width || 256, dpr); continue; }
      for (let k = 1; k <= 5 && z - k >= 0; k++) {
        const p = getTile(id, i, z - k, x >> k, y >> k, false);
        if (p && p.st === 'ok') { const W = p.img.width || 256, sz = W / 2 ** k; drawTileImg(ctx, p.img, z, x, y, (x - ((x >> k) << k)) * sz, (y - ((y >> k) << k)) * sz, sz, dpr); break; }
      }
    }
  }
}
function drawTileImg(ctx, img, z, x, y, sx, sy, sw, dpr) {
  const n = 2 ** z;
  const p0 = w2s(tLon(x, n), tLat(y, n)), p1 = w2s(tLon(x + 1, n), tLat(y, n)), p2 = w2s(tLon(x, n), tLat(y + 1, n));
  ctx.setTransform(((p1[0] - p0[0]) / 256) * dpr, ((p1[1] - p0[1]) / 256) * dpr, ((p2[0] - p0[0]) / 256) * dpr, ((p2[1] - p0[1]) / 256) * dpr, p0[0] * dpr, p0[1] * dpr);
  ctx.drawImage(img, sx, sy, sw, sw, -0.4, -0.4, 256.8, 256.8);
}

// ============================================================ Calques et entités
let layers = [], feats = [], zonesMem = [];
const SYMBOLS = [['pin', 'Épingle'], ['circle', 'Cercle'], ['square', 'Carré'], ['triangle', 'Triangle'], ['star', 'Étoile'], ['cross', 'Croix'], ['flag', 'Drapeau'], ['diamond', 'Losange']];
const DASHES = [['solid', 'Plein'], ['dash', 'Tirets'], ['dot', 'Pointillé']];
const defStyle = (color) => ({ color, symbol: 'pin', size: 1, width: 3, dash: 'solid', fill: 0.3 });
async function loadData() {
  layers = await dbAll('layers'); feats = await dbAll('feats'); zonesMem = await dbAll('zones');
  if (!layers.length) {
    layers = [{ id: uid(), name: 'Mes données', ...defStyle('#db1a32'), visible: true, created: Date.now() },
              { id: uid(), name: 'Traces', ...defStyle('#7b2fd0'), visible: true, created: Date.now() + 1 }];
    for (const l of layers) await dbPut('layers', l);
  }
  for (const l of layers) for (const [k, v] of Object.entries(defStyle(l.color || '#db1a32'))) if (l[k] == null) l[k] = v;
  layers.sort((a, b) => a.created - b.created);
  for (const m of await dbAll('maps')) if (m.kind === 'tiles') registerCustomSource(m);
  if (!layers.find(l => l.id === settings.activeLayer)) { settings.activeLayer = layers[0].id; saveSettings(); }
}
const layerOf = (f) => layers.find(l => l.id === f.layerId) || layers[0];
const saveLayer = (l) => dbPut('layers', { ...l });
function saveFeat(f) { const { _b, _fr, ...o } = f; return dbPut('feats', o); }
function featBase(f) {
  if (f._fr !== frameGen) { f._b = frame.wgsToBase ? f.coords.map(c => frame.wgsToBase(c[0], c[1])) : []; f._fr = frameGen; }
  return f._b;
}
const layerOptions = (extra = true) => [...layers.map(l => [l.id, l.name]), ...(extra ? [['__new', '＋ Nouveau calque…']] : [])];
async function resolveLayerChoice(v) {
  if (v !== '__new') return v;
  const l = await editLayer(null); return l ? l.id : null;
}

// ---- Ajout d'entités
async function addPoint(lon, lat, extra = {}) {
  const n = feats.filter(f => f.geom === 'point').length + 1;
  const r = await form({ title: 'Nouveau point', fields: [
    { id: 'name', label: 'Nom', value: `P${String(n).padStart(3, '0')}` },
    { id: 'layer', label: 'Calque', type: 'select', options: layerOptions(), value: settings.activeLayer },
    { id: 'note', label: 'Note', type: 'textarea' }],
    html: `<div class="hint">${fmtCoordFull(lon, lat)}${extra.acc != null ? `<br>Précision GNSS ± ${Math.round(extra.acc)} m` : ''}</div>` });
  if (!r) return;
  const lid = await resolveLayerChoice(r.values.layer); if (!lid) return;
  settings.activeLayer = lid; saveSettings();
  const f = { id: uid(), layerId: lid, geom: 'point', coords: [[lon, lat, extra.alt ?? null, Date.now()]], name: r.values.name || `P${n}`, note: r.values.note, t: Date.now(), acc: extra.acc ?? null };
  feats.push(f); await saveFeat(f); requestDraw(); toast(`Point « ${f.name} » ajouté`);
}

// ---- Mode édition (ligne, polygone, mesure)
let edit = null;
function startEdit(mode) {
  if (!geoOK()) return toast('Carte non géoréférencée');
  edit = { mode, coords: [] };
  $('editBar').classList.remove('hidden'); $('fabAdd').classList.add('hidden'); hidePopup();
  setIcon($('eDone'), mode === 'measure' ? 'download' : 'check');
  updateEditStats(); requestDraw();
}
function cancelEdit() { edit = null; $('editBar').classList.add('hidden'); $('fabAdd').classList.remove('hidden'); requestDraw(); }
function editCoordsWithCross() { const [cx, cy] = centerPt(); const c = s2w(cx, cy); return [...edit.coords, [c[0], c[1]]]; }
function updateEditStats() {
  if (!edit) return;
  const n = edit.coords.length, live = editCoordsWithCross();
  const label = { line: 'Ligne', polygon: 'Polygone', measure: 'Mesure', mapzone: 'Zone de la carte', dlzone: 'Zone à télécharger' }[edit.mode];
  let t = `<b>${label}</b> · ${n} sommet${n > 1 ? 's' : ''}`;
  if (edit.mode === 'polygon' || edit.mode === 'mapzone' || edit.mode === 'dlzone') {
    if (live.length >= 3) t += ` · aire ${fmtArea(polyArea(live))} · périm. ${fmtDist(lineLen([...live, live[0]]))}`;
  } else {
    t += ` · ${fmtDist(lineLen(live))}`;
    if (n) { const a = edit.coords[n - 1], b = live[live.length - 1]; t += ` <span style="color:#a9abb0">(dernier segment ${fmtDist(haversine(a[1], a[0], b[1], b[0]))}, ${Math.round(bearing(a[1], a[0], b[1], b[0]))}°)</span>`; }
    if (edit.mode === 'measure' && live.length >= 3) t += `<br><span style="color:#a9abb0">Si fermé : aire ${fmtArea(polyArea(live))}</span>`;
  }
  $('editStats').innerHTML = t;
}
$('eAdd').onclick = () => { const [cx, cy] = centerPt(); const c = s2w(cx, cy); edit.coords.push([c[0], c[1], null, Date.now()]); updateEditStats(); requestDraw(); };
$('eGps').onclick = () => { if (!fix) return toast('Position pas encore disponible'); edit.coords.push([fix.lon, fix.lat, fix.alt, Date.now()]); centerOn(fix.lon, fix.lat); updateEditStats(); requestDraw(); };
$('eUndo').onclick = () => { edit.coords.pop(); updateEditStats(); requestDraw(); };
$('eCancel').onclick = cancelEdit;
$('eDone').onclick = async () => {
  if (edit.mode === 'dlzone') {
    if (edit.coords.length < 3) return toast('Il faut au moins 3 sommets');
    const poly = edit.coords.map(c => [c[0], c[1]]); cancelEdit(); downloadDialog({ poly }); return;
  }
  if (edit.mode === 'mapzone') {
    if (edit.coords.length < 3) return toast('Il faut au moins 3 sommets');
    const poly = edit.coords.map(c => [c[0], c[1]]); cancelEdit(); createMapDialog({ poly }); return;
  }
  const geom = edit.mode === 'polygon' ? 'polygon' : 'line';
  const min = geom === 'polygon' ? 3 : 2;
  if (edit.coords.length < min) return toast(`Il faut au moins ${min} sommets`);
  const r = await form({ title: edit.mode === 'measure' ? 'Enregistrer la mesure' : geom === 'polygon' ? 'Nouveau polygone' : 'Nouvelle ligne', fields: [
    { id: 'name', label: 'Nom', value: (geom === 'polygon' ? 'Polygone ' : edit.mode === 'measure' ? 'Mesure ' : 'Ligne ') + (feats.filter(f => f.geom === geom).length + 1) },
    ...(edit.mode === 'measure' ? [{ id: 'poly', label: 'Fermer en polygone', type: 'check', value: false }] : []),
    { id: 'layer', label: 'Calque', type: 'select', options: layerOptions(), value: settings.activeLayer },
    { id: 'note', label: 'Note', type: 'textarea' }] });
  if (!r) return;
  const lid = await resolveLayerChoice(r.values.layer); if (!lid) return;
  settings.activeLayer = lid; saveSettings();
  const f = { id: uid(), layerId: lid, geom: r.values.poly ? 'polygon' : geom, coords: edit.coords, name: r.values.name, note: r.values.note, t: Date.now() };
  feats.push(f); await saveFeat(f); cancelEdit(); toast(`« ${f.name} » enregistré`);
};

// ---- Menu ajouter
$('fabAdd').onclick = () => $('addMenu').classList.toggle('hidden');
$('addMenu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  $('addMenu').classList.add('hidden');
  const a = b.dataset.add;
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (a === 'mapView') { createMapDialog({ bounds: viewBounds() }); return; }
  if (a === 'mapPoly') { startEdit('mapzone'); toast('Place les sommets de la zone avec la croix, puis valide'); return; }
  if (a === 'pointCross') { const [cx, cy] = centerPt(); const c = s2w(cx, cy); addPoint(c[0], c[1]); }
  else if (a === 'pointGps') { if (!fix) return toast('Position pas encore disponible'); addPoint(fix.lon, fix.lat, { alt: fix.alt, acc: fix.acc }); }
  else startEdit(a);
});

// ---- Traces (enregistrées comme ligne dans un calque)
let recording = null, wakeLock = null;
$('btnTrack').onclick = () => (recording ? stopTrack() : startTrack());
async function startTrack() {
  if (!geoOK()) return toast('Carte non géoréférencée');
  const tl = layers.find(l => l.name === 'Traces');
  const r = await form({ title: 'Enregistrer une trace', fields: [
    { id: 'name', label: 'Nom', value: 'Trace ' + new Date().toLocaleString('fr-CA', { dateStyle: 'short', timeStyle: 'short' }) },
    { id: 'layer', label: 'Calque', type: 'select', options: layerOptions(), value: tl ? tl.id : settings.activeLayer }],
    html: '<p class="hint">Garde l\'app ouverte, écran allumé : le suivi GNSS d\'une app web s\'arrête quand le téléphone se verrouille.</p>',
    buttons: [{ label: 'Démarrer', value: 'ok', cls: 'pri' }] });
  if (!r) return;
  const lid = await resolveLayerChoice(r.values.layer); if (!lid) return;
  recording = { id: uid(), layerId: lid, geom: 'line', track: true, coords: [], name: r.values.name, note: '', t: Date.now() };
  feats.push(recording);
  $('btnTrack').classList.add('rec'); setIcon($('btnTrack'), 'stop');
  try { if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
  if (fix) recordPoint();
}
document.addEventListener('visibilitychange', async () => { if (recording && document.visibilityState === 'visible' && navigator.wakeLock) { try { wakeLock = await navigator.wakeLock.request('screen'); } catch {} } });
async function stopTrack() {
  if (!recording) return;
  const r = recording; recording = null;
  $('btnTrack').classList.remove('rec'); setIcon($('btnTrack'), 'record');
  try { wakeLock?.release(); } catch {} wakeLock = null;
  if (r.coords.length < 2) { feats = feats.filter(f => f !== r); await dbDel('feats', r.id); toast('Trace trop courte, non conservée'); }
  else { await saveFeat(r); toast(`Trace enregistrée : ${fmtDist(lineLen(r.coords))}, ${r.coords.length} points`); }
  requestDraw();
}
function recordPoint() {
  if (fix.acc > 40) return;
  const c = recording.coords, last = c[c.length - 1];
  if (last && haversine(last[1], last[0], fix.lat, fix.lon) < Math.max(3, fix.acc * 0.4)) return;
  c.push([fix.lon, fix.lat, fix.alt, fix.t]); recording._fr = -1;
  if (c.length % 5 === 0) saveFeat(recording);
}

// ============================================================ Dessin des entités
let drawReq = false;
function requestDraw() { if (!drawReq) { drawReq = true; requestAnimationFrame(draw); } }
function dashOf(l) { const w = l.width || 3; return l.dash === 'dash' ? [w * 3, w * 2] : l.dash === 'dot' ? [0.1, w * 2] : []; }
function draw() {
  drawReq = false;
  if (!frame) return;
  drawTiles();
  const c = $('overlay'), ctx = c.getContext('2d'), dpr = DPR();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
  updatePanel();
  // aiguille du nord
  if (geoOK()) { const [cx, cy] = centerPt(); const [lon, lat] = s2w(cx, cy); $('needle').style.transform = `rotate(${northAngle(lon, lat) * R2D}deg)`; }
  else $('needle').style.transform = `rotate(${view.rot * R2D}deg)`;
  if (!geoOK()) return;
  const vis = new Set(layers.filter(l => l.visible).map(l => l.id));
  const W = innerWidth, H = innerHeight;
  const pts = [];
  try { drawTrq(ctx); } catch (e) { console.warn(e); }
  try { drawCadl(ctx); } catch (e) { console.warn(e); }
  // Polygones puis lignes
  for (const pass of ['polygon', 'line']) for (const f of feats) {
    if (f.geom !== pass || !vis.has(f.layerId) || f.coords.length < 2) continue;
    const l = layerOf(f), b = featBase(f);
    ctx.beginPath();
    b.forEach((p, i) => { const s = b2s(p[0], p[1]); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); });
    if (pass === 'polygon') { ctx.closePath(); ctx.globalAlpha = l.fill ?? 0.25; ctx.fillStyle = l.color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.setLineDash([]); ctx.lineWidth = (l.width || 3) + 3; ctx.strokeStyle = 'rgba(255,255,255,.75)'; if (l.dash === 'solid') ctx.stroke();
    ctx.setLineDash(dashOf(l)); ctx.lineWidth = l.width || 3; ctx.strokeStyle = f === recording ? '#db1a32' : l.color; ctx.stroke(); ctx.setLineDash([]);
    if (f === selected) { ctx.lineWidth = (l.width || 3) + 6; ctx.strokeStyle = 'rgba(47,128,237,.45)'; ctx.stroke(); }
  }
  // Limites des zones hors ligne (une couleur par couche)
  if (settings.showZones) {
    ctx.font = '600 11px -apple-system,Roboto,sans-serif';
    for (const zn of zonesMem) {
      const srcs = [...(zn.ids || []), ...((zn.vecReq || []).map(v => v === 'cadastre' ? 'cadastre' : 'geod'))].filter((v, i, a) => a.indexOf(v) === i);
      srcs.forEach((id, k) => {
        const S = SOURCES[id]; if (!S) return;
        const inset = k * 3; const corners = (zn.poly || [[zn.b.w, zn.b.n], [zn.b.e, zn.b.n], [zn.b.e, zn.b.s], [zn.b.w, zn.b.s]]).map(p => w2s(p[0], p[1]));
        const cx = corners.reduce((a, p) => a + p[0], 0) / corners.length, cy = corners.reduce((a, p) => a + p[1], 0) / corners.length;
        const pts = corners.map(([x, y]) => { const dx = cx - x, dy = cy - y, d = Math.hypot(dx, dy) || 1; return [x + dx / d * inset, y + dy / d * inset]; });
        ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
        ctx.setLineDash([7, 4]); ctx.lineWidth = zn === selZone ? 4 : 2; ctx.strokeStyle = S.zc; ctx.stroke(); ctx.setLineDash([]);
        const lv = zn.levels?.[id] || [Math.max(zn.z0, S.zmin), Math.min(zn.z1, S.zmax)];
        const lab = `${zn.name} · ${S.short}${S.kind === 'overlay' && (zn.vecReq || []).includes(id) && !(zn.ids || []).includes(id) ? ' (données)' : ` z${lv[0]}–${lv[1]}`}`;
        const top = pts.reduce((a, p) => (p[1] < a[1] ? p : a), pts[0]);
        const tx = top[0] + 4, ty = top[1] + 14 + k * 14;
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(lab, tx, ty); ctx.fillStyle = S.zc; ctx.fillText(lab, tx, ty);
      });
    }
  }
  // Points
  ctx.font = '600 12px -apple-system,Roboto,sans-serif';
  for (const f of feats) {
    if (f.geom !== 'point' || !vis.has(f.layerId)) continue;
    const b = featBase(f)[0]; const [x, y] = b2s(b[0], b[1]);
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
    const l = layerOf(f);
    if (f === selected) { ctx.beginPath(); ctx.arc(x, y, 16 * (l.size || 1), 0, 7); ctx.fillStyle = 'rgba(47,128,237,.35)'; ctx.fill(); }
    drawSymbol(ctx, l.symbol, x, y, l.color, l.size || 1);
    if (settings.labels) pts.push([x, y, f.name, l]);
  }
  for (const [x, y, name, l] of pts) {
    const dy = l.symbol === 'pin' || l.symbol === 'flag' ? -16 * (l.size || 1) : 4;
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(name, x + 10, y + dy); ctx.fillStyle = '#111'; ctx.fillText(name, x + 10, y + dy);
  }
  // Édition en cours
  if (edit) {
    const live = editCoordsWithCross().map(p => w2s(p[0], p[1]));
    ctx.beginPath(); live.forEach((s, i) => (i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1])));
    if ((edit.mode === 'polygon' || edit.mode === 'mapzone' || edit.mode === 'dlzone') && live.length >= 3) { ctx.closePath(); ctx.fillStyle = 'rgba(255,196,0,.2)'; ctx.fill(); }
    ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.stroke();
    ctx.lineWidth = 3; ctx.strokeStyle = '#ffc400'; ctx.setLineDash([8, 6]); ctx.stroke(); ctx.setLineDash([]);
    for (const s of live.slice(0, -1)) { ctx.beginPath(); ctx.arc(s[0], s[1], 5, 0, 7); ctx.fillStyle = '#ffc400'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#000'; ctx.stroke(); }
  }
  if (qHl) {
    ctx.lineWidth = 3; ctx.strokeStyle = '#00acc1'; ctx.fillStyle = 'rgba(0,172,193,.15)';
    for (const ring of qHl.rings || []) { ctx.beginPath(); ring.forEach((p, i) => { const s2 = w2s(p[0], p[1]); i ? ctx.lineTo(s2[0], s2[1]) : ctx.moveTo(s2[0], s2[1]); }); ctx.closePath(); ctx.fill(); ctx.stroke(); }
    for (const p of qHl.pts || []) { const [x, y] = w2s(p[0], p[1]); ctx.beginPath(); ctx.arc(x, y, 11, 0, 7); ctx.stroke(); }
  }
  if (pressPt) { const [x, y] = w2s(pressPt[0], pressPt[1]); crossMark(ctx, x, y); }
  // Position
  if (fix) {
    const [x, y] = w2s(fix.lon, fix.lat);
    const [x2, y2] = w2s(fix.lon, fix.lat + fix.acc / 111320);
    const r = Math.hypot(x2 - x, y2 - y), na = Math.atan2(x2 - x, -(y2 - y));
    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(47,128,237,.15)'; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(47,128,237,.5)'; ctx.stroke();
    let hdg = heading;
    if (hdg == null && fix.hdg != null && !isNaN(fix.hdg) && fix.spd > 0.7) hdg = fix.hdg;
    if (hdg != null) {
      const a = na + hdg * D2R - Math.PI / 2;
      const g = ctx.createRadialGradient(x, y, 4, x, y, 60);
      g.addColorStop(0, 'rgba(47,128,237,.6)'); g.addColorStop(1, 'rgba(47,128,237,0)');
      ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 60, a - 0.45, a + 0.45); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
    }
    ctx.beginPath(); ctx.arc(x, y, 8, 0, 2 * Math.PI); ctx.fillStyle = '#2f80ed'; ctx.fill();
    ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke();
  }
}
function drawSymbol(ctx, sym, x, y, col, k = 1) {
  ctx.save(); ctx.translate(x, y); ctx.scale(k, k);
  ctx.lineWidth = 1.8 / k; ctx.strokeStyle = '#fff'; ctx.fillStyle = col;
  ctx.beginPath();
  switch (sym) {
    case 'circle': ctx.arc(0, 0, 7, 0, 7); break;
    case 'square': ctx.rect(-6.5, -6.5, 13, 13); break;
    case 'diamond': ctx.moveTo(0, -9); ctx.lineTo(8, 0); ctx.lineTo(0, 9); ctx.lineTo(-8, 0); ctx.closePath(); break;
    case 'triangle': ctx.moveTo(0, -9); ctx.lineTo(8.5, 6.5); ctx.lineTo(-8.5, 6.5); ctx.closePath(); break;
    case 'star': for (let i = 0; i < 10; i++) { const r = i % 2 ? 4.2 : 10, a = (i * Math.PI) / 5 - Math.PI / 2; i ? ctx.lineTo(r * Math.cos(a), r * Math.sin(a)) : ctx.moveTo(r * Math.cos(a), r * Math.sin(a)); } ctx.closePath(); break;
    case 'cross':
      ctx.lineCap = 'round'; ctx.moveTo(-7, -7); ctx.lineTo(7, 7); ctx.moveTo(7, -7); ctx.lineTo(-7, 7);
      ctx.lineWidth = 6.5; ctx.stroke(); ctx.lineWidth = 3.5; ctx.strokeStyle = col; ctx.stroke(); ctx.restore(); return;
    case 'flag':
      ctx.moveTo(0, 0); ctx.lineTo(0, -22); ctx.lineWidth = 3.5; ctx.stroke(); ctx.lineWidth = 2; ctx.strokeStyle = '#222'; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(1, -22); ctx.lineTo(14, -17.5); ctx.lineTo(1, -13); ctx.closePath(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#fff'; ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 2.5, 0, 7); ctx.fillStyle = '#222'; ctx.fill(); ctx.restore(); return;
    default: // épingle
      ctx.moveTo(0, 0); ctx.bezierCurveTo(-8, -10, -8, -22, 0, -22); ctx.bezierCurveTo(8, -22, 8, -10, 0, 0); ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, -15, 3, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); ctx.restore(); return;
  }
  ctx.fill(); ctx.stroke(); ctx.restore();
}
function crossMark(ctx, x, y) {
  ctx.lineWidth = 4; ctx.strokeStyle = '#fff';
  ctx.beginPath(); ctx.moveTo(x - 12, y); ctx.lineTo(x + 12, y); ctx.moveTo(x, y - 12); ctx.lineTo(x, y + 12); ctx.stroke();
  ctx.lineWidth = 2; ctx.strokeStyle = '#db1a32'; ctx.stroke();
}
function updatePanel() {
  const acc = fix ? `± ${fix.acc < 10 ? fix.acc.toFixed(1).replace('.', ',') : Math.round(fix.acc)} m` : '';
  $('pMe').textContent = fix ? (geoOK() ? fmtCoord(fix.lon, fix.lat) : `${fix.lat.toFixed(6)}, ${fix.lon.toFixed(6)}`) : (gpsErr || 'Recherche du signal GNSS…');
  $('pAcc').textContent = acc;
  let mini = fix ? `Moi ${$('pMe').textContent} · ${acc}` : $('pMe').textContent;
  if (geoOK()) {
    const [cx, cy] = centerPt(); const [lon, lat] = s2w(cx, cy);
    $('pCross').textContent = fmtCoord(lon, lat);
    $('pDist').textContent = fix ? `${fmtDist(haversine(fix.lat, fix.lon, lat, lon))} · ${Math.round(bearing(fix.lat, fix.lon, lat, lon))}°` : '';
    if (settings.fmt === 'proj') $('pDist').textContent += ' · ' + dispProj(lon).name.replace('NAD83(CSRS) ', '');
  } else { $('pCross').textContent = 'Carte non géoréférencée'; $('pDist').textContent = ''; }
  if (recording) mini += ` · trace ${fmtDist(lineLen(recording.coords))}`;
  $('panelMini').textContent = mini;
  // Instruments
  let hdg = heading;
  if (hdg == null && fix?.hdg != null && !isNaN(fix.hdg) && fix.spd > 0.7) hdg = fix.hdg;
  $('iHdg').textContent = hdg != null ? `${Math.round(hdg)}° ${['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(hdg / 45) % 8]}` : '—';
  $('roseG').style.transform = `rotate(${hdg != null ? -hdg : 0}deg)`;
  $('iSpd').textContent = fix?.spd != null ? `${(fix.spd * 3.6).toFixed(1).replace('.', ',')} km/h` : '—';
  $('iAlt').textContent = fix?.alt != null ? `${Math.round(fix.alt)} m${fix.altAcc ? ' ±' + Math.round(fix.altAcc) : ''}` : '—';
  $('iAcc').textContent = fix ? acc : '—';
  if (recording && recording.coords.length) {
    const c = recording.coords, s = (Date.now() - (c[0][3] || Date.now())) / 1000;
    $('iTrk').textContent = `${fmtDist(lineLen(c))} · ${Math.floor(s / 60)} min`;
  } else $('iTrk').textContent = 'Arrêtée';
  { const d = fix ? new Date(fix.t) : null; $('iTime').textContent = d ? [d.getHours(), d.getMinutes(), d.getSeconds()].map(v => String(v).padStart(2, '0')).join(':') : '—'; }
  if (edit) updateEditStats();
}
// Panneau : repli et pages
function setPanelMin(on) {
  settings.panelMin = on; saveSettings();
  $('infoPanel').classList.toggle('min', on); syncPanelH();
}
function syncPanelH() {
  requestAnimationFrame(() => {
    document.documentElement.style.setProperty('--panelH', $('infoPanel').getBoundingClientRect().height + 'px');
    if (frame) { const [cx, cy] = centerPt(); $('cross').style.left = cx + 'px'; $('cross').style.top = cy + 'px'; requestDraw(); }
  });
}
{
  const h = $('panelHandle'); let y0 = null;
  h.addEventListener('pointerdown', (e) => { y0 = e.clientY; h.setPointerCapture(e.pointerId); });
  h.addEventListener('pointerup', (e) => {
    if (y0 == null) return; const dy = e.clientY - y0; y0 = null;
    if (dy > 15) setPanelMin(true); else if (dy < -15) setPanelMin(false); else setPanelMin(!settings.panelMin);
  });
  $('panelMini').onclick = () => setPanelMin(false);
  $('pages').addEventListener('scroll', () => {
    const i = Math.round($('pages').scrollLeft / $('pages').clientWidth);
    document.querySelectorAll('.dots span').forEach((d, k) => d.classList.toggle('on', k === i));
  }, { passive: true });
  setPanelMin(!!settings.panelMin);
}

// ============================================================ Sélection, appui long, popup
let selected = null, pressPt = null, qHl = null, selZone = null;
function hidePopup() { $('popup').classList.add('hidden'); $('popup').classList.remove('mini'); selected = null; pressPt = null; qHl = null; selZone = null; requestDraw(); }
function showPopup(html, btns) {
  const pt = $('popText'); pt.innerHTML = html;
  // Le premier titre devient l'en-tête (reste visible quand la fiche est réduite)
  const t = pt.querySelector('.ttl'); let title = '';
  if (t) { title = t.textContent; const sub = t.nextElementSibling?.classList.contains('sub') ? t.nextElementSibling : null; t.remove(); if (sub) { title += ' · ' + sub.textContent; sub.remove(); } }
  $('popTitle').textContent = title || 'Info';
  const bb = $('popBtns'); bb.innerHTML = '';
  for (const [label, fn, ic] of btns) { if (label === 'Fermer') continue; const b = document.createElement('button'); b.innerHTML = (ic ? icon(ic) : '') + escapeHtml(label); b.onclick = fn; bb.appendChild(b); }
  bb.classList.toggle('hidden', !bb.children.length);
  $('popup').classList.remove('hidden', 'mini'); pt.scrollTop = 0;
}
// En-tête : glisser vers le bas pour réduire, vers le haut ou toucher pour ouvrir ; X pour fermer
(() => {
  const h = $('popHead'), p = $('popup'); let y0 = null, moved = false;
  $('popX').innerHTML = icon('close'); $('popX').onclick = (e) => { e.stopPropagation(); hidePopup(); };
  h.addEventListener('pointerdown', (e) => { if (e.target.closest('#popX')) return; y0 = e.clientY; moved = false; h.setPointerCapture(e.pointerId); });
  h.addEventListener('pointermove', (e) => { if (y0 == null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 8) moved = true; if (!p.classList.contains('mini') && dy > 0) p.style.transform = `translateY(${Math.min(dy, 200)}px)`; });
  const end = (e) => {
    if (y0 == null) return; const dy = e.clientY - y0; y0 = null; p.style.transform = '';
    if (!moved) p.classList.toggle('mini'); else if (dy > 40) p.classList.add('mini'); else if (dy < -30) p.classList.remove('mini');
  };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
})();
function longPress(sx, sy) {
  gesture.long = true;
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (navigator.vibrate) navigator.vibrate(15);
  const [lon, lat] = s2w(sx, sy); selected = null; pressPt = [lon, lat];
  let t = `<div class="ttl">Coordonnées</div>${fmtCoordFull(lon, lat)}`;
  if (fix) t += `<br>Depuis moi : <b>${fmtDist(haversine(fix.lat, fix.lon, lat, lon))}</b> · ${Math.round(bearing(fix.lat, fix.lon, lat, lon))}° (vrai)`;
  showPopup(t, [['Point ici', () => { hidePopup(); addPoint(lon, lat); }, 'pin'], ['Interroger', () => identifyAt(lon, lat, sx, sy, true), 'search'], ['Fermer', hidePopup, 'close']]);
  requestDraw();
}
function distSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
function tapAt(sx, sy) {
  if (!$('popup').classList.contains('hidden')) { hidePopup(); return; }
  if (!geoOK() || edit) return;
  $('addMenu').classList.add('hidden');
  const vis = new Set(layers.filter(l => l.visible).map(l => l.id));
  let best = null, bd = 1e9;
  for (const f of feats) {
    if (!vis.has(f.layerId) || f === recording) continue;
    const s = featBase(f).map(p => b2s(p[0], p[1]));
    let d;
    if (f.geom === 'point') { const l = layerOf(f); d = Math.hypot(s[0][0] - sx, s[0][1] - (l.symbol === 'pin' || l.symbol === 'flag' ? sy + 12 : sy)) - 6; }
    else {
      d = 1e9; const ring = f.geom === 'polygon' ? [...s, s[0]] : s;
      for (let i = 1; i < ring.length; i++) d = Math.min(d, distSeg([sx, sy], ring[i - 1], ring[i]));
      if (f.geom === 'polygon' && pointInPoly([sx, sy], s)) d = Math.min(d, 15);
    }
    if (f.geom === 'point') d -= 10; // priorité aux points
    if (d < bd) { bd = d; best = f; }
  }
  if (!best || bd > 18) {
    if (settings.showZones) { // contour d'une zone hors ligne ?
      let zb = null, zd = 16;
      for (const zn of zonesMem) {
        const ring = (zn.poly || [[zn.b.w, zn.b.n], [zn.b.e, zn.b.n], [zn.b.e, zn.b.s], [zn.b.w, zn.b.s]]).map(p => w2s(p[0], p[1]));
        for (let i = 0; i < ring.length; i++) { const d = distSeg([sx, sy], ring[i], ring[(i + 1) % ring.length]); if (d < zd) { zd = d; zb = zn; } }
      }
      if (zb) { showZone(zb); return; }
    }
    if (settings.overlays.some(id => SOURCES[id]?.query)) { const [lon, lat] = s2w(sx, sy); identifyAt(lon, lat, sx, sy); return; }
    if (!$('popup').classList.contains('hidden')) hidePopup(); return;
  }
  showFeature(best);
}
function featSummary(f) {
  const c = f.coords;
  if (f.geom === 'point') {
    let t = fmtCoordFull(c[0][0], c[0][1]);
    if (c[0][2] != null) t += `<br>Alt. GNSS ${c[0][2].toFixed(1).replace('.', ',')} m`;
    if (f.acc != null) t += ` · ± ${Math.round(f.acc)} m`;
    if (fix) t += `<br>Depuis moi : <b>${fmtDist(haversine(fix.lat, fix.lon, c[0][1], c[0][0]))}</b> · ${Math.round(bearing(fix.lat, fix.lon, c[0][1], c[0][0]))}°`;
    return t;
  }
  if (f.geom === 'polygon') return `Aire <b>${fmtArea(polyArea(c))}</b> · périmètre ${fmtDist(lineLen([...c, c[0]]))} · ${c.length} sommets`;
  let t = `Longueur <b>${fmtDist(lineLen(c))}</b> · ${c.length} points`;
  if (f.track && c.length > 1 && c[0][3] && c[c.length - 1][3]) { const s = (c[c.length - 1][3] - c[0][3]) / 1000; t += `<br>Durée ${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} min`; }
  return t;
}
function showFeature(f) {
  selected = f; pressPt = null; requestDraw();
  const l = layerOf(f);
  showPopup(`<div class="ttl">${escapeHtml(f.name)}</div><div class="sub">${escapeHtml(l.name)} · ${{ point: 'point', line: f.track ? 'trace' : 'ligne', polygon: 'polygone' }[f.geom]}</div>${featSummary(f)}${f.note ? `<br><i>${escapeHtml(f.note)}</i>` : ''}`, [
    ['Modifier', () => editFeature(f), 'edit'],
    ['Style du calque', async () => { await editLayer(l); showFeature(f); }, 'style'],
    ['Centrer', () => { const c = f.coords; const m = c.reduce((a, p) => [a[0] + p[0] / c.length, a[1] + p[1] / c.length], [0, 0]); setFollow(false); centerOn(m[0], m[1]); }, 'target'],
    ['Supprimer', async () => { if (!(await confirmBox(`Supprimer « ${f.name} » ?`))) return; feats = feats.filter(x => x !== f); await dbDel('feats', f.id); hidePopup(); }, 'trash'],
    ['Fermer', hidePopup, 'close']]);
}
async function editFeature(f) {
  const r = await form({ title: 'Modifier', fields: [
    { id: 'name', label: 'Nom', value: f.name },
    { id: 'layer', label: 'Calque', type: 'select', options: layerOptions(), value: f.layerId },
    { id: 'note', label: 'Note', type: 'textarea', value: f.note }] });
  if (!r) return;
  const lid = await resolveLayerChoice(r.values.layer); if (!lid) return;
  Object.assign(f, { name: r.values.name, note: r.values.note, layerId: lid }); await saveFeat(f); showFeature(f);
}

// ============================================================ Interrogation : cadastre et points géodésiques
let vcache = null; // cache vectoriel hors ligne (lots et repères)
async function loadVcache() { if (!vcache) vcache = await dbAll('vcache'); return vcache; }
const SKIP_ATTR = new Set(['OBJECTID', 'GDO_GEOMETRY', 'SHAPE', 'Shape', 'SHAPE_Length', 'SHAPE_Area', 'Type_entité', 'Clé interne', 'Géométrie', 'Numéro_séquence']);
const ALIAS = { MATRICULE: 'Matricule', NO_ORIGINE: 'N° d\'origine', DESCR_ETAT_CONSV: 'État de conservation', DESCR_ABR_ETAT_CONSV: 'État de conservation', ANNEE_INSPECT: 'Année d\'inspection', ANNEE_INSPECTION: 'Année d\'inspection',
  ETAT_DIFF_92: 'NAD83(SCRS) planimétrie', NAD83_SCRS_PLANIMETRIE: 'NAD83(SCRS) planimétrie', ETAT_DIFF_A_92: 'NAD83(SCRS) altimétrie', NAD83_SCRS_ALTIMETRIE: 'NAD83(SCRS) altimétrie',
  ETAT_DIFF_A_13: 'CGVD2013', ETAT_DIFF_83: 'NAD83', ETAT_DIFF_A_28: 'CGVD28', FICHE_83_URL: 'Fiche signalétique NAD83', FICHE_SIGNALETIQUE_NAD83: 'Fiche signalétique NAD83',
  FICHE_92_URL: 'Fiche signalétique NAD83(SCRS)', FICHE_SIGNALETIQUE_NAD83_SCRS: 'Fiche signalétique NAD83(SCRS)', RINEX_URL: 'Données RINEX', RTK_URL: 'Données RTK', NO_LOT: 'Numéro de lot', DISTANCE_BASE_ETALONNAGE: 'Distance de la base' };
const isUrl = (v) => /^https?:\/\//i.test(String(v || ''));
function attrTable(attrs) {
  let rows = '', links = '';
  for (const [k, v] of Object.entries(attrs || {})) {
    if (SKIP_ATTR.has(k) || v == null || v === '' || v === 'Null') continue;
    const label = ALIAS[k] || k.replace(/_/g, ' ');
    if (isUrl(v)) links += `<a href="${escapeHtml(v)}" target="_blank" rel="noopener">${icon('link')} ${escapeHtml(label)}</a><br>`;
    else rows += `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(v)}</td></tr>`;
  }
  return (rows ? `<table>${rows}</table>` : '') + (links ? `<div style="margin-top:6px">${links}</div>` : '');
}
async function fetchJSON(url) {
  const r = await fetch(url, { mode: 'cors' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json(); if (j.error) throw new Error(j.error.message || 'erreur du service');
  return j;
}
function ringsToLonLat(geom) { return (geom?.rings || []).map(r => r.map(p => [p[0], p[1]])); }
async function identifyAt(lon, lat, sx, sy, force) {
  const wantCad = settings.overlays.includes('cadastre') || force;
  const wantGeod = settings.overlays.includes('geod') || force;
  const wantTrq = settings.overlays.includes('trq') || force;
  if (!wantCad && !wantGeod && !wantTrq) return;
  showPopup(`<div class="sub">Interrogation…</div>`, [['Fermer', hidePopup, 'close']]);
  const res = { lots: [], pts: [], terr: [], offline: false, errs: [] };
  const online = navigator.onLine;
  // Points géodésiques : tolérance ~ 14 px
  if (wantGeod) {
    const p2 = s2w(sx + 14, sy); const tolDeg = Math.hypot(p2[0] - lon, p2[1] - lat);
    let done = false;
    if (online) {
      try {
        const B = viewBounds();
        const u = `${GEOD_URL}/identify?geometry=${lon},${lat}&geometryType=esriGeometryPoint&sr=4326&layers=all:0,1,2,3,4,5,6,7,8&tolerance=14&mapExtent=${B.w},${B.s},${B.e},${B.n}&imageDisplay=${innerWidth},${innerHeight},96&returnGeometry=true&f=json`;
        const j = await fetchJSON(u);
        for (const r of j.results || []) res.pts.push({ layer: r.layerName, attrs: r.attributes, lon: r.geometry?.x, lat: r.geometry?.y });
        done = true;
      } catch (e) { res.errs.push('points géodésiques : ' + e.message); }
    }
    if (!done) {
      res.offline = true;
      for (const v of await loadVcache()) if (v.src === 'geod' && Math.hypot(v.lon - lon, v.lat - lat) < tolDeg) res.pts.push(v);
    }
  }
  if (wantTrq && online) {
    try {
      const B = viewBounds();
      const j = await fetchJSON(`${TRQ_URL}/identify?geometry=${lon},${lat}&geometryType=esriGeometryPoint&sr=4326&layers=all:3,4,5,6,8,11,16&tolerance=0&mapExtent=${B.w},${B.s},${B.e},${B.n}&imageDisplay=${innerWidth},${innerHeight},96&returnGeometry=false&f=json`);
      for (const r of j.results || []) res.terr.push({ layer: r.layerName, attrs: r.attributes });
    } catch (e) { res.errs.push('territoires : ' + e.message); }
  }
  if (wantCad) {
    let done = false;
    if (online) {
      try {
        const u = `${CAD_URL}/0/query?geometry=${lon},${lat}&geometryType=esriGeometryPoint&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=true&outSR=4326&f=json`;
        const j = await fetchJSON(u);
        for (const f of j.features || []) res.lots.push({ attrs: f.attributes, rings: ringsToLonLat(f.geometry) });
        done = true;
      } catch (e) { res.errs.push('cadastre : ' + e.message); }
    }
    if (!done) {
      res.offline = true;
      for (const v of await loadVcache()) if (v.src === 'cad' && lon >= v.bb[0] && lon <= v.bb[2] && lat >= v.bb[1] && lat <= v.bb[3] && pointInPoly([lon, lat], v.rings[0])) res.lots.push(v);
    }
  }
  showQueryResult(res, lon, lat);
}
function showQueryResult(res, lon, lat) {
  qHl = { rings: res.lots.flatMap(l => l.rings), pts: res.pts.filter(p => p.lon != null).map(p => [p.lon, p.lat]) };
  let html = '';
  for (const t of res.terr) {
    const a = t.attrs || {}; const nm = a.NOM_OFFICIEL ?? a['NOM OFFICIEL'] ?? a.Nom ?? a.NOM ?? '';
    const isSepaq = /parc national du québec|réserve faunique|parc marin/i.test(t.layer || '');
    const q = encodeURIComponent(nm);
    html += `<div class="ttl">${escapeHtml(nm || t.layer)}</div><div class="sub">${escapeHtml(t.layer || '')}</div>
      <div style="margin-top:4px">${isSepaq ? `<a href="https://www.sepaq.com/fr/recherche?keys=${q}" target="_blank" rel="noopener">${icon('link')} Page Sépaq (cartes et conditions)</a><br>` : ''}
      ${/exploitation contr/i.test(t.layer || '') ? `<a href="https://www.zecquebec.com/" target="_blank" rel="noopener">${icon('link')} Zecs Québec (site du réseau)</a><br>` : ''}
      <a href="https://store.avenza.com/search?q=${q}" target="_blank" rel="noopener">${icon('link')} Cartes géoréférencées publiées pour ce territoire</a></div>
      <div class="hint">Un PDF téléchargé depuis le site du territoire s'importe avec « Importer un PDF ».</div><hr style="border:0;border-top:1px solid var(--line)">`;
  }
  for (const p of res.pts) {
    const a = p.attrs || {}; const mat = a.MATRICULE ?? a.Matricule ?? '';
    html += `<div class="ttl">Repère ${escapeHtml(mat)}</div><div class="sub">${escapeHtml(p.layer || 'Point géodésique')}${fix && p.lon != null ? ` · à ${fmtDist(haversine(fix.lat, fix.lon, p.lat, p.lon))} de moi` : ''}</div>${attrTable(a)}`;
  }
  for (const l of res.lots) {
    const a = l.attrs || {}; const no = a.NO_LOT ?? a['Numéro de lot'] ?? '';
    const ring = l.rings[0] || [];
    html += `${html ? '<hr style="border:0;border-top:1px solid #e2e5e9">' : ''}<div class="ttl">Lot ${escapeHtml(no)}</div><div class="sub">Cadastre du Québec</div>
      <table><tr><td>Aire</td><td>${fmtArea(polyArea(ring))}</td></tr><tr><td>Périmètre</td><td>${fmtDist(lineLen([...ring, ring[0]]))}</td></tr></table>
      <a href="https://appli.foncier.gouv.qc.ca/Infolot/" target="_blank" rel="noopener" class="infolot" data-lot="${escapeHtml(no)}">${icon('link')} Ouvrir Infolot (le n° de lot est copié, colle-le dans la recherche)</a><div class="rolebox" data-k="${res.lots.indexOf(l)}"><div class="hint">Évaluation foncière…</div></div>`;
  }
  if (!html) html = `<div class="sub">${res.errs.length && !res.offline ? 'Service non joignable (' + escapeHtml(res.errs.join(' ; ')) + ')' : 'Aucun lot ni repère à cet endroit' + (res.offline ? ' dans les données hors ligne' : '')}.</div>`;
  else if (res.offline) html += `<div class="hint">Résultat tiré des données hors ligne.</div>`;
  const btns = [];
  if (res.lots.length || res.pts.length) btns.push(['Ajouter au calque', () => addQueryToLayer(res), 'addto']);
  btns.push(['Fermer', hidePopup, 'close']);
  selected = null; pressPt = null;
  showPopup(html, btns); requestDraw();
  for (const box of $('popText').querySelectorAll('.rolebox')) {
    const l = res.lots[+box.dataset.k];
    roleForLot(l.rings[0] || [], lon, lat, l.attrs?.NO_LOT).then(u => { box.innerHTML = roleHtml(u); });
  }
  for (const a of $('popText').querySelectorAll('a.infolot')) a.addEventListener('click', () => { try { navigator.clipboard?.writeText(a.dataset.lot.replace(/\s/g, ' ')); } catch {} });
}
async function addQueryToLayer(res) {
  const r = await form({ title: 'Ajouter au calque', fields: [{ id: 'layer', label: 'Calque', type: 'select', options: layerOptions(), value: settings.activeLayer }] });
  if (!r) return;
  const lid = await resolveLayerChoice(r.values.layer); if (!lid) return;
  const note = (a) => Object.entries(a || {}).filter(([k, v]) => !SKIP_ATTR.has(k) && v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
  for (const p of res.pts) if (p.lon != null) { const a = p.attrs || {}; const f = { id: uid(), layerId: lid, geom: 'point', coords: [[p.lon, p.lat, null, Date.now()]], name: 'Repère ' + (a.MATRICULE ?? a.Matricule ?? ''), note: note(a), t: Date.now() }; feats.push(f); await saveFeat(f); }
  for (const l of res.lots) { const ring = (l.rings[0] || []).slice(); if (ring.length > 3) { ring.pop(); const f = { id: uid(), layerId: lid, geom: 'polygon', coords: ring.map(p => [p[0], p[1], null, null]), name: 'Lot ' + (l.attrs?.NO_LOT ?? ''), note: note(l.attrs), t: Date.now() }; feats.push(f); await saveFeat(f); } }
  hidePopup(); toast('Ajouté au calque');
}
// Téléchargement des données interrogeables pour une zone
async function downloadVectors(B, which, progress) {
  const env = `${B.w},${B.s},${B.e},${B.n}`; let n = 0;
  const pageQuery = async (base, layer, extra, cb) => {
    for (let off = 0; off < 40000; off += 1000) {
      const j = await fetchJSON(`${base}/${layer}/query?geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=*&returnGeometry=true&outSR=4326&resultOffset=${off}&resultRecordCount=1000${extra}&f=json`);
      for (const f of j.features || []) await cb(f);
      progress?.(n);
      if (!j.exceededTransferLimit && (j.features || []).length < 1000) break;
    }
  };
  if (which.includes('geod')) {
    const names = { 0: 'RGBQ', 1: 'Station permanente GNSS', 2: 'Réseau de base canadien', 3: 'Base d\'étalonnage', 4: 'Précision 3D', 5: 'Planimétrie', 6: 'Altimétrie', 7: 'Présumé détruit / endommagé', 8: 'Détruit' };
    for (const L of [0, 1, 2, 3, 4, 5, 6, 7, 8]) await pageQuery(GEOD_URL, L, '', async (f) => {
      if (f.geometry?.x == null) return; n++;
      await dbPut('vcache', { id: `geod:${L}:${f.attributes.OBJECTID ?? f.attributes.MATRICULE}`, src: 'geod', layer: names[L], attrs: f.attributes, lon: f.geometry.x, lat: f.geometry.y });
    });
  }
  if (which.includes('cadastre')) {
    await pageQuery(CAD_URL, 0, '&geometryPrecision=7', async (f) => {
      const rings = ringsToLonLat(f.geometry); if (!rings.length) return; n++;
      const xs = rings[0].map(p => p[0]), ys = rings[0].map(p => p[1]);
      await dbPut('vcache', { id: `cad:${f.attributes.OBJECTID ?? f.attributes.NO_LOT}`, src: 'cad', attrs: f.attributes, rings, bb: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] });
    });
  }
  vcache = null; return n;
}

// ============================================================ Rôle d'évaluation foncière (MAMH, tuiles préparées sur GitHub)
let roleMeta;
async function roleMetaGet() {
  if (roleMeta !== undefined) return roleMeta;
  try { const r = await fetch('./data/role/meta.json'); roleMeta = r.ok ? await r.json() : null; } catch { roleMeta = null; }
  return roleMeta;
}
async function roleTilesFor(b) {
  const m = await roleMetaGet(); if (!m) return null;
  const T = m.tile, rows = [];
  for (let ix = Math.floor(b[0] / T); ix <= Math.floor(b[2] / T); ix++) for (let iy = Math.floor(b[1] / T); iy <= Math.floor(b[3] / T); iy++) {
    try { const r = await fetch(`./data/role/${ix}_${iy}.json`); if (r.ok) rows.push(...(await r.json())); } catch {}
  }
  return rows;
}
async function roleForLot(ring, lon, lat, no) {
  const xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
  const pad = 0.003; // les points du rôle peuvent tomber hors du lot : on élargit la recherche
  const rows = await roleTilesFor([Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad]);
  if (!rows) return null;
  const dn = String(no || '').replace(/\D/g, '');
  let hits = dn ? rows.filter(r => r[15] && r[15].split('|').some(l => l.replace(/\D/g, '') === dn)) : [];
  if (!hits.length) hits = rows.filter(r => pointInPoly([r[0], r[1]], ring));
  if (!hits.length) { // unité dont le point tombe hors du lot : la plus proche du point touché (< 40 m)
    let best = null, bd = 40; for (const r of rows) { const d = haversine(lat, lon, r[1], r[0]); if (d < bd) { bd = d; best = r; } }
    if (best) hits = [best];
  }
  return hits;
}
const CUBF_CAT = { 1: 'Résidentiel', 2: 'Industrie manufacturière', 3: 'Industrie manufacturière', 4: 'Transports, communications, services publics', 5: 'Commercial', 6: 'Services', 7: 'Culturel, récréatif et loisirs', 8: 'Production et extraction de richesses naturelles', 9: 'Immeuble non exploité ou étendue d\'eau' };
const CUBF = { '1000': 'Logement', '1100': 'Chalet ou maison de villégiature', '1211': 'Maison mobile', '5000': 'Commerce', '8100': 'Agriculture', '8300': 'Forêt', '9100': 'Espace de terrain non aménagé', '9200': 'Étendue d\'eau', '9300': 'Terrain vague' };
const money = (v) => (v == null ? '—' : grp(+v, 0) + ' $');
function roleHtml(units) {
  if (units == null) return '<div class="hint">Évaluation foncière : données en préparation sur le serveur (traitement GitHub en cours ou à relancer).</div>';
  if (!units.length) return '<div class="hint">Évaluation foncière : aucune unité d\'évaluation trouvée pour ce lot.</div>';
  const yr = roleMeta?.year ? ` ${roleMeta.year}` : '';
  return units.slice(0, 6).map(u => {
    const cubf = String(u[3] || ''), use = CUBF[cubf] || CUBF_CAT[cubf[0]] || '';
    return `<div class="ttl" style="margin-top:8px;font-size:14px">Rôle d'évaluation${yr}${u[2] ? ' · ' + escapeHtml(u[2]) : ''}</div><table>
      <tr><td>Valeur de l'immeuble</td><td><b>${money(u[7])}</b></td></tr>
      <tr><td>Terrain / bâtiment</td><td>${money(u[5])} / ${money(u[6])}</td></tr>
      ${u[8] != null ? `<tr><td>Rôle antérieur</td><td>${money(u[8])}</td></tr>` : ''}
      <tr><td>Utilisation</td><td>${escapeHtml(cubf)}${use ? ' · ' + escapeHtml(use) : ''}</td></tr>
      ${u[4] != null ? `<tr><td>Superficie du terrain</td><td>${grp(+u[4], 0)} m²</td></tr>` : ''}
      ${u[9] ? `<tr><td>Année de construction</td><td>${u[9]}${u[10] === 'E' ? ' (estimée)' : ''}</td></tr>` : ''}
      ${u[11] ? `<tr><td>Logements</td><td>${u[11]}</td></tr>` : ''}
      ${u[12] ? `<tr><td>Matricule</td><td>${escapeHtml(u[12])}</td></tr>` : ''}
      ${u[15] ? `<tr><td>Lots au rôle</td><td>${escapeHtml(u[15].split('|').join(', '))}</td></tr>` : ''}
      ${u[14] ? `<tr><td>Date de référence</td><td>${escapeHtml(u[14])}</td></tr>` : ''}</table>`;
  }).join('') + (units.length > 6 ? `<div class="hint">+ ${units.length - 6} autres unités (copropriété ?)</div>` : '') + '<div class="hint">Source : rôles d\'évaluation foncière, MAMH (CC BY 4.0). Noms des propriétaires non diffusés.</div>';
}

// ============================================================ Zecs, réserves fauniques et parcs : vecteurs dessinés dans l'app (une étiquette par territoire)
const TRQ_TYPES = { 3: ['Parc marin', '#0277bd'], 4: ['Parc national du Canada', '#ad1457'], 5: ['Parc national du Québec', '#6a1b9a'], 6: ['Parc régional', '#00897b'],
  8: ['Pourvoirie à droits exclusifs', '#6d4c41'], 11: ['Réserve faunique', '#e65100'], 16: ['Zec', '#2e7d32'] };
const trqMem = new Map();
function trqUrl(z, x, y) {
  const n = 2 ** z, w = tLon(x, n), e = tLon(x + 1, n), nn = tLat(y, n), s = tLat(y + 1, n);
  const env = encodeURIComponent(JSON.stringify({ xmin: w, ymin: s, xmax: e, ymax: nn, spatialReference: { wkid: 4326 } }));
  const off = (e - w) / 400;
  return `${TRQ_URL}/identify?geometry=${env}&geometryType=esriGeometryEnvelope&sr=4326&layers=all:${Object.keys(TRQ_TYPES).join(',')}&tolerance=0&mapExtent=${w},${s},${e},${nn}&imageDisplay=256,256,96&returnGeometry=true&maxAllowableOffset=${off}&geometryPrecision=5&f=json`;
}
function parseTrq(j) {
  const out = [];
  for (const r of j.results || []) {
    const a = r.attributes || {}; const rings = (r.geometry?.rings || []).map(rg => rg.map(p => [p[0], p[1]]));
    if (!rings.length) continue;
    out.push({ id: `${r.layerId}:${a.OBJECTID ?? a.ESRI_OID ?? a.ID ?? a.NOM_OFFICIEL}`, l: r.layerId, name: a.NOM_OFFICIEL ?? a['NOM OFFICIEL'] ?? '', rings });
  }
  return out;
}
function trqTile(z, x, y) {
  const k = `trq:0/${z}/${x}/${y}`;
  let e = trqMem.get(k); if (e) return e;
  e = { st: 'load', feats: [] }; trqMem.set(k, e);
  if (trqMem.size > 400) trqMem.delete(trqMem.keys().next().value);
  (async () => {
    try {
      let blob = (await dbGet('tiles', k))?.blob;
      if (!blob && navigator.onLine) {
        const r = await fetch(trqUrl(z, x, y), { mode: 'cors' });
        if (r.ok) { blob = await r.blob(); if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {}); }
      }
      e.feats = blob ? parseTrq(JSON.parse(await blob.text())) : []; e.st = blob ? 'ok' : 'none';
    } catch { e.st = 'err'; }
    trqLabelsDirty = true; requestDraw();
  })();
  return e;
}
const trqZoom = () => Math.max(5, Math.min(11, Math.round(idealZoom()) - 2));
function trqVisible() {
  if (!settings.overlays.includes('trq') || !geoOK()) return [];
  let z = trqZoom(), r; const B = viewBounds();
  for (;;) { r = tileRange(B, z); if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) <= 24 || z <= 5) break; z--; }
  const seen = new Map();
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
    let t = trqTile(z, x, y);
    if (t.st !== 'ok') for (let k = 1; k <= 3 && t.st !== 'ok'; k++) { const p = trqMem.get(`trq:0/${z - k}/${x >> k}/${y >> k}`); if (p) t = p; }
    for (const f of t.feats) if (!seen.has(f.id)) seen.set(f.id, f);
  }
  return [...seen.values()];
}
let trqLabels = [], trqLabelsDirty = true, trqLabelTimer = null, trqViewKey = '';
function drawTrq(ctx) {
  const fs = trqVisible(); if (!fs.length) return;
  for (const f of fs) {
    const [, col] = TRQ_TYPES[f.l] || ['', '#455a64'];
    ctx.beginPath();
    for (const ring of f.rings) ring.forEach((p, i) => { const s = w2s(p[0], p[1]); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); });
    ctx.globalAlpha = 0.08; ctx.fillStyle = col; ctx.fill('evenodd'); ctx.globalAlpha = 1;
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.stroke();
    ctx.lineWidth = 1.8; ctx.strokeStyle = col; ctx.stroke();
  }
  const vk = `${view.tx | 0},${view.ty | 0},${view.z ?? view.s},${view.rot}`;
  if (vk !== trqViewKey) { trqViewKey = vk; trqLabelsDirty = true; }
  if (trqLabelsDirty) { trqLabelsDirty = false; clearTimeout(trqLabelTimer); trqLabelTimer = setTimeout(() => { trqLabels = placeTrqLabels(trqVisible()); requestDraw(); }, gesture.active ? 400 : 150); }
  ctx.font = '600 12.5px -apple-system,Roboto,sans-serif'; ctx.textAlign = 'center';
  for (const L of trqLabels) {
    const [x, y] = w2s(L.lon, L.lat);
    ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.strokeText(L.name, x, y); ctx.fillStyle = L.col; ctx.fillText(L.name, x, y);
    ctx.font = '500 10px -apple-system,Roboto,sans-serif'; ctx.strokeText(L.type, x, y + 13); ctx.fillText(L.type, x, y + 13); ctx.font = '600 12.5px -apple-system,Roboto,sans-serif';
  }
  ctx.textAlign = 'start';
}
// Une étiquette par territoire, au centre de sa partie visible
function placeTrqLabels(fs) {
  const W = innerWidth, top = $('topBar').getBoundingClientRect().bottom + 20, bot = $('infoPanel').getBoundingClientRect().top - 20, step = 22;
  const out = [];
  for (const f of fs) {
    const rings = f.rings.map(r => r.map(p => w2s(p[0], p[1])));
    let sx = 0, sy = 0, n = 0; const pts = [];
    for (let y = top; y < bot; y += step) for (let x = 20; x < W - 20; x += step) {
      let inside = false; for (const r of rings) if (pointInPoly([x, y], r)) inside = !inside;
      if (inside) { sx += x; sy += y; n++; pts.push([x, y]); }
    }
    if (n < 3) continue;
    const cx = sx / n, cy = sy / n; let best = pts[0], bd = 1e18;
    for (const p of pts) { const d = (p[0] - cx) ** 2 + (p[1] - cy) ** 2; if (d < bd) { bd = d; best = p; } }
    if (out.some(o => Math.abs(o.sx - best[0]) < 110 && Math.abs(o.sy - best[1]) < 34)) continue;
    const [lon, lat] = s2w(best[0], best[1]);
    const [type, col] = TRQ_TYPES[f.l] || ['', '#455a64'];
    out.push({ lon, lat, sx: best[0], sy: best[1], name: f.name, type, col, n });
  }
  return out;
}
function trqDrawOn(ctx, toPx, z, x0, y0, x1, y1) { // pour les cartes perso
  const zt = Math.max(5, Math.min(11, z - 2)), k = 2 ** (z - zt);
  const seen = new Map();
  for (let x = Math.floor(x0 / k); x <= Math.floor(x1 / k); x++) for (let y = Math.floor(y0 / k); y <= Math.floor(y1 / k); y++) {
    const t = trqMem.get(`trq:0/${zt}/${x}/${y}`); if (t) for (const f of t.feats) seen.set(f.id, f);
  }
  for (const f of seen.values()) {
    const [, col] = TRQ_TYPES[f.l] || ['', '#455a64'];
    ctx.beginPath(); for (const ring of f.rings) ring.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    ctx.globalAlpha = 0.08; ctx.fillStyle = col; ctx.fill('evenodd'); ctx.globalAlpha = 1; ctx.lineWidth = 2; ctx.strokeStyle = col; ctx.stroke();
  }
}
async function trqPreload(z, x, y) { // charge une tuile vecteur et attend
  const t = trqTile(z, x, y); for (let i = 0; i < 100 && t.st === 'load'; i++) await new Promise(r => setTimeout(r, 50)); return t;
}
window._trqDbg = () => trqLabels.map(l => l.name);

// ============================================================ Numéros de lots : une étiquette par lot, placée au centre visuel du lot
const cadlMem = new Map();
function cadlUrl(z, x, y) {
  const n = 2 ** z, w = tLon(x, n), e = tLon(x + 1, n), nn = tLat(y, n), s = tLat(y + 1, n);
  const env = encodeURIComponent(JSON.stringify({ xmin: w, ymin: s, xmax: e, ymax: nn, spatialReference: { wkid: 4326 } }));
  return `${CAD_URL}/0/query?geometry=${env}&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&outFields=NO_LOT&returnGeometry=true&outSR=4326&maxAllowableOffset=0.000004&geometryPrecision=6&resultRecordCount=2000&f=json`;
}
// Centre visuel (point intérieur le plus loin des bords), calculé une fois par lot
function visualCenter(rings) {
  const r0 = rings[0]; let w = 1e9, e = -1e9, s = 1e9, n = -1e9;
  for (const p of r0) { if (p[0] < w) w = p[0]; if (p[0] > e) e = p[0]; if (p[1] < s) s = p[1]; if (p[1] > n) n = p[1]; }
  const kx = Math.cos(((s + n) / 2) * D2R); // degrés de lon -> unités comparables à la lat
  const inside = (x, y) => { let c = false; for (const r of rings) if (pointInPoly([x, y], r)) c = !c; return c; };
  const dEdge = (x, y) => {
    let m = 1e18;
    for (const r of rings) for (let i = 1; i < r.length; i++) {
      const ax = r[i - 1][0] * kx, ay = r[i - 1][1], bx = r[i][0] * kx, by = r[i][1], px = x * kx, py = y;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx - px, qy = ay + t * dy - py, d = qx * qx + qy * qy; if (d < m) m = d;
    }
    return Math.sqrt(m);
  };
  let best = null, bd = -1; const N = 9;
  const scan = (x0, x1, y0, y1) => {
    for (let i = 0; i <= N; i++) for (let j = 0; j <= N; j++) {
      const x = x0 + (x1 - x0) * i / N, y = y0 + (y1 - y0) * j / N;
      if (!inside(x, y)) continue; const d = dEdge(x, y); if (d > bd) { bd = d; best = [x, y]; }
    }
  };
  scan(w, e, s, n);
  if (best) { const hx = (e - w) / N, hy = (n - s) / N; scan(best[0] - hx, best[0] + hx, best[1] - hy, best[1] + hy); }
  if (!best) return null;
  return { lon: best[0], lat: best[1], r: bd * 111320 }; // r : rayon libre en mètres
}
function parseCadl(j) {
  const out = [];
  for (const f of j.features || []) {
    const no = f.attributes?.NO_LOT; const rings = f.geometry?.rings; if (!no || !rings?.length) continue;
    const c = visualCenter(rings); if (c) out.push({ no: String(no), ...c });
  }
  return out;
}
function cadlTile(x, y) {
  const k = `cadl:0/16/${x}/${y}`;
  let e = cadlMem.get(k); if (e) return e;
  e = { st: 'load', lbl: [] }; cadlMem.set(k, e);
  if (cadlMem.size > 120) cadlMem.delete(cadlMem.keys().next().value);
  (async () => {
    try {
      let blob = (await dbGet('tiles', k))?.blob;
      if (!blob && navigator.onLine) {
        const r = await fetch(cadlUrl(16, x, y), { mode: 'cors' });
        if (r.ok) { blob = await r.blob(); if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {}); }
      }
      e.lbl = blob ? parseCadl(JSON.parse(await blob.text())) : []; e.st = blob ? 'ok' : 'none';
    } catch { e.st = 'err'; }
    requestDraw();
  })();
  return e;
}
async function cadlPreload(x, y) { const t = cadlTile(x, y); for (let i = 0; i < 200 && t.st === 'load'; i++) await new Promise(r => setTimeout(r, 50)); return t; }
const CADL_FONT = '600 11px -apple-system,Roboto,sans-serif';
// Dessine les numéros : un par lot, seulement si le lot est assez grand à l'écran, sans chevauchement
function drawCadlLabels(ctx, list, toPx, mPerPx, clip, noOverlap = true) {
  ctx.font = CADL_FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  const placed = [], seen = new Set();
  const sorted = list.slice().sort((a, b) => b.r - a.r);
  for (const L of sorted) {
    if (seen.has(L.no)) continue; seen.add(L.no);
    const rpx = L.r / mPerPx; if (rpx < 7) continue;
    const [x, y] = toPx(L.lon, L.lat); const w = ctx.measureText(L.no).width;
    if (2 * rpx < w * 0.5) continue; // lot trop petit à cette échelle
    if (clip && (x + w / 2 < clip[0] || x - w / 2 > clip[2] || y + 8 < clip[1] || y - 8 > clip[3])) continue;
    const bx = [x - w / 2 - 2, y - 7, x + w / 2 + 2, y + 7];
    if (noOverlap && placed.some(b => bx[0] < b[2] && bx[2] > b[0] && bx[1] < b[3] && bx[3] > b[1])) continue;
    placed.push(bx);
    ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(L.no, x, y);
    ctx.fillStyle = '#b71c1c'; ctx.fillText(L.no, x, y);
  }
  ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
}
function drawCadl(ctx) {
  if (!settings.overlays.includes('cadastre') || !geoOK() || idealZoom() < 16.5) return;
  const B = viewBounds(), r = tileRange(B, 16); if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 16) return;
  const all = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) { const t = cadlTile(x, y); if (t.st === 'ok') all.push(...t.lbl); }
  if (!all.length) return;
  const [ax, ay] = w2s(B.w, B.n), mid = (B.n + B.s) / 2, [bx, by] = w2s(B.e, B.n);
  const mPerPx = haversine(B.n, B.w, B.n, B.e) / Math.max(1, Math.hypot(bx - ax, by - ay));
  drawCadlLabels(ctx, all, (lon, lat) => w2s(lon, lat), mPerPx, [-50, -20, innerWidth + 50, innerHeight + 20]);
}
// Pour les cartes perso : mêmes positions dans toutes les tuiles (le texte peut déborder sur la voisine)
async function cadlDrawOn(ctx, z, x, y, toPx) {
  if (z < 16) return;
  const k = 2 ** (z - 16), tx = Math.floor(x / k), ty = Math.floor(y / k), all = [];
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const t = await cadlPreload(tx + dx, ty + dy); if (t.st === 'ok') all.push(...t.lbl); }
  const n = 2 ** z, lat = tLat(y + 0.5, n), mPerPx = 40075016.686 * Math.cos(lat * D2R) / (256 * n);
  drawCadlLabels(ctx, all, toPx, mPerPx, [-40, -10, 296, 266], false);
}

// ============================================================ Feuille : onglets
let curTab = 'layers';
function openSheet(tab) { curTab = tab || curTab; $('sheet').classList.remove('hidden'); showTab(curTab); }
function showTab(tab) {
  curTab = tab;
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const t of ['layers', 'bases', 'info', 'settings']) $('tab-' + t).classList.toggle('hidden', t !== tab);
  ({ layers: fillLayers, bases: fillBases, info: fillInfo, settings: fillSettings })[tab]();
}
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
$('btnMenu').onclick = () => openSheet();
$('btnLayersQuick').onclick = () => openSheet(frame?.type === 'base' ? 'bases' : 'layers');
$('btnCloseSheet').onclick = () => $('sheet').classList.add('hidden');
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('sheet').classList.add('hidden'); });

// ---- Calques
const expanded = new Set();
function symbolPreview(l, w = 52, h = 52) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.scale(2, 2);
  drawSymbol(x, l.symbol, w / 4, l.symbol === 'pin' || l.symbol === 'flag' ? h / 2 - 3 : h / 4, l.color, 0.85 * (l.size || 1)); return c.toDataURL();
}
function stylePreview(l) { // aperçu : point, ligne, polygone
  const c = document.createElement('canvas'); c.width = 600; c.height = 140; const x = c.getContext('2d'); x.scale(2, 2);
  x.beginPath(); x.moveTo(200, 18); x.lineTo(285, 22); x.lineTo(275, 55); x.lineTo(205, 52); x.closePath();
  x.globalAlpha = l.fill; x.fillStyle = l.color; x.fill(); x.globalAlpha = 1;
  x.lineJoin = 'round'; x.lineCap = 'round'; x.setLineDash(dashOf(l)); x.lineWidth = l.width; x.strokeStyle = l.color; x.stroke();
  x.beginPath(); x.moveTo(95, 55); x.lineTo(120, 20); x.lineTo(150, 45); x.lineTo(175, 15); x.stroke(); x.setLineDash([]);
  drawSymbol(x, l.symbol, 45, l.symbol === 'pin' || l.symbol === 'flag' ? 50 : 36, l.color, l.size);
  return c;
}
function fillLayers() {
  const el = $('tab-layers'); el.innerHTML = `<div class="row wrap"><button id="lNew">${icon('plus')}Nouveau calque</button><button id="lImp">${icon('download')}Importer</button><button id="lExpAll">${icon('share')}Tout exporter</button></div>`;
  for (const l of layers) {
    const fs = feats.filter(f => f.layerId === l.id && f !== recording);
    const d = document.createElement('div'); d.className = 'lyr';
    d.innerHTML = `<div class="lyr-head"><input class="chk" type="checkbox" ${l.visible ? 'checked' : ''} title="Visible">
      <div class="nm"><img src="${symbolPreview(l)}" width="26" height="26" alt=""><span class="n"></span> <small>(${fs.length})</small></div>
      <button class="radio ${l.id === settings.activeLayer ? 'on' : ''}" title="Calque actif"></button>
      <button class="ib exp">${icon(expanded.has(l.id) ? 'chevU' : 'chevD')}</button></div>`;
    d.querySelector('.n').textContent = l.name;
    d.querySelector('input').onchange = (e) => { l.visible = e.target.checked; saveLayer(l); requestDraw(); };
    d.querySelector('.radio').onclick = () => { settings.activeLayer = l.id; saveSettings(); fillLayers(); };
    d.querySelector('.nm').onclick = async () => { await editLayer(l); fillLayers(); };
    d.querySelector('.exp').onclick = () => { expanded.has(l.id) ? expanded.delete(l.id) : expanded.add(l.id); fillLayers(); };
    if (expanded.has(l.id)) {
      if (!fs.length) { const p = document.createElement('div'); p.className = 'feat'; p.innerHTML = '<span class="hint">Vide</span>'; d.appendChild(p); }
      for (const f of fs.sort((a, b) => b.t - a.t)) {
        const r = document.createElement('div'); r.className = 'feat';
        const ic = { point: 'pin', line: f.track ? 'line' : 'line', polygon: 'polygon' }[f.geom];
        const sub = f.geom === 'point' ? fmtCoord(f.coords[0][0], f.coords[0][1]) : f.geom === 'line' ? fmtDist(lineLen(f.coords)) : fmtArea(polyArea(f.coords));
        r.innerHTML = `<span class="gi">${icon(ic)}</span><div class="t"><span></span><small>${escapeHtml(sub)}</small></div><button>Voir</button>`;
        r.querySelector('.t span').textContent = f.name;
        r.querySelector('button').onclick = () => { if (!geoOK()) return; $('sheet').classList.add('hidden'); const c = f.coords; const m = c.reduce((a, p) => [a[0] + p[0] / c.length, a[1] + p[1] / c.length], [0, 0]); setFollow(false); centerOn(m[0], m[1]); showFeature(f); };
        d.appendChild(r);
      }
    }
    el.appendChild(d);
  }
  const h = document.createElement('p'); h.className = 'hint'; h.textContent = 'Touche un calque pour changer son style, le renommer, l\'exporter ou le supprimer. Le rond à droite désigne le calque actif, où vont les nouveaux éléments. Les calques sont communs à toutes les cartes.';
  el.appendChild(h);
  $('lNew').onclick = async () => { await editLayer(null); fillLayers(); };
  $('lImp').onclick = () => $('layerFileInput').click();
  $('lExpAll').onclick = () => exportDialog(null);
}
async function editLayer(l) {
  const isNew = !l; l = l || { id: uid(), name: 'Calque ' + (layers.length + 1), ...defStyle(PALETTE[(layers.length * 3 + 5) % 10]), visible: true, created: Date.now() };
  const r = await form({ title: isNew ? 'Nouveau calque' : 'Calque', html: '<div class="preview" id="stylePrev"></div>', fields: [
    { id: 'name', label: 'Nom', value: l.name },
    { id: 'color', label: 'Couleur', type: 'color', value: l.color },
    { id: 'symbol', label: 'Symbole des points', type: 'select', options: SYMBOLS, value: l.symbol },
    { id: 'size', label: 'Taille des symboles', type: 'select', options: [['0.75', 'Petit'], ['1', 'Moyen'], ['1.35', 'Grand']], value: String([0.75, 1, 1.35].reduce((a, b) => (Math.abs(b - l.size) < Math.abs(a - l.size) ? b : a))) },
    { id: 'width', label: 'Épaisseur des lignes', type: 'select', options: [['1.5', 'Fine'], ['3', 'Moyenne'], ['5', 'Épaisse'], ['8', 'Très épaisse']], value: String([1.5, 3, 5, 8].reduce((a, b) => (Math.abs(b - l.width) < Math.abs(a - l.width) ? b : a))) },
    { id: 'dash', label: 'Type de trait', type: 'select', options: DASHES, value: l.dash },
    { id: 'fill', label: 'Remplissage des polygones', type: 'select', options: [['0', 'Aucun'], ['0.15', 'Léger'], ['0.3', 'Moyen'], ['0.5', 'Fort']], value: String([0, 0.15, 0.3, 0.5].reduce((a, b) => (Math.abs(b - l.fill) < Math.abs(a - l.fill) ? b : a))) }],
    onChange: (v, body) => { const p = body.querySelector('#stylePrev'); p.innerHTML = ''; const c = stylePreview({ color: v.color, symbol: v.symbol, size: +v.size, width: +v.width, dash: v.dash, fill: +v.fill }); c.style.width = '300px'; c.style.height = '70px'; p.appendChild(c); },
    buttons: isNew ? [{ label: 'Créer', value: 'ok', cls: 'pri', icon: 'check' }]
      : [{ label: 'Enregistrer', value: 'ok', cls: 'pri', icon: 'check' }, { label: 'Exporter', value: 'exp', icon: 'share' }, { label: 'Voir tout', value: 'zoom', icon: 'target' }, { label: 'Supprimer', value: 'del', cls: 'danger', icon: 'trash' }] });
  if (!r) return null;
  const v = r.values;
  Object.assign(l, { name: v.name || l.name, color: v.color, symbol: v.symbol, size: +v.size, width: +v.width, dash: v.dash, fill: +v.fill });
  if (isNew) layers.push(l);
  await saveLayer(l); requestDraw();
  if (r.action === 'exp') await exportDialog(l);
  if (r.action === 'zoom') { $('sheet').classList.add('hidden'); zoomToFeats(feats.filter(f => f.layerId === l.id)); }
  if (r.action === 'del') {
    if (layers.length <= 1) { toast('Il faut garder au moins un calque'); return l; }
    const n = feats.filter(f => f.layerId === l.id).length;
    if (!(await confirmBox(`Supprimer « ${l.name} » et ses ${n} éléments ?`))) return l;
    for (const f of feats.filter(f => f.layerId === l.id)) await dbDel('feats', f.id);
    feats = feats.filter(f => f.layerId !== l.id); layers = layers.filter(x => x !== l); await dbDel('layers', l.id);
    if (settings.activeLayer === l.id) { settings.activeLayer = layers[0].id; saveSettings(); }
    requestDraw(); hidePopup(); return null;
  }
  return l;
}
function zoomToFeats(fs) {
  if (!fs.length || !geoOK()) return;
  const pts = fs.flatMap(f => f.coords).map(c => frame.wgsToBase(c[0], c[1]));
  const sp = pts.map(p => b2s(p[0], p[1]));
  const xs = sp.map(p => p[0]), ys = sp.map(p => p[1]);
  const w = Math.max(...xs) - Math.min(...xs), h = Math.max(...ys) - Math.min(...ys);
  const [cx, cy] = centerPt(); const avail = Math.min(innerWidth - 60, $('infoPanel').getBoundingClientRect().top - $('topBar').getBoundingClientRect().bottom - 60);
  const k = w || h ? avail / Math.max(w, h, 1) : 1;
  const mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
  view.tx += cx - mx; view.ty += cy - my; zoomRotAt(cx, cy, Math.min(k, maxZ / view.z), 0); setFollow(false); applyView();
}

// ---- Export
async function exportDialog(l) {
  const r = await form({ title: l ? `Exporter « ${l.name} »` : 'Exporter tous les calques', fields: [
    { id: 'fmt', label: 'Format', type: 'select', value: 'kml', options: [['kml', 'KML (Google Earth, QGIS) — styles inclus'], ['geojson', 'GeoJSON (QGIS, ArcGIS)'], ['gpx', 'GPX (GPS, points et lignes)'], ['csv', 'CSV des points (lat/lon + E/N)']] }],
    buttons: [{ label: 'Exporter', value: 'ok', cls: 'pri' }] });
  if (!r) return;
  const ls = l ? [l] : layers; const ids = new Set(ls.map(x => x.id));
  const fs = feats.filter(f => ids.has(f.layerId) && f !== recording);
  const base = l ? l.name : 'calques';
  const stamp = new Date().toISOString().slice(0, 10);
  const name = `${base}_${stamp}`.replace(/[^\p{L}\p{N} ._-]/gu, '_');
  if (r.values.fmt === 'geojson') shareFile(name + '.geojson', toGeoJSON(fs), 'application/geo+json');
  if (r.values.fmt === 'kml') shareFile(name + '.kml', toKML(ls, fs, base), 'application/vnd.google-earth.kml+xml');
  if (r.values.fmt === 'gpx') shareFile(name + '.gpx', toGPX(fs), 'application/gpx+xml');
  if (r.values.fmt === 'csv') shareFile(name + '_points.csv', toCSV(fs), 'text/csv');
}
const xmlEsc = (s) => String(s ?? '').replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const iso = (t) => (t ? new Date(t).toISOString() : '');
function toGeoJSON(fs) {
  return JSON.stringify({ type: 'FeatureCollection', features: fs.map(f => {
    const c = f.coords.map(p => (p[2] != null ? [p[0], p[1], p[2]] : [p[0], p[1]]));
    const geometry = f.geom === 'point' ? { type: 'Point', coordinates: c[0] } : f.geom === 'line' ? { type: 'LineString', coordinates: c } : { type: 'Polygon', coordinates: [[...c, c[0]]] };
    const props = { name: f.name, note: f.note || '', layer: layerOf(f).name, date: iso(f.t) };
    if (f.geom === 'line') props.length_m = Math.round(lineLen(f.coords) * 100) / 100;
    if (f.geom === 'polygon') props.area_m2 = Math.round(polyArea(f.coords) * 100) / 100;
    if (f.acc != null) props.precision_m = Math.round(f.acc);
    if (f.track) props.times = f.coords.map(p => iso(p[3]));
    return { type: 'Feature', geometry, properties: props };
  }) }, null, 1);
}
function kmlColor(hex, a = 'ff') { const h = hex.replace('#', ''); return a + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2); }
function toKML(ls, fs, title) {
  const coords = (c) => c.map(p => `${p[0].toFixed(8)},${p[1].toFixed(8)}${p[2] != null ? ',' + p[2].toFixed(2) : ''}`).join(' ');
  let k = `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xmlEsc(title)}</name>\n`;
  for (const l of ls) k += `<Style id="s${l.id}"><IconStyle><color>${kmlColor(l.color)}</color><scale>${l.size}</scale></IconStyle><LineStyle><color>${kmlColor(l.color)}</color><width>${l.width}</width></LineStyle><PolyStyle><color>${kmlColor(l.color, Math.round((l.fill ?? 0.25) * 255).toString(16).padStart(2, '0'))}</color></PolyStyle></Style>\n`;
  for (const l of ls) {
    k += `<Folder><name>${xmlEsc(l.name)}</name>\n`;
    for (const f of fs.filter(f => f.layerId === l.id)) {
      const g = f.geom === 'point' ? `<Point><coordinates>${coords(f.coords)}</coordinates></Point>`
        : f.geom === 'line' ? `<LineString><tessellate>1</tessellate><coordinates>${coords(f.coords)}</coordinates></LineString>`
        : `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords([...f.coords, f.coords[0]])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
      k += `<Placemark><name>${xmlEsc(f.name)}</name>${f.note ? `<description>${xmlEsc(f.note)}</description>` : ''}${f.t ? `<TimeStamp><when>${iso(f.t)}</when></TimeStamp>` : ''}<styleUrl>#s${l.id}</styleUrl>${g}</Placemark>\n`;
    }
    k += '</Folder>\n';
  }
  return k + '</Document></kml>\n';
}
function toGPX(fs) {
  let g = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Groma" xmlns="http://www.topografix.com/GPX/1/1">\n`;
  for (const f of fs.filter(f => f.geom === 'point')) { const p = f.coords[0]; g += ` <wpt lat="${p[1].toFixed(8)}" lon="${p[0].toFixed(8)}">${p[2] != null ? `<ele>${p[2].toFixed(2)}</ele>` : ''}${p[3] ? `<time>${iso(p[3])}</time>` : ''}<name>${xmlEsc(f.name)}</name>${f.note ? `<desc>${xmlEsc(f.note)}</desc>` : ''}</wpt>\n`; }
  for (const f of fs.filter(f => f.geom !== 'point')) {
    const c = f.geom === 'polygon' ? [...f.coords, f.coords[0]] : f.coords;
    g += ` <trk><name>${xmlEsc(f.name)}</name><trkseg>\n` + c.map(p => `  <trkpt lat="${p[1].toFixed(8)}" lon="${p[0].toFixed(8)}">${p[2] != null ? `<ele>${p[2].toFixed(2)}</ele>` : ''}${p[3] ? `<time>${iso(p[3])}</time>` : ''}</trkpt>`).join('\n') + `\n </trkseg></trk>\n`;
  }
  return g + '</gpx>\n';
}
function toCSV(fs) {
  let s = 'calque;nom;latitude;longitude;altitude_gnss;precision_m;est;nord;systeme;note;date\n';
  const q = (v) => (/[;"\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : (v ?? ''));
  for (const f of fs.filter(f => f.geom === 'point')) {
    const p = f.coords[0], pr = dispProj(p[0]); const [E, N] = pr.conv.forward([p[0], p[1]]);
    s += [layerOf(f).name, f.name, p[1].toFixed(8), p[0].toFixed(8), p[2] != null ? p[2].toFixed(2) : '', f.acc != null ? Math.round(f.acc) : '', E.toFixed(3), N.toFixed(3), pr.name, f.note, iso(f.t)].map(q).join(';') + '\n';
  }
  return '﻿' + s;
}
function shareFile(name, text, type) { return shareBlob(name, new Blob([text], { type })); }
async function shareBlob(name, blob) {
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}

// ---- Import GPX / KML / GeoJSON -> nouveau calque
$('layerFileInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const text = await file.text(); const items = parseVector(text, file.name);
    if (!items.length) return toast('Aucun point, ligne ou polygone trouvé');
    const l = { id: uid(), name: file.name.replace(/\.[^.]+$/, ''), ...defStyle(['#2f80ed', '#2fb36b', '#e07b00', '#00a3a3'][layers.length % 4]), visible: true, created: Date.now() };
    layers.push(l); await saveLayer(l);
    for (const it of items) { const f = { id: uid(), layerId: l.id, t: Date.now(), note: '', ...it }; feats.push(f); await saveFeat(f); }
    toast(`${items.length} éléments importés dans « ${l.name} »`); fillLayers(); requestDraw(); zoomToFeats(feats.filter(f => f.layerId === l.id));
  } catch (err) { console.error(err); toast('Import impossible : ' + err.message, 4000); }
});
function parseVector(text, fname) {
  const out = [];
  if (/\.(geo)?json$/i.test(fname) || text.trim().startsWith('{')) {
    const gj = JSON.parse(text); const fsx = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ geometry: gj, properties: {} }];
    for (const f of fsx) {
      const nm = f.properties?.name || f.properties?.Name || f.properties?.nom || f.properties?.title || '';
      const add = (g) => {
        if (!g) return;
        if (g.type === 'Point') out.push({ geom: 'point', coords: [[g.coordinates[0], g.coordinates[1], g.coordinates[2] ?? null]], name: nm || 'Point' });
        else if (g.type === 'LineString') out.push({ geom: 'line', coords: g.coordinates.map(c => [c[0], c[1], c[2] ?? null]), name: nm || 'Ligne' });
        else if (g.type === 'Polygon') { const r = g.coordinates[0].map(c => [c[0], c[1], c[2] ?? null]); r.pop(); out.push({ geom: 'polygon', coords: r, name: nm || 'Polygone' }); }
        else if (g.type.startsWith('Multi')) for (const c of g.coordinates) add({ type: g.type.slice(5), coordinates: c });
        else if (g.type === 'GeometryCollection') g.geometries.forEach(add);
      };
      add(f.geometry);
    }
    return out;
  }
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  const T = (el, n) => [...el.getElementsByTagName(n)];
  const txt = (el, n) => T(el, n)[0]?.textContent?.trim() || '';
  if (doc.documentElement.nodeName.toLowerCase() === 'gpx') {
    for (const w of T(doc, 'wpt')) out.push({ geom: 'point', coords: [[+w.getAttribute('lon'), +w.getAttribute('lat'), txt(w, 'ele') ? +txt(w, 'ele') : null, Date.parse(txt(w, 'time')) || null]], name: txt(w, 'name') || 'Point', note: txt(w, 'desc') });
    for (const t of [...T(doc, 'trk'), ...T(doc, 'rte')]) {
      const segs = t.nodeName === 'rte' ? [t] : T(t, 'trkseg');
      for (const s of segs) {
        const pts = [...T(s, 'trkpt'), ...T(s, 'rtept')].map(p => [+p.getAttribute('lon'), +p.getAttribute('lat'), txt(p, 'ele') ? +txt(p, 'ele') : null, Date.parse(txt(p, 'time')) || null]);
        if (pts.length > 1) out.push({ geom: 'line', coords: pts, name: txt(t, 'name') || 'Trace', track: true });
      }
    }
    return out;
  }
  const kc = (s) => s.trim().split(/\s+/).map(c => c.split(',').map(Number)).filter(c => c.length >= 2 && isFinite(c[0])).map(c => [c[0], c[1], c[2] ?? null]);
  for (const pm of T(doc, 'Placemark')) {
    const nm = [...pm.children].find(c => c.nodeName === 'name')?.textContent || '';
    for (const p of T(pm, 'Point')) out.push({ geom: 'point', coords: kc(txt(p, 'coordinates')).slice(0, 1), name: nm || 'Point' });
    for (const l of T(pm, 'LineString')) out.push({ geom: 'line', coords: kc(txt(l, 'coordinates')), name: nm || 'Ligne' });
    for (const p of T(pm, 'Polygon')) { const ob = T(p, 'outerBoundaryIs')[0] || p; const r = kc(txt(ob, 'coordinates')); if (r.length > 3) { r.pop(); out.push({ geom: 'polygon', coords: r, name: nm || 'Polygone' }); } }
  }
  return out;
}

// ---- Fonds de carte et hors ligne
async function fillBases() {
  const el = $('tab-bases'); el.innerHTML = '';
  const isBase = frame?.type === 'base';
  const h = (t) => { const d = document.createElement('div'); d.className = 'h4'; d.textContent = t; el.appendChild(d); };
  h('Fond de carte');
  if (frame?.baseOverride) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Carte perso : son image sert de fond. Les superpositions et tes calques restent disponibles.'; el.appendChild(p); }
  else if (!isBase) {
    const o = document.createElement('label'); o.className = 'opt';
    o.innerHTML = `<input type="checkbox" ${settings.underPdf ? 'checked' : ''}><div class="d">Afficher le fond sous la carte PDF<small>Utile autour du PDF ou avec un PDF transparent</small></div>`;
    o.querySelector('input').onchange = (e) => { settings.underPdf = e.target.checked; saveSettings(); applyView(); fillBases(); };
    el.appendChild(o);
    if (settings.underPdf) {
      const sl = document.createElement('label'); sl.className = 'slider';
      sl.innerHTML = `Opacité du PDF <input type="range" min="0.2" max="1" step="0.05" value="${settings.pdfOpacity}"><span>${Math.round(settings.pdfOpacity * 100)} %</span>`;
      sl.querySelector('input').oninput = (e) => { settings.pdfOpacity = +e.target.value; sl.querySelector('span').textContent = Math.round(settings.pdfOpacity * 100) + ' %'; saveSettings(); applyView(); };
      el.appendChild(sl);
    }
  }
  const groups = {};
  for (const [id, S] of Object.entries(SOURCES)) if (S.kind === 'base' && !S.local) (groups[S.group] = groups[S.group] || []).push([id, S]);
  const mk = (type, name, checked, label, sub, onchange, disabled) => {
    const o = document.createElement('label'); o.className = 'opt';
    o.innerHTML = `<input type="${type}" name="${name}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><div class="d"><span></span><small></small></div>`;
    o.querySelector('span').textContent = label; o.querySelector('small').textContent = sub;
    o.querySelector('input').onchange = onchange; el.appendChild(o);
  };
  for (const [g, list] of Object.entries(groups)) {
    const t = document.createElement('div'); t.className = 'hint'; t.style.margin = '10px 0 2px'; t.textContent = g; el.appendChild(t);
    for (const [id, S] of list) mk('radio', 'base', settings.base === id, S.name, (S.dl ? 'Téléchargeable hors ligne' : 'En ligne seulement (tuiles consultées gardées en cache)') + (S.noCors ? ' · téléchargement bloqué par le serveur' : ''),
      () => { settings.base = id; saveSettings(); applyView(); }, (!isBase && !settings.underPdf) || !!frame?.baseOverride);
  }
  mk('radio', 'base', !settings.base, 'Aucun fond', '', () => { settings.base = null; saveSettings(); applyView(); }, !isBase && !settings.underPdf);
  h('Superpositions');
  for (const [id, S] of Object.entries(SOURCES)) if (S.kind === 'overlay')
    mk('checkbox', 'ov', settings.overlays.includes(id), S.name, `Interrogeable (touche la carte) · ${id === 'cadastre' ? 'visible à partir d\'environ 1:30 000' : id === 'trq' ? 'limites des zecs, réserves fauniques et parcs (Sépaq)' : 'visible à partir d\'environ 1:250 000'} · sur les PDF aussi`, (e) => {
      settings.overlays = e.target.checked ? [...new Set([...settings.overlays, id])] : settings.overlays.filter(x => x !== id); saveSettings(); requestDraw();
    });
  h('Hors ligne');
  { const o = document.createElement('label'); o.className = 'opt';
    o.innerHTML = `<input type="checkbox" ${settings.showZones ? 'checked' : ''}><div class="d">Afficher les limites des zones téléchargées<small>Un contour par couche, avec ses niveaux de zoom</small></div>`;
    o.querySelector('input').onchange = (e) => { settings.showZones = e.target.checked; saveSettings(); requestDraw(); }; el.appendChild(o); }
  const b = document.createElement('div'); b.className = 'row wrap';
  b.innerHTML = `<button id="bDl">${icon('frame')}Zone affichée</button><button id="bDlP">${icon('polygon')}Tracer un polygone</button>`;
  el.appendChild(b); $('bDl').onclick = () => downloadDialog(); $('bDlP').onclick = () => { $('sheet').classList.add('hidden'); startEdit('dlzone'); toast('Place les sommets de la zone avec la croix, puis valide'); };
  const zones = (await dbAll('zones')).sort((a, b) => b.t - a.t);
  for (const z of zones) {
    const d = document.createElement('div'); d.className = 'feat'; d.style.paddingLeft = '0';
    d.innerHTML = `<div class="t"><span></span><small>${zoneDesc(z)}</small></div><button class="v">Voir</button><button class="ib x">${icon('trash')}</button>`;
    d.querySelector('span').textContent = z.name;
    d.querySelector('.v').onclick = () => { $('sheet').classList.add('hidden'); fitBounds(z.b); showZone(z); };
    d.querySelector('.x').onclick = async () => { if (!(await confirmBox(`Supprimer la zone « ${z.name} » ?`))) return; await deleteZone(z); fillBases(); };
    el.appendChild(d);
  }
  const n = await dbCount('tiles');
  const p = document.createElement('p'); p.className = 'hint';
  p.innerHTML = `${n} tuiles stockées sur le téléphone. `;
  const clr = document.createElement('button'); clr.textContent = 'Tout vider'; clr.style.padding = '4px 10px';
  clr.onclick = async () => { if (!(await confirmBox('Supprimer toutes les tuiles, zones et données hors ligne ?', 'Vider'))) return; await dbClear('tiles'); await dbClear('zones'); zonesMem = []; await dbClear('vcache'); vcache = null; tcache.clear(); fillBases(); requestDraw(); };
  p.appendChild(clr); el.appendChild(p);
  const a = document.createElement('p'); a.className = 'hint';
  a.textContent = 'Sources : OpenStreetMap, OpenTopoMap et Esri ne permettent pas le téléchargement en masse ; leurs tuiles consultées restent en cache. Les données du Québec (CC BY 4.0) et de RNCan (Licence du gouvernement ouvert) sont téléchargeables.';
  el.appendChild(a);
}
function zoneDesc(z) {
  const lv = z.levels ? Object.entries(z.levels).filter(([id]) => !SOURCES[id]?.hidden).map(([id, l]) => `${SOURCES[id]?.short || id} z${l[0]}–${l[1]}`).join(', ') : `zoom ${z.z0}–${z.z1}`;
  return `${z.count} tuiles${z.vec ? ` · ${z.vec} objets interrogeables` : ''} · ${(z.bytes / 1048576).toFixed(1).replace('.', ',')} Mo · ${lv} · ${new Date(z.t).toLocaleDateString('fr-CA')}${z.poly ? ' · polygone' : ''}`;
}
function showZone(z) {
  selected = null; pressPt = null; selZone = z; requestDraw();
  showPopup(`<div class="ttl">${escapeHtml(z.name)}</div><div class="sub">Zone hors ligne</div>${escapeHtml(zoneDesc(z))}`, [
    ['Compléter', () => { hidePopup(); runDownload(z, tilesFor(z.ids || [], z.b, z.levels || zoneLevels(z.ids || [], z.z1), z.poly)); }, 'download'],
    ['Supprimer', async () => { if (!(await confirmBox(`Supprimer la zone « ${z.name} » et ses tuiles ?`))) return; hidePopup(); await deleteZone(z); toast('Zone supprimée'); }, 'trash'],
    ['Fermer', hidePopup, 'close']]);
}
function fitBounds(b) {
  const [cx, cy] = centerPt();
  const p1 = frame.wgsToBase(b.w, b.n), p2 = frame.wgsToBase(b.e, b.s);
  const w = Math.abs(p2[0] - p1[0]), h = Math.abs(p2[1] - p1[1]);
  view.rot = 0; view.z = Math.min(maxZ, Math.min((innerWidth - 40) / w, ($('infoPanel').getBoundingClientRect().top - $('topBar').getBoundingClientRect().bottom - 40) / h));
  view.tx = 0; view.ty = 0; centerOn((b.w + b.e) / 2, (b.n + b.s) / 2);
}
function rectHitsPoly(r, poly) { // r = {w,e,s,n} en degrés
  if (!poly) return true;
  const cs = [[r.w, r.n], [r.e, r.n], [r.e, r.s], [r.w, r.s]];
  if (cs.some(c => pointInPoly(c, poly))) return true;
  if (poly.some(p => p[0] >= r.w && p[0] <= r.e && p[1] >= r.s && p[1] <= r.n)) return true;
  const X = (a, b, c, d) => { const o = (p, q, t) => Math.sign((q[0] - p[0]) * (t[1] - p[1]) - (q[1] - p[1]) * (t[0] - p[0])); return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b); };
  for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; for (let k = 0; k < 4; k++) if (X(p, q, cs[k], cs[(k + 1) % 4])) return true; }
  return false;
}
function zoneLevels(ids, cap) { const L = {}; for (const id of ids) { const S = SOURCES[id]; L[id] = [Math.max(S.zmin, 3), Math.min(S.dlMax ?? S.zmax, cap ?? 99)]; } return L; }
function tilesFor(ids, B, levels, poly, count) {
  const list = []; let n = 0;
  for (const id of ids) { const S = SOURCES[id], [lo, hi] = levels[id] || [S.zmin, S.zmax];
    for (let z = lo; z <= hi; z++) { const r = tileRange(B, z), nn = 2 ** z;
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
        if (poly && !rectHitsPoly({ w: tLon(x, nn), e: tLon(x + 1, nn), n: tLat(y, nn), s: tLat(y + 1, nn) }, poly)) continue;
        for (let i = 0; i < nUrls(S); i++) { n++; if (!count) list.push([id, i, z, x, y]); } } } }
  return count ? n : list;
}
async function downloadDialog(opt = {}) {
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (!navigator.onLine) return toast('Connexion requise pour télécharger');
  const poly = opt.poly || null;
  const B = poly ? { w: Math.min(...poly.map(p => p[0])), e: Math.max(...poly.map(p => p[0])), s: Math.min(...poly.map(p => p[1])), n: Math.max(...poly.map(p => p[1])) } : viewBounds();
  const cands = Object.entries(SOURCES).filter(([, S]) => S.dl);
  const defIds = new Set([settings.base, ...settings.overlays].filter(id => SOURCES[id]?.dl));
  if (!defIds.size) defIds.add('bdtq');
  const est = (cap) => { const n = tilesFor([...defIds], B, zoneLevels([...defIds], cap), poly, true); return `≈ ${n.toLocaleString('fr-CA')} tuiles, ${Math.max(1, Math.round(n * 0.022))} Mo`; };
  const opts = [['max', `Détail maximal de chaque couche (${est(null)})`]];
  for (const cap of [18, 17, 16, 15, 14]) opts.push([String(cap), `Jusqu'au zoom ${cap} (${est(cap)})`]);
  const r = await form({ title: poly ? 'Télécharger le polygone' : 'Télécharger la zone affichée', html: `<p class="hint">Tous les niveaux sont téléchargés, du plus général jusqu'au détail choisi. ${poly ? 'Seules les tuiles qui touchent le polygone sont prises.' : 'Astuce : un polygone limite le nombre de tuiles.'} Les estimations portent sur les sources cochées par défaut.</p>`, fields: [
    { id: 'name', label: 'Nom de la zone', value: 'Zone ' + new Date().toLocaleDateString('fr-CA') },
    ...cands.map(([id, S]) => ({ id: 'src_' + id, label: 'Image : ' + S.name + ` (jusqu'au zoom ${S.dlMax ?? S.zmax})` + (S.noCors ? ' — bloqué par le serveur' : ''), type: 'check', value: defIds.has(id), disabled: S.noCors })),
    { id: 'vec_geod', label: 'Données interrogeables : points géodésiques', type: 'check', value: settings.overlays.includes('geod') },
    { id: 'vec_cadastre', label: 'Données interrogeables : lots du cadastre', type: 'check', value: settings.overlays.includes('cadastre') },
    { id: 'vec_role', label: 'Données interrogeables : évaluations foncières', type: 'check', value: settings.overlays.includes('cadastre') },
    { id: 'z1', label: 'Détail', type: 'select', options: opts, value: 'max' }],
    buttons: [{ label: 'Télécharger', value: 'ok', cls: 'pri', icon: 'download' }] });
  if (!r) return;
  const ids = cands.map(([id]) => id).filter(id => r.values['src_' + id]);
  const vec = ['geod', 'cadastre'].filter(id => r.values['vec_' + id]);
  if (!ids.length && !vec.length && !r.values.vec_role) return toast('Aucune source choisie');
  const levels = zoneLevels(ids, r.values.z1 === 'max' ? null : +r.values.z1);
  if (ids.includes('cadastre')) { ids.push('cadl'); levels.cadl = [16, 16]; }
  const list = tilesFor(ids, B, levels, poly);
  if (list.length > 120000) return toast(`Trop de tuiles (${list.length.toLocaleString('fr-CA')}). Réduis la zone, trace un polygone ou baisse le détail.`, 5000);
  if (list.length > 30000 && !(await form({ title: `${list.length.toLocaleString('fr-CA')} tuiles (≈ ${Math.round(list.length * 0.022)} Mo)`, html: '<p>Le téléchargement peut prendre plusieurs minutes. Garde l\'app ouverte.</p>', buttons: [{ label: 'Continuer', value: 'ok', cls: 'pri' }] }))) return;
  if (r.values.vec_role) roleTilesFor([B.w, B.s, B.e, B.n]).then(rows => rows && toast(`Évaluations foncières gardées hors ligne : ${rows.length} unités`)).catch(() => {});
  $('sheet').classList.add('hidden');
  const zs = Object.values(levels);
  runDownload({ id: uid(), name: r.values.name, ids, vecReq: vec, role: !!r.values.vec_role, b: B, poly, levels, z0: zs.length ? Math.min(...zs.map(l => l[0])) : 0, z1: zs.length ? Math.max(...zs.map(l => l[1])) : 0, t: Date.now() }, list);
}
let dlAbort = false;
$('dlCancel').onclick = () => { dlAbort = true; };
async function runDownload(zone, list) {
  dlAbort = false; let done = 0, ok = 0, fail = 0, bytes = 0, blocked = new Set();
  $('dlPanel').classList.remove('hidden');
  const upd = () => { $('dlText').textContent = `« ${zone.name} » : ${done}/${list.length} tuiles · ${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo${fail ? ` · ${fail} échecs` : ''}`; $('dlBar').style.width = (100 * done / list.length) + '%'; };
  let idx = 0;
  const worker = async () => {
    while (idx < list.length && !dlAbort) {
      const [id, i, z, x, y] = list[idx++]; const k = tkey(id, i, z, x, y);
      try {
        const have = await dbGet('tiles', k);
        if (have) { ok++; bytes += have.blob.size; }
        else {
          const res = await fetch(tileUrl(SOURCES[id], i, z, x, y), { mode: 'cors' });
          if (res.ok) { const blob = await res.blob(); await dbPut('tiles', { k, blob, t: Date.now() }); ok++; bytes += blob.size; } else fail++;
        }
      } catch { fail++; blocked.add(id); }
      done++; if (done % 8 === 0) upd();
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  upd();
  zone.vec = 0;
  if (!dlAbort && zone.vecReq?.length) {
    $('dlText').textContent = 'Données interrogeables…';
    try { zone.vec = await downloadVectors(zone.b, zone.vecReq, (n) => { $('dlText').textContent = `Données interrogeables : ${n} objets`; }); }
    catch (e) { toast('Données interrogeables non téléchargées : ' + e.message, 5000); }
  }
  $('dlPanel').classList.add('hidden');
  zone.count = ok; zone.bytes = bytes;
  if (ok || zone.vec) { zone.count = Math.max(ok, zone.count || 0); await dbPut('zones', zone); zonesMem = await dbAll('zones'); }
  if (blocked.size && fail > list.length * 0.5) { for (const id of blocked) SOURCES[id].noCors = true; toast('Le serveur a refusé le téléchargement (' + [...blocked].map(id => SOURCES[id].name).join(', ') + ').', 6000); }
  else toast(dlAbort ? `Téléchargement interrompu : ${ok} tuiles gardées` : `Zone prête hors ligne : ${ok} tuiles, ${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo${fail ? ` (${fail} manquantes)` : ''}`, 5000);
  tcache.forEach((e) => { if (e.st !== 'ok') e.st = 'stale'; }); for (const [k, e] of [...tcache]) if (e.st === 'stale') tcache.delete(k);
  requestDraw();
}
function zoneCovers(zn, id, z, x, y) {
  const lv = zn.levels?.[id] || (zn.ids?.includes(id) ? [zn.z0, zn.z1] : null); if (!lv || z < lv[0] || z > lv[1]) return false;
  const n = 2 ** z, cx = tLon(x + 0.5, n), cy = tLat(y + 0.5, n);
  return zn.poly ? rectHitsPoly({ w: tLon(x, n), e: tLon(x + 1, n), n: tLat(y, n), s: tLat(y + 1, n) }, zn.poly) : (cx >= zn.b.w && cx <= zn.b.e && cy >= zn.b.s && cy <= zn.b.n);
}
async function deleteZone(z) {
  const others = zonesMem.filter(o => o.id !== z.id);
  busy(true, 'Suppression…');
  for (const [id, i, zz, x, y] of tilesFor(z.ids || [], z.b, z.levels || zoneLevels(z.ids || [], z.z1), z.poly)) {
    if (others.some(o => zoneCovers(o, id, zz, x, y))) continue;
    await dbDel('tiles', tkey(id, i, zz, x, y));
  }
  await dbDel('zones', z.id); zonesMem = await dbAll('zones'); tcache.clear(); busy(false); requestDraw();
}

// ---- Infos carte et réglages
function fillInfo() {
  let info = '';
  if (frame?.type === 'base') info = '<b>Carte de base</b> (Web Mercator)<br>Fond : ' + escapeHtml(SOURCES[settings.base]?.name || 'aucun');
  else if (cur) {
    const m = cur.meta; info = `<b>${escapeHtml(m.name)}</b><br>Page ${m.page} / ${m.numPages} · ${(m.size / 1048576).toFixed(1).replace('.', ',')} Mo`;
    if (G) {
      const ptm = 0.3528, sc = Math.hypot(G.M.p[1], G.M.q[1]);
      info += `<br>Géoréférencement : ${G.kind}<br>Système : ${escapeHtml(G.crs.name)}${G.crs.code ? ' (EPSG:' + G.crs.code + ')' : ''}`;
      if (!isGeographic(G.crs.def)) info += `<br>Échelle approx. 1:${Math.round(1000 / (sc * ptm)).toLocaleString('fr-CA')}`;
      info += `<br>Résidu de calage : ${(G.M.rmsPt * ptm).toFixed(2).replace('.', ',')} mm sur la page`;
    } else info += '<br>Aucun géoréférencement détecté';
  }
  const nb = { point: 0, line: 0, polygon: 0 }; feats.forEach(f => nb[f.geom]++);
  info += `<br><br>Calques : ${layers.length} · ${nb.point} points · ${nb.line} lignes/traces · ${nb.polygon} polygones`;
  $('tab-info').innerHTML = `<div class="mapinfo">${info}</div>`;
}
function fillSettings() {
  $('setFmt').value = settings.fmt; $('setDecl').value = settings.decl; $('setRot').checked = settings.rot;
  $('setLabels').checked = settings.labels; $('setCache').checked = settings.cache;
  $('setTheme').value = settings.theme || 'light';
  $('verInfo').textContent = 'Groma v' + APP_VERSION;
}
$('setTheme').onchange = (e) => { settings.theme = e.target.value; saveSettings(); applyTheme(); };
$('setFmt').onchange = (e) => { settings.fmt = e.target.value; saveSettings(); requestDraw(); };
$('setDecl').onchange = (e) => { settings.decl = parseFloat(String(e.target.value).replace(',', '.')) || 0; saveSettings(); };
$('setRot').onchange = (e) => { settings.rot = e.target.checked; saveSettings(); if (!settings.rot) animateRot(0); };
$('setLabels').onchange = (e) => { settings.labels = e.target.checked; saveSettings(); requestDraw(); };
$('setCache').onchange = (e) => { settings.cache = e.target.checked; saveSettings(); };

// ============================================================ Démarrage
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(e => console.warn('SW', e));
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
loadData().then(renderList);
navigator.geolocation?.getCurrentPosition?.((p) => { lastFix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }; renderList(); }, () => {}, { maximumAge: 600000, timeout: 20000 });
window.__gpt = { identifyAt, view, get frame() { return frame; }, get feats() { return feats; }, get layers() { return layers; }, w2s: (a, b) => w2s(a, b), s2w: (a, b) => s2w(a, b), centerPt, applyView, zoomRotAt, toGeoJSON, toKML, toGPX, toCSV, parseVector, extractGeoref };

// ============================================================ Cartes perso : pyramide de tuiles locale (+ export GeoPDF à la demande)
const WKT_3857 = 'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","3857"]]';
const mercPx = (lon, lat, z) => { const n = 256 * 2 ** z, s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R); return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
const pxLonLat = (x, y, z) => { const n = 256 * 2 ** z; return [(x / n) * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * R2D]; };
const CM_MAX_TILES = 60000;
const dbDelPrefix = (st, prefix) => tx(st, 'readwrite', s => s.delete(IDBKeyRange.bound(prefix, prefix + '￿')));

function registerCustomSource(m) {
  SOURCES['cm_' + m.id] = { short: 'Carte perso', zc: '#37474f', name: m.name, kind: 'base', zmin: m.zmin, zmax: m.zmax, dl: false, local: true, urls: [''], attr: 'Carte perso · ' + (m.attr || '') };
}
function cmTiles(B, poly, z) {
  const r = tileRange(B, z), n = 2 ** z, out = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++)
    if (!poly || rectHitsPoly({ w: tLon(x, n), e: tLon(x + 1, n), n: tLat(y, n), s: tLat(y + 1, n) }, poly)) out.push([x, y]);
  return out;
}

async function createMapDialog({ bounds, poly }) {
  if (frame?.type !== 'base') return toast('Ouvre la Carte de base pour créer une carte');
  const B = poly ? { w: Math.min(...poly.map(p => p[0])), e: Math.max(...poly.map(p => p[0])), s: Math.min(...poly.map(p => p[1])), n: Math.max(...poly.map(p => p[1])) } : bounds;
  const okSrc = Object.entries(SOURCES).filter(([, S]) => S.dl && !S.noCors);
  const baseDef = SOURCES[settings.base]?.dl ? settings.base : 'bdtq';
  const lat = (B.s + B.n) / 2;
  const zOpts = [];
  const natMax = Math.max(...okSrc.filter(([, S]) => S.kind === 'base').map(([, S]) => S.zmax));
  for (let z = natMax; z >= 10; z--) {
    const n = cmTiles(B, poly, z).length, tot = Math.round(n * 1.34);
    if (tot > CM_MAX_TILES) continue;
    const res = 156543.034 * Math.cos(lat * D2R) / 2 ** z;
    zOpts.push([String(z), `${z === natMax ? 'Détail maximal · ' : ''}${res < 1 ? res.toFixed(2).replace('.', ',') : res.toFixed(1).replace('.', ',')} m/pixel · ${tot.toLocaleString('fr-CA')} tuiles · ≈ ${Math.max(1, Math.round(tot * 0.03))} Mo`]);
  }
  if (!zOpts.length) return toast('Zone trop grande : réduis-la ou trace un polygone plus petit', 4500);
  const r = await form({ title: 'Créer une carte', html: '<p class="hint">La carte est stockée sur le téléphone en tuiles (rapide à ouvrir, même très détaillée) et utilisable hors ligne. Tu peux l\'exporter en GeoPDF depuis la liste des cartes. Seules les sources dont la licence permet la copie sont proposées.</p>', fields: [
    { id: 'name', label: 'Nom', value: 'Carte ' + new Date().toLocaleDateString('fr-CA') },
    { id: 'base', label: 'Fond', type: 'select', value: baseDef, options: [...okSrc.filter(([, S]) => S.kind === 'base').map(([id, S]) => [id, `${S.name} (détail natif z${S.zmax})`]), ['', 'Aucun (blanc)']] },
    ...okSrc.filter(([, S]) => S.kind === 'overlay').map(([id, S]) => ({ id: 'ov_' + id, label: S.name, type: 'check', value: settings.overlays.includes(id) })),
    { id: 'feats', label: 'Inclure mes calques visibles', type: 'check', value: true },
    { id: 'z', label: 'Détail (au-delà du détail natif du fond, l\'image est agrandie)', type: 'select', options: zOpts, value: zOpts[0][0] }],
    buttons: [{ label: 'Créer', value: 'ok', cls: 'pri', icon: 'check' }] });
  if (!r) return;
  const v = r.values;
  const srcs = [v.base, ...okSrc.filter(([id, S]) => S.kind === 'overlay' && v['ov_' + id]).map(([id]) => id)].filter(Boolean);
  try { await buildCustomMap({ name: v.name, B, poly, z: +v.z, srcs, withFeats: v.feats }); }
  catch (e) { console.error(e); busy(false); toast('Création impossible : ' + e.message, 5000); }
}
async function tileBitmap(id, i, z, x, y) {
  const k = tkey(id, i, z, x, y);
  let blob = (await dbGet('tiles', k))?.blob;
  if (!blob) {
    if (!navigator.onLine || SOURCES[id].local) return null;
    const r = await fetch(tileUrl(SOURCES[id], i, z, x, y), { mode: 'cors' });
    if (!r.ok) return null; blob = await r.blob();
    if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {});
  }
  return SOURCES[id].outline ? outlineBitmap(blob) : createImageBitmap(blob);
}
const toPng = (c) => new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('image illisible'))), 'image/png'));
function tileInsidePoly(x, y, n, poly) {
  const cs = [[tLon(x, n), tLat(y, n)], [tLon(x + 1, n), tLat(y, n)], [tLon(x + 1, n), tLat(y + 1, n)], [tLon(x, n), tLat(y + 1, n)]];
  if (!cs.every(c => pointInPoly(c, poly))) return false;
  const w = cs[0][0], e = cs[1][0], nn = cs[0][1], ss = cs[2][1];
  return !poly.some(p => p[0] > w && p[0] < e && p[1] > ss && p[1] < nn);
}
// Niveaux inférieurs : réduction des tuiles enfants, fond transparent là où il n'y a rien
async function buildPyramid(sid, z, tiles) {
  let level = tiles.map(([x, y]) => [x, y]), zmin = z, bytes = 0;
  for (let zz = z - 1; zz >= Math.max(3, z - 10) && level.length > 1; zz--) {
    const parents = [...new Map(level.map(([x, y]) => [`${x >> 1}_${y >> 1}`, [x >> 1, y >> 1]])).values()];
    let n = 0;
    for (const [px, py] of parents) {
      const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d');
      let opaque = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const rec = await dbGet('tiles', `${sid}:0/${zz + 1}/${px * 2 + dx}/${py * 2 + dy}`);
        if (rec) { if (rec.blob.type === 'image/jpeg') opaque++; const bm = await createImageBitmap(rec.blob); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bm, dx * 128, dy * 128, 128, 128); bm.close?.(); }
      }
      const blob = opaque === 4 ? await toJpeg(c) : await toPng(c); bytes += blob.size;
      await dbPut('tiles', { k: `${sid}:0/${zz}/${px}/${py}`, blob, t: Date.now() });
      if (++n % 20 === 0) $('busyText').textContent = `Aperçus : zoom ${zz} (${n} / ${parents.length})…`;
    }
    level = parents; zmin = zz;
  }
  return { zmin, bytes };
}
// Vignette centrée sur l'emprise de la carte
async function tileMapThumb(sid, B, zmin, zmax) {
  let z = zmax; while (z > zmin) { const a = mercPx(B.w, B.n, z), b = mercPx(B.e, B.s, z); if (Math.max(b[0] - a[0], b[1] - a[1]) <= 320) break; z--; }
  const a = mercPx(B.w, B.n, z), b = mercPx(B.e, B.s, z), W = Math.max(1, Math.ceil(b[0] - a[0])), H = Math.max(1, Math.ceil(b[1] - a[1]));
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  for (let x = Math.floor(a[0] / 256); x <= Math.floor(b[0] / 256); x++) for (let y = Math.floor(a[1] / 256); y <= Math.floor(b[1] / 256); y++) {
    const rec = await dbGet('tiles', `${sid}:0/${z}/${x}/${y}`); if (!rec) continue;
    const bm = await createImageBitmap(rec.blob); ctx.drawImage(bm, x * 256 - a[0], y * 256 - a[1]); bm.close?.();
  }
  const s = Math.min(1, 160 / Math.max(W, H)), t = document.createElement('canvas'); t.width = Math.max(1, Math.round(W * s)); t.height = Math.max(1, Math.round(H * s));
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.75);
}
// Réparation des cartes perso créées avant la transparence (bords blancs, vignette décentrée)
async function repairTileMap(m) {
  const sid = 'cm_' + m.id;
  busy(true, 'Mise à niveau de la carte…');
  try {
    const tiles = cmTiles(m.B, m.poly, m.zmax);
    if (m.poly) for (const [x, y] of tiles) {
      if (tileInsidePoly(x, y, 2 ** m.zmax, m.poly)) continue;
      const rec = await dbGet('tiles', `${sid}:0/${m.zmax}/${x}/${y}`); if (!rec) continue;
      const bm = await createImageBitmap(rec.blob); const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d'); ctx.drawImage(bm, 0, 0);
      const ox = x * 256, oy = y * 256; const toPx = (lon, lat) => { const p = mercPx(lon, lat, m.zmax); return [p[0] - ox, p[1] - oy]; };
      ctx.save(); ctx.globalCompositeOperation = 'destination-out'; ctx.beginPath(); ctx.rect(0, 0, 256, 256);
      m.poly.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath(); ctx.fill('evenodd'); ctx.restore();
      ctx.beginPath(); m.poly.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath(); ctx.lineWidth = 2.5; ctx.strokeStyle = '#1f2328'; ctx.stroke();
      await dbPut('tiles', { k: `${sid}:0/${m.zmax}/${x}/${y}`, blob: await toPng(c), t: Date.now() });
    }
    for (let zz = m.zmax - 1; zz >= m.zmin; zz--) await dbDelPrefix('tiles', `${sid}:0/${zz}/`);
    const { zmin } = await buildPyramid(sid, m.zmax, tiles);
    m.zmin = zmin; m.thumb = await tileMapThumb(sid, m.B, zmin, m.zmax); m.v = 2;
    await dbPut('maps', m); registerCustomSource(m); tcache.clear();
  } finally { busy(false); }
}
const toJpeg = (c, q = 0.88) => new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('image illisible (source bloquée ?)'))), 'image/jpeg', q));
async function composeTile(srcs, z, x, y, poly, withFeats, cache) {
  const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 256, 256);
  let got = 0, want = 0;
  for (const id of srcs) {
    const S = SOURCES[id];
    if (S.vector) { const zv = Math.max(5, Math.min(11, z - 2)), kk = 2 ** Math.max(0, z - zv); want++; const t = await trqPreload(zv, x >> Math.max(0, z - zv), y >> Math.max(0, z - zv)); if (t.st === 'ok') got++;
      const ox = x * 256, oy = y * 256; trqDrawOn(ctx, (lon, lat) => { const p = mercPx(lon, lat, z); return [p[0] - ox, p[1] - oy]; }, z, x, y, x, y); continue; }
    const zt = Math.min(z, S.printMax ?? S.zmax); if (zt < S.zmin) continue;
    const dz = z - zt, k = 2 ** dz, px = x >> dz, py = y >> dz, sub = 256 / k, sx = (x - (px << dz)) * sub, sy = (y - (py << dz)) * sub;
    for (let i = 0; i < nUrls(S); i++) {
      want++;
      const key = `${id}:${i}/${zt}/${px}/${py}`;
      let bm = cache.get(key);
      if (bm === undefined) { bm = await tileBitmap(id, i, zt, px, py).catch(() => null); cache.set(key, bm); if (cache.size > 300) cache.delete(cache.keys().next().value); }
      if (bm) { got++; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bm, sx, sy, sub, sub, 0, 0, 256, 256); }
    }
  }
  const ox = x * 256, oy = y * 256;
  const toPx = (lon, lat) => { const p = mercPx(lon, lat, z); return [p[0] - ox, p[1] - oy]; };
  if (srcs.includes('cadastre')) { try { await cadlDrawOn(ctx, z, x, y, toPx); } catch (e) { console.warn(e); } }
  let edge = false;
  if (poly) {
    const n = 2 ** z; edge = !tileInsidePoly(x, y, n, poly);
    if (edge) {
      ctx.save(); ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath(); ctx.rect(0, 0, 256, 256);
      poly.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
      ctx.fill('evenodd'); ctx.restore();
    }
    ctx.beginPath(); poly.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
    ctx.lineWidth = 2.5; ctx.strokeStyle = '#1f2328'; ctx.stroke();
  }
  if (withFeats) drawFeatsOn(ctx, toPx, 256, 256);
  return { canvas: c, got, want, edge };
}
async function buildCustomMap({ name, B, poly, z, srcs, withFeats }) {
  const id = uid(), sid = 'cm_' + id;
  const tiles = cmTiles(B, poly, z);
  busy(true, 'Création de la carte…');
  const cache = new Map(); let done = 0, got = 0, want = 0, bytes = 0;
  const jobs = tiles.slice();
  const work = async () => { while (jobs.length) { const [x, y] = jobs.shift();
    const t = await composeTile(srcs, z, x, y, poly, withFeats, cache); got += t.got; want += t.want;
    const blob = t.edge ? await toPng(t.canvas) : await toJpeg(t.canvas); bytes += blob.size;
    await dbPut('tiles', { k: `${sid}:0/${z}/${x}/${y}`, blob, t: Date.now() });
    if (++done % 10 === 0) $('busyText').textContent = `Carte : ${done} / ${tiles.length} tuiles (zoom ${z})…`; } };
  await Promise.all(Array.from({ length: 4 }, work));
  if (want && !got) { await dbDelPrefix('tiles', sid + ':'); throw new Error('aucune tuile source disponible (hors ligne ou service bloqué)'); }
  const { zmin, bytes: pb } = await buildPyramid(sid, z, tiles); bytes += pb;
  const thumb = await tileMapThumb(sid, B, zmin, z);
  const meta = { id, v: 2, name, kind: 'tiles', B, poly, zmin, zmax: z, srcs, withFeats, size: bytes, count: done, added: Date.now(), thumb,
    attr: [...new Set(srcs.map(s => SOURCES[s]?.attr))].join(' · '), geo: { crs: { name: 'Web Mercator (tuiles)' } } };
  await dbPut('maps', meta); registerCustomSource(meta);
  busy(false);
  const rr = await form({ title: 'Carte créée', html: `<p>« ${escapeHtml(name)} » : ${done.toLocaleString('fr-CA')} tuiles au zoom ${z}, ${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo${want && got < want ? ` (${want - got} tuiles source manquantes)` : ''}. Elle est dans la liste de tes cartes, utilisable hors ligne.</p>`,
    buttons: [{ label: 'Ouvrir', value: 'open', cls: 'pri', icon: 'map' }, { label: 'Exporter en GeoPDF', value: 'share', icon: 'share' }] });
  if (rr?.action === 'open') { closeMap(); openTileMap(meta); }
  if (rr?.action === 'share') exportTileMapPdf(meta);
}
async function openTileMap(m) {
  if (m.v !== 2) await repairTileMap(m);
  registerCustomSource(m);
  showMapView(m.name, true);
  cur = null; G = null; frame = mercFrame(); frame.baseOverride = 'cm_' + m.id; frame.tileMap = m; frameGen++;
  resize();
  minZ = 2 ** (m.zmin - 2 - 20); maxZ = 2 ** (Math.min(m.zmax + 3, 22) - 20);
  fitBounds(m.B);
  startGps();
}
async function exportTileMapPdf(m) {
  const sid = 'cm_' + m.id, MAXPX = 36e6;
  const dims = (zz) => { const a = mercPx(m.B.w, m.B.n, zz), b = mercPx(m.B.e, m.B.s, zz); return [Math.ceil(b[0] - a[0]), Math.ceil(b[1] - a[1]), a]; };
  let z = m.zmax;
  while (z > m.zmin && dims(z)[0] * dims(z)[1] > MAXPX) z--;
  const [W, H, o] = dims(z);
  if (z < m.zmax && !(await form({ title: 'Export GeoPDF', html: `<p>Pour que le PDF reste ouvrable sur un téléphone, il sera exporté au zoom ${z} (${W} × ${H} px) plutôt qu'au zoom ${m.zmax}. La carte dans l'app garde tout son détail.</p>`, buttons: [{ label: 'Exporter', value: 'ok', cls: 'pri' }] }))) return;
  busy(true, 'Export GeoPDF…');
  try {
    const BLOCK = 2048, dpi = Math.max(150, Math.ceil((Math.max(W, H) * 72) / 14000));
    const doc = await PDFDocument.create();
    const iw = (W * 72) / dpi, ih = (H * 72) / dpi, band = 44, mg = 18, pw = Math.max(iw + 2 * mg, 300), ph = ih + band + 2 * mg;
    const page = doc.addPage([pw, ph]); const ix = (pw - iw) / 2, iy = mg + band;
    const nb = Math.ceil(W / BLOCK) * Math.ceil(H / BLOCK); let bi = 0;
    for (let Y0 = 0; Y0 < H; Y0 += BLOCK) for (let X0 = 0; X0 < W; X0 += BLOCK) {
      const bw = Math.min(BLOCK, W - X0), bh = Math.min(BLOCK, H - Y0);
      const c = document.createElement('canvas'); c.width = bw; c.height = bh; const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, bw, bh);
      const ox = o[0] + X0, oy = o[1] + Y0;
      for (let x = Math.floor(ox / 256); x <= Math.floor((ox + bw - 1) / 256); x++) for (let y = Math.floor(oy / 256); y <= Math.floor((oy + bh - 1) / 256); y++) {
        const rec = await dbGet('tiles', `${sid}:0/${z}/${x}/${y}`); if (!rec) continue;
        const bm = await createImageBitmap(rec.blob); ctx.drawImage(bm, x * 256 - ox, y * 256 - oy); bm.close?.();
      }
      $('busyText').textContent = `Export GeoPDF : bloc ${++bi} / ${nb}…`;
      const img = await doc.embedJpg(await (await toJpeg(c)).arrayBuffer());
      page.drawImage(img, { x: ix + (X0 * 72) / dpi, y: iy + ih - ((Y0 + bh) * 72) / dpi, width: (bw * 72) / dpi, height: (bh * 72) / dpi });
      c.width = c.height = 1;
    }
    page.drawRectangle({ x: ix, y: iy, width: iw, height: ih, borderColor: PDFLib.rgb(0.2, 0.2, 0.2), borderWidth: 0.6 });
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica), fontB = await doc.embedFont(PDFLib.StandardFonts.HelveticaBold);
    const lat0 = (m.B.s + m.B.n) / 2, mPerPt = (156543.034 * Math.cos(lat0 * D2R) / 2 ** z) * (dpi / 72), sc = Math.round(mPerPt / 0.000352778);
    const safe = (t) => String(t).replace(/[^ -ÿ]/g, '');
    page.drawText(safe(m.name), { x: mg, y: mg + 26, size: 12, font: fontB });
    page.drawText(safe(`Échelle 1:${sc.toLocaleString('fr-CA').replace(/\s/g, ' ')} (impression à 100 %) · WGS 84 / Pseudo-Mercator (EPSG:3857) · ${new Date(m.added).toLocaleDateString('fr-CA')}`), { x: mg, y: mg + 13, size: 7.5, font });
    page.drawText(safe('Sources : ' + (m.attr || '')), { x: mg, y: mg + 2, size: 6.5, font, color: PDFLib.rgb(0.35, 0.35, 0.35) });
    const nice = [10, 20, 50, 100, 200, 250, 500, 1000, 2000, 5000, 10000].find(v => v / mPerPt > 60) || 10000;
    const bl = nice / mPerPt, bx0 = pw - mg - bl, by0 = mg + 20;
    page.drawRectangle({ x: bx0, y: by0, width: bl / 2, height: 4, color: PDFLib.rgb(0.1, 0.1, 0.1) });
    page.drawRectangle({ x: bx0 + bl / 2, y: by0, width: bl / 2, height: 4, color: PDFLib.rgb(1, 1, 1), borderColor: PDFLib.rgb(0.1, 0.1, 0.1), borderWidth: 0.5 });
    page.drawText(nice >= 1000 ? nice / 1000 + ' km' : nice + ' m', { x: bx0 + bl - 18, y: by0 + 7, size: 7, font });
    const [lonL, latT] = pxLonLat(o[0], o[1], z), [lonR, latB] = pxLonLat(o[0] + W, o[1] + H, z);
    const cx = doc.context;
    const gcs = cx.obj({ Type: 'PROJCS', EPSG: 3857, WKT: PDFLib.PDFString.of(WKT_3857) });
    const measure = cx.obj({ Type: 'Measure', Subtype: 'GEO', Bounds: [0, 0, 0, 1, 1, 1, 1, 0], LPTS: [0, 0, 0, 1, 1, 1, 1, 0], GPTS: [latB, lonL, latT, lonL, latT, lonR, latB, lonR], GCS: gcs, PDU: ['M', 'SQM', 'DEG'] });
    page.node.set(PDFName.of('VP'), cx.obj([cx.obj({ Type: 'Viewport', Name: PDFLib.PDFString.of('Carte'), BBox: [ix, iy, ix + iw, iy + ih], Measure: measure })]));
    doc.setTitle(m.name); doc.setProducer('Groma');
    const bytes = await doc.save();
    busy(false);
    shareBlob(m.name.replace(/[^\p{L}\p{N} ._-]/gu, '_') + '.pdf', new Blob([bytes], { type: 'application/pdf' }));
  } catch (e) { busy(false); toast('Export impossible : ' + e.message, 5000); }
}
function drawFeatsOn(ctx, toPx, W, H) {
  const vis = new Set(layers.filter(l => l.visible).map(l => l.id));
  for (const pass of ['polygon', 'line']) for (const f of feats) {
    if (f.geom !== pass || !vis.has(f.layerId) || f.coords.length < 2) continue;
    const l = layerOf(f); ctx.beginPath(); f.coords.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    if (pass === 'polygon') { ctx.closePath(); ctx.globalAlpha = l.fill; ctx.fillStyle = l.color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.setLineDash(dashOf(l)); ctx.lineWidth = l.width; ctx.strokeStyle = l.color; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.font = '600 13px sans-serif';
  for (const f of feats) {
    if (f.geom !== 'point' || !vis.has(f.layerId)) continue;
    const l = layerOf(f), [x, y] = toPx(f.coords[0][0], f.coords[0][1]); if (x < -150 || y < -40 || x > W + 40 || y > H + 40) continue;
    drawSymbol(ctx, l.symbol, x, y, l.color, l.size);
    if (settings.labels) { const dy = l.symbol === 'pin' || l.symbol === 'flag' ? -16 : 4; ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.strokeText(f.name, x + 10, y + dy); ctx.fillStyle = '#111'; ctx.fillText(f.name, x + 10, y + dy); }
  }
}

// ============================================================ Catalogue de cartes à télécharger
// Feuillet SNRC 1:50 000 (au sud de 68° N)
function ntsSheet(lon, lat) {
  const W = -lon; if (lat < 40 || lat >= 68 || W < 48 || W > 144) return null;
  const col = Math.floor((W - 48) / 8), row = Math.floor((lat - 40) / 4);
  const series = col * 10 + row;
  const lat0 = 40 + row * 4, W0 = 48 + col * 8;
  const r = Math.floor(lat - lat0), c = Math.floor((W - W0) / 2);
  const L = ['ABCD', 'HGFE', 'IJKL', 'PONM'][r][c];
  const lat1 = lat0 + r, W1 = W0 + c * 2;
  const r2 = Math.floor((lat - lat1) / 0.25), c2 = Math.floor((W - W1) / 0.5);
  const N = [[1, 2, 3, 4], [8, 7, 6, 5], [9, 10, 11, 12], [16, 15, 14, 13]][r2][c2];
  return String(series).padStart(3, '0') + L + String(N).padStart(2, '0');
}
const ntsDir = (s) => `https://ftp.maps.canada.ca/pub/nrcan_rncan/raster/topographic/50k/${s.slice(0, 3)}/${s[3].toLowerCase()}/${s.slice(4, 6)}/`;
// Lecture minimale d'un ZIP : extrait le premier PDF
async function unzipPdf(buf) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf);
  let eocd = -1; for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('ZIP illisible');
  let p = dv.getUint32(eocd + 16, true); const n = dv.getUint16(eocd + 10, true);
  for (let k = 0; k < n; k++) {
    const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true), elen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + elen + clen;
    if (!/\.pdf$/i.test(name)) continue;
    const ds = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const data = u8.subarray(ds, ds + csize);
    if (method === 0) return { name, bytes: data.slice().buffer };
    if (method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('compression non prise en charge');
    const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    return { name, bytes: out };
  }
  throw new Error('aucun PDF dans le ZIP');
}
async function fetchNts(sheet) {
  busy(true, `Recherche du feuillet ${sheet}…`);
  try {
    const dir = ntsDir(sheet);
    const html = await (await fetch(dir, { mode: 'cors' })).text();
    const files = [...html.matchAll(/href="([^"]*cantopo_geopdf\.zip)"/gi)].map(m => m[1]).sort();
    if (!files.length) { busy(false); toast(`Pas de GeoPDF CanTopo pour ${sheet} (RNCan n'en publie pas pour tous les feuillets)`, 5000); return; }
    const url = new URL(files[files.length - 1], dir).href;
    busy(true, `Téléchargement de ${sheet}…`);
    const zip = await (await fetch(url, { mode: 'cors' })).arrayBuffer();
    const { name, bytes } = await unzipPdf(zip);
    busy(false);
    await importFile(new File([bytes], `${sheet} ${name.replace(/^.*\//, '')}`, { type: 'application/pdf' }));
    renderList();
  } catch (e) {
    busy(false);
    const r = await form({ title: 'Téléchargement direct impossible', html: `<p>Le serveur de RNCan n'autorise pas le téléchargement direct depuis l'app (${escapeHtml(e.message)}). Ouvre le dossier du feuillet, télécharge le fichier « …cantopo_geopdf.zip », puis importe-le ici avec « Importer » (le ZIP est accepté).</p>`,
      buttons: [{ label: 'Ouvrir le dossier ' + sheet, value: 'open', cls: 'pri', icon: 'link' }] });
    if (r) window.open(ntsDir(sheet), '_blank');
  }
}
async function openCatalog() {
  const here = lastFix ? ntsSheet(lastFix.lon, lastFix.lat) : null;
  const st = JSON.parse(localStorage.getItem('gpt-baseview') || 'null');
  const there = st ? ntsSheet(st.lon, st.lat) : null;
  const links = [
    ['Sépaq — cartes des parcs et réserves', 'https://www.sepaq.com/fr/recherche?keys=carte'],
    ['Réseau Zecs Québec', 'https://www.zecquebec.com/'],
    ['Parcs Canada — cartes et GeoPDF', 'https://parcs.canada.ca/'],
    ['RNCan — toutes les cartes topographiques (dossiers)', 'https://ftp.maps.canada.ca/pub/nrcan_rncan/raster/topographic/'],
  ];
  const r = await form({ title: 'Cartes à télécharger', html: `
    <p class="hint">Cartes topographiques fédérales 1:50 000 (CanTopo, GeoPDF géoréférencé NAD83, licence du gouvernement ouvert). Numéro de feuillet SNRC, ex. 31H12.</p>
    ${here ? `<p>Feuillet à ta position : <b>${here}</b></p>` : ''}${there && there !== here ? `<p>Feuillet au centre de la carte de base : <b>${there}</b></p>` : ''}
    <div class="h4" style="margin-top:14px">Autres sources (ouvrent le site)</div>
    ${links.map(([t, u]) => `<a href="${u}" target="_blank" rel="noopener" style="display:block;margin:6px 0;color:var(--acc)">${icon('link')} ${escapeHtml(t)}</a>`).join('')}
    <p class="hint">Un PDF ou ZIP téléchargé depuis ces sites s'importe avec « Importer ». Les cartes géoréférencées de la Sépaq sont réservées à l'app Avenza et ne peuvent pas être intégrées ici.</p>`,
    fields: [{ id: 'sheet', label: 'Feuillet 1:50 000', value: here || there || '' }],
    buttons: [{ label: 'Télécharger le feuillet', value: 'ok', cls: 'pri', icon: 'download' }] });
  if (!r) return;
  const s = r.values.sheet.toUpperCase().replace(/[^0-9A-P]/g, '');
  const m = s.match(/^(\d{2,3})([A-P])(\d{1,2})$/);
  if (!m) return toast('Numéro de feuillet invalide (ex. 31H12)');
  fetchNts(m[1].padStart(3, '0') + m[2] + m[3].padStart(2, '0'));
}
