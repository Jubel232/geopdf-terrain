// Groma v2 — PDF géoréférencés, fonds de carte, calques, traces, mesure, hors ligne
import * as pdfjsLib from './lib/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = './lib/pdf.worker.min.mjs';
const PDF_OPTS = { cMapUrl: './lib/cmaps/', cMapPacked: true, standardFontDataUrl: './lib/standard_fonts/' };
const { PDFDocument, PDFName, PDFNumber, PDFString, PDFHexString, PDFArray, PDFDict, PDFRef, PDFBool } = window.PDFLib;

const APP_VERSION = '4.9';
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

const settings = Object.assign({ fmt: 'dd', decl: 0, rot: true, labels: true, cache: true, base: 'vplan', vpTheme: 'auto', overlays: [], activeLayer: null, underPdf: false, pdfOpacity: 1, panelMin: true, showZones: true, theme: 'light', compass: true, trackBtn: false, cadWarn: true, keepAwake: true, styleDef: {} },
  JSON.parse(localStorage.getItem('gpt-settings') || '{}'));
const saveSettings = () => localStorage.setItem('gpt-settings', JSON.stringify(settings));
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && darkMQ.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#1c1f24' : '#ffffff');
  try { requestDraw(); } catch {} // la carte de base en mode Auto suit le thème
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
  doc: '<path d="M6.5 3.5h7.5l4.5 4.5v12.5h-12z"/><path d="M13.5 3.5V8.5h5"/><path d="M9 13h6M9 16.5h4"/>',
  download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>',
  upload: '<path d="M12 15V4M7.5 8.5L12 4l4.5 4.5M5 20h14"/>',
  share: '<path d="M12 14V4M8 8l4-4 4 4"/><path d="M6 11v8.5h12V11"/>',
  eye: '<path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z"/><circle cx="12" cy="12" r="2.6"/>',
  style: '<path d="M14.5 4.5l5 5-8.5 8.5-5-5z"/><path d="M6 13l-2 7 7-2"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  cube: '<path d="M12 3.2l7.8 4.4v8.8L12 20.8l-7.8-4.4V7.600z"/><path d="M4.400 7.700L12 12l7.600-4.300M12 12v8.600"/>',
  map: '<path d="M3.5 6.5l5.5-2 6 2 5.5-2v13l-5.5 2-6-2-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.8 3.2 2.8 13.8 0 17M12 3.5c-2.8 3.2-2.8 13.8 0 17"/>',
  mapdl: '<path d="M3.5 6.5l5.5-2 6 2 5.5-2v7"/><path d="M3.5 6.5v13l5.5-2 4 1.3"/><path d="M9 4.5v13M15 6.5v4"/><path d="M18 13.5v7M15.3 17.8l2.7 2.7 2.7-2.7"/>',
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
let prSeen = null; // impression : ce que les superpositions ont réellement dessiné (légende des PDF)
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
// Requête JSON ArcGIS : CORS d'abord, puis JSONP si le serveur ne permet pas CORS
let jsonpN = 0;
function jsonp(url, ms = 25000) {
  return new Promise((res, rej) => {
    const cb = '__gjp' + (++jsonpN) + '_' + Date.now(), s = document.createElement('script');
    const done = (err, v) => { clearTimeout(t); delete window[cb]; s.remove(); err ? rej(err) : res(v); };
    const t = setTimeout(() => done(new Error('délai dépassé')), ms);
    window[cb] = (v) => done(null, v);
    s.onerror = () => done(new Error('service injoignable'));
    s.src = url + (url.includes('?') ? '&' : '?') + 'callback=' + cb; document.head.appendChild(s);
  });
}
async function fetchArcText(url) {
  let txt;
  try { const r = await fetch(url, { mode: 'cors' }); if (!r.ok) throw new Error('HTTP ' + r.status); txt = await r.text(); }
  catch (e) { if (!/\/rest\/services\//.test(url) || !navigator.onLine) throw e; txt = JSON.stringify(await jsonp(url)); }
  if (/^\s*\{\s*"error"/.test(txt)) throw new Error(JSON.parse(txt).error?.message || 'erreur du service');
  return txt;
}
const textBlob = (t) => new Blob([t], { type: 'application/json' });
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}
function busy(on, txt) { $('busy').classList.toggle('hidden', !on); if (txt) $('busyText').textContent = txt; }
// Carte de progression (barre, pourcentage, temps restant, bouton Annuler)
const fmtDur = (ms) => { const s = Math.max(1, Math.round(ms / 1000)); return s < 60 ? s + ' s' : Math.floor(s / 60) + ' min ' + String(s % 60).padStart(2, '0') + ' s'; };
const paint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
const fmtMo = (b) => (b < 1048576 ? Math.max(0.1, b / 1048576).toFixed(1) : b < 10 * 1048576 ? (b / 1048576).toFixed(1) : Math.round(b / 1048576)).toString().replace('.', ',') + ' Mo';
function progress(title, sub = '', ico = 'doc') {
  const el = $('prog'), bar = $('progBar'), btn = $('progCancel'); let cancelled = false, oc = null; const t0 = performance.now();
  $('progIco').innerHTML = icon(ico); $('progTitle').textContent = title; $('progSub').textContent = sub;
  bar.classList.remove('indet'); el.classList.remove('ok'); $('progFill').style.width = '0%'; $('progPct').textContent = '0 %'; $('progEta').textContent = 'Préparation…';
  btn.disabled = false; btn.textContent = 'Annuler'; btn.onclick = () => { cancelled = true; btn.disabled = true; btn.textContent = 'Annulation…'; try { oc?.(); } catch {} };
  $('progAct').classList.add('hidden');
  el.classList.remove('hidden');
  return {
    get cancelled() { return cancelled; },
    set onCancel(f) { oc = f; },
    check() { if (cancelled) throw new DOMException('Annulé', 'AbortError'); },
    sub(t) { $('progSub').textContent = t; },
    set(f, detail) {
      f = Math.max(0, Math.min(1, f)); bar.classList.remove('indet');
      $('progFill').style.width = (f * 100).toFixed(1) + '%'; $('progPct').textContent = Math.floor(f * 100) + ' %';
      const dt = performance.now() - t0;
      $('progEta').textContent = [detail, f > 0.03 && f < 1 && dt > 1500 ? 'environ ' + fmtDur((dt / f) * (1 - f)) + ' restantes' : ''].filter(Boolean).join(' · ');
    },
    indet(msg, canCancel = false) { bar.classList.add('indet'); $('progEta').textContent = msg || ''; btn.disabled = !canCancel || cancelled; },
    done() { el.classList.add('hidden'); },
    // Terminé : bouton d'action (un vrai toucher, nécessaire au partage sur iPhone) ou Fermer
    finish(title, detail, label, ico = 'share') {
      bar.classList.remove('indet'); el.classList.add('ok'); $('progFill').style.width = '100%'; $('progPct').textContent = '100 %';
      $('progTitle').textContent = title; $('progEta').textContent = detail || '';
      const act = $('progAct'); act.innerHTML = icon(ico) + escapeHtml(label); act.classList.remove('hidden');
      btn.disabled = false; btn.textContent = 'Fermer';
      return new Promise((res) => { act.onclick = () => { el.classList.add('hidden'); res(true); }; btn.onclick = () => { el.classList.add('hidden'); res(false); }; });
    },
  };
}
function updateNet() { const p = $('netState'); p.textContent = navigator.onLine ? 'En ligne' : 'Hors ligne'; p.classList.toggle('off', !navigator.onLine); }
addEventListener('online', updateNet); addEventListener('offline', updateNet); updateNet();

// Formulaire modal générique -> Promise<{action, values}|null>
const PALETTE = ['#c62828', '#e65100', '#f9a825', '#2e7d32', '#00897b', '#1565c0', '#5e35b1', '#ad1457', '#6d4c41', '#37474f', '#000000', '#ffffff'];
function form({ title, fields = [], buttons = [{ label: 'OK', value: 'ok', cls: 'pri' }], html = '', onChange = null }) {
  if (window.__formHook) { const v = window.__formHook({ title, fields }); if (v !== undefined) return Promise.resolve(v); } // (tests automatisés)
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
        else if (f.type === 'seg') {
          el = document.createElement('input'); el.type = 'hidden'; el.value = f.value ?? '';
          const sg = document.createElement('div'); sg.className = 'seg' + (f.wide ? ' wide' : '');
          const mark = () => sg.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === el.value));
          for (const [v, lab, img] of f.options) {
            const b = document.createElement('button'); b.type = 'button'; b.dataset.v = v; b.title = lab; b.setAttribute('aria-label', lab);
            b.innerHTML = img ? `<img src="${img}" alt="">` : escapeHtml(lab);
            b.onclick = (e) => { e.preventDefault(); el.value = v; mark(); body.onchange?.(); }; sg.appendChild(b);
          }
          w.appendChild(el); w.appendChild(sg); mark(); w.dataset.id = f.id; body.appendChild(w); continue;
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
const STF_URL = 'https://servicescarto.mrnf.gouv.qc.ca/pes/rest/services/Forets/STF_WMS/MapServer';
// Territoire libre (approximation) : forêt publique provinciale (STF, domanialité adaptée par le MRNF) moins les territoires
// structurés ou protégés du TRQ (zecs, réserves fauniques, pourvoiries à droits exclusifs, parcs, réserves écologiques, TEC, AFC…)
const LIBRE_OUT = [0, 2, 3, 4, 5, 8, 10, 11, 12, 13, 14, 15, 16];
const GOV_HOSTS = ['servicescarto.mrnf.gouv.qc.ca', 'servicescarto.mern.gouv.qc.ca', 'servicescarto.mffp.gouv.qc.ca'];
let govHost = 0; // dernier hôte qui a répondu (les trois noms servent les mêmes services)
async function govExport(path, params, signal) {
  let err;
  for (let k = 0; k < GOV_HOSTS.length; k++) {
    const h = (govHost + k) % GOV_HOSTS.length;
    try {
      const r = await fetch(`https://${GOV_HOSTS[h]}/pes/rest/services/${path}/MapServer/export`, { method: 'POST', mode: 'cors', signal, body: new URLSearchParams(params) });
      const ct = r.headers.get('content-type') || '';
      if (r.ok && ct.startsWith('image/')) { govHost = h; return r.blob(); }
      err = new Error(r.ok ? 'réponse du service : ' + (await r.text()).slice(0, 120) : 'HTTP ' + r.status);
    } catch (e) { if (signal?.aborted) throw e; err = e; }
  }
  throw err || new Error('service injoignable');
}
// Masque des territoires à retirer : polygones TRQ (identify, géométrie simplifiée), au plus détaillé au zoom 11, gardés hors ligne
const lmMem = new Map();
function libreMask(z, x, y) {
  const k = `lmask:0/${z}/${x}/${y}`; let pr = lmMem.get(k); if (pr) return pr;
  pr = (async () => {
    let blob = (await dbGet('tiles', k).catch(() => null))?.blob;
    if (!blob) {
      const n = 2 ** z, w = tLon(x, n), e = tLon(x + 1, n), nn = tLat(y, n), s = tLat(y + 1, n);
      const env = encodeURIComponent(JSON.stringify({ xmin: w, ymin: s, xmax: e, ymax: nn, spatialReference: { wkid: 4326 } }));
      const url = `${TRQ_URL}/identify?geometry=${env}&geometryType=esriGeometryEnvelope&sr=4326&layers=all:${LIBRE_OUT.join(',')}&tolerance=0&mapExtent=${w},${s},${e},${nn}&imageDisplay=256,256,96&returnGeometry=true&maxAllowableOffset=${(e - w) / 600}&geometryPrecision=5&f=json`;
      const txt = await fetchArcText(url); const j = JSON.parse(txt); if (j.error) throw new Error(j.error.message || 'identify');
      blob = textBlob(txt); dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {});
    }
    const j = JSON.parse(await blob.text());
    return (j.results || []).map(r => (r.geometry?.rings || [])).filter(r => r.length);
  })();
  lmMem.set(k, pr); pr.catch(() => lmMem.delete(k)); if (lmMem.size > 200) lmMem.delete(lmMem.keys().next().value);
  return pr;
}
async function comboTile(S, z, x, y, hd = false, signal) {
  const N = hd ? 512 : 256, R = 20037508.342789244, size = (2 * R) / 2 ** z, minx = -R + x * size, maxy = R - y * size;
  const base = { bbox: `${minx},${maxy - size},${minx + size},${maxy}`, bboxSR: '3857', imageSR: '3857', size: `${N},${N}`, format: 'png32', transparent: 'true', dpi: '96', f: 'image' };
  const fill = (c) => ({ type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSSolid', color: c, outline: { type: 'esriSLS', style: 'esriSLSNull', color: [0, 0, 0, 0], width: 0 } } });
  const zm = Math.max(5, Math.min(11, z)), d = z - zm;
  // terres publiques (échelles forcées : 1/1 000 000 de loin, 1/20 000 de près) + territoires à retirer
  const [ab, mask] = await Promise.all([
    govExport('Forets/STF_WMS', { ...base, dynamicLayers: JSON.stringify([
      { id: 900, source: { type: 'mapLayer', mapLayerId: z >= 10 ? 57 : 58 }, minScale: 0, maxScale: 0, drawingInfo: { renderer: fill([46, 160, 67, 255]), showLabels: false } }]) }, signal),
    libreMask(zm, x >> d, y >> d)]);
  const A = await createImageBitmap(ab);
  const c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d');
  g.drawImage(A, 0, 0, N, N); A.close?.();
  // retrait des zecs, réserves, pourvoiries, parcs… (chaque territoire rempli en pair-impair : ses enclaves restent)
  const n = 2 ** z, px = (lon) => (((lon + 180) / 360) * n - x) * N, py = (lat) => { const sn = Math.sin(lat * D2R); return ((0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * n - y) * N; };
  g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000';
  for (const rings of mask) { g.beginPath(); for (const rg of rings) rg.forEach((p, i) => (i ? g.lineTo(px(p[0]), py(p[1])) : g.moveTo(px(p[0]), py(p[1])))); g.fill('evenodd'); }
  g.globalCompositeOperation = 'source-over';
  // teinte douce à l'intérieur, liseré vert net sur les limites (pas aux bords de la tuile)
  const im = g.getImageData(0, 0, N, N), dd = im.data, on = (i) => dd[i * 4 + 3] > 96, ew = Math.max(1, N / 256), o = new Uint8ClampedArray(dd.length);
  for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
    const i = yy * N + xx; if (!on(i)) continue;
    let edge = false; for (let k = 1; k <= ew && !edge; k++) edge = (xx >= k && !on(i - k)) || (xx < N - k && !on(i + k)) || (yy >= k && !on(i - k * N)) || (yy < N - k && !on(i + k * N));
    o[i * 4] = edge ? 34 : 46; o[i * 4 + 1] = edge ? 125 : 160; o[i * 4 + 2] = edge ? 45 : 67; o[i * 4 + 3] = edge ? 215 : 58;
  }
  g.putImageData(new ImageData(o, N, N), 0, 0);
  return new Promise((res, rej) => c.toBlob(bl => (bl ? res(bl) : rej(new Error('image'))), 'image/png'));
}
const AQR_URL = 'https://servicescarto.mrnf.gouv.qc.ca/pes/rest/services/Territoire/AQreseauPlus_WMS/MapServer';
// Sentiers fédérés : couleurs officielles (Trans-Québec bleu, régional vert, local orange), liseré blanc pour l'imagerie ; quad en tirets
function trailDyn(kind) {
  const moto = kind === 'moto', f = moto ? 'CATEGORIE' : 'CLASSE', st = moto ? 'esriSLSSolid' : 'esriSLSDash';
  const line = (c, w, style = st) => ({ type: 'esriSLS', style, color: c, width: w });
  const vals = moto ? [['T', 3.2, [0, 77, 168, 255]], ['R', 2, [61, 123, 95, 255]], ['L', 1.6, [255, 140, 0, 255]], ['N', 1.6, [255, 140, 0, 255]], ['V', 1.4, [200, 0, 200, 255], 'esriSLSDashDot']]
    : [['Provincial', 3.2, [0, 77, 168, 255]], ['Régional', 2, [61, 123, 95, 255]], ['Local', 1.6, [255, 140, 0, 255]]];
  const colored = { type: 'uniqueValue', field1: f, defaultSymbol: line([255, 140, 0, 255], 1.6), uniqueValueInfos: vals.map(([v, w, c, s]) => ({ value: v, label: v, symbol: line(c, w, s || st) })) };
  const casing = { type: 'uniqueValue', field1: f, defaultSymbol: line([255, 255, 255, 200], 3, 'esriSLSSolid'), uniqueValueInfos: vals.map(([v, w]) => ({ value: v, label: v, symbol: line([255, 255, 255, 200], w + 1.6, 'esriSLSSolid') })) };
  const ts = { type: 'esriTS', color: [0, 59, 130, 255], haloColor: [255, 255, 255, 240], haloSize: 1.4, font: { family: 'Arial', size: 7.5, weight: 'bold' } };
  const labels = moto
    ? [{ labelExpression: '[TQ1]', where: "CATEGORIE = 'T'", labelPlacement: 'esriServerLinePlacementCenterAlong', symbol: ts }, { labelExpression: '[REGIONAL1]', where: "CATEGORIE = 'R'", minScale: 250000, labelPlacement: 'esriServerLinePlacementCenterAlong', symbol: ts }]
    : [{ labelExpression: '[NO_SENTIER]', where: "CLASSE <> 'Local'", minScale: 250000, labelPlacement: 'esriServerLinePlacementCenterAlong', symbol: ts }];
  const [far, near] = moto ? [112, 113] : [115, 116], out = [];
  for (const [id, mn, mx] of [[far, 25000000, 600001], [near, 600000, 0]]) {
    out.push({ id: 1000 + id, source: { type: 'mapLayer', mapLayerId: id }, minScale: mn, maxScale: mx, drawingInfo: { renderer: casing, showLabels: false } });
    out.push({ id: 2000 + id, source: { type: 'mapLayer', mapLayerId: id }, minScale: mn, maxScale: mx, drawingInfo: { renderer: colored, showLabels: id === near, labelingInfo: id === near ? labels : undefined } });
  }
  if (moto) out.unshift({ id: 1103, source: { type: 'mapLayer', mapLayerId: 103 }, minScale: 25000000, maxScale: 500001 }, { id: 1104, source: { type: 'mapLayer', mapLayerId: 104 }, minScale: 500000, maxScale: 0 });
  return out.reverse(); // le premier de la liste est dessiné par-dessus
}
const QC_WMTS = 'https://servicesmatriciels.mern.gouv.qc.ca/erdas-iws/ogc/wmts';
const SOURCES = {
  osm: { short: 'OSM', zc: '#6d4c41', name: 'OpenStreetMap', group: 'Rues et sentiers', kind: 'base', zmin: 0, zmax: 19, dl: false,
    attr: '© contributeurs OpenStreetMap', urls: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'] },
  esri: { short: 'Satellite', zc: '#5e35b1', name: 'Carte satellite standard', desc: 'Imagerie mondiale Esri World Imagery · en ligne (vues gardées en cache)', group: 'Satellite', kind: 'base', zmin: 0, zmax: 19, dl: false,
    attr: 'Imagerie © Esri, Maxar, Earthstar Geographics', urls: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'] },
  orthoqc: { short: 'Satellite HR', zc: '#00897b', name: 'Carte satellite haute résolution', desc: 'Orthophotos du Québec, très détaillées · téléchargeable hors ligne', group: 'Satellite', kind: 'base', zmin: 5, zmax: 19, dl: true,
    attr: '© Gouvernement du Québec (CC BY 4.0)', urls: [QC_WMTS + '/Imagerie_Continue/Imagerie_GQ/default/GoogleMapsCompatibleExt2:epsg:3857/{z}/{y}/{x}.jpg'] },
  bdtq: { short: 'Topo QC', zc: '#e65100', name: 'Topo Québec 1:20 000 (BDTQ)', group: 'Topographique', kind: 'base', zmin: 5, zmax: 17, dl: true,
    attr: '© Gouvernement du Québec (CC BY 4.0)', urls: [QC_WMTS + '/Cartes_Images/BDTQ-20K/default/GoogleMapsCompatibleExt2:epsg:3857/{z}/{y}/{x}.jpg'] },
  otm: { short: 'OpenTopoMap', zc: '#795548', name: 'OpenTopoMap', group: 'Topographique', kind: 'base', zmin: 0, zmax: 17, dl: false,
    attr: '© OpenStreetMap, SRTM · style © OpenTopoMap (CC BY-SA)', urls: ['https://tile.opentopomap.org/{z}/{x}/{y}.png'] },
  cbct: { short: 'Canada', zc: '#1565c0', name: 'Carte topo du Canada (RNCan)', group: 'Topographique', kind: 'base', zmin: 2, zmax: 17, dl: true,
    attr: '© Ressources naturelles Canada (Licence du gouvernement ouvert)',
    urls: ['https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBMT_CBCT_GEOM_3857/MapServer/tile/{z}/{y}/{x}',
           'https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBCT_TXT_3857/MapServer/tile/{z}/{y}/{x}'] },
  vplan: { short: 'Carte de base', zc: '#2e7d32', name: 'Carte de base', group: 'Topographique', kind: 'base', zmin: 0, zmax: 20, dlMax: 14, cmMax: 18, dl: true, mvt: true,
    desc: 'Nette à tout zoom : chemins, sentiers, courbes de niveau et relief · hors ligne par zones d\'environ 80 × 80 km',
    attr: 'Plan © OpenFreeMap, OpenMapTiles · données © contributeurs OpenStreetMap · relief Terrain Tiles · chemins forestiers AQréseau+ © Gouvernement du Québec (CC BY 4.0)', urls: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'] },
  aqrf: { short: 'Chemins', name: 'Chemins forestiers (AQréseau+)', kind: 'aux', hidden: true, zmin: 12, zmax: 12, dl: false, vector: true, urls: [''], vurl: (z, x, y) => aqfUrl(z, x, y) },
  vdem: { short: 'Relief', name: 'Relief ombré (Terrain Tiles)', kind: 'aux', hidden: true, zmin: 3, zmax: 12, dl: false, urls: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'] },
  cadastre: { short: 'Cadastre', zc: '#c62828', name: 'Cadastre du Québec (lots)', kind: 'overlay', zmin: 15, zmax: 20, dlMax: 18, dl: true, query: true, kv: '2',
    attr: 'Cadastre © Gouvernement du Québec', export: CAD_URL,
    dyn: [{ id: 0, source: { type: 'mapLayer', mapLayerId: 0 }, drawingInfo: { showLabels: false, renderer: { type: 'simple', symbol: { type: 'esriSFS', style: 'esriSFSNull', outline: { type: 'esriSLS', style: 'esriSLSSolid', color: [198, 40, 40, 255], width: 1.1 } } } } }] },
  cadl: { short: 'Nos de lots', name: 'Numéros de lots', kind: 'aux', hidden: true, zmin: 16, zmax: 16, dl: false, vector: true, urls: [''], vurl: (z, x, y) => cadlUrl(z, x, y) },
  libre: { short: 'Terr. libre', zc: '#2e7d32', name: 'Territoire libre (approx.)', kind: 'overlay', kv: '4', zmin: 5, zmax: 20, dlMax: 14, printMax: 14, dl: true, combo: true,
    attr: 'Terres publiques (STF) et territoires récréatifs (TRQ) © Gouvernement du Québec (CC BY 4.0)', urls: [STF_URL] },
  trq: { short: 'Zecs/Sépaq', zc: '#6a1b9a', name: 'Zecs, réserves fauniques et parcs', kind: 'overlay', zmin: 5, zmax: 11, dlMax: 11, printMax: 11, dl: true, query: true, vector: true,
    attr: 'Territoires récréatifs © Gouvernement du Québec (CC BY 4.0)', urls: [''] },
  hydro: { short: 'Noms plans d\'eau', zc: '#1565c0', name: 'Noms des lacs et rivières', kind: 'overlay', zmin: 7, zmax: 20, dl: false, vector: true, urls: [],
    drawOn: (ctx, z, x, y, toPx) => hydroDrawOn(ctx, z, x, y, toPx), attr: 'Toponymes © Commission de toponymie du Québec (CC BY 4.0)' },
  bathy: { short: 'Bathymétrie lacs', zc: '#1565c0', name: 'Courbes de profondeur des lacs', kind: 'overlay', zmin: 11, zmax: 20, dl: false, vector: true, urls: [],
    drawOn: (ctx, z, x, y, toPx) => bathyDrawOn(ctx, z, x, y, toPx), attr: 'Bathymétrie GBLQ © MELCCFP (CC BY 4.0)' },
  moto: { short: 'Motoneige', zc: '#004da8', name: 'Sentiers de motoneige (FCMQ)', kind: 'overlay', zmin: 6, zmax: 20, dlMax: 15, dl: true, query: true, kv: 'd1',
    attr: 'Sentiers FCMQ · AQréseau+ © Gouvernement du Québec (CC BY 4.0)', export: AQR_URL, dyn: trailDyn('moto') },
  quad: { short: 'Quad', zc: '#3d7b5f', name: 'Sentiers de quad / VTT (FQCQ)', kind: 'overlay', zmin: 6, zmax: 20, dlMax: 15, dl: true, query: true, kv: 'd1',
    attr: 'Sentiers FQCQ · AQréseau+ © Gouvernement du Québec (CC BY 4.0)', export: AQR_URL, dyn: trailDyn('quad') },
  geod: { short: 'Géodésie', zc: '#2e7d32', name: 'Points géodésiques du Québec', kind: 'overlay', zmin: 11, zmax: 20, dlMax: 17, printMax: 18, dl: true, query: true,
    attr: 'Réseau géodésique © Gouvernement du Québec (CC BY 4.0)', export: GEOD_URL, layers: 'show:0,1,2,3,4,5,6,7,8' },
};
settings.overlays = (settings.overlays || []).filter(id => SOURCES[id]); if (!SOURCES[settings.base]) settings.base = 'vplan';
if (!settings.vplanDef) { settings.base = 'vplan'; settings.vplanDef = 1; saveSettings(); } // Plan topo : fond par défaut (une fois)
const nUrls = (S) => (S.export ? 1 : S.urls.length);
const tLon = (x, n) => (x / n) * 360 - 180;
const tLat = (y, n) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * R2D;
function tileUrl(S, i, z, x, y, hd = false) {
  if (S.vector) return S.vurl ? S.vurl(z, x, y, i) : trqUrl(z, x, y);
  if (S.export) {
    const R = 20037508.342789244, size = (2 * R) / 2 ** z;
    const minx = -R + x * size, maxy = R - y * size;
    return `${S.export}/export?bbox=${minx},${maxy - size},${minx + size},${maxy}&bboxSR=3857&imageSR=3857&size=${hd ? '512,512' : '256,256'}&format=png32&transparent=true&dpi=${hd ? 210 : 96}${S.layers ? '&layers=' + S.layers : ''}${S.dyn ? '&dynamicLayers=' + encodeURIComponent(JSON.stringify(S.dyn)) : ''}&f=image`;
  }
  return S.urls[i].replace('{z}', z).replace('{x}', x).replace('{y}', y);
}
// Tuile en ligne : POST pour les services dynamiques (paramètres longs), GET sinon
function fetchTile(S, i, z, x, y, hd = false, signal) {
  if (S.export && S.dyn) {
    const R = 20037508.342789244, size = (2 * R) / 2 ** z, minx = -R + x * size, maxy = R - y * size;
    const body = new URLSearchParams({ bbox: `${minx},${maxy - size},${minx + size},${maxy}`, bboxSR: '3857', imageSR: '3857', size: hd ? '512,512' : '256,256', format: 'png32', transparent: 'true', dpi: String(hd ? 192 : 96), dynamicLayers: JSON.stringify(S.dyn), f: 'image' });
    return fetch(`${S.export}/export`, { method: 'POST', body, mode: 'cors', signal });
  }
  return fetch(tileUrl(S, i, z, x, y, hd), { mode: 'cors', signal });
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
// Deux files : le fond de carte passe toujours avant les couches superposées, et un serveur lent
// (ex. services du gouvernement) ne peut pas occuper toutes les connexions.
const tcache = new Map(); const tqB = [], tqO = []; const tIn = [0, 0]; const hostN = {};
const TILE_MAX = 6, HOST_MAX = 4, TILE_RETRY = 15000, TILE_TIMEOUT = 20000;
const tkey = (id, i, z, x, y) => `${id}${SOURCES[id]?.kv || ''}:${i}/${z}/${x}/${y}`;
function tileHost(id) {
  const S = SOURCES[id]; if (S._h) return S._h;
  try { S._h = new URL(S.export || S.urls?.[0] || location.href).host; } catch { S._h = id; }
  return S._h;
}
function getTile(id, i, z, x, y, load = true) {
  const k = tkey(id, i, z, x, y), now = performance.now();
  let e = tcache.get(k);
  if (e) {
    e.t = now;
    // tuile ratée (réseau coupé, serveur lent) : on réessaie après un délai
    if (load && (e.st === 'none' || e.st === 'err') && (e.n || 0) < 3 && navigator.onLine && now - (e.ft || 0) > TILE_RETRY) { e.n = (e.n || 0) + 1; e.st = 'load'; queueTile(e, k, id, i, z, x, y); }
    return e;
  }
  if (!load) return null;
  e = { st: 'load', t: now }; tcache.set(k, e);
  queueTile(e, k, id, i, z, x, y); pruneTiles();
  return e;
}
function queueTile(e, k, id, i, z, x, y) {
  const q = SOURCES[id].kind === 'base' ? tqB : tqO;
  q.push({ e, k, id, i, z, x, y }); if (q.length > 160) { const d = q.shift(); if (d.e.st === 'load') tcache.delete(d.k); }
  pumpTiles();
}
function pruneTiles() {
  if (tcache.size < 450) return;
  const arr = [...tcache.entries()].filter(([, e]) => e.st !== 'load').sort((a, b) => a[1].t - b[1].t);
  for (const [k, e] of arr.slice(0, tcache.size - 350)) { try { e.img?.close?.(); } catch {} tcache.delete(k); }
}
function pumpTiles() {
  // connexions séparées pour le fond (0) et les couches (1)
  [tqB, tqO].forEach((q, p) => {
    for (let j = q.length - 1; j >= 0 && tIn[p] < TILE_MAX; j--) {
      const job = q[j], h = tileHost(job.id);
      if ((hostN[h] || 0) >= HOST_MAX) continue;
      q.splice(j, 1); tIn[p]++; hostN[h] = (hostN[h] || 0) + 1;
      loadTile(job).finally(() => { tIn[p]--; hostN[h]--; if (job.e.st !== 'ok') job.e.ft = performance.now(); pumpTiles(); requestDraw(); });
    }
  });
}
addEventListener('online', () => { for (const [k, e] of tcache) if (e.st === 'none' || e.st === 'err') tcache.delete(k); requestDraw(); });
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
const vpKeys = [];
async function loadTile({ e, k, id, i, z, x, y }) {
  const S = SOURCES[id];
  try {
    if (S.mvt) { // fond vectoriel : rendu dans l'app (mémoire limitée à ~80 images)
      const o = await vplanRaster(z, x, y); if (!o) { e.st = navigator.onLine ? 'err' : 'none'; return; }
      e.img = o.c; e.st = 'ok'; vpKeys.push([k, e]);
      if (o.pending) o.pending.then(async (ok) => { // relief et courbes arrivés : nouvelle image, sans clignotement
        if (!ok || tcache.get(k) !== e) return; const o2 = await vplanRaster(z, x, y);
        if (o2 && tcache.get(k) === e) { const old = e.img; e.img = o2.c; old.width = 0; requestDraw(); } else if (o2) o2.c.width = 0;
      }).catch(() => {});
      while (vpKeys.length > 90) { const [ok, oe] = vpKeys.shift(); if (tcache.get(ok) === oe) tcache.delete(ok); if (oe.img && oe !== e) oe.img.width = 0; }
      return;
    }
    let blob = (await dbGet('tiles', k))?.blob;
    if (!blob && S.local) { e.st = 'none'; return; }
    if (!blob && navigator.onLine) {
      const url = tileUrl(S, i, z, x, y);
      if (S.combo) { const ac = new AbortController(), to = setTimeout(() => ac.abort(), TILE_TIMEOUT);
        try { blob = await comboTile(S, z, x, y, false, ac.signal); if (settings.cache && blob.size) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {}); }
        catch (er) { e.st = 'err'; if (!ac.signal.aborted && !S._warned) { S._warned = true; toast(`${S.name} : service du gouvernement injoignable (${er.message || er})`, 6000); } return; } finally { clearTimeout(to); } }
      else if (!S.noCors) {
        const ac = new AbortController(), to = setTimeout(() => ac.abort(), TILE_TIMEOUT);
        try {
          const r = await fetchTile(S, i, z, x, y, false, ac.signal);
          if (r.ok) { blob = await r.blob(); if (settings.cache && blob.size > 0) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {}); }
          else { e.st = 'none'; return; }
        } catch (err) {
          if (ac.signal.aborted) { e.st = 'err'; return; } // trop lent : on réessaiera
          // échec réseau ou CORS : si l'image passe sans CORS, c'est le serveur qui bloque CORS
          try { e.img = await loadImg(url); S.noCors = true; e.st = 'ok'; } catch { e.st = 'err'; }
          return;
        } finally { clearTimeout(to); }
      }
      if (!blob && S.noCors) { e.img = await loadImg(url); e.st = 'ok'; return; }
    }
    if (blob) { e.img = S.outline ? await outlineBitmap(blob) : await createImageBitmap(blob); e.st = 'ok'; } else e.st = 'none';
  } catch (er) { e.st = 'err'; if (S.mvt) console.warn('carte de base : tuile', z, x, y, er); }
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
      <div class="sub">${(m.size / 1048576).toFixed(1).replace('.', ',')} Mo · ${new Date(m.added).toLocaleDateString('fr-CA')}${m.kind === '3d' ? '' : m.vec ? ' · carte vectorielle (carte de base)' : m.kind === 'tiles' ? ` · carte perso, zoom ${m.zmin}–${m.zmax}` : ''}</div>
      ${m.kind === '3d' ? '<span class="badge ok">3D</span>' : m.geo ? `<span class="badge ok">Géoréférencée</span>` : '<span class="badge no">Non géoréférencée</span>'}${here}</div>
      <button class="ib ren" aria-label="Renommer">${icon('edit')}</button><button class="ib shr" aria-label="Partager">${icon('share')}</button><button class="ib del" aria-label="Supprimer">${icon('trash')}</button>`;
    el.querySelector('.name').textContent = m.name;
    el.addEventListener('click', (e) => { if (!e.target.closest('.ib')) (m.kind === '3d' ? open3d(m) : m.kind === 'tiles' ? openTileMap(m) : openMap(m.id)); });
    if (m.kind === '3d') el.querySelector('.shr').remove();
    el.querySelector('.ren').addEventListener('click', async () => {
      const r = await form({ title: 'Renommer la carte', fields: [{ id: 'name', label: 'Nom', value: m.name }] });
      if (!r || !r.values.name.trim()) return;
      m.name = r.values.name.trim(); await dbPut('maps', m); if (m.kind === 'tiles') registerCustomSource(m); renderList();
    });
    el.querySelector('.shr')?.addEventListener('click', async () => { if (m.kind === 'tiles') return exportTileMapPdf(m); const f = await dbGet('files', m.id); shareBlob(m.name.replace(/[^\p{L}\p{N} ._-]/gu, '_') + '.pdf', new Blob([f.data], { type: 'application/pdf' })); });
    el.querySelector('.del').addEventListener('click', async () => {
      if (!(await confirmBox(`Supprimer « ${m.name} » ?`))) return;
      await dbDel('maps', m.id); await dbDel('files', m.id); if (m.kind === 'tiles') { await dbDelPrefix('tiles', 'cm_' + m.id + ':'); const i = vpStores.findIndex(st => st.p === 'cm_' + m.id); if (i >= 0) vpStores.splice(i, 1); } renderList();
    });
    list.appendChild(el);
  }
}
$('fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files]; e.target.value = '';
  for (let i = 0; i < files.length; i++) if ((await importFile(files[i], i + 1, files.length)) === 'cancel') break;
  renderList();
});
// Lecture d'un fichier avec progression (et annulation)
const readFileProgress = (file, onp, pg) => new Promise((res, rej) => {
  const r = new FileReader(); pg.onCancel = () => r.abort();
  r.onprogress = (e) => { if (e.lengthComputable) onp(e.loaded / e.total, e.loaded); };
  r.onload = () => res(r.result); r.onerror = () => rej(r.error || new Error('lecture impossible'));
  r.onabort = () => rej(new DOMException('Annulé', 'AbortError'));
  r.readAsArrayBuffer(file);
});
async function importFile(file, k = 1, n = 1) {
  // place disponible : on prévient avant de lire un gros fichier
  try { const e = await navigator.storage?.estimate?.(); if (e?.quota && e.usage + file.size * 1.1 > e.quota) {
    await form({ title: 'Mémoire de l\'app pleine', html: `<p>« ${escapeHtml(file.name)} » fait ${fmtMo(file.size)}, mais il reste environ ${fmtMo(Math.max(0, e.quota - e.usage))} pour Groma sur ce téléphone (${fmtMo(e.usage)} utilisés).</p><p>Supprime des cartes ou des zones hors ligne (Réglages › Stockage), puis réessaie.</p>`, buttons: [] }); return 'cancel'; } } catch {}
  const pg = progress('Import', (n > 1 ? `Fichier ${k} / ${n} · ` : '') + file.name, 'upload');
  let step = 'lecture du fichier';
  try {
    let buf = await readFileProgress(file, (f, b) => pg.set(f * 0.55, `Lecture · ${fmtMo(b)} / ${fmtMo(file.size)}`), pg);
    pg.onCancel = null; pg.check();
    let keep = file; // on garde le fichier lui-même (pas une copie en mémoire)
    if (/\.zip$/i.test(file.name) || file.type === 'application/zip') { step = 'décompression du ZIP'; pg.set(0.58, 'Décompression du ZIP…'); await paint(); const z = await unzipPdf(buf); buf = z.bytes; keep = new Blob([buf], { type: 'application/pdf' }); file = { name: z.name.replace(/^.*\//, ''), size: buf.byteLength }; pg.check(); }
    let geo = null, geoErr = null;
    step = 'lecture du géoréférencement'; pg.set(0.64, 'Lecture du géoréférencement…'); await paint();
    try { geo = await extractGeoref(buf); } catch (e) { geoErr = e.message; }
    step = 'ouverture du PDF'; pg.check(); pg.set(0.74, 'Ouverture du PDF…'); await paint();
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf), ...PDF_OPTS }).promise; buf = null; // la mémoire passe au lecteur PDF
    const pageNum = geo?.page || 1;
    const page = await pdf.getPage(pageNum);
    step = 'création de l\'aperçu'; pg.check(); pg.set(0.82, 'Création de l\'aperçu…'); await paint();
    const v1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 220 / Math.max(v1.width, v1.height) });
    const c = document.createElement('canvas'); c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    step = 'enregistrement sur le téléphone'; pg.check(); pg.indet('Enregistrement sur le téléphone…');
    const id = uid(), numPages = pdf.numPages; pdf.destroy();
    await dbPut('files', { id, data: keep });
    await dbPut('maps', { id, name: file.name.replace(/\.pdf$/i, ''), size: keep.size, added: Date.now(), page: pageNum, numPages, geo, thumb: c.toDataURL('image/jpeg', 0.7) });
    pg.set(1, 'Terminé'); await new Promise(r => setTimeout(r, 350)); pg.done();
    toast(geo ? 'Carte importée · géoréférencée' : `Importée sans géoréférencement${geoErr ? ' (' + geoErr + ')' : ''}`, 3500);
  } catch (e) {
    pg.done();
    if (e.name === 'AbortError') { toast('Import annulé'); return 'cancel'; }
    console.error(e);
    const full = e.name === 'QuotaExceededError' || /quota|space|storage/i.test(e.message || '');
    await form({ title: 'Import impossible', html: `<p>« ${escapeHtml(file.name)} » (${fmtMo(file.size || 0)}) : échec à l'étape <b>${step}</b>.</p><p class="hint">${escapeHtml((e.name || 'Erreur') + ' : ' + (e.message || e))}</p>${full ? '<p>La mémoire de l\'app est pleine : supprime des cartes ou des zones hors ligne, puis réessaie.</p>' : file.size > 150 * 1048576 ? '<p>Ce fichier est très gros pour un téléphone : un PDF plus léger (export en feuillets, par exemple) passera mieux.</p>' : ''}`, buttons: [] });
  }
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
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(f.data instanceof Blob ? await f.data.arrayBuffer() : f.data), ...PDF_OPTS }).promise;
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
  // Premier doigt d'un nouveau geste : on oublie tout doigt « fantôme » resté d'un geste précédent (événement de fin perdu)
  if (e.isPrimary || e.pointerType === 'mouse') ptrs.clear();
  for (const [id, q] of ptrs) if (performance.now() - q.t > 1500) ptrs.delete(id);
  try { vpEl.setPointerCapture(e.pointerId); } catch {}
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
  if (ptrs.size === 1) { gesture.moved = 0; gesture.rotAcc = 0; gesture.rotOn = false; }
  gesture.active = true; sharpTask?.cancel(); sharpGen++;
  clearTimeout(gesture.press);
  if (ptrs.size === 1) gesture.press = setTimeout(() => { if (gesture.moved < 10) longPress(e.clientX, e.clientY); }, 550);
  $('addMenu').classList.add('hidden');
});
vpEl.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId); if (!p) return;
  p.t = performance.now();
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
      else { gesture.rotAcc += dr; if (Math.abs(gesture.rotAcc) > 0.26) { gesture.rotOn = true; applyR = gesture.rotAcc; } }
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
  if (ptrs.size === 1) { gesture.rotAcc = 0; gesture.rotOn = false; } // retour à 1 doigt : déplacement seulement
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
vpEl.addEventListener('pointerup', endPtr); vpEl.addEventListener('pointercancel', endPtr); vpEl.addEventListener('lostpointercapture', endPtr);
// Filet de sécurité iOS : quand plus aucun doigt ne touche l'écran, aucun pointeur ne doit rester actif
vpEl.addEventListener('touchend', (e) => { if (e.touches.length === 0 && ptrs.size) { const ids = [...ptrs.keys()]; for (const id of ids) endPtr({ pointerId: id, clientX: ptrs.get(id)?.x ?? 0, clientY: ptrs.get(id)?.y ?? 0 }); } }, { passive: true });
vpEl.addEventListener('touchcancel', () => { ptrs.clear(); gesture.active = false; gesture.rotOn = false; scheduleSharp(); }, { passive: true });
vpEl.addEventListener('wheel', (e) => { e.preventDefault(); zoomRotAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015), 0); applyView(); }, { passive: false });
vpEl.addEventListener('contextmenu', (e) => e.preventDefault());

// ============================================================ GNSS
let watchId = null, gpsErr = '';
function startGps() {
  autoCompass(); syncTrackUi();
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
  await enableCompass(true);
};
const needsMotionPerm = () => typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function';
async function enableCompass(verbose) {
  if (compassOn) return;
  try { if (needsMotionPerm()) { const r = await DeviceOrientationEvent.requestPermission(); if (r !== 'granted') { if (verbose) toast('Accès « Mouvement et orientation » refusé'); return; } } }
  catch { if (verbose) toast('Boussole indisponible'); return; }
  compassOn = true; $('btnHeading').classList.add('on');
  if ('ondeviceorientationabsolute' in window) addEventListener('deviceorientationabsolute', onOrient);
  else addEventListener('deviceorientation', onOrient);
  requestDraw();
}
// Boussole active par défaut : directe sur Android, au premier toucher sur iPhone (Apple exige un geste)
function autoCompass() {
  if (!settings.compass || compassOn) return;
  if (!needsMotionPerm()) { enableCompass(false); return; }
  const once = () => { removeEventListener('pointerup', once, true); enableCompass(false); };
  addEventListener('pointerup', once, true);
}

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
{ const box = $('attribBox'); let tm = 0; // sources de la carte derrière un petit « i »
  const close = () => { box.classList.remove('open'); clearTimeout(tm); };
  $('attribBtn').onclick = (ev) => { ev.stopPropagation(); if (box.classList.toggle('open')) { clearTimeout(tm); tm = setTimeout(close, 8000); } else close(); };
  $('attrib').onclick = close; }
function drawTiles() {
  vpThemeSync(); // apparence de la carte de base (claire / sombre)
  const dpr = DPR(), under = $('underCanvas'), over = $('tileCanvas');
  for (const c of [under, over]) { const x = c.getContext('2d'); x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, c.width, c.height); }
  if (!geoOK()) { $('attrib').textContent = ''; return; }
  const baseId = frame.baseOverride || (settings.base && SOURCES[settings.base] && (frame.type === 'base' || settings.underPdf) ? settings.base : null);
  const ovs = [...new Set([...settings.overlays, ...(frame.extraOv || [])])].filter(id => SOURCES[id]);
  const attr = [];
  if (baseId || ovs.length) {
    const B = viewBounds(), zi = idealZoom();
    if (baseId) drawSource((frame.type === 'base' ? over : under).getContext('2d'), baseId, B, zi, dpr, attr);
    for (const id of ovs) {
      const S = SOURCES[id];
      if (S.vector) { attr.push(S.attr); continue; }
      drawSource(over.getContext('2d'), id, B, zi, dpr, attr);
    }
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

// ============================================================ Éléments (chacun son style) et groupes facultatifs
let layers = [], feats = [], zonesMem = []; // « layers » = groupes (nom + visibilité seulement)
const SYMBOLS = [['pin', 'Épingle'], ['circle', 'Cercle'], ['square', 'Carré'], ['triangle', 'Triangle'], ['star', 'Étoile'], ['cross', 'Croix'], ['flag', 'Drapeau'], ['diamond', 'Losange']];
const DASHES = [['solid', 'Plein'], ['dash', 'Tirets'], ['dot', 'Pointillé']];
const defStyle = (color) => ({ color, symbol: 'pin', size: 1, width: 3, dash: 'solid', fill: 0.3 });
const GEOM_DEF = { point: { color: '#db1a32', symbol: 'pin', size: 1 }, line: { color: '#1f6feb', width: 3, dash: 'solid' }, polygon: { color: '#2e7d32', width: 2.5, dash: 'solid', fill: 0.25 }, track: { color: '#7b2fd0', width: 3, dash: 'solid' } };
const fullStyle = (st) => ({ ...defStyle('#db1a32'), ...st });
function lastStyle(kind) { return fullStyle({ ...GEOM_DEF[kind], ...(settings.styleDef?.[kind] || {}) }); }
function rememberStyle(kind, st) { settings.styleDef = { ...(settings.styleDef || {}), [kind]: st }; saveSettings(); }
const styleOf = (f) => f.style || (f.style = lastStyle(f.track ? 'track' : f.geom));
const groupOf = (f) => (f.groupId ? layers.find(l => l.id === f.groupId) : null);
const featVisible = (f) => !f.hidden && (!f.groupId || groupOf(f)?.visible !== false);
async function loadData() {
  layers = await dbAll('layers'); feats = await dbAll('feats'); zonesMem = await dbAll('zones');
  // Migration : le style du calque passe à chaque élément, le calque devient un groupe
  let mig = false;
  for (const f of feats) if (!f.style) {
    const l = layers.find(x => x.id === f.layerId);
    f.style = fullStyle(l ? { color: l.color, symbol: l.symbol, size: l.size, width: l.width, dash: l.dash, fill: l.fill } : GEOM_DEF[f.track ? 'track' : f.geom]);
    f.groupId = l ? l.id : null; delete f.layerId; await saveFeat(f); mig = true;
  }
  if (!settings.purgeV) { dbDelPrefix('tiles', 'hydro:').catch(() => {}); dbDelPrefix('tiles', 'nonna:').catch(() => {}); settings.purgeV = 1; saveSettings(); } // anciennes données inutiles
  if (mig || !settings.groupsV) {
    for (const l of layers.slice()) if (!feats.some(f => f.groupId === l.id)) { layers = layers.filter(x => x !== l); await dbDel('layers', l.id); }
    settings.groupsV = 1; saveSettings();
  }
  layers.sort((a, b) => a.created - b.created);
  for (const m of await dbAll('maps')) if (m.kind === 'tiles') registerCustomSource(m);
}
const saveLayer = (l) => dbPut('layers', { id: l.id, name: l.name, visible: l.visible !== false, created: l.created || Date.now() });
function saveFeat(f) { const { _b, _fr, ...o } = f; return dbPut('feats', o); }
function featBase(f) {
  if (f._fr !== frameGen) { f._b = frame.wgsToBase ? f.coords.map(c => frame.wgsToBase(c[0], c[1])) : []; f._fr = frameGen; }
  return f._b;
}
const groupOptions = () => [['', 'Aucun groupe'], ...layers.map(l => [l.id, l.name]), ['__new', '＋ Nouveau groupe…']];
async function resolveGroup(v) {
  if (v === '__new') { const r = await form({ title: 'Nouveau groupe', fields: [{ id: 'name', label: 'Nom', value: 'Groupe ' + (layers.length + 1) }], buttons: [{ label: 'Créer', value: 'ok', cls: 'pri' }] }); if (!r) return undefined;
    const l = { id: uid(), name: r.values.name || 'Groupe', visible: true, created: Date.now() }; layers.push(l); await saveLayer(l); return l.id; }
  return v || null;
}
// Pictogrammes des choix de style
function picto(draw, w = 56, h = 34) { const c = document.createElement('canvas'); c.width = w * 2; c.height = h * 2; const x = c.getContext('2d'); x.scale(2, 2); draw(x, w, h); return c.toDataURL(); }
const INK = () => (document.documentElement.dataset.theme === 'dark' ? '#e8eaed' : '#30353b');
const symIcon = (sym, col) => picto((x, w, h) => drawSymbol(x, sym, w / 2, sym === 'pin' || sym === 'flag' ? h - 6 : h / 2, col, 0.9), 44, 34);
const lineIcon = (wd, dash) => picto((x, w, h) => { x.lineCap = 'round'; x.setLineDash(dashOf({ width: wd, dash })); x.lineWidth = wd; x.strokeStyle = INK(); x.beginPath(); x.moveTo(8, h / 2); x.lineTo(w - 8, h / 2); x.stroke(); });
const fillIcon = (a, col) => picto((x, w, h) => { x.fillStyle = col; x.globalAlpha = a; x.fillRect(10, 6, w - 20, h - 12); x.globalAlpha = 1; x.lineWidth = 2; x.strokeStyle = col; x.strokeRect(10, 6, w - 20, h - 12); });
const near = (v, arr) => String(arr.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)));
function styleFields(kind, st) {
  const geom = kind === 'track' ? 'line' : kind; const out = [{ id: 'color', label: 'Couleur', type: 'color', value: st.color }];
  if (geom === 'point') out.push(
    { id: 'symbol', label: 'Symbole', type: 'seg', value: st.symbol, options: SYMBOLS.map(([v, l]) => [v, l, symIcon(v, st.color)]) },
    { id: 'size', label: 'Taille', type: 'seg', value: near(st.size, [0.75, 1, 1.35]), options: [['0.75', 'Petit', picto((x, w, h) => drawSymbol(x, 'circle', w / 2, h / 2, INK(), 0.6))], ['1', 'Moyen', picto((x, w, h) => drawSymbol(x, 'circle', w / 2, h / 2, INK(), 1))], ['1.35', 'Grand', picto((x, w, h) => drawSymbol(x, 'circle', w / 2, h / 2, INK(), 1.5))]] });
  else {
    out.push({ id: 'width', label: 'Épaisseur', type: 'seg', value: near(st.width, [1.5, 3, 5, 8]), options: [1.5, 3, 5, 8].map((v, i) => [String(v), ['Fine', 'Moyenne', 'Épaisse', 'Très épaisse'][i], lineIcon(v, 'solid')]) },
      { id: 'dash', label: 'Type de trait', type: 'seg', value: st.dash, options: DASHES.map(([v, l]) => [v, l, lineIcon(3, v)]) });
    if (geom === 'polygon') out.push({ id: 'fill', label: 'Remplissage', type: 'seg', value: near(st.fill, [0, 0.15, 0.3, 0.5]), options: [0, 0.15, 0.3, 0.5].map((v, i) => [String(v), ['Aucun', 'Léger', 'Moyen', 'Fort'][i], fillIcon(v, INK())]) });
  }
  return out;
}
function styleFromValues(v, base) { const st = { ...base, color: v.color || base.color }; if (v.symbol) st.symbol = v.symbol; if (v.size) st.size = +v.size; if (v.width) st.width = +v.width; if (v.dash) st.dash = v.dash; if (v.fill != null && v.fill !== '') st.fill = +v.fill; return st; }
function livePreview(kind) { // aperçu du style + symboles recolorés
  return (v, body) => {
    const p = body.querySelector('#stylePrev'); if (p) { p.innerHTML = ''; const c = stylePreview(styleFromValues(v, lastStyle(kind)), kind === 'track' ? 'line' : kind); c.style.width = '300px'; c.style.height = '70px'; p.appendChild(c); }
    if (body._col !== v.color) { body._col = v.color; body.querySelectorAll('[data-id=symbol] button').forEach(b => { b.querySelector('img').src = symIcon(b.dataset.v, v.color); }); }
  };
}
const kindOf = (f) => (f.track ? 'track' : f.geom);

// ---- Ajout d'entités
async function addPoint(lon, lat, extra = {}) {
  const n = feats.filter(f => f.geom === 'point').length + 1, st = lastStyle('point');
  const r = await form({ title: 'Nouveau point', html: `<div class="hint">${fmtCoordFull(lon, lat)}${extra.acc != null ? `<br>Précision GNSS ± ${Math.round(extra.acc)} m` : ''}</div><div class="preview" id="stylePrev"></div>`, fields: [
    { id: 'name', label: 'Nom', value: `P${String(n).padStart(3, '0')}` },
    ...styleFields('point', st),
    { id: 'group', label: 'Groupe (facultatif)', type: 'select', options: groupOptions(), value: settings.lastGroup || '' },
    { id: 'note', label: 'Note', type: 'textarea' }], onChange: livePreview('point'),
    buttons: [{ label: 'Ajouter', value: 'ok', cls: 'pri', icon: 'check' }] });
  if (!r) return;
  const gid = await resolveGroup(r.values.group); if (gid === undefined) return;
  const style = styleFromValues(r.values, st); rememberStyle('point', style); settings.lastGroup = gid || ''; saveSettings();
  const f = { id: uid(), groupId: gid, style, geom: 'point', coords: [[lon, lat, extra.alt ?? null, Date.now()]], name: r.values.name || `P${n}`, note: r.values.note, t: Date.now(), acc: extra.acc ?? null };
  feats.push(f); await saveFeat(f); requestDraw(); toast(`Point « ${f.name} » ajouté`);
}

// ---- Mode édition (ligne, polygone, mesure)
let edit = null;
function startEdit(mode) {
  if (!geoOK()) return toast('Carte non géoréférencée');
  edit = { mode, coords: [] };
  $('editBar').classList.remove('hidden'); $('fabAdd').classList.add('hidden'); $('btnMaps').classList.add('hidden'); hidePopup();
  setIcon($('eDone'), mode === 'measure' ? 'download' : 'check');
  updateEditStats(); requestDraw();
}
function cancelEdit() { edit = null; $('editBar').classList.add('hidden'); $('fabAdd').classList.remove('hidden'); $('btnMaps').classList.remove('hidden'); requestDraw(); }
function editCoordsWithCross() { const [cx, cy] = centerPt(); const c = s2w(cx, cy); return [...edit.coords, [c[0], c[1]]]; }
function updateEditStats() {
  if (!edit) return;
  const n = edit.coords.length, live = editCoordsWithCross();
  const label = { line: 'Ligne', polygon: 'Polygone', measure: 'Mesure', mapzone: 'Zone de la carte', dlzone: 'Zone à télécharger', zone3d: 'Zone de la carte 3D' }[edit.mode];
  let t = `<b>${label}</b> · ${n} sommet${n > 1 ? 's' : ''}`;
  if (['polygon', 'mapzone', 'dlzone', 'zone3d'].includes(edit.mode)) {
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
  if (edit.mode === 'zone3d') {
    if (edit.coords.length < 3) return toast('Il faut au moins 3 sommets');
    const poly = edit.coords.map(c => [c[0], c[1]]); cancelEdit(); create3dDialog({ poly }); return;
  }
  const geom = edit.mode === 'polygon' ? 'polygon' : 'line';
  const min = geom === 'polygon' ? 3 : 2;
  if (edit.coords.length < min) return toast(`Il faut au moins ${min} sommets`);
  const st0 = lastStyle(geom);
  const r = await form({ title: edit.mode === 'measure' ? 'Enregistrer la mesure' : geom === 'polygon' ? 'Nouveau polygone' : 'Nouvelle ligne', html: '<div class="preview" id="stylePrev"></div>', fields: [
    { id: 'name', label: 'Nom', value: (geom === 'polygon' ? 'Polygone ' : edit.mode === 'measure' ? 'Mesure ' : 'Ligne ') + (feats.filter(f => f.geom === geom).length + 1) },
    ...(edit.mode === 'measure' ? [{ id: 'poly', label: 'Fermer en polygone', type: 'check', value: false }] : []),
    ...styleFields(geom === 'line' && edit.mode === 'measure' ? 'polygon' : geom, st0),
    { id: 'group', label: 'Groupe (facultatif)', type: 'select', options: groupOptions(), value: settings.lastGroup || '' },
    { id: 'note', label: 'Note', type: 'textarea' }], onChange: livePreview(geom), buttons: [{ label: 'Enregistrer', value: 'ok', cls: 'pri', icon: 'check' }] });
  if (!r) return;
  const gid = await resolveGroup(r.values.group); if (gid === undefined) return;
  const g2 = r.values.poly ? 'polygon' : geom, style = styleFromValues(r.values, lastStyle(g2)); rememberStyle(g2, style); settings.lastGroup = gid || ''; saveSettings();
  const f = { id: uid(), groupId: gid, style, geom: g2, coords: edit.coords, name: r.values.name, note: r.values.note, t: Date.now() };
  feats.push(f); await saveFeat(f); cancelEdit(); toast(`« ${f.name} » enregistré`);
};

// ---- Menu ajouter
$('fabAdd').onclick = () => $('addMenu').classList.toggle('hidden');
$('addMenu').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add]'); if (!b) return;
  $('addMenu').classList.add('hidden');
  const a = b.dataset.add;
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (a === 'track') { recording ? stopTrack() : startTrack(); return; }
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
  const st0 = lastStyle('track');
  const r = await form({ title: 'Enregistrer une trace', html: '<div class="preview" id="stylePrev"></div>', fields: [
    { id: 'name', label: 'Nom', value: 'Trace ' + new Date().toLocaleString('fr-CA', { dateStyle: 'short', timeStyle: 'short' }) },
    ...styleFields('track', st0),
    { id: 'group', label: 'Groupe (facultatif)', type: 'select', options: groupOptions(), value: '' }], onChange: livePreview('track'),
    buttons: [{ label: 'Démarrer', value: 'ok', cls: 'pri' }] });
  if (!r) return;
  const gid = await resolveGroup(r.values.group); if (gid === undefined) return;
  const style = styleFromValues(r.values, st0); rememberStyle('track', style);
  recording = { id: uid(), groupId: gid, style, geom: 'line', track: true, coords: [], name: r.values.name, note: '', t: Date.now() };
  feats.push(recording); saveFeat(recording); syncTrackUi();
  await keepAwake();
  if (fix) recordPoint();
}
async function keepAwake() { if (settings.keepAwake && navigator.wakeLock) { try { wakeLock = await navigator.wakeLock.request('screen'); } catch {} } }
function updTrackBtn() { const b = $('btnTrackP'); if (!b) return; b.classList.toggle('on', !!recording); b.innerHTML = recording ? `${icon('stop')}Arrêter la trace · ${fmtDist(lineLen(recording.coords))}` : `${icon('record')}Démarrer une trace`; }
function syncTrackUi() {
  updTrackBtn();
  const b = $('btnTrack'); b.classList.toggle('hidden', !settings.trackBtn && !recording); b.classList.toggle('rec', !!recording); setIcon(b, recording ? 'stop' : 'record');
  const m = document.querySelector('[data-add=track]'); if (m) m.innerHTML = `${icon(recording ? 'stop' : 'record')}${recording ? 'Arrêter la trace' : 'Enregistrer une trace'}`;
  $('recDot').classList.toggle('hidden', !recording);
}
// Retour au premier plan : on garde l'écran allumé et on reprend la trace (le navigateur suspend le GNSS en arrière-plan)
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible') { if (recording) saveFeat(recording); return; }
  if (recording) { await keepAwake(); if (lastHiddenGap()) toast('Trace reprise : le téléphone a suspendu le GNSS pendant que l\'app était en arrière-plan', 4000); }
});
let hiddenAt = 0; document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') hiddenAt = Date.now(); });
const lastHiddenGap = () => hiddenAt && Date.now() - hiddenAt > 20000;
async function stopTrack() {
  if (!recording) return;
  const r = recording; recording = null;
  syncTrackUi();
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
  const W = innerWidth, H = innerHeight;
  const pts = [];
  if (frame.tileMap?.vec) { // carte vectorielle : l'extérieur de la zone est voilé
    const m = frame.tileMap, ring = m.poly || [[m.B.w, m.B.n], [m.B.e, m.B.n], [m.B.e, m.B.s], [m.B.w, m.B.s]];
    ctx.beginPath(); ctx.rect(0, 0, W, H); ring.forEach((p, i) => { const q = w2s(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
    ctx.fillStyle = 'rgba(236,238,241,.78)'; ctx.fill('evenodd');
    ctx.beginPath(); ring.forEach((p, i) => { const q = w2s(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
    ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(31,35,40,.55)'; ctx.stroke();
  }
  try { drawVplanLabels(ctx); } catch (e) { console.warn(e); }
  try { drawTrq(ctx); } catch (e) { console.warn(e); }
  try { drawCadl(ctx); } catch (e) { console.warn(e); }
  try { drawBathy(ctx); } catch (e) { console.warn(e); }
  try { drawHydro(ctx); } catch (e) { console.warn(e); }
  // Polygones puis lignes
  for (const pass of ['polygon', 'line']) for (const f of feats) {
    if (f.geom !== pass || !featVisible(f) || f.coords.length < 2) continue;
    const l = styleOf(f), b = featBase(f);
    ctx.beginPath();
    b.forEach((p, i) => { const s = b2s(p[0], p[1]); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); });
    if (pass === 'polygon') { ctx.closePath(); ctx.globalAlpha = l.fill ?? 0.25; ctx.fillStyle = l.color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.setLineDash([]); ctx.lineWidth = (l.width || 3) + 3; ctx.strokeStyle = 'rgba(255,255,255,.75)'; if (l.dash === 'solid') ctx.stroke();
    ctx.setLineDash(dashOf(l)); ctx.lineWidth = l.width || 3; ctx.strokeStyle = l.color; ctx.stroke(); ctx.setLineDash([]);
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
    if (f.geom !== 'point' || !featVisible(f)) continue;
    const b = featBase(f)[0]; const [x, y] = b2s(b[0], b[1]);
    if (x < -40 || y < -40 || x > W + 40 || y > H + 40) continue;
    const l = styleOf(f);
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
    if (['polygon', 'mapzone', 'dlzone', 'zone3d'].includes(edit.mode) && live.length >= 3) { ctx.closePath(); ctx.fillStyle = 'rgba(255,196,0,.2)'; ctx.fill(); }
    ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(0,0,0,.5)'; ctx.stroke();
    ctx.lineWidth = 3; ctx.strokeStyle = '#ffc400'; ctx.setLineDash([8, 6]); ctx.stroke(); ctx.setLineDash([]);
    for (const s of live.slice(0, -1)) { ctx.beginPath(); ctx.arc(s[0], s[1], 5, 0, 7); ctx.fillStyle = '#ffc400'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#000'; ctx.stroke(); }
  }
  if (qHl) {
    ctx.lineWidth = 3; ctx.strokeStyle = '#00acc1'; ctx.fillStyle = 'rgba(0,172,193,.15)';
    for (const ring of qHl.rings || []) { ctx.beginPath(); ring.forEach((p, i) => { const s2 = w2s(p[0], p[1]); i ? ctx.lineTo(s2[0], s2[1]) : ctx.moveTo(s2[0], s2[1]); }); ctx.closePath(); ctx.fill(); ctx.stroke(); }
    for (const p of qHl.pts || []) { const [x, y] = w2s(p[0], p[1]); ctx.beginPath(); ctx.arc(x, y, 11, 0, 7); ctx.stroke(); }
    for (const l of qHl.lines || []) { ctx.beginPath(); l.forEach((p, i) => { const s2 = w2s(p[0], p[1]); i ? ctx.lineTo(s2[0], s2[1]) : ctx.moveTo(s2[0], s2[1]); }); ctx.save(); ctx.lineWidth = 7; ctx.globalAlpha = .45; ctx.stroke(); ctx.restore(); }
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
  let mini = fix ? `${$('pMe').textContent}  <b>${acc}</b>` : escapeHtml($('pMe').textContent);
  if (geoOK()) {
    const [cx, cy] = centerPt(); const [lon, lat] = s2w(cx, cy);
    $('pCross').textContent = fmtCoord(lon, lat);
    $('pDist').textContent = fix ? `${fmtDist(haversine(fix.lat, fix.lon, lat, lon))} · ${Math.round(bearing(fix.lat, fix.lon, lat, lon))}°` : '';
    if (settings.fmt === 'proj') $('pDist').textContent += ' · ' + dispProj(lon).name.replace('NAD83(CSRS) ', '');
  } else { $('pCross').textContent = 'Carte non géoréférencée'; $('pDist').textContent = ''; }
  if (recording) mini += ` <span class="rec">● ${fmtDist(lineLen(recording.coords))}</span>`;
  $('panelMini').innerHTML = mini;
  // Instruments
  let hdg = heading;
  if (hdg == null && fix?.hdg != null && !isNaN(fix.hdg) && fix.spd > 0.7) hdg = fix.hdg;
  $('iHdg').textContent = hdg != null ? `${Math.round(hdg)}°` : '—';
  $('iHdgC').textContent = hdg != null ? ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'][Math.round(hdg / 45) % 8] : (compassOn ? '' : 'inactive');
  $('roseG').style.transform = `rotate(${hdg != null ? -hdg : 0}deg)`;
  $('iSpd').textContent = fix?.spd != null ? `${(fix.spd * 3.6).toFixed(1).replace('.', ',')} km/h` : '—';
  $('iAlt').textContent = fix?.alt != null ? `${Math.round(fix.alt)} m${fix.altAcc ? ' ±' + Math.round(fix.altAcc) : ''}` : '—';
  $('iAcc').textContent = fix ? acc : '—';
  if (recording && recording.coords.length) {
    const c = recording.coords, s = (Date.now() - (c[0][3] || Date.now())) / 1000;
    $('iTrk').textContent = `${fmtDist(lineLen(c))} · ${Math.floor(s / 60)} min`;
  } else $('iTrk').textContent = '—';
  updTrackBtn();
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
  // glisser sur la ligne réduite pour ouvrir
  const m = $('panelMini'); let my = null;
  m.addEventListener('pointerdown', (e) => { my = e.clientY; });
  m.addEventListener('pointerup', (e) => { if (my != null && my - e.clientY > 12) setPanelMin(false); my = null; });
  $('roseBox').onclick = () => { if (!compassOn) $('btnHeading').click(); };
  $('btnTrackP').onclick = () => (recording ? stopTrack() : startTrack());
  setPanelMin(!!settings.panelMin);
  if (window.ResizeObserver) new ResizeObserver(() => syncPanelH()).observe($('infoPanel'));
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
  let best = null, bd = 1e9;
  for (const f of feats) {
    if (!featVisible(f) || f === recording) continue;
    const s = featBase(f).map(p => b2s(p[0], p[1]));
    let d;
    if (f.geom === 'point') { const l = styleOf(f); d = Math.hypot(s[0][0] - sx, s[0][1] - (l.symbol === 'pin' || l.symbol === 'flag' ? sy + 12 : sy)) - 6; }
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
  const g = groupOf(f);
  showPopup(`<div class="ttl">${escapeHtml(f.name)}</div><div class="sub">${{ point: 'Point', line: f.track ? 'Trace' : 'Ligne', polygon: 'Polygone' }[f.geom]}${g ? ' · ' + escapeHtml(g.name) : ''}</div>${featSummary(f)}${f.note ? `<br><i>${escapeHtml(f.note)}</i>` : ''}`, [
    ['Modifier', () => editFeature(f), 'edit'],
    ['Centrer', () => { const c = f.coords; const m = c.reduce((a, p) => [a[0] + p[0] / c.length, a[1] + p[1] / c.length], [0, 0]); setFollow(false); centerOn(m[0], m[1]); }, 'target'],
    ['Supprimer', () => deleteFeature(f), 'trash']]);
}
async function deleteFeature(f) {
  if (!(await confirmBox(`Supprimer « ${f.name} » ?`))) return false;
  if (f === recording) recording = null;
  feats = feats.filter(x => x !== f); await dbDel('feats', f.id); hidePopup(); requestDraw(); return true;
}
// Un seul menu : nom, style, groupe, note, export
async function editFeature(f, fromList = false) {
  const kind = kindOf(f), st = styleOf(f);
  const r = await form({ title: 'Modifier', html: '<div class="preview" id="stylePrev"></div>', fields: [
    { id: 'name', label: 'Nom', value: f.name },
    ...styleFields(kind, st),
    { id: 'group', label: 'Groupe', type: 'select', options: groupOptions(), value: f.groupId || '' },
    { id: 'note', label: 'Note', type: 'textarea', value: f.note }], onChange: (v, body) => { const p = body.querySelector('#stylePrev'); if (p) { p.innerHTML = ''; const c = stylePreview(styleFromValues(v, st), f.geom); c.style.width = '300px'; c.style.height = '70px'; p.appendChild(c); } if (body._col !== v.color) { body._col = v.color; body.querySelectorAll('[data-id=symbol] button').forEach(b => { b.querySelector('img').src = symIcon(b.dataset.v, v.color); }); } },
    buttons: [{ label: 'Enregistrer', value: 'ok', cls: 'pri', icon: 'check' }, { label: 'Exporter', value: 'exp', icon: 'share' }, { label: 'Supprimer', value: 'del', cls: 'danger', icon: 'trash' }] });
  if (!r) return;
  if (r.action === 'del') { await deleteFeature(f); if (fromList) fillLayers(); return; }
  const gid = await resolveGroup(r.values.group); if (gid === undefined) return;
  Object.assign(f, { name: r.values.name || f.name, note: r.values.note, groupId: gid, style: styleFromValues(r.values, st) });
  rememberStyle(kind, f.style); await saveFeat(f); requestDraw();
  if (r.action === 'exp') await exportDialog(null, [f]);
  if (fromList) fillLayers(); else showFeature(f);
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
async function fetchJSON(url) { return JSON.parse(await fetchArcText(url)); }
function ringsToLonLat(geom) { return (geom?.rings || []).map(r => r.map(p => [p[0], p[1]])); }
async function identifyAt(lon, lat, sx, sy, force) {
  const wantCad = settings.overlays.includes('cadastre') || force;
  const wantGeod = settings.overlays.includes('geod') || force;
  const wantTrq = settings.overlays.includes('trq') || force;
  const trailIds = [...(settings.overlays.includes('moto') ? [104, 113] : []), ...(settings.overlays.includes('quad') ? [116] : [])];
  if (!wantCad && !wantGeod && !wantTrq && !trailIds.length) return;
  showPopup(`<div class="sub">Interrogation…</div>`, [['Fermer', hidePopup, 'close']]);
  const res = { lots: [], pts: [], terr: [], trails: [], offline: false, errs: [] };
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
  if (trailIds.length && online) {
    try {
      const B = viewBounds();
      const j = await fetchJSON(`${AQR_URL}/identify?geometry=${lon},${lat}&geometryType=esriGeometryPoint&sr=4326&layers=all:${trailIds.join(',')}&tolerance=12&mapExtent=${B.w},${B.s},${B.e},${B.n}&imageDisplay=${innerWidth},${innerHeight},96&returnGeometry=true&maxAllowableOffset=${((B.e - B.w) / innerWidth).toFixed(7)}&f=json`);
      const seen = new Set();
      for (const r of j.results || []) { const k = r.layerId + ':' + (r.attributes?.OBJECTID ?? r.attributes?.['Numéro_séquence'] ?? JSON.stringify(r.geometry?.paths?.[0]?.[0])); if (seen.has(k)) continue; seen.add(k); res.trails.push({ layerId: r.layerId, attrs: r.attributes || {}, paths: r.geometry?.paths || [] }); }
    } catch (e) { res.errs.push('sentiers : ' + e.message); }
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
  qHl = { rings: res.lots.flatMap(l => l.rings), pts: res.pts.filter(p => p.lon != null).map(p => [p.lon, p.lat]), lines: (res.trails || []).flatMap(t => t.paths) };
  let html = '';
  for (const t of (res.trails || []).slice(0, 4)) {
    const a = t.attrs, g = (k) => a[k] ?? a[{ CATEGORIE: 'Catégorie_du_sentier', TQ1: 'Numéro_de_sentier_Trans-Québec', REGIONAL1: 'Numéro_de_sentier_régional', NOM: 'Nom_du_club_de_motoneigistes', CLASSE: 'Classe_du_sentier', NO_SENTIER: 'Numéro_du_sentier', NOM_CLUB: 'Nom_du_club', SAISON: 'Saison_du_sentier' }[k]] ?? '';
    const moto = t.layerId !== 116, rb = t.layerId === 104;
    const cat = String(g('CATEGORIE') || g('CLASSE'));
    const catTxt = { T: 'Trans-Québec', R: 'Régional', L: 'Local', V: 'Voie navigable', F: 'Fermé', Provincial: 'Trans-Québec' }[cat] || cat || (rb ? 'Route Blanche' : 'Sentier');
    const num = String(g('TQ1') || g('REGIONAL1') || g('NO_SENTIER') || '').replace(/\.0$/, '');
    const len = t.paths.reduce((s, p) => s + lineLen(p), 0);
    html += `${html ? '<hr style="border:0;border-top:1px solid var(--line)">' : ''}<div class="ttl">${moto ? 'Sentier de motoneige' : 'Sentier de quad'}${num && num !== '0' ? ' ' + escapeHtml(num) : ''}</div><div class="sub">${escapeHtml(catTxt)} · ${rb ? 'Route Blanche' : moto ? 'FCMQ' : 'FQCQ'}</div>
      <table>${g('NOM') || g('NOM_CLUB') ? `<tr><td>Club</td><td>${escapeHtml(g('NOM') || g('NOM_CLUB'))}</td></tr>` : ''}${g('SAISON') ? `<tr><td>Saison</td><td>${escapeHtml(g('SAISON'))}</td></tr>` : ''}${len ? `<tr><td>Tronçon</td><td>${fmtDist(len)}</td></tr>` : ''}</table>
      <div class="hint">Conditions et fermetures : ${moto ? '<a href="https://fcmq.qc.ca/fr/carte-interactive/" target="_blank" rel="noopener">carte de la FCMQ</a>' : '<a href="https://www.fqcq.qc.ca/" target="_blank" rel="noopener">FQCQ</a>'}. Droit d'accès requis.</div>`;
  }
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
  if (!html) html = `<div class="sub">${res.errs.length && !res.offline ? 'Service non joignable (' + escapeHtml(res.errs.join(' ; ')) + ')' : 'Rien à cet endroit' + (res.offline ? ' dans les données hors ligne' : '')}.</div>`;
  else if (res.offline) html += `<div class="hint">Résultat tiré des données hors ligne.</div>`;
  const btns = [];
  if (res.lots.length || res.pts.length || res.trails?.length) btns.push(['Ajouter à mes éléments', () => addQueryToLayer(res), 'addto']);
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
  const r = await form({ title: 'Ajouter à mes éléments', fields: [{ id: 'group', label: 'Groupe (facultatif)', type: 'select', options: groupOptions(), value: settings.lastGroup || '' }], buttons: [{ label: 'Ajouter', value: 'ok', cls: 'pri' }] });
  if (!r) return;
  const lid = await resolveGroup(r.values.group); if (lid === undefined) return;
  const note = (a) => Object.entries(a || {}).filter(([k, v]) => !SKIP_ATTR.has(k) && v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
  for (const p of res.pts) if (p.lon != null) { const a = p.attrs || {}; const f = { id: uid(), groupId: lid, style: lastStyle('point'), geom: 'point', coords: [[p.lon, p.lat, null, Date.now()]], name: 'Repère ' + (a.MATRICULE ?? a.Matricule ?? ''), note: note(a), t: Date.now() }; feats.push(f); await saveFeat(f); }
  for (const l of res.lots) { const ring = (l.rings[0] || []).slice(); if (ring.length > 3) { ring.pop(); const f = { id: uid(), groupId: lid, style: fullStyle({ ...lastStyle('polygon'), color: '#00acc1' }), geom: 'polygon', coords: ring.map(p => [p[0], p[1], null, null]), name: 'Lot ' + (l.attrs?.NO_LOT ?? ''), note: note(l.attrs), t: Date.now() }; feats.push(f); await saveFeat(f); } }
  for (const t of res.trails || []) for (const p of t.paths) if (p.length > 1) { const f = { id: uid(), groupId: lid, style: fullStyle({ ...lastStyle('line'), color: t.layerId === 116 ? '#3d7b5f' : '#004da8' }), geom: 'line', coords: p.map(q => [q[0], q[1], null, null]), name: (t.layerId === 116 ? 'Sentier quad ' : 'Sentier motoneige ') + String(t.attrs.TQ1 || t.attrs.REGIONAL1 || t.attrs.NO_SENTIER || t.attrs['Numéro_du_sentier'] || '').replace(/\.0$/, ''), note: note(t.attrs), t: Date.now() }; feats.push(f); await saveFeat(f); }
  hidePopup(); requestDraw(); toast('Ajouté à tes éléments');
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
        blob = textBlob(await fetchArcText(trqUrl(z, x, y))); if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {});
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
  ctx.font = '600 9px -apple-system,Roboto,sans-serif'; ctx.textAlign = 'center';
  for (const L of trqLabels) {
    const [x, y] = w2s(L.lon, L.lat);
    ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(L.name, x, y); ctx.fillStyle = L.col; ctx.fillText(L.name, x, y);
    ctx.font = '500 7.5px -apple-system,Roboto,sans-serif'; ctx.strokeText(L.type, x, y + 9.5); ctx.fillText(L.type, x, y + 9.5); ctx.font = '600 9px -apple-system,Roboto,sans-serif';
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
    if (out.some(o => Math.abs(o.sx - best[0]) < 80 && Math.abs(o.sy - best[1]) < 24)) continue;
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
    const [, col] = TRQ_TYPES[f.l] || ['', '#455a64']; if (prSeen) prSeen.trq.add(f.l);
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
        blob = textBlob(await fetchArcText(cadlUrl(16, x, y))); if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {});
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
    const [x, y] = toPx(L.lon, L.lat); const w = L.w ?? (L.w = ctx.measureText(L.no).width);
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

// ============================================================ Noms des lacs et rivières : toponymes officiels, dessinés dans l'app
// Données statiques du dépôt (data/hydro) : rapides, discrètes, utilisables hors ligne et dans les cartes perso.
const HY_G = 0.1;
let hyMeta = undefined, hyMetaP = null, hyLow = null, hyLowP = null; const hyMem = new Map();
const onImagery = () => ['esri', 'orthoqc'].includes(frame?.baseOverride || settings.base) || ((frame?.baseOverride || settings.base) === 'vplan' && vpDarkState); // fond foncé : textes clairs
function hyLoadMeta() {
  if (hyMetaP) return hyMetaP;
  hyMetaP = fetch('./data/hydro/meta.json').then(r => (r.ok ? r.json() : null)).then(m => { hyMeta = m ? new Set(m.tiles) : null; requestDraw(); return hyMeta; })
    .catch(() => { hyMeta = undefined; hyMetaP = null; return null; });
  return hyMetaP;
}
function hyLoadLow() {
  if (hyLowP) return hyLowP;
  hyLowP = fetch('./data/hydro/low.json').then(r => (r.ok ? r.json() : [])).then(a => { hyLow = a; requestDraw(); return a; }).catch(() => { hyLowP = null; return []; });
  return hyLowP;
}
function hyTile(ix, iy) {
  const k = ix + '_' + iy; let e = hyMem.get(k); if (e) return e;
  e = { st: 'load', a: [] }; hyMem.set(k, e);
  if (hyMem.size > 300) hyMem.delete(hyMem.keys().next().value);
  if (hyMeta && !hyMeta.has(k)) { e.st = 'none'; return e; }
  fetch(`./data/hydro/${k}.json`).then(r => (r.ok ? r.json() : null)).then(a => { e.a = a || []; e.st = a ? 'ok' : 'none'; requestDraw(); }).catch(() => { e.st = 'err'; hyMem.delete(k); });
  return e;
}
async function hyPreload(ix, iy) { const t = hyTile(ix, iy); for (let n = 0; n < 200 && t.st === 'load'; n++) await new Promise(r => setTimeout(r, 50)); return t; }
const hyRange = (B) => ({ x0: Math.floor(B.w / HY_G), x1: Math.floor(B.e / HY_G), y0: Math.floor(B.s / HY_G), y1: Math.floor(B.n / HY_G) });
// Style discret : italique bleu (cartes) ou bleu très pâle avec ombre douce (imagerie)
function hyPaint(ctx, list, toPx, zi, clip, sat, collide, skip) {
  const placed = [], fam = '-apple-system,"Helvetica Neue",Roboto,sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  try { ctx.letterSpacing = '0.2px'; } catch {}
  for (const [name, lon, lat, kind, zmin] of list) {
    if (zmin > zi) continue;
    const [x, y] = toPx(lon, lat);
    if (x < clip[0] || x > clip[2] || y < clip[1] || y > clip[3]) continue;
    if (skip && skip(name, x, y)) continue;
    const big = zmin <= zi - 3, size = kind === 1 ? 10.5 : big ? 12 : 11;
    ctx.font = `italic ${big ? 600 : 500} ${size}px ${fam}`;
    const w = ctx.measureText(name).width, b = [x - w / 2 - 3, y - size * 0.7, x + w / 2 + 3, y + size * 0.7];
    if (collide && (b[0] < clip[0] || b[2] > clip[2])) continue;
    if (collide && placed.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
    placed.push(b);
    ctx.lineWidth = 2.6; ctx.strokeStyle = sat ? 'rgba(8,28,48,.55)' : 'rgba(255,255,255,.85)'; ctx.strokeText(name, x, y);
    ctx.fillStyle = sat ? 'rgba(226,240,255,.96)' : 'rgba(25,86,160,.92)'; ctx.fillText(name, x, y);
  }
  try { ctx.letterSpacing = '0px'; } catch {}
  ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
}
function drawHydro(ctx) {
  if (!settings.overlays.includes('hydro') || !geoOK()) return;
  const zi = idealZoom(); if (zi < 6.5) return;
  const B = viewBounds(); let list;
  if (zi < 10.5) { if (!hyLow) { hyLoadLow(); return; } list = hyLow; }
  else {
    if (hyMeta === undefined) { hyLoadMeta(); return; }
    const r = hyRange(B); if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 64) { if (!hyLow) { hyLoadLow(); return; } list = hyLow; }
    else {
      list = [];
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) { if (hyMeta && !hyMeta.has(x + '_' + y)) continue; const t = hyTile(x, y); if (t.st === 'ok') list.push(...t.a); }
      list.sort((a, b) => a[4] - b[4]);
    }
  }
  hyPaint(ctx, list, (lon, lat) => w2s(lon, lat), zi, [10, 70, innerWidth - 64, innerHeight - 20], onImagery(), true,
    (name, x, y) => !!vpLastPlaced?.get(name)?.some(([a, b]) => Math.hypot(a - x, b - y) < 700)); // déjà nommé le long du lac par le Plan topo
}
async function hydroDrawOn(ctx, z, x, y, toPx) { // cartes perso
  if (z < 7) return true;
  if (hyMeta === undefined) await hyLoadMeta();
  const n = 2 ** z, B = { w: tLon(x - 0.5, n), e: tLon(x + 1.5, n), n: tLat(y - 0.5, n), s: tLat(y + 1.5, n) }, r = hyRange(B), list = [];
  for (let a = r.x0; a <= r.x1; a++) for (let b = r.y0; b <= r.y1; b++) { if (hyMeta && !hyMeta.has(a + '_' + b)) continue; const t = await hyPreload(a, b); if (t.st === 'ok') list.push(...t.a); }
  if (prSeen && list.length) prSeen.hydro = true;
  hyPaint(ctx, list.sort((p, q) => p[4] - q[4]), toPx, z - 0.5, [-150, -20, 406, 276], false, false);
  return true;
}
async function hydroPrefetch(B) { // hors ligne
  await hyLoadLow(); const m = await hyLoadMeta(); if (!m) return 0; const r = hyRange(B); let n = 0;
  if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 2500) return 0;
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) if (m.has(x + '_' + y)) { try { await fetch(`./data/hydro/${x}_${y}.json`); n++; } catch {} }
  return n;
}

// ============================================================ Courbes de profondeur des lacs (GBLQ, tuiles statiques du dépôt)
const BATHY_G = 0.05, BATHY_Q = 1e5;
let bathyMeta = undefined, bathyMetaP = null; const bathyMem = new Map();
function bathyLoadMeta() {
  if (bathyMetaP) return bathyMetaP;
  bathyMetaP = fetch('./data/bathy/meta.json').then(r => (r.ok ? r.json() : null)).then(m => { bathyMeta = m ? new Set(m.tiles) : null; requestDraw(); return bathyMeta; }).catch(() => { bathyMeta = null; bathyMetaP = null; return null; });
  return bathyMetaP;
}
function bathyTile(ix, iy) {
  const k = ix + '_' + iy; let e = bathyMem.get(k); if (e) return e;
  e = { st: 'load', l: [], p: [] }; bathyMem.set(k, e);
  if (bathyMem.size > 200) bathyMem.delete(bathyMem.keys().next().value);
  if (bathyMeta && !bathyMeta.has(k)) { e.st = 'none'; return e; }
  fetch(`./data/bathy/${k}.json`).then(r => (r.ok ? r.json() : null)).then(j => {
    if (!j) { e.st = 'none'; return; }
    const x0 = ix * BATHY_G, y0 = iy * BATHY_G;
    e.l = (j.l || []).map(a => { const d = a[0], pts = []; let x = 0, y = 0; for (let i = 1; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; pts.push([x0 + x / BATHY_Q, y0 + y / BATHY_Q]); } return { d, pts }; });
    e.p = (j.p || []).map(a => ({ d: a[0], lon: x0 + a[1] / BATHY_Q, lat: y0 + a[2] / BATHY_Q }));
    e.st = 'ok'; requestDraw();
  }).catch(() => { e.st = 'err'; });
  return e;
}
async function bathyPreload(ix, iy) { const t = bathyTile(ix, iy); for (let n = 0; n < 200 && t.st === 'load'; n++) await new Promise(r => setTimeout(r, 50)); return t; }
const fmtDepth = (d) => String(d).replace('.', ',') + ' m';
// Dessin commun : lignes bleues (plus marquées aux 5 m), profondeur le long des lignes, fosses
function bathyPaint(ctx, tiles, toPx, opt) {
  const { labels, clip, noOverlap, k = 1 } = opt;
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const t of tiles) for (const L of t.l) {
    ctx.beginPath(); L.pts.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    const major = L.d % 10 === 0; ctx.lineWidth = (major ? 1.4 : 0.9) * k * (opt.lw || 1); ctx.strokeStyle = major ? 'rgba(13,71,161,.8)' : 'rgba(30,136,229,.6)'; ctx.stroke();
  }
  const placed = [], hit = (b) => noOverlap && placed.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  if (labels) {
    ctx.font = `600 ${9.5 * k}px -apple-system,Roboto,sans-serif`;
    for (const t of tiles) for (const L of t.l) {
      const s = L.pts.map(p => toPx(p[0], p[1])); let len = 0; for (let i = 1; i < s.length; i++) len += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]);
      const txt = fmtDepth(L.d), w = ctx.measureText(txt).width; if (len < w * 3) continue;
      let half = len / 2, i = 1, seg = 0; for (; i < s.length; i++) { seg = Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]); if (half <= seg) break; half -= seg; }
      i = Math.min(i, s.length - 1); const a0 = s[i - 1], a1 = s[i], tt = seg ? half / seg : 0, x = a0[0] + (a1[0] - a0[0]) * tt, y = a0[1] + (a1[1] - a0[1]) * tt;
      if (clip && (x < clip[0] || x > clip[2] || y < clip[1] || y > clip[3])) continue;
      let ang = Math.atan2(a1[1] - a0[1], a1[0] - a0[0]); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      const b = [x - w / 2 - 3, y - 7 * k, x + w / 2 + 3, y + 7 * k]; if (hit(b)) continue; placed.push(b);
      ctx.save(); ctx.translate(x, y); ctx.rotate(ang); ctx.lineWidth = 3 * k; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.strokeText(txt, 0, 0); ctx.fillStyle = '#0d47a1'; ctx.fillText(txt, 0, 0); ctx.restore();
    }
  }
  ctx.font = `700 ${10.5 * k}px -apple-system,Roboto,sans-serif`;
  for (const t of tiles) for (const P of t.p) {
    const [x, y] = toPx(P.lon, P.lat); if (clip && (x < clip[0] || x > clip[2] || y < clip[1] || y > clip[3])) continue;
    const txt = '▼ ' + fmtDepth(P.d), w = ctx.measureText(txt).width, b = [x - w / 2 - 3, y - 8 * k, x + w / 2 + 3, y + 8 * k]; if (hit(b)) continue; placed.push(b);
    ctx.lineWidth = 3 * k; ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.strokeText(txt, x, y); ctx.fillStyle = '#b71c1c'; ctx.fillText(txt, x, y);
  }
  ctx.textAlign = 'start'; ctx.textBaseline = 'alphabetic';
}
function bathyRange(B) { return { x0: Math.floor(B.w / BATHY_G), x1: Math.floor(B.e / BATHY_G), y0: Math.floor(B.s / BATHY_G), y1: Math.floor(B.n / BATHY_G) }; }
function drawBathy(ctx) {
  if (!settings.overlays.includes('bathy') || !geoOK()) return;
  const zi = idealZoom(); if (zi < 10.5) return;
  if (bathyMeta === undefined) { bathyLoadMeta(); return; }
  const r = bathyRange(viewBounds()); if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 64) return;
  const tiles = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) { if (bathyMeta && !bathyMeta.has(x + '_' + y)) continue; const t = bathyTile(x, y); if (t.st === 'ok') tiles.push(t); }
  if (tiles.length) bathyPaint(ctx, tiles, (lon, lat) => w2s(lon, lat), { lw: zi < 13 ? 0.7 : zi < 15 ? 0.9 : 1.15, labels: zi >= 14.5, clip: [-30, 40, innerWidth + 30, innerHeight], noOverlap: true });
}
async function bathyDrawOn(ctx, z, x, y, toPx) { // cartes perso
  if (z < 11) return true;
  if (bathyMeta === undefined) await bathyLoadMeta();
  const n = 2 ** z, B = { w: tLon(x, n), e: tLon(x + 1, n), n: tLat(y, n), s: tLat(y + 1, n) }, r = bathyRange(B), tiles = [];
  for (let a = r.x0; a <= r.x1; a++) for (let b = r.y0; b <= r.y1; b++) { if (bathyMeta && !bathyMeta.has(a + '_' + b)) continue; const t = await bathyPreload(a, b); if (t.st === 'ok') tiles.push(t); }
  if (prSeen && tiles.length) prSeen.bathy = true;
  if (tiles.length) bathyPaint(ctx, tiles, toPx, { lw: z < 13 ? 0.7 : z < 15 ? 0.9 : 1.15, labels: z >= 15, clip: [-60, -20, 316, 276], noOverlap: false });
  return true;
}
async function bathyPrefetch(B) { // hors ligne : met les tuiles de la zone dans le cache de l'app
  const m = await bathyLoadMeta(); if (!m) return 0; const r = bathyRange(B); let n = 0;
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) if (m.has(x + '_' + y)) { try { await fetch(`./data/bathy/${x}_${y}.json`); n++; } catch {} }
  return n;
}
// ============================================================ Plan topo : fond vectoriel (OpenFreeMap / OpenMapTiles, données OSM)
// Les données (z ≤ 14) sont dessinées par l'app : net à tout zoom, léger hors ligne. Relief ombré d'après Terrain Tiles (AWS).
const VP_MAXD = 14, VP_DEM_MAX = 12, VP_EXT_DEF = 4096;
const VP_FONT = '-apple-system,"Helvetica Neue",Roboto,"Segoe UI",sans-serif';
let vpTJP = null;
function vplanTJ() { // URL des tuiles (version du jour) via TileJSON, gardée 3 jours
  if (vpTJP) return vpTJP;
  try { const c = JSON.parse(localStorage.getItem('vplanTJ') || 'null'); if (c?.url && Date.now() - c.t < 3 * 864e5) { SOURCES.vplan.urls[0] = c.url; return (vpTJP = Promise.resolve(c.url)); } } catch {}
  vpTJP = fetch('https://tiles.openfreemap.org/planet', { mode: 'cors' }).then(r => r.json()).then(j => {
    const url = j.tiles[0]; SOURCES.vplan.urls[0] = url; try { localStorage.setItem('vplanTJ', JSON.stringify({ url, t: Date.now() })); } catch {} return url;
  }).catch(e => { vpTJP = null; throw e; });
  return vpTJP;
}

// ---- Décodeur Mapbox Vector Tile (protobuf) minimal
function mvtDecode(buf) {
  const b = new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength), td = new TextDecoder(); let p = 0;
  const vint = () => { let r = 0, s = 1, c; do { c = b[p++]; r += (c & 0x7f) * s; s *= 128; } while (c & 0x80); return r; };
  const skip = (w) => { if (w === 0) vint(); else if (w === 1) p += 8; else if (w === 2) { const l = vint(); p += l; } else if (w === 5) p += 4; };
  const packed = () => { const l = vint(), e = p + l, a = []; while (p < e) a.push(vint()); return a; };
  const value = (end) => { let v = null; while (p < end) { const t = vint(), f = t >> 3, w = t & 7;
    if (f === 1) { const l = vint(); v = td.decode(b.subarray(p, p + l)); p += l; } else if (f === 2) { v = dv.getFloat32(p, true); p += 4; } else if (f === 3) { v = dv.getFloat64(p, true); p += 8; }
    else if (f === 4 || f === 5) v = vint(); else if (f === 6) { const n = vint(); v = n % 2 ? -(n + 1) / 2 : n / 2; } else if (f === 7) v = !!vint(); else skip(w); } return v; };
  const layers = {};
  while (p < b.length) {
    const t = vint(); if (t >> 3 !== 3 || (t & 7) !== 2) { skip(t & 7); continue; }
    const len = vint(), end = p + len; let name = '', ext = VP_EXT_DEF; const keys = [], vals = [], raw = [];
    while (p < end) {
      const t2 = vint(), f = t2 >> 3, w = t2 & 7;
      if (f === 1) { const l = vint(); name = td.decode(b.subarray(p, p + l)); p += l; }
      else if (f === 2) { const l = vint(), fe = p + l, ft = { type: 0, tags: [], g: [] };
        while (p < fe) { const t3 = vint(), f3 = t3 >> 3; if (f3 === 2) ft.tags = packed(); else if (f3 === 3) ft.type = vint(); else if (f3 === 4) ft.g = packed(); else skip(t3 & 7); }
        raw.push(ft); }
      else if (f === 3) { const l = vint(); keys.push(td.decode(b.subarray(p, p + l))); p += l; }
      else if (f === 4) { const l = vint(); vals.push(value(p + l)); }
      else if (f === 5) ext = vint(); else skip(w);
    }
    const feats = raw.map(ft => {
      const pr = {}; for (let i = 0; i < ft.tags.length; i += 2) pr[keys[ft.tags[i]]] = vals[ft.tags[i + 1]];
      const rings = []; let x = 0, y = 0, cur = null, x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
      for (let i = 0; i < ft.g.length;) { const ci = ft.g[i++], cmd = ci & 7, cnt = ci >> 3;
        if (cmd === 1 || cmd === 2) for (let k = 0; k < cnt; k++) { const a = ft.g[i++], c = ft.g[i++]; x += (a >>> 1) ^ -(a & 1); y += (c >>> 1) ^ -(c & 1);
          if (cmd === 1) { cur = [x, y]; rings.push(cur); } else cur.push(x, y); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
      return { type: ft.type, p: pr, r: rings, bb: [x0, y0, x1, y1] };
    });
    layers[name] = { ext, feats };
  }
  return layers;
}

// ---- Données : mémoire → téléphone (IndexedDB) → réseau ; hors ligne, on prend l'ancêtre le plus proche
const vpMem = new Map(), vpRes = new Map();
function vpData(z, x, y, local = false) {
  const k = `${z}/${x}/${y}`; let pr = vpMem.get(k); if (pr) return pr;
  pr = (async () => {
    const dk = tkey('vplan', 0, z, x, y); let blob = (await dbGet('tiles', dk).catch(() => null))?.blob || (await vpLocalGet('v', z, x, y));
    if (!blob && !local && navigator.onLine) {
      await vplanTJ(); const ac = new AbortController(), to = setTimeout(() => ac.abort(), 20000);
      try { const r = await fetchTile(SOURCES.vplan, 0, z, x, y, false, ac.signal); if (r.ok) { blob = await r.blob(); if (settings.cache && blob.size) dbPut('tiles', { k: dk, blob, t: Date.now() }).catch(() => {}); } }
      finally { clearTimeout(to); }
    }
    if (!blob) return null;
    const L = mvtDecode(await blob.arrayBuffer()); return { L, k, ext: Object.values(L)[0]?.ext || VP_EXT_DEF };
  })().catch(() => null);
  vpMem.set(k, pr); pr.then(t => { if (!t) vpMem.delete(k); });
  if (vpMem.size > 60) vpMem.delete(vpMem.keys().next().value);
  return pr;
}
async function vpFind(z, x, y) { // données du niveau z, sinon d'un ancêtre gardé sur le téléphone
  for (let d = 0; d <= z; d++) { const t = await vpData(z - d, x >> d, y >> d, d > 0); if (t) { const r = { t, z: z - d, x: x >> d, y: y >> d }; vpRes.set(`${z}/${x}/${y}`, r); if (vpRes.size > 200) vpRes.delete(vpRes.keys().next().value); return r; } }
  return null;
}

// ---- Calculs lourds du relief (ombrage, courbes) : fonctions pures, exécutées dans un Web Worker (sinon sur place)
function vpDemCalc(px, N, z, lat) { // px : RGBA terrarium → altitudes, ombres (multiplication) et lumière (alpha)
  const el = new Float32Array(N * N);
  for (let i = 0; i < N * N; i++) el[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768;
  const res = (156543.034 * Math.cos(lat * Math.PI / 180)) / 2 ** z * (256 / N), ex = z <= 7 ? 2.4 : z <= 9 ? 1.7 : z <= 11 ? 1.3 : 1.1;
  const sh = new Uint8ClampedArray(N * N * 4), hl = new Uint8ClampedArray(N * N * 4);
  const A = 315 * Math.PI / 180, h = Math.PI / 4, Lx = Math.sin(A) * Math.cos(h), Ly = Math.cos(A) * Math.cos(h), Lz = Math.sin(h);
  for (let yy = 0; yy < N; yy++) for (let xx = 0; xx < N; xx++) {
    const i = yy * N + xx, xl = xx > 0 ? i - 1 : i, xr = xx < N - 1 ? i + 1 : i, yu = yy > 0 ? i - N : i, yd = yy < N - 1 ? i + N : i;
    const gx = ((el[xr] - el[xl]) / ((xr - xl) * res)) * ex, gy = ((el[yu] - el[yd]) / (((yd - yu) / N) * res)) * ex;
    const hs = (-gx * Lx - gy * Ly + Lz) / Math.sqrt(1 + gx * gx + gy * gy);
    const s = Math.max(0, Math.min(0.48, (Lz - hs) * 1.05)), l = Math.max(0, Math.min(0.45, (hs - Lz) * 1.3));
    sh[i * 4] = 255 - s * 167; sh[i * 4 + 1] = 255 - s * 157; sh[i * 4 + 2] = 255 - s * 127; sh[i * 4 + 3] = 255;
    hl[i * 4] = 255; hl[i * 4 + 1] = 250; hl[i * 4 + 2] = 232; hl[i * 4 + 3] = l * 255;
  }
  return { el, sh, hl };
}
function vpIsoCalc(E, R, B, RB, N, iv) { // isolignes sur la tuile + 1re colonne/ligne des voisines → [L, n, x0, y0, …] à plat
  const S = N + 1, G = new Float32Array(S * S);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) G[j * S + i] = E[j * N + i];
  for (let j = 0; j < N; j++) G[j * S + N] = R ? R[j * N] : E[j * N + N - 1];
  for (let i = 0; i < N; i++) G[N * S + i] = B ? B[i] : E[(N - 1) * N + i];
  G[N * S + N] = RB ? RB[0] : G[N * S + N - 1];
  const Sm = new Float32Array(G); // lissage à l'intérieur seulement : bords bruts, identiques chez la voisine
  for (let j = 1; j < N; j++) for (let i = 1; i < N; i++) { const o = j * S + i;
    Sm[o] = (4 * G[o] + 2 * (G[o - 1] + G[o + 1] + G[o - S] + G[o + S]) + G[o - S - 1] + G[o - S + 1] + G[o + S - 1] + G[o + S + 1]) / 16; }
  const T = { 1: [[3, 2]], 2: [[2, 1]], 3: [[3, 1]], 4: [[0, 1]], 6: [[0, 2]], 7: [[3, 0]], 8: [[3, 0]], 9: [[0, 2]], 11: [[0, 1]], 12: [[3, 1]], 13: [[2, 1]], 14: [[3, 2]] };
  const levels = new Map(), ek = (i, j, v) => (v ? S * S : 0) + j * S + i;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const v0 = Sm[j * S + i], v1 = Sm[j * S + i + 1], v2 = Sm[(j + 1) * S + i + 1], v3 = Sm[(j + 1) * S + i];
    const lo = Math.min(v0, v1, v2, v3), hi = Math.max(v0, v1, v2, v3);
    for (let L = Math.ceil(lo / iv) * iv; L <= hi; L += iv) {
      const c = (v0 >= L ? 8 : 0) | (v1 >= L ? 4 : 0) | (v2 >= L ? 2 : 0) | (v3 >= L ? 1 : 0); if (c === 0 || c === 15) continue;
      const P = (e) => {
        if (e === 0) return [ek(i, j, 0), i + (L - v0) / (v1 - v0) + 0.5, j + 0.5];
        if (e === 1) return [ek(i + 1, j, 1), i + 1.5, j + (L - v1) / (v2 - v1) + 0.5];
        if (e === 2) return [ek(i, j + 1, 0), i + (L - v3) / (v2 - v3) + 0.5, j + 1.5];
        return [ek(i, j, 1), i + 0.5, j + (L - v0) / (v3 - v0) + 0.5];
      };
      let pairs = T[c];
      if (c === 5 || c === 10) { const m = (v0 + v1 + v2 + v3) / 4 >= L; pairs = (c === 5) === m ? [[3, 0], [2, 1]] : [[3, 2], [0, 1]]; }
      let arr = levels.get(L); if (!arr) levels.set(L, (arr = []));
      for (const [e1, e2] of pairs) { const p1 = P(e1), p2 = P(e2); arr.push(p1[0], p1[1], p1[2], p2[0], p2[1], p2[2]); }
    }
  }
  const out = [];
  for (const [L, arr] of levels) {
    const n = arr.length / 6, used = new Uint8Array(n), at = new Map();
    for (let q = 0; q < n; q++) for (const e of [arr[q * 6], arr[q * 6 + 3]]) { const l = at.get(e); l ? l.push(q) : at.set(e, [q]); }
    for (let s0 = 0; s0 < n; s0++) {
      if (used[s0]) continue; used[s0] = 1;
      const pts = [arr[s0 * 6 + 1], arr[s0 * 6 + 2], arr[s0 * 6 + 4], arr[s0 * 6 + 5]];
      for (const dir of [1, 0]) {
        let key = dir ? arr[s0 * 6 + 3] : arr[s0 * 6];
        for (;;) { const l = at.get(key); let nx = -1; if (l) for (const q of l) if (!used[q]) { nx = q; break; } if (nx < 0) break; used[nx] = 1;
          const fwd = arr[nx * 6] === key, px = fwd ? arr[nx * 6 + 4] : arr[nx * 6 + 1], py = fwd ? arr[nx * 6 + 5] : arr[nx * 6 + 2]; key = fwd ? arr[nx * 6 + 3] : arr[nx * 6];
          if (dir) pts.push(px, py); else pts.unshift(px, py); }
      }
      if (pts.length < 6) continue;
      const sm = [pts[0], pts[1]]; for (let q = 0; q < pts.length - 2; q += 2) { const x0 = pts[q], y0 = pts[q + 1], x1 = pts[q + 2], y1 = pts[q + 3]; sm.push(0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1, 0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1); }
      sm.push(pts[pts.length - 2], pts[pts.length - 1]);
      out.push(L, sm.length / 2, ...sm);
    }
  }
  return new Float32Array(out);
}
let vpWk = null, vpWkid = 0; const vpWkcb = new Map();
function vpWork(op, a, tr = []) {
  if (vpWk === null) {
    try {
      const src = `${vpDemCalc.toString()}\n${vpIsoCalc.toString()}\nonmessage=(e)=>{const{id,op,a}=e.data;try{if(op==='dem'){const r=vpDemCalc(a.px,a.N,a.z,a.lat);postMessage({id,r},[r.el.buffer,r.sh.buffer,r.hl.buffer]);}else{const r=vpIsoCalc(a.E,a.R,a.B,a.RB,a.N,a.iv);postMessage({id,r},[r.buffer]);}}catch(err){postMessage({id,err:String(err)});}};`;
      vpWk = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      vpWk.onmessage = (e) => { const cb = vpWkcb.get(e.data.id); vpWkcb.delete(e.data.id); if (cb) e.data.err ? cb[1](new Error(e.data.err)) : cb[0](e.data.r); };
      vpWk.onerror = () => { vpWk = false; for (const [, cb] of vpWkcb) cb[1](new Error('worker')); vpWkcb.clear(); };
    } catch { vpWk = false; }
  }
  if (!vpWk) return Promise.resolve(op === 'dem' ? vpDemCalc(a.px, a.N, a.z, a.lat) : vpIsoCalc(a.E, a.R, a.B, a.RB, a.N, a.iv));
  return new Promise((res, rej) => { const id = ++vpWkid; vpWkcb.set(id, [res, rej]); vpWk.postMessage({ id, op, a }, tr); });
}
// Magasins locaux des cartes perso vectorielles (données gardées sous leur propre préfixe)
const vpStores = [];
async function vpLocalGet(kind, z, x, y) {
  const n = 2 ** z, w = tLon(x, n), e = tLon(x + 1, n), no = tLat(y, n), so = tLat(y + 1, n);
  for (const st of vpStores) { const B = st.B; if (e < B.w || w > B.e || so > B.n || no < B.s) continue;
    const r = await dbGet('tiles', `${st.p}:${kind}/${z}/${x}/${y}`).catch(() => null); if (r) return r.blob; }
  return null;
}
// ---- Relief ombré (Terrain Tiles « terrarium », ~30 m) : ombres froides en multiplication, lumière douce du nord-ouest
const vpDem = new Map(), vpDemDone = new Map();
function vpShade(z, x, y) {
  const k = `${z}/${x}/${y}`; let pr = vpDem.get(k); if (pr) return pr;
  pr = (async () => {
    const dk = tkey('vdem', 0, z, x, y); let blob = (await dbGet('tiles', dk).catch(() => null))?.blob || (await vpLocalGet('d', z, x, y));
    if (!blob && navigator.onLine) { const r = await fetch(tileUrl(SOURCES.vdem, 0, z, x, y), { mode: 'cors' }); if (r.ok) { blob = await r.blob(); if (settings.cache) dbPut('tiles', { k: dk, blob, t: Date.now() }).catch(() => {}); } }
    if (!blob) return null;
    const bm = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' }).catch(() => createImageBitmap(blob));
    const N = bm.width, c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bm, 0, 0); bm.close?.();
    const px = g.getImageData(0, 0, N, N).data;
    const r = await vpWork('dem', { px, N, z, lat: tLat(y + 0.5, 2 ** z) }, [px.buffer]);
    g.putImageData(new ImageData(r.sh, N, N), 0, 0);
    const hc = document.createElement('canvas'); hc.width = hc.height = N; hc.getContext('2d').putImageData(new ImageData(r.hl, N, N), 0, 0);
    const v = { sh: c, hl: hc, el: r.el, N }; vpDemDone.set(k, v); if (vpDemDone.size > 40) vpDemDone.delete(vpDemDone.keys().next().value);
    return v;
  })().catch(() => null);
  vpDem.set(k, pr); pr.then(v => { if (!v) vpDem.delete(k); });
  if (vpDem.size > 40) vpDem.delete(vpDem.keys().next().value);
  return pr;
}
// ---- Courbes de niveau : isolignes sur le MNE, raccordées aux tuiles voisines, lissées
const vpIso = new Map(), vpIsoDone = new Map();
const vpInterval = (z) => (z < 10 ? 0 : z < 12 ? 50 : z < 13 ? 20 : 10); // équidistance (m) selon le zoom affiché
function vpContours(dz, hx, hy, iv) {
  const k = `${dz}/${hx}/${hy}/${iv}`; let pr = vpIso.get(k); if (pr) return pr;
  pr = (async () => {
    const [a, r, b, rb] = await Promise.all([vpShade(dz, hx, hy), vpShade(dz, hx + 1, hy), vpShade(dz, hx, hy + 1), vpShade(dz, hx + 1, hy + 1)]);
    if (!a) return null; const N = a.N, ok = (t) => (t && t.N === N ? t.el.slice() : null);
    const f = await vpWork('iso', { E: a.el.slice(), R: ok(r), B: ok(b), RB: ok(rb), N, iv });
    const lines = []; for (let i = 0; i < f.length;) { const L = f[i], n = f[i + 1]; lines.push({ L, pts: f.subarray(i + 2, i + 2 + 2 * n) }); i += 2 + 2 * n; }
    const v = { N, lines }; vpIsoDone.set(k, v); if (vpIsoDone.size > 30) vpIsoDone.delete(vpIsoDone.keys().next().value);
    return v;
  })().catch(() => null);
  vpIso.set(k, pr); pr.then(v => { if (!v) vpIso.delete(k); });
  if (vpIso.size > 30) vpIso.delete(vpIso.keys().next().value);
  return pr;
}
function vpDrawContours(ctx, C, sx, sy, sc, z, q, R) {
  const iv = vpInterval(z), idx = iv * 5, X = (v) => (v - sx) * sc, Y = (v) => (v - sy) * sc;
  for (const major of [false, true]) {
    ctx.beginPath();
    for (const ln of C.lines) { if ((ln.L % idx === 0) !== major) continue; const p = ln.pts; ctx.moveTo(X(p[0]), Y(p[1])); for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]), Y(p[i + 1])); }
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = (major ? (z >= 15 ? 1.5 : 1.25) : z >= 15 ? 0.85 : 0.7) * q;
    const fa = z < 12 ? 0.5 : z < 13 ? 0.75 : 1; // de loin, les courbes s'effacent au profit des routes
    ctx.strokeStyle = major ? `rgba(150,104,58,${0.58 * fa})` : `rgba(160,118,74,${0.32 * fa})`; ctx.stroke();
  }
  // cotes d'altitude sur les courbes maîtresses, le long de la ligne, entièrement dans la tuile
  const fs = 9.5 * q, gap = 230 * q; ctx.font = `500 ${fs}px ${VP_FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const placed = [];
  for (const ln of C.lines) {
    if (ln.L % idx !== 0) continue; const p = ln.pts, txt = String(Math.round(ln.L)), tw = ctx.measureText(txt).width; let acc = gap * 0.45;
    for (let i = 2; i < p.length; i += 2) {
      const ax = X(p[i - 2]), ay = Y(p[i - 1]), bx = X(p[i]), by = Y(p[i + 1]), d = Math.hypot(bx - ax, by - ay); acc += d;
      if (acc < gap || d < 0.5) continue;
      // tronçon assez droit autour du point
      const j = Math.min(p.length - 2, i + 6), cx2 = X(p[j]), cy2 = Y(p[j + 1]), k0 = Math.max(0, i - 6), cx1 = X(p[k0]), cy1 = Y(p[k0 + 1]);
      const ch = Math.hypot(cx2 - cx1, cy2 - cy1); if (ch < tw + 6 * q) continue;
      const mx = (ax + bx) / 2, my = (ay + by) / 2, m = 14 * q;
      if (mx < m || my < m || mx > R - m || my > R - m || placed.some(([u, v]) => Math.hypot(u - mx, v - my) < gap * 0.6)) continue;
      let ang = Math.atan2(cy2 - cy1, cx2 - cx1); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      placed.push([mx, my]); acc = 0;
      ctx.save(); ctx.translate(mx, my); ctx.rotate(ang);
      ctx.lineWidth = 3 * q; ctx.strokeStyle = 'rgba(244,242,236,.88)'; ctx.strokeText(txt, 0, 0); ctx.fillStyle = '#8a6440'; ctx.fillText(txt, 0, 0); ctx.restore();
    }
  }
}

// ---- Style (pensé pour être doux, lisible au soleil et joli sur grand écran comme sur téléphone)
const VPC = {
  land: '#f4f2ec', wood: '#cfe2bf', wood2: '#c3dab1', grass: '#deebcf', wetland: '#d5e7df', farmland: '#efecda', rock: '#e5e0d8', sand: '#f2e9cf', ice: '#f3f7fa',
  resid: '#ece6df', comm: '#eedfe0', indus: '#e6e0ea', cemetery: '#d7e4d0', quarry: '#e2dcd6', water: '#a9cfec', waterLine: '#89bbe2', shore: '#93c0e4',
  building: '#dcd3c9', buildingLine: '#cbbfb2', park: '#5f9d55',
};
// ---- Apparence sombre : chaque couleur du plan est convertie au moment où elle est donnée au canevas (table pour les
// couleurs clés, inversion douce de la luminosité pour le reste), l'alpha est gardé. Auto = selon le thème de l'app.
let vpDark = false, vpDarkState = false, vpForceLight = false;
const vpDarkNow = () => { const m = settings.vpTheme || 'auto'; return m === 'dark' || (m === 'auto' && document.documentElement.dataset.theme === 'dark'); };
const VPD = { // r,g,b clair → r,g,b sombre : presque monochrome (anthracite), teintes à peine suggérées, contrastes doux
  // fonds : terrain, forêt, milieux ouverts, humides, champs, roc, sable, glace, habité, commerces, industries, cimetières, carrières
  '244,242,236': [44, 46, 50], '207,226,191': [42, 48, 46], '195,218,177': [43, 50, 46], '222,235,207': [45, 49, 47], '213,231,223': [43, 48, 50], '239,236,218': [47, 48, 46],
  '229,224,216': [50, 51, 53], '242,233,207': [51, 50, 47], '243,247,250': [53, 57, 61], '236,230,223': [50, 51, 55], '238,223,224': [51, 50, 54], '230,224,234': [50, 50, 55],
  '215,228,208': [45, 51, 48], '226,220,214': [51, 51, 53],
  // eau : plus sombre que la terre, bleu nuit discret
  '169,207,236': [31, 40, 51], '137,187,226': [54, 76, 98], '147,192,228': [46, 62, 78],
  '220,211,201': [57, 59, 64], '203,191,178': [67, 70, 76], '95,157,85': [78, 112, 86],
  // routes : gris, les grands axes à peine chauds ; contours sombres qui les détachent sans trait dur
  '245,166,94': [160, 138, 110], '201,119,58': [28, 30, 33], '248,191,108': [148, 132, 110], '200,146,74': [28, 30, 33], '252,213,128': [132, 124, 112], '201,163,82': [28, 30, 33],
  '255,242,168': [114, 112, 108], '199,180,117': [28, 30, 33], '255,255,255': [94, 98, 105], '196,186,174': [29, 31, 34], '205,196,184': [29, 31, 34], '212,204,194': [29, 31, 34], '163,151,138': [27, 29, 32],
  // chemins forestiers, halos, chemins principaux (AQréseau+)
  '122,82,40': [137, 127, 113], '255,253,245': [44, 46, 50], '162,134,90': [28, 30, 33], '255,246,226': [106, 104, 99], '125,151,179': [97, 113, 131],
  // courbes de niveau et leurs cotes
  '150,104,58': [113, 109, 103], '160,118,74': [93, 91, 87], '138,100,64': [129, 125, 119],
  // textes : gris doux, l'eau en bleu-gris
  '43,41,38': [218, 220, 224], '54,51,47': [200, 203, 208], '90,86,80': [168, 172, 178], '109,104,98': [138, 143, 150], '74,70,64': [172, 175, 181], '110,82,53': [150, 142, 132],
  '125,95,67': [140, 132, 122], '94,70,48': [190, 186, 180], '125,102,80': [140, 136, 130], '138,131,120': [96, 100, 106],
  '47,111,168': [128, 156, 184], '42,103,159': [138, 166, 194],
  // limites, parcs, rail, traversiers
  '130,105,170': [112, 106, 136], '140,115,180': [104, 100, 128], '150,130,185': [96, 94, 118], '85,145,75': [72, 104, 80], '155,155,155': [78, 80, 85], '106,163,214': [66, 90, 114],
};
const VPD_HALO = { '255,255,255': [36, 39, 43], '244,242,236': [44, 46, 50] }; // halos blancs des textes → halos sombres (et non gris comme les routes)
const vpDC = new Map();
function vc(c) {
  if (!vpDark || typeof c !== 'string') return c; let o = vpDC.get(c); if (o) return o;
  let r, g, b, a = 1, m;
  if ((m = /^#([0-9a-f]{6})$/i.exec(c))) { const n = parseInt(m[1], 16); r = n >> 16; g = (n >> 8) & 255; b = n & 255; }
  else if ((m = /^#([0-9a-f]{3})$/i.exec(c))) { r = parseInt(m[1][0] + m[1][0], 16); g = parseInt(m[1][1] + m[1][1], 16); b = parseInt(m[1][2] + m[1][2], 16); }
  else if ((m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(c))) { r = +m[1]; g = +m[2]; b = +m[3]; a = m[4] != null ? +m[4] : 1; }
  else { vpDC.set(c, c); return c; }
  const key = `${r},${g},${b}`, halo = a < 1 && VPD_HALO[key];
  let t = halo || VPD[key];
  if (!t) { // inversion douce : clair ↔ sombre, teinte gardée, saturation un peu réduite
    const R = r / 255, G = g / 255, B = b / 255, mx = Math.max(R, G, B), mn = Math.min(R, G, B), l = (mx + mn) / 2, d = mx - mn;
    let h = 0, sa = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    if (d) h = mx === R ? ((G - B) / d) % 6 : mx === G ? (B - R) / d + 2 : (R - G) / d + 4;
    if (h < 0) h += 6;
    const L2 = 0.12 + 0.7 * (1 - l); sa *= 0.45; /* repli : inversion douce et désaturée */ const C = (1 - Math.abs(2 * L2 - 1)) * sa, X = C * (1 - Math.abs((h % 2) - 1)), M = L2 - C / 2;
    const [r1, g1, b1] = h < 1 ? [C, X, 0] : h < 2 ? [X, C, 0] : h < 3 ? [0, C, X] : h < 4 ? [0, X, C] : h < 5 ? [X, 0, C] : [C, 0, X];
    t = [Math.round((r1 + M) * 255), Math.round((g1 + M) * 255), Math.round((b1 + M) * 255)];
  }
  o = `rgba(${t[0]},${t[1]},${t[2]},${a})`; if (vpDC.size > 600) vpDC.clear(); vpDC.set(c, o); return o;
}
const VP_FS = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'fillStyle'), VP_SS = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'strokeStyle');
function vpThemeCtx(ctx) { // le temps d'un dessin : couleurs données au canevas converties (rien à faire en clair)
  if (!vpDark || !VP_FS?.set || !(ctx instanceof CanvasRenderingContext2D) || Object.prototype.hasOwnProperty.call(ctx, 'fillStyle')) return () => {};
  const def = (D) => ({ configurable: true, get() { return D.get.call(this); }, set(v) { D.set.call(this, vc(v)); } });
  Object.defineProperty(ctx, 'fillStyle', def(VP_FS)); Object.defineProperty(ctx, 'strokeStyle', def(VP_SS));
  return () => { delete ctx.fillStyle; delete ctx.strokeStyle; };
}
function vpThemeSync() { // changement d'apparence : les tuiles déjà rendues sont refaites
  const d = vpDarkNow(); if (d === vpDarkState) return; vpDarkState = d;
  for (const [k, e] of vpKeys) { if (tcache.get(k) === e) tcache.delete(k); if (e.img) e.img.width = 0; } vpKeys.length = 0;
}
const VPR = { // classe : [zoom mini, largeur à z14, remplissage, contour]
  motorway: [5, 5.2, '#f5a65e', '#c9773a'], trunk: [5, 4.6, '#f8bf6c', '#c8924a'], primary: [7, 4.2, '#fcd580', '#c9a352'], secondary: [8, 3.7, '#fff2a8', '#c7b475'],
  tertiary: [10, 3.2, '#ffffff', '#c4baae'], minor: [12, 2.7, '#ffffff', '#cdc4b8'], service: [14, 1.8, '#ffffff', '#d4ccc2'], raceway: [14, 2, '#ffffff', '#cdc4b8'], busway: [13, 2.4, '#ffffff', '#cdc4b8'],
};
const vpW = (base, z, k = 0.62) => Math.max(0.35, Math.min(base * 6, base * 2 ** ((z - 14) * k)));
const vpFill = (cls) => ({ wood: VPC.wood, forest: VPC.wood, grass: VPC.grass, meadow: VPC.grass, scrub: VPC.grass, wetland: VPC.wetland, farmland: VPC.farmland, farm: VPC.farmland, rock: VPC.rock, bare_rock: VPC.rock, scree: VPC.rock,
  sand: VPC.sand, beach: VPC.sand, ice: VPC.ice, glacier: VPC.ice, residential: VPC.resid, suburb: VPC.resid, neighbourhood: VPC.resid, commercial: VPC.comm, retail: VPC.comm, industrial: VPC.indus, railway: VPC.indus,
  cemetery: VPC.cemetery, quarry: VPC.quarry, landfill: VPC.quarry, pitch: VPC.grass, park: VPC.grass, playground: VPC.grass, garden: VPC.grass })[cls];
let vpWetPat = null;
function vpWetPattern(ctx) { // petits traits bleus des milieux humides (un motif par apparence)
  const kd = vpDark ? 1 : 0; vpWetPat = vpWetPat || []; if (vpWetPat[kd]) return vpWetPat[kd];
  const c = document.createElement('canvas'); c.width = 22; c.height = 14; const g = c.getContext('2d');
  g.strokeStyle = vpDark ? 'rgba(90,122,146,.3)' : 'rgba(80,140,190,.38)'; g.lineWidth = 1; g.lineCap = 'round';
  for (const [x, y] of [[3, 4], [14, 11]]) { g.beginPath(); g.moveTo(x, y); g.lineTo(x + 5, y); g.stroke(); g.beginPath(); g.moveTo(x + 1.5, y - 2); g.lineTo(x + 3.5, y - 2); g.stroke(); }
  return (vpWetPat[kd] = ctx.createPattern(c, 'repeat'));
}

// Dessine la géométrie d'une tuile de données. A = [s, tx, ty] : (X, Y) → (X·s + tx, Y·s + ty) en px du canvas. q = px canvas par px écran.
function vpPaint(ctx, L, A, z, q, W, Hh) {
  const [s, tx, ty] = A, vis = (f) => f.bb[2] * s + tx >= -8 && f.bb[0] * s + tx <= W + 8 && f.bb[3] * s + ty >= -8 && f.bb[1] * s + ty <= Hh + 8;
  const path = (f, close) => { for (const r of f.r) { ctx.moveTo(r[0] * s + tx, r[1] * s + ty); for (let i = 2; i < r.length; i += 2) ctx.lineTo(r[i] * s + tx, r[i + 1] * s + ty); if (close) ctx.closePath(); } };
  const fillLayer = (name, colorOf, filter) => { const ly = L[name]; if (!ly) return; const groups = new Map();
    for (const f of ly.feats) { if (f.type !== 3 || !vis(f) || (filter && !filter(f))) continue; const c = colorOf(f); if (!c) continue; (groups.get(c) || groups.set(c, []).get(c)).push(f); }
    for (const [c, fs] of groups) { ctx.beginPath(); for (const f of fs) path(f, true); ctx.fillStyle = c === 'wetpat' ? vpWetPattern(ctx) : c; ctx.fill(); } };
  const strokeSet = (fs, w, color, dash, cap = 'round') => { if (!fs.length) return; ctx.beginPath(); for (const f of fs) path(f, false); ctx.lineWidth = w; ctx.strokeStyle = color; ctx.setLineDash(dash || []); ctx.lineCap = cap; ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]); };
  ctx.fillStyle = VPC.land; ctx.fillRect(0, 0, W, Hh);
  // occupation du sol (forêts un peu plus soutenues à petite échelle)
  fillLayer('landcover', f => { const c = f.p.class; return c === 'wood' ? (z < 10 ? VPC.wood2 : VPC.wood) : vpFill(f.p.subclass) && c !== 'wetland' ? vpFill(f.p.subclass) : vpFill(c); });
  fillLayer('landuse', f => (z >= 10 ? vpFill(f.p.class) : null));
  if (z >= 12) fillLayer('landcover', f => (f.p.class === 'wetland' ? 'wetpat' : null));
  return { s, tx, ty, path, strokeSet, fillLayer, vis };
}
// Chemins forestiers secondaires (OSM track, AQréseau+ classes 4-5 et non classés) : en vue éloignée, simple trait fin et pâle
// (les pointillés foncés noyaient la carte) ; tirets estompés à z13 ; style complet à partir de z14. st(largeur, couleur, tirets, bout)
function vpTrackDraw(z, q, lw, st) {
  if (z < 13) return st((z < 12 ? 0.75 : 0.9) * q, z < 12 ? 'rgba(122,82,40,.32)' : 'rgba(122,82,40,.5)');
  const tw = Math.max((z < 14 ? 1.1 : 1.35) * q, lw(1.9, 0.45)), d = [Math.max(4.5 * q, lw(6, 0.4)), Math.max(2.2 * q, lw(3, 0.4))];
  if (z >= 14) st(tw + 2.2 * q, 'rgba(255,253,245,.7)');
  st(tw, z < 14 ? 'rgba(122,82,40,.62)' : '#7a5228', d, 'butt');
}
function vpPaint2(ctx, L, P, z, q, under) { // après le relief : eau, parcs, bâtiments, routes, limites (under : dessiné sous les routes)
  const { path, strokeSet, fillLayer, vis } = P, lw = (b, k) => vpW(b, z, k) * q;
  const water = L.water;
  if (water) { const fs = water.feats.filter(f => f.type === 3 && vis(f) && f.p.brunnel !== 'tunnel'); ctx.beginPath(); for (const f of fs) path(f, true); ctx.fillStyle = VPC.water; ctx.fill();
    if (z >= 11) { ctx.lineWidth = (z >= 15 ? 1.1 : 0.8) * q; ctx.strokeStyle = VPC.shore; ctx.lineJoin = 'round'; ctx.stroke(); } }
  const ww = L.waterway?.feats.filter(f => f.type === 2 && vis(f)) || [];
  const big = ww.filter(f => ['river', 'canal'].includes(f.p.class)), small = ww.filter(f => !['river', 'canal'].includes(f.p.class));
  if (z >= 12) { strokeSet(small.filter(f => !f.p.intermittent), lw(1.1, 0.5), VPC.waterLine); strokeSet(small.filter(f => f.p.intermittent), lw(1, 0.5), VPC.waterLine, [3 * q, 2.5 * q]); }
  if (z >= 8) strokeSet(big, Math.max(0.7 * q, lw(2.4, 0.7)), VPC.waterLine);
  // aires protégées : liseré vert doux à l'intérieur + trait fin
  const parks = L.park?.feats.filter(f => f.type === 3 && vis(f)) || [];
  if (parks.length && z >= 7) { ctx.save(); ctx.beginPath(); for (const f of parks) path(f, true); ctx.clip();
    ctx.lineWidth = (z >= 12 ? 10 : 6) * q; ctx.strokeStyle = 'rgba(95,157,85,.16)'; ctx.stroke(); ctx.restore();
    ctx.beginPath(); for (const f of parks) path(f, true); ctx.lineWidth = 1 * q; ctx.strokeStyle = 'rgba(85,145,75,.55)'; ctx.setLineDash([5 * q, 3 * q]); ctx.stroke(); ctx.setLineDash([]); }
  if (z >= 13) { fillLayer('building', () => VPC.building); const fs = L.building?.feats.filter(f => f.type === 3 && vis(f)) || []; if (z >= 15 && fs.length) { ctx.beginPath(); for (const f of fs) path(f, true); ctx.lineWidth = 0.6 * q; ctx.strokeStyle = VPC.buildingLine; ctx.stroke(); } }
  if (L.aeroway) { fillLayer('aeroway', () => '#e4e0e6'); strokeSet(L.aeroway.feats.filter(f => f.type === 2 && vis(f)), lw(6, 0.8), '#d8d3dc', null, 'butt'); }
  // limites administratives
  const bd = L.boundary?.feats.filter(f => f.type === 2 && vis(f) && !f.p.maritime) || [];
  strokeSet(bd.filter(f => f.p.admin_level <= 2), 2.2 * q, 'rgba(130,105,170,.7)', [9 * q, 3 * q, 2 * q, 3 * q]);
  strokeSet(bd.filter(f => f.p.admin_level > 2 && f.p.admin_level <= 4), 1.6 * q, 'rgba(140,115,180,.6)', [6 * q, 3 * q]);
  if (z >= 10) strokeSet(bd.filter(f => f.p.admin_level > 4 && f.p.admin_level <= 8), 1 * q, 'rgba(150,130,185,.45)', [4 * q, 3 * q]);
  // transport
  const tr = L.transportation?.feats.filter(f => f.type === 2 && vis(f)) || [], by = (c) => tr.filter(f => f.p.class === c);
  const paths = by('path'), tracks = by('track');
  if (z >= 12.5) { const pw = Math.max(1 * q, lw(1.35, 0.4)); strokeSet(paths, pw + 2 * q, 'rgba(255,253,245,.6)'); strokeSet(paths, pw, '#b0532f', [Math.max(2.4 * q, lw(3, 0.4)), Math.max(2 * q, lw(2.4, 0.4))], 'butt'); }
  if (z >= 10) vpTrackDraw(z, q, lw, (w, c, d, cap) => strokeSet(tracks, w, c, d, cap));
  if (under) under();
  if (z >= 9) { const rail = by('rail').concat(by('transit')); strokeSet(rail, lw(2.4, 0.5), '#9b9b9b', null, 'butt'); if (z >= 12) strokeSet(rail, lw(1, 0.5), '#ffffff', [lw(5, 0.5), lw(5, 0.5)], 'butt'); }
  strokeSet(by('ferry'), lw(1.4, 0.4), '#6aa3d6', [lw(5, 0.3), lw(4, 0.3)]);
  const order = ['service', 'minor', 'raceway', 'busway', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
  const casing = z >= 9.5;
  for (const pass of casing ? ['case', 'fill'] : ['fill']) for (const c of order) {
    const st = VPR[c]; if (z < st[0]) continue; const fs = by(c); if (!fs.length) continue;
    const w = Math.max(z < 11 ? 1.1 * q : 0, vpW(st[1], z, z < 14 ? 0.4 : 0.62) * q);
    if (pass === 'case') strokeSet(fs, w + Math.max(1.1 * q, w * 0.3) * (z >= 15 ? 1.6 : 2), z < 14 && st[2] === '#ffffff' ? '#a3978a' : st[3]); // contour plus marqué en vue éloignée
    else strokeSet(fs, w, z < 11 && st[2] === '#ffffff' ? '#ffffff' : st[2]);
  }
}

// ---- Chemins forestiers manquants : chemins multiusages officiels (AQréseau+, MRNF) absents d'OpenStreetMap
// Données par blocs z12 (identify, géométrie simplifiée, gardées hors ligne) ; on ne garde que les tronçons
// à plus de ~100 m de tout chemin OSM de la même tuile de données : aucun doublon avec le plan.
const AQF_Z = 12, AQF_CLS = { 42: 'hn', 45: 'c13', 48: 'c45', 51: 'inc', 54: 'hiv' }, VP_R = 20037508.342789244;
const mercM = (lon, lat) => { const sn = Math.sin(Math.max(-85, Math.min(85, lat)) * D2R); return [lon * D2R * 6378137, 0.5 * Math.log((1 + sn) / (1 - sn)) * 6378137]; };
function aqfUrl(z, x, y) {
  const n = 2 ** z, w = tLon(x, n), e = tLon(x + 1, n), nn = tLat(y, n), s = tLat(y + 1, n);
  const env = encodeURIComponent(JSON.stringify({ xmin: w, ymin: s, xmax: e, ymax: nn, spatialReference: { wkid: 4326 } }));
  return `${AQR_URL}/identify?geometry=${env}&geometryType=esriGeometryEnvelope&sr=4326&layers=all:${Object.keys(AQF_CLS).join(',')}&tolerance=0&mapExtent=${w},${s},${e},${nn}&imageDisplay=1024,1024,96&returnGeometry=true&maxAllowableOffset=${(e - w) / 4000}&geometryPrecision=6&f=json`;
}
const aqfMem = new Map();
function aqfChunk(x, y) {
  const k = `aqrf:0/${AQF_Z}/${x}/${y}`; let pr = aqfMem.get(k); if (pr) return pr;
  pr = (async () => {
    let blob = (await dbGet('tiles', k).catch(() => null))?.blob;
    if (!blob) {
      if (!navigator.onLine) return [];
      const txt = await fetchArcText(aqfUrl(AQF_Z, x, y)); const j = JSON.parse(txt); if (j.error) throw new Error(j.error.message || 'AQréseau+');
      blob = textBlob(txt); if (settings.cache) dbPut('tiles', { k, blob, t: Date.now() }).catch(() => {});
    }
    const j = JSON.parse(await blob.text());
    return (j.results || []).map(r => {
      const a = r.attributes || {}, p = (r.geometry?.paths || []).map(pt => pt.map(([lon, lat]) => mercM(lon, lat)));
      let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18; for (const pt of p) for (const [mx, my] of pt) { if (mx < x0) x0 = mx; if (mx > x1) x1 = mx; if (my < y0) y0 = my; if (my > y1) y1 = my; }
      return { c: AQF_CLS[r.layerId] || 'inc', n: a.NomRte || a.Odonyme || '', p, bb: [x0, y0, x1, y1] };
    }).filter(f => f.p.length);
  })().catch(() => null);
  aqfMem.set(k, pr); pr.then(v => { if (!v) aqfMem.delete(k); }); if (aqfMem.size > 120) aqfMem.delete(aqfMem.keys().next().value);
  return pr;
}
const aqfDone = new Map(), aqfPend = new Map();
function aqfFor(r) { // tronçons manquants pour la tuile de données r (coordonnées Mercator en m)
  const key = r.t.k; if (aqfDone.has(key)) return Promise.resolve(aqfDone.get(key)); let pr = aqfPend.get(key); if (pr) return pr;
  pr = (async () => {
    const S = (2 * VP_R) / 2 ** r.z, bx0 = -VP_R + r.x * S, by1 = VP_R - r.y * S, bx1 = bx0 + S, by0 = by1 - S;
    const d = r.z - AQF_Z, chunks = [];
    if (d >= 0) chunks.push([r.x >> d, r.y >> d]); else { const m = 2 ** -d; for (let a = 0; a < m; a++) for (let b = 0; b < m; b++) chunks.push([r.x * m + a, r.y * m + b]); }
    const feats = (await Promise.all(chunks.map(([cx, cy]) => aqfChunk(cx, cy)))).flat().filter(Boolean);
    // index des chemins OSM de la tuile (grille de 200 m)
    const L = r.t.L.transportation, ext = r.t.ext, G = 200, grid = new Map();
    const lat = tLat(r.y + 0.5, 2 ** r.z), B = 100 / Math.cos(lat * D2R), B2 = B * B; // 100 m au sol : couvre l'écart (~80 m) entre OSM et les données du Québec
    if (L) for (const f of L.feats) { if (f.type !== 2 || ['rail', 'transit', 'ferry', 'aerialway', 'pier'].includes(f.p.class)) continue;
      for (const rg of f.r) for (let i = 2; i < rg.length; i += 2) {
        const ax = bx0 + (rg[i - 2] / ext) * S, ay = by1 - (rg[i - 1] / ext) * S, cx = bx0 + (rg[i] / ext) * S, cy = by1 - (rg[i + 1] / ext) * S;
        const gx0 = Math.floor((Math.min(ax, cx) - B) / G), gx1 = Math.floor((Math.max(ax, cx) + B) / G), gy0 = Math.floor((Math.min(ay, cy) - B) / G), gy1 = Math.floor((Math.max(ay, cy) + B) / G);
        for (let gx = gx0; gx <= gx1; gx++) for (let gy = gy0; gy <= gy1; gy++) { const gk = gx + ':' + gy; let l = grid.get(gk); if (!l) grid.set(gk, (l = [])); l.push(ax, ay, cx, cy); } } }
    const near = (px, py) => { const l = grid.get(Math.floor(px / G) + ':' + Math.floor(py / G)); if (!l) return false;
      for (let i = 0; i < l.length; i += 4) { const ax = l[i], ay = l[i + 1], dx = l[i + 2] - ax, dy = l[i + 3] - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
        const ex = ax + t * dx - px, ey = ay + t * dy - py; if (ex * ex + ey * ey < B2) return true; } return false; };
    const out = [], M = B * 0.4;
    for (const f of feats) {
      if (f.bb[2] < bx0 - B || f.bb[0] > bx1 + B || f.bb[3] < by0 - B || f.bb[1] > by1 + B) continue;
      for (const path of f.p) {
        const sm = []; // échantillons [x, y, proche d'un chemin OSM]
        for (let i = 0; i < path.length; i++) {
          const [px, py] = path[i];
          if (!i) { sm.push([px, py, near(px, py)]); continue; }
          const [qx, qy] = path[i - 1], nst = Math.max(1, Math.ceil(Math.hypot(px - qx, py - qy) / M));
          for (let k = 1; k <= nst; k++) { const sx = qx + ((px - qx) * k) / nst, sy = qy + ((py - qy) * k) / nst; sm.push([sx, sy, near(sx, sy)]); }
        }
        const runs = []; // suites d'échantillons proches / éloignés, avec leur longueur
        for (let i = 0; i < sm.length; i++) { const r0 = runs[runs.length - 1];
          if (r0 && r0.n === sm[i][2]) { r0.b = i; r0.len += Math.hypot(sm[i][0] - sm[i - 1][0], sm[i][1] - sm[i - 1][1]); } else runs.push({ n: sm[i][2], a: i, b: i, len: 0 }); }
        // tronçon éloigné assez long = chemin manquant ; courte portion proche entre deux = jonction ou croisement (on la garde pour
        // raccorder le chemin) ; longue portion proche = le même chemin qu'OSM (écart des données compris) → retirée
        for (const r0 of runs) r0.keep = !r0.n && r0.len > B * 1.5;
        for (let j = 0; j < runs.length; j++) { const r0 = runs[j]; if (r0.n && r0.len < B * 2.2 && (runs[j - 1]?.keep || runs[j + 1]?.keep) && !(j === 0 && !runs[j + 1]?.keep) && !(j === runs.length - 1 && !runs[j - 1]?.keep)) r0.join = true; }
        let cur = null;
        for (let j = 0; j < runs.length; j++) { const r0 = runs[j];
          if (r0.keep || r0.join) { const a = cur ? r0.a : (j && !r0.join ? r0.a - 1 : r0.a); if (!cur) cur = []; for (let i = Math.max(0, a); i <= r0.b; i++) cur.push(sm[i][0], sm[i][1]); }
          else if (cur) { if (cur.length >= 4) out.push({ c: f.c, n: f.n, pts: cur }); cur = null; } }
        if (cur && cur.length >= 4) out.push({ c: f.c, n: f.n, pts: cur });
      }
    }
    aqfDone.set(key, out); if (aqfDone.size > 150) aqfDone.delete(aqfDone.keys().next().value); aqfPend.delete(key);
    return out;
  })().catch(() => { aqfPend.delete(key); return null; });
  aqfPend.set(key, pr); return pr;
}
function vpDrawAqf(ctx, list, z0, x, y, R, q, z = z0) { // z0 : tuile (géométrie) ; z : zoom de style (impression)
  const S = (2 * VP_R) / 2 ** z0, x0 = -VP_R + x * S, y1 = VP_R - y * S, X = (m) => ((m - x0) / S) * R, Y = (m) => ((y1 - m) / S) * R, lw = (b, k) => vpW(b, z, k) * q;
  const draw = (fs, w, color, dash, cap = 'round') => { if (!fs.length) return; ctx.beginPath();
    for (const f of fs) { const p = f.pts; ctx.moveTo(X(p[0]), Y(p[1])); for (let i = 2; i < p.length; i += 2) ctx.lineTo(X(p[i]), Y(p[i + 1])); }
    ctx.lineWidth = w; ctx.strokeStyle = color; ctx.setLineDash(dash || []); ctx.lineCap = cap; ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]); };
  const main = list.filter(f => f.c === 'hn' || f.c === 'c13'), tr = list.filter(f => f.c === 'c45' || f.c === 'inc'), win = list.filter(f => f.c === 'hiv');
  const mw = Math.max((z >= 13 ? 1.6 : 1.3) * q, lw(2.6, 0.45));
  vpTrackDraw(z, q, lw, (w, c, d, cap) => draw(tr, w, c, d, cap));                                                    // classes 4-5 et inconnues
  if (z >= 13) draw(win, Math.max(1.1 * q, lw(1.5, 0.45)), 'rgba(125,151,179,.8)', [1.5 * q, 3 * q]);               // chemins d'hiver
  draw(main, mw + (z >= 13 ? 2.2 : 1.8) * q, '#a2865a'); draw(main, mw, '#fff6e2');                                  // chemins principaux (classes HN à 3) : bien visibles
}

// Rendu d'une tuile d'affichage (z, x, y) en image (512 px) ; au-delà de z14, sur-zoom net des données z14
const VP_RS = 512;
async function vplanRaster(z, x, y) {
  const zd = Math.min(z, VP_MAXD), d0 = z - zd, r = await vpFind(zd, x >> d0, y >> d0); if (!r) return null;
  const c = document.createElement('canvas'); c.width = c.height = VP_RS; const ctx = c.getContext('2d');
  const { pending } = await vplanDraw(ctx, r, z, x, y, VP_RS, VP_RS / 256, false, vpDarkState); // le plan d'abord ; relief et courbes dès qu'ils sont prêts
  return { c, pending };
}
// Dessine la tuile (z,x,y) dans un carré de taille R px à partir des données r ; q = px par px écran.
// wait = false : n'attend pas le relief (renvoie une promesse qui se résout quand il est prêt)
// zs : zoom « de style » (impression à une échelle donnée : traits et seuils d'affichage de cette échelle, géométrie de la tuile z)
// seen (impression) : ce qui est réellement dessiné, pour la légende des PDF
async function vplanDraw(ctx, r, z, x, y, R, q, wait = true, dark = false, zs = z, seen = null) {
  const dt = z - r.z, k = 2 ** dt, s = (R * k) / r.t.ext;
  const tx = -(x - (r.x << dt)) * R, ty = -(y - (r.y << dt)) * R, A = [s, tx, ty];
  vpDark = dark; let un = vpThemeCtx(ctx); const P = vpPaint(ctx, r.t.L, A, zs, q, R, R); un();
  // relief : tuile MNE la plus proche (≤ z12), agrandie en douceur
  const dz = Math.max(3, Math.min(z, VP_DEM_MAX)), dd = z - dz, hx = x >> dd, hy = y >> dd, iv = vpInterval(zs);
  let sh = vpDemDone.get(`${dz}/${hx}/${hy}`), C = iv ? vpIsoDone.get(`${dz}/${hx}/${hy}/${iv}`) : null, pending = null;
  if (wait) { sh = await vpShade(dz, hx, hy); if (sh && iv) C = await vpContours(dz, hx, hy, iv); }
  else if (!sh || (iv && !C)) pending = (async () => { const s2 = await vpShade(dz, hx, hy); if (s2 && iv) await vpContours(dz, hx, hy, iv); return !!s2; })();
  vpDark = dark; un = vpThemeCtx(ctx);
  if (sh) {
    const kk = 2 ** dd, N = sh.sh.width, sub = N / kk, sx = (x - (hx << dd)) * sub, sy = (y - (hy << dd)) * sub, fade = zs >= 16 ? 0.45 : zs >= 15 ? 0.7 : 1;
    ctx.save(); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.globalAlpha = fade;
    if (dark) ctx.globalAlpha = fade * 0.85; ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(sh.sh, sx, sy, sub, sub, 0, 0, R, R);
    ctx.globalCompositeOperation = 'screen'; ctx.globalAlpha = fade * (dark ? 0.15 : 0.55); ctx.drawImage(sh.hl, sx, sy, sub, sub, 0, 0, R, R); ctx.restore();
    if (C) vpDrawContours(ctx, C, sx, sy, R / sub, zs, q, R);
    if (seen) { seen.relief = true; if (C && C.lines?.length) seen.iv = iv; }
  }
  let a = null;
  if (zs >= 11) { // chemins forestiers officiels absents d'OSM (sous les routes du plan)
    a = aqfDone.get(r.t.k);
    if (a === undefined) { if (wait) a = await aqfFor(r); else { const p2 = aqfFor(r).then(v => !!v); pending = pending ? Promise.all([pending, p2]).then(([u, v]) => u || v) : p2; } }
  }
  vpDark = dark; vpPaint2(ctx, r.t.L, P, zs, q, a && a.length ? () => vpDrawAqf(ctx, a, z, x, y, R, q, zs) : null); un();
  if (seen) { seen.tiles.add(r.t); seen.zs = zs; if (a) for (const f of a) seen.aqr.add(f.c); }
  return { pending }; // (objet : une promesse renvoyée telle quelle serait attendue)
}

// ---- Étiquettes (dessinées à l'écran, toujours à l'endroit, avec gestion des collisions)
function vpLabelCands(T) { // candidats d'une tuile de données, calculés une seule fois
  if (T.lab) return T.lab; const t = T.L;
  const out = [], nm = (p) => p['name:fr'] || p.name || p['name:latin'] || '';
  const PL = { city: [1, 4, 16.5, 650], town: [2, 8, 14, 620], village: [3, 10.5, 12.5, 600], hamlet: [4, 12.5, 11.5, 560], suburb: [5, 12.5, 10.5, 600], quarter: [6, 14, 10, 600], neighbourhood: [6, 14.5, 10, 600], island: [6, 12, 11, 500], locality: [7, 13.5, 10.5, 500], isolated_dwelling: [8, 14.5, 10, 500] };
  for (const f of t.place?.feats || []) { const c = PL[f.p.class]; if (!c || !nm(f.p)) continue; out.push({ k: 'pl', cls: f.p.class, t: nm(f.p), pri: c[0] * 10 + Math.min(9, (f.p.rank || 9) / 3), minz: c[1], size: c[2], wt: c[3], pt: f.r[0] }); }
  for (const f of t.mountain_peak?.feats || []) { if (!nm(f.p)) continue; out.push({ k: 'pk', t: nm(f.p), ele: f.p.ele, pri: 45 + (f.p.rank || 5) / 10, minz: 11.5, size: 10.5, pt: f.r[0] }); }
  for (const f of t.water_name?.feats || []) { if (!nm(f.p)) continue;
    if (f.type === 1) out.push({ k: 'wn', t: nm(f.p), pri: 50, minz: f.p.class === 'lake' ? 10 : 6, size: 11, pt: f.r[0] });
    else if (f.type === 2) out.push({ k: 'rv', lake: true, t: nm(f.p), pri: 44, minz: 7, size: 11, line: f.r, bb: f.bb }); } // grands lacs : ligne médiane
  const RC = { motorway: [9, 60], trunk: [9, 61], primary: [11, 62], secondary: [12, 64], tertiary: [13, 66], minor: [14.5, 70], service: [16, 74], track: [14.5, 72], path: [15.5, 76] };
  for (const f of t.transportation_name?.feats || []) { const c = RC[f.p.class]; if (!c || f.type !== 2) continue;
    const ref = f.p.ref ? String(f.p.ref).split(';')[0] : '', n = nm(f.p);
    if (ref && ['motorway', 'trunk', 'primary', 'secondary'].includes(f.p.class)) out.push({ k: 'ref', t: ref, pri: c[1] - 5, minz: c[0] - 1, cls: f.p.class, line: f.r, bb: f.bb });
    if (n && n !== ref) out.push({ k: 'rd', t: n, pri: c[1], minz: c[0] + 1, cls: f.p.class, size: f.p.class === 'path' || f.p.class === 'track' ? 9.5 : 10, line: f.r, bb: f.bb }); }
  for (const f of t.waterway?.feats || []) { if (f.type !== 2 || !nm(f.p) || !['river', 'canal', 'stream'].includes(f.p.class)) continue; out.push({ k: 'rv', t: nm(f.p), pri: f.p.class === 'stream' ? 82 : 56, minz: f.p.class === 'stream' ? 14.5 : 11.5, size: 10.5, line: f.r, bb: f.bb }); }
  return (T.lab = out.sort((a, b) => a.pri - b.pri));
}
// Passe d'étiquettes : list = [{t, M}] (M : affine données→px), clip = [x0,y0,x1,y1], noWater : noms d'eau déjà fournis par la couche Noms des lacs
function vpLabelPass(ctx, list, zi, clip, noWater, collide = true, dark = vpDarkState) {
  vpDark = dark; const unT = vpThemeCtx(ctx);
  const boxes = [], placed = new Map(), hit = (b) => boxes.some(o => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);
  const inClip = (x, y, m = 0) => x >= clip[0] - m && x <= clip[2] + m && y >= clip[1] - m && y <= clip[3] + m;
  const inBox = (b) => inClip(b[0], b[1]) && inClip(b[2], b[3]);
  const near = (t, x, y, d) => (placed.get(t) || []).some(([a, b]) => Math.hypot(a - x, b - y) < d);
  const all = []; for (const it of list) for (const c of vpLabelCands(it.t)) if (zi >= c.minz && !(noWater && (c.k === 'wn' || (c.k === 'rv' && (!c.lake || noWater === 'all'))))) all.push([c, it.M]);
  all.sort((a, b) => a[0].pri - b[0].pri);
  ctx.save(); ctx.lineJoin = 'round'; ctx.textBaseline = 'middle';
  let curF = '', curL = '', nLines = 0;
  const setF = (f, l) => { if (f !== curF) { ctx.font = f; curF = f; } if (l !== curL) { try { ctx.letterSpacing = l; } catch {} curL = l; } return ctx; };
  for (const [c, M] of all) {
    const P = (X, Y) => [M[0] * X + M[1] * Y + M[2], M[3] * X + M[4] * Y + M[5]];
    if (c.pt) {
      const [x, y] = P(c.pt[0], c.pt[1]); if (!inClip(x, y)) continue;
      if (c.k === 'pl') {
        const small = ['suburb', 'quarter', 'neighbourhood'].includes(c.cls), it = ['locality', 'isolated_dwelling', 'island'].includes(c.cls);
        const txt = small ? c.t.toUpperCase() : c.t, font = `${it ? 'italic ' : ''}${c.wt} ${c.size}px ${VP_FONT}`, ls = small ? '1.2px' : '0.2px';
        const w = c.w ?? (c.w = setF(font, ls).measureText(txt).width), b = [x - w / 2 - 3, y - c.size * 0.7, x + w / 2 + 3, y + c.size * 0.7];
        if (!inBox(b) || (collide && hit(b)) || near(c.t, x, y, 400)) continue; boxes.push(b); setF(font, ls); (placed.get(c.t) || placed.set(c.t, []).get(c.t)).push([x, y]);
        ctx.textAlign = 'center'; ctx.lineWidth = c.size >= 14 ? 4 : 3.2; ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.strokeText(txt, x, y);
        ctx.fillStyle = small ? '#6d6862' : it ? '#5a5650' : c.cls === 'city' ? '#2b2926' : '#36332f'; ctx.fillText(txt, x, y);
      } else if (c.k === 'pk') {
        const font = `500 ${c.size}px ${VP_FONT}`, ele = c.ele ? `${Math.round(c.ele)} m` : '';
        const w = c.w ?? (setF(font, '0.2px'), c.w = Math.max(ctx.measureText(c.t).width, ele ? ctx.measureText(ele).width * 0.9 : 0));
        const b = [x - 6, y - 7, x + 9 + w, y + (ele ? 16 : 7)]; if (!inBox(b) || (collide && hit(b)) || near(c.t, x, y, 300)) continue; boxes.push(b); setF(font, '0.2px'); (placed.get(c.t) || placed.set(c.t, []).get(c.t)).push([x, y]);
        ctx.beginPath(); ctx.moveTo(x, y - 4.5); ctx.lineTo(x + 4.5, y + 3.5); ctx.lineTo(x - 4.5, y + 3.5); ctx.closePath(); ctx.fillStyle = '#7d5f43'; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 2; ctx.stroke(); ctx.fill();
        ctx.textAlign = 'left'; ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(c.t, x + 8, y - (ele ? 2 : 0)); ctx.fillStyle = '#5e4630'; ctx.fillText(c.t, x + 8, y - (ele ? 2 : 0));
        if (ele) { setF(`400 ${c.size - 1.5}px ${VP_FONT}`, '0.2px'); ctx.strokeText(ele, x + 8, y + 9.5); ctx.fillStyle = '#7d6650'; ctx.fillText(ele, x + 8, y + 9.5); }
      } else if (c.k === 'wn') {
        const font = `italic 500 ${c.size}px ${VP_FONT}`, w = c.w ?? (c.w = setF(font, '0.3px').measureText(c.t).width), b = [x - w / 2 - 2, y - 7, x + w / 2 + 2, y + 7];
        if (!inBox(b) || (collide && hit(b)) || near(c.t, x, y, 300)) continue; boxes.push(b); setF(font, '0.3px'); (placed.get(c.t) || placed.set(c.t, []).get(c.t)).push([x, y]);
        ctx.textAlign = 'center'; ctx.lineWidth = 2.6; ctx.strokeStyle = 'rgba(255,255,255,.75)'; ctx.strokeText(c.t, x, y); ctx.fillStyle = '#2f6fa8'; ctx.fillText(c.t, x, y);
      }
      continue;
    }
    // étiquettes de lignes : un tronçon presque droit assez long pour le texte, le plus près du centre
    const water = c.k === 'rv', isRef = c.k === 'ref';
    if (c.bb) { const xs = [], ys = []; for (const [X, Y] of [[c.bb[0], c.bb[1]], [c.bb[2], c.bb[1]], [c.bb[0], c.bb[3]], [c.bb[2], c.bb[3]]]) { const q = P(X, Y); xs.push(q[0]); ys.push(q[1]); }
      if (Math.max(...xs) < clip[0] || Math.min(...xs) > clip[2] || Math.max(...ys) < clip[1] || Math.min(...ys) > clip[3]) continue; }
    if (++nLines > 260) continue;
    const font = isRef ? `700 9.5px ${VP_FONT}` : `${water ? 'italic 500' : '500'} ${c.size}px ${VP_FONT}`, ls = isRef ? '0px' : water ? '0.6px' : '0.15px';
    const tw = c.w ?? (c.w = setF(font, ls).measureText(c.t).width); setF(font, ls); const need = isRef ? 4 : tw + 14, cxs = (clip[0] + clip[2]) / 2, cys = (clip[1] + clip[3]) / 2;
    if (water) { // texte courbe le long de la rivière ou de la ligne du lac
      setF(`italic 500 ${c.size}px ${VP_FONT}`, '0px'); // lettres placées une à une : espacement ajouté à la main
      const chars = [...c.t], ls2 = c.lake ? 1.1 : 0.7, ws = c.ws ?? (c.ws = chars.map(ch => ctx.measureText(ch).width + ls2)), tw2 = ws.reduce((a, b) => a + b, 0);
      // position fixe sur la ligne (milieu, sinon quelques points fixes) : l'étiquette suit la carte au lieu de sauter
      let gl = null, hb = null; const h = c.size * 0.7;
      for (const r of c.line) {
        if (gl) break;
        const st = Math.max(2, 2 * Math.floor(r.length / 800)); let pts = []; for (let i = 0; i < r.length; i += st) pts.push(P(r[i], r[i + 1]));
        if (r.length >= 2 && (r.length - 2) % st) pts.push(P(r[r.length - 2], r[r.length - 1]));
        if (pts.length < 2) continue;
        if (pts[pts.length - 1][0] < pts[0][0]) pts = pts.reverse(); // lecture de gauche à droite
        const cd = [0]; for (let i = 1; i < pts.length; i++) cd.push(cd[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
        const L = cd[cd.length - 1]; if (L < tw2 + 12) continue;
        const at = (d) => { let i = 1; while (i < cd.length - 1 && cd[i] < d) i++; const t = (d - cd[i - 1]) / Math.max(1e-6, cd[i] - cd[i - 1]);
          return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * t, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * t]; };
        for (const fr of [0.5, 0.33, 0.67, 0.2, 0.8]) {
          let d = fr * L - tw2 / 2; if (d < 4 || d + tw2 > L - 4) continue;
          const g = [], bx = []; let prev = null, ok = true;
          for (let i = 0; i < chars.length; i++) {
            const w = ws[i], p0 = at(d), p1 = at(d + w), m = at(d + w / 2), a = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
            if (prev != null && Math.abs(((a - prev + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) > 0.5) { ok = false; break; } // trop courbé
            if (!inClip(m[0] - h, m[1] - h) || !inClip(m[0] + h, m[1] + h)) { ok = false; break; }
            prev = a; g.push([chars[i], m[0], m[1], a]); bx.push([m[0] - h, m[1] - h, m[0] + h, m[1] + h]); d += w;
          }
          if (ok && g.length && !(collide && bx.some(hit))) { gl = g; hb = bx; break; }
        }
      }
      if (!gl) continue;
      const mid = gl[gl.length >> 1];
      if (near(c.t, mid[1], mid[2], c.lake ? 420 : 320)) continue; boxes.push(...hb); (placed.get(c.t) || placed.set(c.t, []).get(c.t)).push([mid[1], mid[2]]);
      ctx.textAlign = 'center';
      for (const pass of [0, 1]) for (const [ch, x, y, a] of gl) { ctx.save(); ctx.translate(x, y); ctx.rotate(a);
        if (pass === 0) { ctx.lineWidth = c.lake ? 3 : 2.6; ctx.strokeStyle = 'rgba(255,255,255,.72)'; ctx.strokeText(ch, 0, 0); } else { ctx.fillStyle = c.lake ? '#2a679f' : '#2f6fa8'; ctx.fillText(ch, 0, 0); } ctx.restore(); }
      continue;
    }
    let best = null;
    for (const r of c.line) {
      const pts = []; const st = Math.max(2, 2 * Math.floor(r.length / 600)); for (let i = 0; i < r.length; i += st) pts.push(P(r[i], r[i + 1]));
      for (let i = 0; i < pts.length - 1; i++) { let L = 0;
        for (let j = i + 1; j < pts.length; j++) {
          L += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1]); const ch = Math.hypot(pts[j][0] - pts[i][0], pts[j][1] - pts[i][1]);
          if (ch < L * 0.94) break;
          if (ch >= need) { const m = [(pts[i][0] + pts[j][0]) / 2, (pts[i][1] + pts[j][1]) / 2]; if (inClip(m[0], m[1], -10)) { const sc = Math.hypot(m[0] - cxs, m[1] - cys); if (!best || sc < best.sc) best = { sc, a: pts[i], b: pts[j], L: ch }; } break; }
        } }
    }
    if (!best) continue;
    const mx = (best.a[0] + best.b[0]) / 2, my = (best.a[1] + best.b[1]) / 2;
    if (isRef) {
      const w = Math.max(16, tw + 8), b = [mx - w / 2 - 1, my - 8.5, mx + w / 2 + 1, my + 8.5];
      if (!inBox(b) || (collide && hit(b)) || near('#' + c.t, mx, my, 260)) continue; boxes.push(b); (placed.get('#' + c.t) || placed.set('#' + c.t, []).get('#' + c.t)).push([mx, my]);
      ctx.beginPath(); ctx.roundRect ? ctx.roundRect(mx - w / 2, my - 7.5, w, 15, 4) : ctx.rect(mx - w / 2, my - 7.5, w, 15);
      ctx.fillStyle = '#ffffff'; ctx.fill(); ctx.lineWidth = 1.2; ctx.strokeStyle = c.cls === 'motorway' || c.cls === 'trunk' ? '#c9773a' : '#8a8378'; ctx.stroke();
      ctx.textAlign = 'center'; ctx.fillStyle = '#2b2926'; ctx.fillText(c.t, mx, my + 0.5); continue;
    }
    const w = tw;
    let ang = Math.atan2(best.b[1] - best.a[1], best.b[0] - best.a[0]); if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
    const ca = Math.cos(ang), sa = Math.sin(ang), hb = [], h = c.size * 0.75, n = Math.max(1, Math.ceil(w / (h * 2)));
    for (let i = 0; i < n; i++) { const t = (i + 0.5) / n - 0.5, cx = mx + ca * w * t, cy = my + sa * w * t; hb.push([cx - h, cy - h, cx + h, cy + h]); }
    if (hb.some(b => !inClip(b[0], b[1]) || !inClip(b[2], b[3]))) continue;
    if ((collide && hb.some(hit)) || near(c.t, mx, my, water ? 320 : 240)) continue; boxes.push(...hb); (placed.get(c.t) || placed.set(c.t, []).get(c.t)).push([mx, my]);
    ctx.save(); ctx.translate(mx, my); ctx.rotate(ang); ctx.textAlign = 'center';
    ctx.lineWidth = water ? 2.6 : 3; ctx.strokeStyle = water ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.9)'; ctx.strokeText(c.t, 0, 0);
    ctx.fillStyle = water ? '#2f6fa8' : c.cls === 'track' || c.cls === 'path' ? '#6e5235' : '#4a4640'; ctx.fillText(c.t, 0, 0); ctx.restore();
  }
  try { ctx.letterSpacing = '0px'; } catch {}
  ctx.restore(); unT();
  return placed;
}
let vpLastPlaced = null; // noms posés par le Plan topo (la couche Noms des lacs évite de les répéter)
const vpAff = (tz, tx, ty, ext, proj) => { // affine exacte (Mercator) données → px, à partir de 3 coins
  const n = 2 ** tz, g = (X, Y) => proj(tLon(tx + X / ext, n), tLat(ty + Y / ext, n)), o = g(0, 0), a = g(ext, 0), b = g(0, ext);
  return [(a[0] - o[0]) / ext, (b[0] - o[0]) / ext, o[0], (a[1] - o[1]) / ext, (b[1] - o[1]) / ext, o[1]];
};
const vplanOn = () => (frame?.baseOverride ? frame.baseOverride === 'vplan' : settings.base === 'vplan' && (frame?.type === 'base' || settings.underPdf));
function drawVplanLabels(ctx) {
  vpLastPlaced = null;
  if (!vplanOn() || !geoOK()) return;
  const zi = idealZoom(); if (zi < 4) return;
  const zt = Math.max(0, Math.min(VP_MAXD, Math.round(zi))), r = tileRange(viewBounds(), zt);
  if ((r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1) > 60) return;
  const list = [];
  for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
    const d = vpRes.get(`${zt}/${x}/${y}`); if (!d) continue;
    list.push({ t: d.t, M: vpAff(d.z, d.x, d.y, d.t.ext, (lon, lat) => w2s(lon, lat)) });
  }
  // une tuile ancêtre partagée par plusieurs tuiles d'affichage : une seule fois
  const seen = new Set(); const uniq = list.filter(it => !seen.has(it.t.k) && seen.add(it.t.k));
  const top = $('topBar').getBoundingClientRect().bottom, bot = $('infoPanel').getBoundingClientRect().top;
  vpLastPlaced = vpLabelPass(ctx, uniq, zi, [6, top + 4, innerWidth - 6, bot - 4], settings.overlays.includes('hydro'));
}
// Cartes perso : géométrie + étiquettes dessinées directement dans la tuile composée (espace 256 px)
async function vplanDrawOn(ctx, z, x, y, toPx, opt = {}) { // opt.sty : agrandissement des traits et textes ; opt.zs : zoom de style ; opt.labels
  const zd = Math.min(z, VP_MAXD), d0 = z - zd, r = await vpFind(zd, x >> d0, y >> d0); if (!r) return false;
  const dark = !vpForceLight && vpDarkState, sty = opt.sty || 1, zs = opt.zs ?? z; // PDF : toujours clair (impression)
  await vplanDraw(ctx, r, z, x, y, 256, sty, true, dark, zs, opt.seen);
  if (opt.labels === false) return true;
  const list = [], seen = new Set(), tp = sty === 1 ? toPx : (lon, lat) => { const p = toPx(lon, lat); return [p[0] / sty, p[1] / sty]; };
  for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const rr = await vpFind(zd, (x + a) >> d0, (y + b) >> d0); if (!rr || seen.has(rr.t.k)) continue; seen.add(rr.t.k);
    list.push({ t: rr.t, M: vpAff(rr.z, rr.x, rr.y, rr.t.ext, tp) });
  }
  ctx.save(); ctx.scale(sty, sty);
  vpLabelPass(ctx, list, zs + 0.4, [-120 / sty, -40 / sty, 376 / sty, 296 / sty], false, true, dark);
  ctx.restore();
  return true;
}
// ---- Légende (PDF) : éléments du plan réellement présents à l'échelle imprimée, avec leur vrai style
const VP_LEG = [ // clé, libellé
  ['r_major', 'Route principale'], ['r_sec', 'Route secondaire'], ['r_minor', 'Route locale'], ['aqr_main', 'Chemin forestier'],
  ['track', 'Chemin de terre'], ['aqr_win', "Chemin d'hiver"], ['path', 'Sentier'], ['rail', 'Voie ferrée'], ['ferry', 'Traversier'],
  ['water', "Plan d'eau"], ['river', 'Rivière'], ['stream', 'Ruisseau'], ['wetland', 'Milieu humide'], ['wood', 'Forêt'], ['grass', 'Milieu ouvert'],
  ['farmland', 'Terre agricole'], ['rock', 'Roc, éboulis'], ['sand', 'Sable, plage'], ['resid', 'Secteur habité'], ['indus', 'Commerce, industrie'], ['building', 'Bâtiment'],
  ['aeroway', 'Aéroport'], ['park', 'Aire protégée'], ['boundary', 'Limite administrative'], ['contour', 'Courbe de niveau'],
];
function vpLegendKeys(seen) {
  const z = seen.zs ?? 14, has = new Set();
  const road = { motorway: 'r_major', trunk: 'r_major', primary: 'r_major', secondary: 'r_sec', tertiary: 'r_sec', minor: 'r_minor', service: 'r_minor', raceway: 'r_minor', busway: 'r_minor' };
  for (const T of seen.tiles) { const L = T.L;
    for (const f of L.landcover?.feats || []) { if (f.type !== 3) continue; const c = f.p.class, sc = f.p.subclass;
      if (c === 'wood' || c === 'forest') has.add('wood'); else if (c === 'wetland') has.add('wetland'); else if (c === 'farmland') has.add('farmland');
      else if (['rock', 'bare_rock', 'scree'].includes(c) || ['rock', 'bare_rock', 'scree'].includes(sc)) has.add('rock'); else if (c === 'sand' || sc === 'beach' || sc === 'sand') has.add('sand');
      else if (c === 'grass' || ['grass', 'meadow', 'scrub', 'park', 'garden'].includes(sc)) has.add('grass'); }
    if (z >= 10) for (const f of L.landuse?.feats || []) { if (f.type !== 3) continue; const c = f.p.class;
      if (['residential', 'suburb', 'neighbourhood'].includes(c)) has.add('resid'); else if (['commercial', 'retail', 'industrial'].includes(c)) has.add('indus'); }
    if (L.water?.feats.some(f => f.type === 3)) has.add('water');
    for (const f of L.waterway?.feats || []) { if (f.type !== 2) continue; if (['river', 'canal'].includes(f.p.class)) { if (z >= 8) has.add('river'); } else if (z >= 12) has.add('stream'); }
    if (z >= 7 && L.park?.feats.some(f => f.type === 3)) has.add('park');
    if (z >= 13 && L.building?.feats.length) has.add('building');
    if (L.aeroway?.feats.length) has.add('aeroway');
    if ((L.boundary?.feats || []).some(f => f.type === 2 && !f.p.maritime && (f.p.admin_level <= 4 || (z >= 10 && f.p.admin_level <= 8)))) has.add('boundary');
    for (const f of L.transportation?.feats || []) { if (f.type !== 2) continue; const c = f.p.class;
      if (road[c]) { if (z >= VPR[c][0]) has.add(road[c]); } else if (c === 'track') { if (z >= 10) has.add('track'); } else if (c === 'path') { if (z >= 12.5) has.add('path'); }
      else if (c === 'rail' || c === 'transit') { if (z >= 9) has.add('rail'); } else if (c === 'ferry') has.add('ferry'); }
  }
  for (const c of seen.aqr) { if (c === 'hn' || c === 'c13') has.add('aqr_main'); else if (c === 'hiv') { if (z >= 13) has.add('aqr_win'); } else has.add('track'); }
  if (seen.iv) has.add('contour'); if (seen.relief) has.add('relief');
  return VP_LEG.filter(([k]) => has.has(k)).map(([k, l]) => [k, k === 'contour' ? `Courbe de niveau (${seen.iv} m)` : l]);
}
// Échantillon de légende : W × H px, q px par px écran, z zoom de style (mêmes couleurs et épaisseurs que la carte)
function vpLegendSwatch(ctx, key, W, H, q, z) {
  const lw = (b, k) => vpW(b, z, k) * q, curve = () => { ctx.beginPath(); ctx.moveTo(W * 0.06, H * 0.66); ctx.bezierCurveTo(W * 0.38, H * 0.82, W * 0.6, H * 0.18, W * 0.94, H * 0.36); };
  const line = (w, c, d, cap = 'round') => { curve(); ctx.lineWidth = w; ctx.strokeStyle = c; ctx.setLineDash(d || []); ctx.lineCap = cap; ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]); };
  const box = (fill, stroke, sw = 0.8) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(1, 1, W - 2, H - 2, 2.5 * q) : ctx.rect(1, 1, W - 2, H - 2); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.lineWidth = sw * q; ctx.strokeStyle = stroke; ctx.stroke(); } };
  const roadOf = (c) => { const st = VPR[c], w = Math.max(1.1 * q, vpW(st[1], z, z < 14 ? 0.4 : 0.62) * q, 2.2 * q);
    line(w + Math.max(1.1 * q, w * 0.3) * 2, z < 14 && st[2] === '#ffffff' ? '#a3978a' : st[3]); line(w, st[2]); };
  const land = () => box(VPC.land, 'rgba(0,0,0,.10)');
  switch (key) {
    case 'r_major': land(); roadOf('primary'); break;
    case 'r_sec': land(); roadOf('secondary'); break;
    case 'r_minor': land(); roadOf('minor'); break;
    case 'aqr_main': { land(); const mw = Math.max(1.6 * q, lw(2.6, 0.45)); line(mw + 2.2 * q, '#a2865a'); line(mw, '#fff6e2'); break; }
    case 'track': land(); vpTrackDraw(z, q, lw, (w, c, d, cap) => line(Math.max(w, 0.9 * q), c, d, cap)); break;
    case 'aqr_win': land(); line(Math.max(1.3 * q, lw(1.5, 0.45)), 'rgba(125,151,179,.9)', [1.5 * q, 3 * q]); break;
    case 'path': { land(); const pw = Math.max(1.1 * q, lw(1.35, 0.4)); line(pw + 2 * q, 'rgba(255,253,245,.6)'); line(pw, '#b0532f', [Math.max(2.4 * q, lw(3, 0.4)), Math.max(2 * q, lw(2.4, 0.4))], 'butt'); break; }
    case 'rail': land(); line(Math.max(2 * q, lw(2.4, 0.5)), '#9b9b9b', null, 'butt'); line(Math.max(0.9 * q, lw(1, 0.5)), '#ffffff', [4 * q, 4 * q], 'butt'); break;
    case 'ferry': land(); line(1.4 * q, '#6aa3d6', [5 * q, 4 * q]); break;
    case 'water': box(VPC.water, VPC.shore, 1); break;
    case 'river': land(); line(Math.max(2.4 * q, lw(2.4, 0.7)), VPC.waterLine); break;
    case 'stream': land(); line(Math.max(1.1 * q, lw(1.1, 0.5)), VPC.waterLine); break;
    case 'wetland': box(VPC.land, 'rgba(0,0,0,.10)'); ctx.save(); ctx.clip(); ctx.strokeStyle = 'rgba(80,140,190,.7)'; ctx.lineWidth = 1 * q;
      for (const [x, y] of [[0.16, 0.42], [0.5, 0.72], [0.66, 0.3]]) { ctx.beginPath(); ctx.moveTo(W * x, H * y); ctx.lineTo(W * x + 5 * q, H * y); ctx.stroke(); ctx.beginPath(); ctx.moveTo(W * x + 1.5 * q, H * y - 2 * q); ctx.lineTo(W * x + 3.5 * q, H * y - 2 * q); ctx.stroke(); } ctx.restore(); break;
    case 'wood': box(VPC.wood, 'rgba(0,0,0,.10)'); break;
    case 'grass': box(VPC.grass, 'rgba(0,0,0,.10)'); break;
    case 'farmland': box(VPC.farmland, 'rgba(0,0,0,.10)'); break;
    case 'rock': box(VPC.rock, 'rgba(0,0,0,.10)'); break;
    case 'sand': box(VPC.sand, 'rgba(0,0,0,.10)'); break;
    case 'resid': box(VPC.resid, 'rgba(0,0,0,.10)'); break;
    case 'indus': box(VPC.indus, 'rgba(0,0,0,.10)'); break;
    case 'building': land(); ctx.fillStyle = VPC.building; ctx.strokeStyle = VPC.buildingLine; ctx.lineWidth = 0.7 * q;
      for (const [x, y, w, h] of [[0.18, 0.25, 0.22, 0.45], [0.5, 0.35, 0.3, 0.4]]) { ctx.fillRect(W * x, H * y, W * w, H * h); ctx.strokeRect(W * x, H * y, W * w, H * h); } break;
    case 'aeroway': box('#e4e0e6', 'rgba(0,0,0,.10)'); ctx.strokeStyle = '#d8d3dc'; ctx.lineWidth = 3.5 * q; ctx.beginPath(); ctx.moveTo(W * 0.12, H * 0.7); ctx.lineTo(W * 0.88, H * 0.3); ctx.stroke(); break;
    case 'park': box(VPC.land); ctx.save(); ctx.clip(); ctx.lineWidth = 6 * q; ctx.strokeStyle = 'rgba(95,157,85,.2)'; ctx.stroke(); ctx.restore();
      ctx.lineWidth = 1 * q; ctx.strokeStyle = 'rgba(85,145,75,.7)'; ctx.setLineDash([5 * q, 3 * q]); ctx.stroke(); ctx.setLineDash([]); break;
    case 'boundary': land(); ctx.beginPath(); ctx.moveTo(W * 0.05, H / 2); ctx.lineTo(W * 0.95, H / 2); ctx.lineWidth = 1.4 * q; ctx.strokeStyle = 'rgba(140,115,180,.8)'; ctx.setLineDash([6 * q, 3 * q]); ctx.stroke(); ctx.setLineDash([]); break;
    case 'contour': land(); for (const [dy, major] of [[0.3, true], [0.62, false], [0.86, false]]) { ctx.beginPath(); ctx.moveTo(W * 0.04, H * (dy + 0.08)); ctx.bezierCurveTo(W * 0.35, H * (dy - 0.12), W * 0.65, H * (dy + 0.14), W * 0.96, H * (dy - 0.04));
      ctx.lineWidth = (major ? 1.25 : 0.7) * q; ctx.strokeStyle = major ? 'rgba(150,104,58,.75)' : 'rgba(160,118,74,.5)'; ctx.stroke(); } break;
    case 'relief': { box(VPC.land); const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, 'rgba(255,255,255,.65)'); g.addColorStop(0.45, 'rgba(255,255,255,0)'); g.addColorStop(0.55, 'rgba(70,60,50,0)'); g.addColorStop(1, 'rgba(70,60,50,.35)');
      ctx.save(); ctx.clip(); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); ctx.restore(); ctx.lineWidth = 0.8 * q; ctx.strokeStyle = 'rgba(0,0,0,.10)'; ctx.stroke(); break; }
  }
}
// Étiquettes du plan pour toute une image d'impression d'un coup (pas de doublons aux joints de tuiles)
async function vplanLabelsOn(ctx, zd, tiles, toPx, u, zs, clip, noWater) {
  const list = [], seen = new Set(), tp = (lon, lat) => { const p = toPx(lon, lat); return [p[0] / u, p[1] / u]; };
  for (const [x, y] of tiles) { const rr = await vpFind(zd, x, y); if (!rr || seen.has(rr.t.k)) continue; seen.add(rr.t.k); list.push({ t: rr.t, M: vpAff(rr.z, rr.x, rr.y, rr.t.ext, tp) }); }
  ctx.save(); ctx.scale(u, u); vpLabelPass(ctx, list, zs + 0.4, clip.map(v => v / u), noWater, true, false); ctx.restore();
}

// ============================================================ Feuille : onglets
let curTab = 'layers';
function openSheet(tab) { curTab = tab || curTab; $('sheet').classList.remove('hidden'); showTab(curTab); }
function showTab(tab) {
  if (tab === 'settings') { openSettings(); return; }
  curTab = tab;
  for (const b of document.querySelectorAll('.tabs [data-tab]')) b.classList.toggle('on', b.dataset.tab === tab);
  for (const t of ['layers', 'bases']) $('tab-' + t).classList.toggle('hidden', t !== tab);
  ({ layers: fillLayers, bases: fillBases })[tab]();
}
function openSettings() { fillSettings(); $('settingsView').classList.remove('hidden'); }
$('btnHomeSet').onclick = openSettings;
$('btnSetBack').onclick = () => $('settingsView').classList.add('hidden');
document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); });
$('btnMenu').onclick = () => openSheet();
$('btnLayersQuick').onclick = () => openSheet(frame?.type === 'base' ? 'bases' : 'layers');
$('btnCloseSheet').onclick = () => $('sheet').classList.add('hidden');
$('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('sheet').classList.add('hidden'); });

// ---- Éléments et groupes
const expanded = new Set();
function symbolPreview(st, w = 52, h = 52, geom = 'point') {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.scale(2, 2);
  if (geom === 'point') drawSymbol(x, st.symbol, w / 4, st.symbol === 'pin' || st.symbol === 'flag' ? h / 2 - 3 : h / 4, st.color, 0.85 * (st.size || 1));
  else {
    x.lineJoin = x.lineCap = 'round'; x.beginPath();
    if (geom === 'polygon') { x.moveTo(4, 7); x.lineTo(20, 4); x.lineTo(22, 20); x.lineTo(6, 22); x.closePath(); x.globalAlpha = st.fill ?? 0.25; x.fillStyle = st.color; x.fill(); x.globalAlpha = 1; }
    else { x.moveTo(3, 20); x.lineTo(10, 8); x.lineTo(16, 17); x.lineTo(23, 5); }
    x.setLineDash(dashOf({ ...st, width: Math.min(st.width, 3.5) })); x.lineWidth = Math.min(st.width, 3.5); x.strokeStyle = st.color; x.stroke();
  }
  return c.toDataURL();
}
function stylePreview(l, geom) { // aperçu du style pour un type d'élément
  const c = document.createElement('canvas'); c.width = 600; c.height = 140; const x = c.getContext('2d'); x.scale(2, 2);
  x.lineJoin = 'round'; x.lineCap = 'round';
  if (geom === 'polygon') { x.beginPath(); x.moveTo(110, 12); x.lineTo(200, 18); x.lineTo(190, 58); x.lineTo(115, 55); x.closePath(); x.globalAlpha = l.fill; x.fillStyle = l.color; x.fill(); x.globalAlpha = 1; x.setLineDash(dashOf(l)); x.lineWidth = l.width; x.strokeStyle = l.color; x.stroke(); }
  else if (geom === 'line') { x.beginPath(); x.moveTo(80, 55); x.lineTo(120, 18); x.lineTo(170, 45); x.lineTo(220, 14); x.setLineDash(dashOf(l)); x.lineWidth = l.width; x.strokeStyle = l.color; x.stroke(); }
  else drawSymbol(x, l.symbol, 150, l.symbol === 'pin' || l.symbol === 'flag' ? 55 : 36, l.color, l.size);
  x.setLineDash([]); return c;
}
function featRow(f, inGroup) {
  const st = styleOf(f), r = document.createElement('div'); r.className = 'feat' + (inGroup ? ' sub' : '');
  const sub = f.geom === 'point' ? fmtCoord(f.coords[0][0], f.coords[0][1]) : f.geom === 'line' ? fmtDist(lineLen(f.coords)) + (f.track ? ' · trace' : '') : fmtArea(polyArea(f.coords));
  r.innerHTML = `<input class="chk" type="checkbox" ${f.hidden ? '' : 'checked'} title="Visible"><img src="${symbolPreview(st, 52, 52, f.geom)}" width="26" height="26" alt=""><div class="t"><span></span><small>${escapeHtml(sub)}</small></div><button class="v">Voir</button>`;
  r.querySelector('.t span').textContent = f.name;
  r.querySelector('.chk').onchange = (e) => { f.hidden = !e.target.checked; saveFeat(f); requestDraw(); };
  r.querySelector('.t').onclick = () => editFeature(f, true);
  r.querySelector('img').onclick = () => editFeature(f, true);
  r.querySelector('.v').onclick = () => { if (!geoOK()) return; $('sheet').classList.add('hidden'); const c = f.coords; const m = c.reduce((a, p) => [a[0] + p[0] / c.length, a[1] + p[1] / c.length], [0, 0]); setFollow(false); centerOn(m[0], m[1]); showFeature(f); };
  return r;
}
function fillLayers() {
  const el = $('tab-layers'); el.innerHTML = `<div class="row wrap"><button id="lNew">${icon('plus')}Nouveau groupe</button><button id="lImp">${icon('download')}Importer</button><button id="lExpAll">${icon('share')}Tout exporter</button></div>`;
  const all = feats.filter(f => f !== recording);
  for (const l of layers) {
    const fs = all.filter(f => f.groupId === l.id);
    const d = document.createElement('div'); d.className = 'lyr';
    d.innerHTML = `<div class="lyr-head"><input class="chk" type="checkbox" ${l.visible !== false ? 'checked' : ''} title="Groupe visible">
      <div class="nm"><span class="gi">${icon('layers')}</span><span class="n"></span> <small>(${fs.length})</small></div>
      <button class="ib more" title="Options du groupe">${icon('menu')}</button>
      <button class="ib exp">${icon(expanded.has(l.id) ? 'chevU' : 'chevD')}</button></div>`;
    d.querySelector('.n').textContent = l.name;
    d.querySelector('input').onchange = (e) => { l.visible = e.target.checked; saveLayer(l); requestDraw(); };
    const tog = () => { expanded.has(l.id) ? expanded.delete(l.id) : expanded.add(l.id); fillLayers(); };
    d.querySelector('.nm').onclick = tog; d.querySelector('.exp').onclick = tog;
    d.querySelector('.more').onclick = async () => { await editGroup(l); fillLayers(); };
    if (expanded.has(l.id)) {
      if (!fs.length) { const p = document.createElement('div'); p.className = 'feat sub'; p.innerHTML = '<span class="hint">Vide</span>'; d.appendChild(p); }
      for (const f of fs.sort((a, b) => b.t - a.t)) d.appendChild(featRow(f, true));
    }
    el.appendChild(d);
  }
  const loose = all.filter(f => !groupOf(f)).sort((a, b) => b.t - a.t);
  if (loose.length) { const t = document.createElement('div'); t.className = 'hint'; t.style.margin = '12px 0 4px'; t.textContent = layers.length ? 'Sans groupe' : 'Mes éléments'; el.appendChild(t); }
  for (const f of loose) el.appendChild(featRow(f, false));
  if (!all.length) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Aucun élément. Ajoute des points, lignes ou polygones avec le bouton +.'; el.appendChild(p); }
  const h = document.createElement('p'); h.className = 'hint'; h.textContent = 'Chaque élément a son propre style : touche-le pour le modifier. Les groupes servent seulement à les ranger, les afficher ou les exporter ensemble.';
  el.appendChild(h);
  $('lNew').onclick = async () => { const id = await resolveGroup('__new'); if (id) { expanded.add(id); fillLayers(); } };
  $('lImp').onclick = () => $('layerFileInput').click();
  $('lExpAll').onclick = () => exportDialog(null);
}
async function cadastreWarning() {
  const r = await form({ title: 'Cadastre : à titre indicatif', html: `<p>Les lots du cadastre affichés ici viennent d'un service public simplifié. Leur position sur la carte peut être décalée de plusieurs mètres par rapport au terrain et au plan cadastral officiel.</p><p><b>Ils servent à titre indicatif seulement</b> : ils ne remplacent pas le registre foncier ni un certificat de localisation, et ne doivent pas servir à établir une limite de propriété. Seul un arpenteur-géomètre peut le faire.</p>`,
    fields: [{ id: 'never', label: 'Ne plus afficher cet avertissement', type: 'check', value: false }], buttons: [{ label: 'J\'ai compris', value: 'ok', cls: 'pri' }] });
  if (!r) return false;
  if (r.values.never) { settings.cadWarn = false; saveSettings(); }
  return true;
}
async function editGroup(l) {
  const fs = feats.filter(f => f.groupId === l.id);
  const r = await form({ title: 'Groupe', fields: [{ id: 'name', label: 'Nom', value: l.name }],
    html: `<p class="hint">${fs.length} élément${fs.length > 1 ? 's' : ''}. Le style se règle élément par élément.</p>`,
    buttons: [{ label: 'Enregistrer', value: 'ok', cls: 'pri', icon: 'check' }, { label: 'Exporter', value: 'exp', icon: 'share' }, { label: 'Voir tout', value: 'zoom', icon: 'target' }, { label: 'Dissocier', value: 'ungroup', icon: 'layers' }, { label: 'Supprimer', value: 'del', cls: 'danger', icon: 'trash' }] });
  if (!r) return;
  l.name = r.values.name || l.name; await saveLayer(l);
  if (r.action === 'exp') await exportDialog(l);
  if (r.action === 'zoom') { $('sheet').classList.add('hidden'); zoomToFeats(fs); }
  if (r.action === 'ungroup' || r.action === 'del') {
    if (r.action === 'del' && fs.length && !(await confirmBox(`Supprimer « ${l.name} » et ses ${fs.length} éléments ?`))) return;
    for (const f of fs) { if (r.action === 'del') { await dbDel('feats', f.id); } else { f.groupId = null; await saveFeat(f); } }
    if (r.action === 'del') feats = feats.filter(f => f.groupId !== l.id);
    layers = layers.filter(x => x !== l); await dbDel('layers', l.id); requestDraw();
  }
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
async function exportDialog(l, only = null) {
  const r = await form({ title: only ? `Exporter « ${only[0].name} »` : l ? `Exporter « ${l.name} »` : 'Exporter tous les éléments', fields: [
    { id: 'fmt', label: 'Format', type: 'select', value: 'kml', options: [['kml', 'KML (Google Earth, QGIS) — styles inclus'], ['geojson', 'GeoJSON (QGIS, ArcGIS)'], ['gpx', 'GPX (GPS, points et lignes)'], ['csv', 'CSV des points (lat/lon + E/N)']] }],
    buttons: [{ label: 'Exporter', value: 'ok', cls: 'pri' }] });
  if (!r) return;
  const fs = only || feats.filter(f => (l ? f.groupId === l.id : true) && f !== recording);
  const ls = layers.filter(g => fs.some(f => f.groupId === g.id));
  const base = only ? only[0].name : l ? l.name : 'elements';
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
    const st = styleOf(f), props = { name: f.name, note: f.note || '', groupe: groupOf(f)?.name || '', date: iso(f.t), couleur: st.color, ...(f.geom === 'point' ? { symbole: st.symbol } : { epaisseur: st.width, trait: st.dash }), ...(f.geom === 'polygon' ? { remplissage: st.fill } : {}) };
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
  const pm = (f) => {
    const l = styleOf(f);
    const sty = `<Style><IconStyle><color>${kmlColor(l.color)}</color><scale>${l.size}</scale></IconStyle><LineStyle><color>${kmlColor(l.color)}</color><width>${l.width}</width></LineStyle><PolyStyle><color>${kmlColor(l.color, Math.round((l.fill ?? 0.25) * 255).toString(16).padStart(2, '0'))}</color></PolyStyle></Style>`;
    const g = f.geom === 'point' ? `<Point><coordinates>${coords(f.coords)}</coordinates></Point>`
      : f.geom === 'line' ? `<LineString><tessellate>1</tessellate><coordinates>${coords(f.coords)}</coordinates></LineString>`
      : `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords([...f.coords, f.coords[0]])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
    return `<Placemark><name>${xmlEsc(f.name)}</name>${f.note ? `<description>${xmlEsc(f.note)}</description>` : ''}${f.t ? `<TimeStamp><when>${iso(f.t)}</when></TimeStamp>` : ''}${sty}${g}</Placemark>\n`;
  };
  for (const l of ls) { k += `<Folder><name>${xmlEsc(l.name)}</name>\n`; for (const f of fs.filter(f => f.groupId === l.id)) k += pm(f); k += '</Folder>\n'; }
  for (const f of fs.filter(f => !ls.some(l => l.id === f.groupId))) k += pm(f);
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
  let s = 'groupe;nom;latitude;longitude;altitude_gnss;precision_m;est;nord;systeme;note;date\n';
  const q = (v) => (/[;"\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : (v ?? ''));
  for (const f of fs.filter(f => f.geom === 'point')) {
    const p = f.coords[0], pr = dispProj(p[0]); const [E, N] = pr.conv.forward([p[0], p[1]]);
    s += [groupOf(f)?.name || '', f.name, p[1].toFixed(8), p[0].toFixed(8), p[2] != null ? p[2].toFixed(2) : '', f.acc != null ? Math.round(f.acc) : '', E.toFixed(3), N.toFixed(3), pr.name, f.note, iso(f.t)].map(q).join(';') + '\n';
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
    const l = { id: uid(), name: file.name.replace(/\.[^.]+$/, ''), visible: true, created: Date.now() };
    layers.push(l); await saveLayer(l);
    const col = ['#2f80ed', '#2fb36b', '#e07b00', '#00a3a3'][layers.length % 4];
    for (const it of items) { const f = { id: uid(), groupId: l.id, t: Date.now(), note: '', ...it }; f.style = it.style || fullStyle({ ...GEOM_DEF[f.geom], color: col }); feats.push(f); await saveFeat(f); }
    expanded.add(l.id); toast(`${items.length} éléments importés dans le groupe « ${l.name} »`); fillLayers(); requestDraw(); zoomToFeats(feats.filter(f => f.groupId === l.id));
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
const BASE_MAIN = ['vplan', 'esri', 'orthoqc'];
const BASE_TAG = { vplan: 'Chemins, relief, courbes', esri: 'Imagerie mondiale', orthoqc: 'Orthophotos du Québec' };
const thumbMem = new Map(); let thumbRun = 0;
function thumbSpot() { // centre de la vue (ou dernier endroit connu) et zoom de l'aperçu
  let ll = null; try { if (frame?.baseToWgs) { const c = centerPt(); ll = s2w(c[0], c[1]); } } catch {}
  if (!ll || !isFinite(ll[0]) || !isFinite(ll[1])) ll = lastFix ? [lastFix.lon, lastFix.lat] : [-73.8, 46.75];
  return ll;
}
async function baseThumbs(list) {
  const run = ++thumbRun, [lon, lat] = thumbSpot();
  for (const { id, b } of list) {
    if (run !== thumbRun || !b.isConnected) return;
    const S = SOURCES[id], z = Math.max(S.zmin, Math.min(13, S.zmax)), p = mercPx(lon, lat, z), tx = Math.floor(p[0] / 256), ty = Math.floor(p[1] / 256);
    const k = `${id}/${z}/${tx}/${ty}${S.mvt && vpDarkState ? '/d' : ''}`; let img = thumbMem.get(k);
    if (img === undefined) {
      try { const r = await composeTile([id], z, tx, ty, null, false, new Map()); img = r.got ? r.canvas : null; } catch { img = null; }
      if (img) { thumbMem.set(k, img); if (thumbMem.size > 24) thumbMem.delete(thumbMem.keys().next().value); }
    }
    if (!img || !b.isConnected) continue;
    const cv = b.querySelector('canvas'), W = cv.clientWidth || 150, H = cv.clientHeight || 96, d = Math.min(2, devicePixelRatio || 1);
    cv.width = Math.round(W * d); cv.height = Math.round(H * d);
    const sc = img.width / 256, cw = W * 1.15 * sc, ch = H * 1.15 * sc; // ~1,15 px source par px affiché (aperçu un peu plus large que le zoom courant)
    const cx = Math.max(cw / 2, Math.min(img.width - cw / 2, (p[0] - tx * 256) * sc)), cy = Math.max(ch / 2, Math.min(img.height - ch / 2, (p[1] - ty * 256) * sc));
    cv.getContext('2d').drawImage(img, cx - cw / 2, cy - ch / 2, cw, ch, 0, 0, cv.width, cv.height); b.querySelector('.bthumb').classList.add('ok');
  }
}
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
  const mk = (type, name, checked, label, sub, onchange, disabled) => {
    const o = document.createElement('label'); o.className = 'opt';
    o.innerHTML = `<input type="${type}" name="${name}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''}><div class="d"><span></span><small></small></div>`;
    o.querySelector('span').textContent = label; o.querySelector('small').textContent = sub;
    o.querySelector('input').onchange = onchange; el.appendChild(o);
  };
  // Fonds : les trois principaux en grandes vignettes (aperçu réel de l'endroit affiché), les autres repliés sous « Autres fonds »
  const off = (!isBase && !settings.underPdf) || !!frame?.baseOverride;
  const others = Object.entries(SOURCES).filter(([id, S]) => S.kind === 'base' && !S.local && !BASE_MAIN.includes(id)).map(([id]) => id);
  const cards = [];
  const card = (id, big) => {
    const S = SOURCES[id], b = document.createElement('button'); b.type = 'button'; b.className = 'bcard' + (big ? '' : ' sm') + ((id ?? null) === (settings.base ?? null) ? ' on' : '');
    b.disabled = off;
    b.innerHTML = `<div class="bthumb" style="--tc:${S?.zc || '#9aa0a8'}"><canvas></canvas>${S ? '' : '<span class="bnone">∅</span>'}<i class="bchk">${icon('check')}</i></div><div class="bname"></div><div class="bsub"></div>`;
    b.querySelector('.bname').textContent = S?.name || 'Aucun fond';
    b.querySelector('.bsub').textContent = !S ? 'Seulement ta carte et tes calques' : big ? BASE_TAG[id] : (S.dl ? 'Hors ligne possible' : 'En ligne');
    b.onclick = () => { settings.base = id; saveSettings(); applyView(); for (const c of cards) c.b.classList.toggle('on', c.id === id); el.querySelector('.bmode')?.classList.toggle('hidden', id !== 'vplan'); const d = el.querySelector('.bdesc'); if (d) { d.textContent = SOURCES[id]?.desc || (SOURCES[id] ? (SOURCES[id].dl ? 'Téléchargeable hors ligne' : 'En ligne seulement (vues gardées en cache)') : ''); } };
    cards.push({ id, b }); return b;
  };
  const grid = document.createElement('div'); grid.className = 'bgrid'; for (const id of BASE_MAIN) grid.appendChild(card(id, true)); el.appendChild(grid);
  // apparence de la carte de base : auto (thème de l'app), claire ou sombre
  const mode = document.createElement('div'); mode.className = 'bmode' + (settings.base === 'vplan' && !off ? '' : ' hidden');
  mode.innerHTML = `<span>Apparence de la carte de base</span><div class="segc"><button data-v="auto">Auto</button><button data-v="light">Claire</button><button data-v="dark">Sombre</button></div>`;
  const paintMode = () => mode.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (settings.vpTheme || 'auto')));
  mode.querySelectorAll('button').forEach(b => b.onclick = () => { settings.vpTheme = b.dataset.v; saveSettings(); paintMode(); requestDraw(); setTimeout(() => { vpThemeSync(); baseThumbs(cards.filter(c => c.id === 'vplan')); }, 50); });
  paintMode(); el.appendChild(mode);
  const info = document.createElement('p'); info.className = 'hint bdesc'; const cs = SOURCES[settings.base]; info.textContent = cs ? cs.desc || (cs.dl ? 'Téléchargeable hors ligne' : 'En ligne seulement (vues gardées en cache)') : ''; el.appendChild(info);
  const more = document.createElement('details'); more.className = 'bmore'; more.open = !!settings.base && !BASE_MAIN.includes(settings.base) || !settings.base;
  more.innerHTML = `<summary><span>Autres fonds</span><small>${others.length + 1} choix</small></summary>`;
  const g2 = document.createElement('div'); g2.className = 'bgrid sm'; for (const id of others) g2.appendChild(card(id, false)); g2.appendChild(card(null, false));
  more.appendChild(g2); el.appendChild(more);
  baseThumbs(cards.filter(c => c.id && (BASE_MAIN.includes(c.id) || more.open)));
  more.addEventListener('toggle', () => { if (more.open) baseThumbs(cards.filter(c => c.id && !BASE_MAIN.includes(c.id))); });
  h('Superpositions');
  for (const [id, S] of Object.entries(SOURCES)) if (S.kind === 'overlay')
    mk('checkbox', 'ov', settings.overlays.includes(id), S.name, ({
      cadastre: 'Interrogeable · visible à partir d\'environ 1:30 000 · titre indicatif seulement',
      trq: 'Interrogeable · limites des zecs, réserves fauniques et parcs (Sépaq)',
      libre: 'Terres publiques hors zecs, réserves fauniques, pourvoiries à droits exclusifs, parcs et aires protégées · approximation (domanialité adaptée par le MRNF), vérifie toujours la réglementation',
      geod: 'Interrogeable · visible à partir d\'environ 1:250 000',
      hydro: 'Toponymes officiels des lacs et rivières · étiquettes seulement · rapide et utilisable hors ligne',
      moto: 'Interrogeable · réseau fédéré FCMQ et Route Blanche (Trans-Québec, régional, local) · droit d\'accès requis',
      quad: 'Interrogeable · réseau fédéré FQCQ (Trans-Québec, régional, local) · droit d\'accès requis',
      bathy: 'Isobathes et fosses de plus de 3 000 lacs (GBLQ) · visible à partir d\'environ 1:150 000 · non destinées à la navigation',
    })[id] || '', async (e) => {
      if (e.target.checked && id === 'cadastre' && settings.cadWarn && !(await cadastreWarning())) { e.target.checked = false; return; }
      settings.overlays = e.target.checked ? [...new Set([...settings.overlays, id])] : settings.overlays.filter(x => x !== id); saveSettings(); requestDraw();
    });
  const go = document.createElement('p'); go.className = 'hint'; go.style.marginTop = '14px';
  go.innerHTML = `Créer une carte et télécharger des zones hors ligne : bouton ${icon('mapdl')} en haut à gauche de la carte.`; el.appendChild(go);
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
function zoneLevels(ids, cap) { const L = {}; for (const id of ids) { const S = SOURCES[id]; L[id] = S.mvt ? [3, S.dlMax] : [Math.max(S.zmin, 3), Math.min(S.dlMax ?? S.zmax, cap ?? 99)]; } return L; } // vectoriel : toujours jusqu'à z14 (net ensuite)
function tilesFor(ids, B, levels, poly, count) {
  const list = []; let n = 0;
  for (const id of ids) { const S = SOURCES[id], [lo, hi] = levels[id] || [S.zmin, S.zmax];
    for (let z = lo; z <= hi; z++) { if (S.mvt && z === 13) continue; const r = tileRange(B, z), nn = 2 ** z; // z13 vectoriel : dessiné à partir de z12
      for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
        if (poly && !rectHitsPoly({ w: tLon(x, nn), e: tLon(x + 1, nn), n: tLat(y, nn), s: tLat(y + 1, nn) }, poly)) continue;
        for (let i = 0; i < nUrls(S); i++) { n++; if (!count) list.push([id, i, z, x, y]); } } } }
  return count ? n : list;
}
const VP_DL_MAX = 3000;
async function downloadDialog(opt = {}) {
  if (!geoOK()) return toast('Carte non géoréférencée');
  if (!navigator.onLine) return toast('Connexion requise pour télécharger');
  const poly = opt.poly || null;
  const B = poly ? { w: Math.min(...poly.map(p => p[0])), e: Math.max(...poly.map(p => p[0])), s: Math.min(...poly.map(p => p[1])), n: Math.max(...poly.map(p => p[1])) } : viewBounds();
  const cands = Object.entries(SOURCES).filter(([, S]) => S.dl);
  const defIds = new Set([settings.base, ...settings.overlays].filter(id => SOURCES[id]?.dl));
  if (!defIds.size) defIds.add('bdtq');
  const DL_MAX = 120000;
  const count = (ids, cap) => tilesFor(ids, B, zoneLevels(ids, cap), poly, true);
  const est = (cap) => { const n = count([...defIds], cap); return [n, `≈ ${n.toLocaleString('fr-CA')} tuiles, ${Math.max(1, Math.round(n * 0.022))} Mo${n > DL_MAX ? ' — trop gros' : ''}`]; };
  const opts = []; let best = null;
  for (const cap of [null, 18, 17, 16, 15, 14, 13]) {
    const [n, txt] = est(cap), v = cap == null ? 'max' : String(cap);
    opts.push([v, (cap == null ? 'Détail maximal de chaque couche' : `Jusqu'au zoom ${cap}`) + ` (${txt})`]);
    if (best == null && n <= DL_MAX) best = v;
  }
  let vals = { z1: best || '13' };
  if (poly) { settings.lastPoly = poly; saveSettings(); }
  let r, ids, vec, levels, list;
  for (;;) {
    r = await form({ title: poly ? 'Télécharger le polygone' : 'Télécharger la zone affichée', html: `<p class="hint">Tous les niveaux sont téléchargés, du plus général jusqu'au détail choisi. ${poly ? 'Seules les tuiles qui touchent le polygone sont prises. Le polygone est gardé : tu peux le réutiliser depuis Fonds.' : 'Astuce : un polygone limite le nombre de tuiles.'}</p>`, fields: [
      { id: 'z1', label: 'Détail maximal à télécharger', type: 'select', options: opts, value: vals.z1 },
      { id: 'name', label: 'Nom de la zone', value: vals.name ?? 'Zone ' + new Date().toLocaleDateString('fr-CA') },
      ...cands.map(([id, S]) => ({ id: 'src_' + id, label: (S.mvt ? 'Fond : ' : 'Image : ') + S.name + ` (jusqu'au zoom ${S.dlMax ?? S.zmax})` + (S.noCors ? ' — bloqué par le serveur' : ''), type: 'check', value: vals['src_' + id] ?? defIds.has(id), disabled: S.noCors })),
      { id: 'vec_geod', label: 'Données interrogeables : points géodésiques', type: 'check', value: vals.vec_geod ?? settings.overlays.includes('geod') },
      { id: 'vec_cadastre', label: 'Données interrogeables : lots du cadastre', type: 'check', value: vals.vec_cadastre ?? settings.overlays.includes('cadastre') },
      { id: 'vec_role', label: 'Données interrogeables : évaluations foncières', type: 'check', value: vals.vec_role ?? settings.overlays.includes('cadastre') },
      { id: 'vec_bathy', label: 'Courbes de profondeur des lacs', type: 'check', value: vals.vec_bathy ?? settings.overlays.includes('bathy') },
      { id: 'vec_hydro', label: 'Noms des lacs et rivières', type: 'check', value: vals.vec_hydro ?? settings.overlays.includes('hydro') }],
      buttons: [{ label: 'Télécharger', value: 'ok', cls: 'pri', icon: 'download' }] });
    if (!r) return;
    vals = r.values;
    ids = cands.map(([id]) => id).filter(id => vals['src_' + id]);
    vec = ['geod', 'cadastre'].filter(id => vals['vec_' + id]);
    if (!ids.length && !vec.length && !vals.vec_role && !vals.vec_bathy && !vals.vec_hydro) { toast('Aucune source choisie'); continue; }
    levels = zoneLevels(ids, vals.z1 === 'max' ? null : +vals.z1);
    if (ids.includes('cadastre')) { ids.push('cadl'); levels.cadl = [16, 16]; }
    if (ids.includes('vplan')) { ids.push('vdem', 'aqrf'); levels.vdem = [3, 12]; levels.aqrf = [12, 12]; }
    list = tilesFor(ids, B, levels, poly);
    const nv = list.filter(t => t[0] === 'vplan').length;
    if (nv > VP_DL_MAX) { // OpenFreeMap : 3000 tuiles au plus par téléchargement
      await form({ title: 'Zone trop grande pour la carte de base', html: `<p>La carte de base demande ${nv.toLocaleString('fr-CA')} tuiles pour cette zone ; le service gratuit qui le fournit permet ${VP_DL_MAX.toLocaleString('fr-CA')} tuiles par téléchargement (environ 80 × 80 km).</p><p>Fais plusieurs zones plus petites (une à la fois), ou décoche la carte de base pour cette zone.</p>`, buttons: [{ label: 'Revenir', value: 'ok', cls: 'pri' }] });
      continue;
    }
    if (list.length > DL_MAX) {
      // trop gros : on revient au formulaire (le polygone est gardé) avec un détail qui passe
      let fit = null; for (const cap of [18, 17, 16, 15, 14, 13, 12, 11, 10]) { if (count(ids.filter(i => i !== 'cadl'), cap) <= DL_MAX) { fit = String(cap); break; } }
      if (fit && !opts.some(o => o[0] === fit)) opts.push([fit, `Jusqu'au zoom ${fit}`]);
      vals.z1 = fit || vals.z1;
      await form({ title: 'Zone trop grande pour ce détail', html: `<p>${list.length.toLocaleString('fr-CA')} tuiles (limite ${DL_MAX.toLocaleString('fr-CA')}). ${fit ? `J'ai choisi « jusqu'au zoom ${fit} », le plus détaillé qui passe pour ces couches.` : 'Décoche des couches ou réduis la zone.'} Ton polygone est conservé.</p>`, buttons: [{ label: 'Revenir au choix', value: 'ok', cls: 'pri' }] });
      continue;
    }
    if (list.length > 30000) {
      const c = await form({ title: `${list.length.toLocaleString('fr-CA')} tuiles (≈ ${Math.round(list.length * 0.022)} Mo)`, html: '<p>Le téléchargement peut prendre plusieurs minutes. Garde l\'app ouverte.</p>', buttons: [{ label: 'Continuer', value: 'ok', cls: 'pri' }, { label: 'Changer le détail', value: 'back' }] });
      if (!c) return; if (c.action === 'back') continue;
    }
    break;
  }
  if (ids.includes('vplan')) { try { await vplanTJ(); } catch { return toast('Carte de base : service injoignable, réessaie plus tard', 5000); } }
  if (vals.vec_hydro) hydroPrefetch(B).catch(() => {});
  if (vals.vec_bathy) bathyPrefetch(B).then(n => n && toast(`Courbes de profondeur gardées hors ligne (${n} tuiles)`)).catch(() => {});
  if (vals.vec_role) roleTilesFor([B.w, B.s, B.e, B.n]).then(rows => rows && toast(`Évaluations foncières gardées hors ligne : ${rows.length} unités`)).catch(() => {});
  $('sheet').classList.add('hidden');
  const zs = Object.values(levels);
  runDownload({ id: uid(), name: vals.name, ids, vecReq: vec, role: !!vals.vec_role, b: B, poly, levels, z0: zs.length ? Math.min(...zs.map(l => l[0])) : 0, z1: zs.length ? Math.max(...zs.map(l => l[1])) : 0, t: Date.now() }, list);
}
let dlAbort = false;
$('dlCancel').onclick = () => { dlAbort = true; };
async function runDownload(zone, list) {
  dlAbort = false; let done = 0, ok = 0, fail = 0, bytes = 0, blocked = new Set();
  $('dlPanel').classList.remove('hidden');
  const upd = () => { $('dlText').textContent = `« ${zone.name} » : ${done}/${list.length} tuiles · ${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo${fail ? ` · ${fail} échecs` : ''}`; $('dlBar').style.width = (100 * done / list.length) + '%'; };
  { // Plan topo : ses tuiles (4 à la fois) alternent avec les autres pour garder tous les téléchargements occupés
    const a = list.filter(t => t[0] === 'vplan'), b = list.filter(t => t[0] !== 'vplan');
    if (a.length && b.length) { list = []; const r = Math.max(1, Math.round(b.length / a.length)); let j = 0; for (const t of a) { list.push(t); for (let k = 0; k < r && j < b.length; k++) list.push(b[j++]); } while (j < b.length) list.push(b[j++]); }
  }
  let idx = 0, vpIn = 0, vpBytes = 0;
  const worker = async () => {
    while (idx < list.length && !dlAbort) {
      const [id, i, z, x, y] = list[idx++]; const k = tkey(id, i, z, x, y), vp = id === 'vplan';
      if (vp) { if (vpBytes > 50 * 1048576) { fail++; done++; continue; } while (vpIn >= 4) await new Promise(r => setTimeout(r, 25)); vpIn++; } // OpenFreeMap : 4 requêtes à la fois, 50 Mo
      try {
        const have = await dbGet('tiles', k);
        if (have) { ok++; bytes += have.blob.size; }
        else {
          if (SOURCES[id].vector) { const blob = textBlob(await fetchArcText(tileUrl(SOURCES[id], i, z, x, y))); await dbPut('tiles', { k, blob, t: Date.now() }); ok++; bytes += blob.size; }
          else if (SOURCES[id].combo) { const blob = await comboTile(SOURCES[id], z, x, y); await dbPut('tiles', { k, blob, t: Date.now() }); ok++; bytes += blob.size; }
          else {
            const res = await fetchTile(SOURCES[id], i, z, x, y);
            if (res.ok) { const blob = await res.blob(); await dbPut('tiles', { k, blob, t: Date.now() }); ok++; bytes += blob.size; if (vp) vpBytes += blob.size; } else fail++;
          }
        }
      } catch { fail++; blocked.add(id); }
      finally { if (vp) vpIn--; }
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
function fillSettings() {
  $('setDecl').value = settings.decl; $('setRot').checked = settings.rot;
  $('setLabels').checked = settings.labels; $('setCache').checked = settings.cache;
  $('setCompass').checked = settings.compass; $('setTrackBtn').checked = settings.trackBtn; $('setAwake').checked = settings.keepAwake; $('setCadWarn').checked = settings.cadWarn;
  // Mise à jour à la demande : compare avec la version publiée, installe et recharge
$('btnUpdate').onclick = async () => {
  const btn = $('btnUpdate'), info = $('updInfo');
  if (!navigator.onLine) { info.textContent = 'Hors ligne : connexion requise pour vérifier'; return; }
  btn.disabled = true; info.textContent = 'Vérification…';
  try {
    const t = await (await fetch('./sw.js?v=' + Date.now(), { cache: 'no-store' })).text();
    const latest = /APP_VERSION ([\w.]+)/.exec(t)?.[1];
    if (latest && latest === APP_VERSION) { info.textContent = `À jour (version ${APP_VERSION})`; btn.disabled = false; return; }
    info.textContent = latest ? `Installation de la version ${latest}…` : 'Installation de la dernière version…';
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.update().catch(() => {}); }
    // la page se recharge quand la nouvelle version prend le relais ; sinon on force après quelques secondes
    setTimeout(async () => {
      try { for (const k of await caches.keys()) if (k !== 'geopdf-data') await caches.delete(k); } catch {}
      location.reload();
    }, 6000);
  } catch (e) { info.textContent = 'Vérification impossible : ' + e.message; btn.disabled = false; }
};
document.querySelectorAll('.segc').forEach(g => g.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === (settings[g.dataset.set] || (g.dataset.set === 'theme' ? 'light' : 'dd')))));
  $('verInfo').textContent = 'Groma v' + APP_VERSION;
  $('updInfo').textContent = `Version installée : ${APP_VERSION}`;
  $('setStore').textContent = '…';
  (navigator.storage?.estimate ? navigator.storage.estimate() : Promise.resolve(null)).then(e => {
    $('setStore').textContent = e ? `${(e.usage / 1048576).toFixed(0)} Mo utilisés${e.quota ? ` sur ${(e.quota / 1073741824).toFixed(1).replace('.', ',')} Go disponibles` : ''} (cartes, zones hors ligne, éléments)` : 'Inconnu';
  }).catch(() => { $('setStore').textContent = 'Inconnu'; });
}
document.querySelectorAll('.segc').forEach(g => g.querySelectorAll('button').forEach(b => b.onclick = () => {
  const k = g.dataset.set; settings[k] = b.dataset.v; saveSettings(); fillSettings();
  if (k === 'theme') applyTheme(); else requestDraw();
}));
$('setCompass').onchange = (e) => { settings.compass = e.target.checked; saveSettings(); };
$('setTrackBtn').onchange = (e) => { settings.trackBtn = e.target.checked; saveSettings(); syncTrackUi(); };
$('setAwake').onchange = (e) => { settings.keepAwake = e.target.checked; saveSettings(); };
$('setCadWarn').onchange = (e) => { settings.cadWarn = e.target.checked; saveSettings(); };
$('setDecl').onchange = (e) => { settings.decl = parseFloat(String(e.target.value).replace(',', '.')) || 0; saveSettings(); };
$('setRot').onchange = (e) => { settings.rot = e.target.checked; saveSettings(); if (!settings.rot) animateRot(0); };
$('setLabels').onchange = (e) => { settings.labels = e.target.checked; saveSettings(); requestDraw(); };
$('setCache').onchange = (e) => { settings.cache = e.target.checked; saveSettings(); };

// ============================================================ Démarrage
if ('serviceWorker' in navigator) {
  // Mise à jour : la nouvelle version s'applique tout de suite (rechargement automatique), sauf pendant une trace ou un tracé
  let hadCtrl = !!navigator.serviceWorker.controller, reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadCtrl) { hadCtrl = true; return; }
    if (reloading) return;
    if (recording || edit || !$('modal').classList.contains('hidden')) { toast('Mise à jour prête : elle s\'appliquera au prochain lancement', 4000); return; }
    reloading = true; location.reload();
  });
  navigator.serviceWorker.register('./sw.js').then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(e => console.warn('SW', e));
}
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
loadData().then(renderList);
navigator.geolocation?.getCurrentPosition?.((p) => { lastFix = { lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy }; renderList(); }, () => {}, { maximumAge: 600000, timeout: 20000 });
window.__gpt = { t: { saveLayer, saveFeat, uid, defStyle, requestDraw, buildVectorMap, buildCustomMap, exportTileMapPdf, dbAll, openMapsSheet, applyView, get settings() { return settings; }, get feats() { return feats; }, get layers() { return layers; } }, identifyAt, view, get frame() { return frame; }, get feats() { return feats; }, get layers() { return layers; }, get settings() { return settings; }, w2s: (a, b) => w2s(a, b), s2w: (a, b) => s2w(a, b), centerPt, applyView, zoomRotAt, toGeoJSON, toKML, toGPX, toCSV, parseVector, extractGeoref };

// ============================================================ Cartes et hors ligne (bouton en haut à gauche)
function openMapsSheet() { $('mapsSheet').classList.remove('hidden'); fillMaps(); }
$('btnMaps').onclick = openMapsSheet;
$('btnCloseMaps').onclick = () => $('mapsSheet').classList.add('hidden');
$('mapsSheet').addEventListener('click', (e) => { if (e.target.id === 'mapsSheet') $('mapsSheet').classList.add('hidden'); });
async function fillMaps() {
  const el = $('mapsBody'); el.innerHTML = '';
  const onBase = frame?.type === 'base' && geoOK(), close = () => $('mapsSheet').classList.add('hidden');
  const sec = (ico, title, sub) => { const d = document.createElement('div'); d.className = 'msec'; d.innerHTML = `<div class="mhead">${icon(ico)}<div><b></b><small></small></div></div>`; d.querySelector('b').textContent = title; d.querySelector('small').textContent = sub; el.appendChild(d); return d; };
  const acts = (box, list) => { const r = document.createElement('div'); r.className = 'macts'; for (const [ic, lab, fn, pri] of list) { const b = document.createElement('button'); b.className = pri ? 'pri' : ''; b.innerHTML = `${icon(ic)}<span></span>`; b.querySelector('span').textContent = lab; b.disabled = !onBase; b.onclick = fn; r.appendChild(b); } box.appendChild(r); };
  // créer une carte
  const s1 = sec('map', 'Créer une carte', 'Gardée sur le téléphone, utilisable hors ligne, et exportable en PDF prêt à imprimer.');
  acts(s1, [['frame', 'Zone affichée', () => { close(); createMapDialog({ bounds: viewBounds() }); }, true],
    ['polygon', 'Tracer une zone', () => { close(); startEdit('mapzone'); toast('Place les sommets de la zone avec la croix, puis valide'); }],
    ...(settings.lastPoly ? [['polygon', 'Dernière zone', () => { close(); createMapDialog({ poly: settings.lastPoly }); }]] : [])]);
  if (!onBase) { const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'Ouvre la Carte de base pour créer une carte ou télécharger une zone.'; s1.appendChild(p); }
  const maps = (await dbAll('maps')).filter(m => m.kind === 'tiles').sort((a, b) => b.added - a.added);
  if (maps.length) {
    const ls = document.createElement('div'); ls.className = 'mlist';
    for (const m of maps) {
      const d = document.createElement('div'); d.className = 'mrow';
      d.innerHTML = `<div class="mth"></div><div class="t"><span></span><small>${m.vec ? 'Vectorielle' : 'Images'} · ${fmtMo(m.size || 0)} · ${new Date(m.added).toLocaleDateString('fr-CA')}</small></div><button class="o">Ouvrir</button><button class="p">${icon('doc')}PDF</button>`;
      d.querySelector('span').textContent = m.name; if (m.thumb) d.querySelector('.mth').style.backgroundImage = `url(${m.thumb})`;
      d.querySelector('.o').onclick = () => { close(); openTileMap(m); };
      d.querySelector('.p').onclick = () => { close(); exportTileMapPdf(m); };
      ls.appendChild(d);
    }
    s1.appendChild(ls);
  }
  // cartes 3D
  const s3 = sec('cube', 'Créer une carte 3D', 'Relief et arbres au LiDAR, lacs, chemins, saisons et ta position. Gardée sur le téléphone, utilisable hors ligne.');
  acts(s3, [['frame', 'Zone affichée', () => { close(); create3dDialog({ bounds: viewBounds() }); }, true],
    ['polygon', 'Tracer une zone', () => { close(); startEdit('zone3d'); toast('Place les sommets de la zone avec la croix, puis valide'); }],
    ...(settings.lastPoly ? [['polygon', 'Dernière zone', () => { close(); create3dDialog({ poly: settings.lastPoly }); }]] : [])]);
  await fill3d(s3, close);
  // zones hors ligne
  const s2 = sec('download', 'Zones hors ligne', 'Les fonds et couches de la zone sont gardés sur le téléphone pour fonctionner sans réseau.');
  acts(s2, [['frame', 'Zone affichée', () => { close(); downloadDialog(); }, true],
    ['polygon', 'Tracer une zone', () => { close(); startEdit('dlzone'); toast('Place les sommets de la zone avec la croix, puis valide'); }],
    ...(settings.lastPoly ? [['polygon', 'Dernière zone', () => { close(); downloadDialog({ poly: settings.lastPoly }); }]] : [])]);
  { const o = document.createElement('label'); o.className = 'opt';
    o.innerHTML = `<input type="checkbox" ${settings.showZones ? 'checked' : ''}><div class="d">Afficher les limites des zones sur la carte<small>Un contour par couche, avec ses niveaux de zoom</small></div>`;
    o.querySelector('input').onchange = (e) => { settings.showZones = e.target.checked; saveSettings(); requestDraw(); }; s2.appendChild(o); }
  const zones = (await dbAll('zones')).sort((a, b) => b.t - a.t);
  for (const z of zones) {
    const d = document.createElement('div'); d.className = 'feat'; d.style.paddingLeft = '0';
    d.innerHTML = `<div class="t"><span></span><small>${zoneDesc(z)}</small></div><button class="v">Voir</button><button class="ib x">${icon('trash')}</button>`;
    d.querySelector('span').textContent = z.name;
    d.querySelector('.v').onclick = () => { close(); fitBounds(z.b); showZone(z); };
    d.querySelector('.x').onclick = async () => { if (!(await confirmBox(`Supprimer la zone « ${z.name} » ?`))) return; await deleteZone(z); fillMaps(); };
    s2.appendChild(d);
  }
  const n = await dbCount('tiles');
  const p = document.createElement('p'); p.className = 'hint';
  p.innerHTML = `${n.toLocaleString('fr-CA')} tuiles stockées sur le téléphone. `;
  const clr = document.createElement('button'); clr.textContent = 'Tout vider'; clr.style.padding = '4px 10px';
  clr.onclick = async () => { if (!(await confirmBox('Supprimer toutes les tuiles, zones et données hors ligne ?', 'Vider'))) return; await dbClear('tiles'); await dbClear('zones'); zonesMem = []; await dbClear('vcache'); vcache = null; tcache.clear(); fillMaps(); requestDraw(); };
  p.appendChild(clr); s2.appendChild(p);
  const a = document.createElement('p'); a.className = 'hint';
  a.textContent = 'OpenStreetMap, OpenTopoMap et Esri ne permettent pas le téléchargement en masse : leurs vues consultées restent en cache. Les données du Québec (CC BY 4.0) et de RNCan (Licence du gouvernement ouvert) sont téléchargeables.';
  s2.appendChild(a);
}

// ============================================================ Cartes perso : pyramide de tuiles locale (+ export GeoPDF à la demande)
const WKT_3857 = 'PROJCS["WGS 84 / Pseudo-Mercator",GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Mercator_1SP"],PARAMETER["central_meridian",0],PARAMETER["scale_factor",1],PARAMETER["false_easting",0],PARAMETER["false_northing",0],UNIT["metre",1],AUTHORITY["EPSG","3857"]]';
const mercPx = (lon, lat, z) => { const n = 256 * 2 ** z, s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * D2R); return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
const pxLonLat = (x, y, z) => { const n = 256 * 2 ** z; return [(x / n) * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * R2D]; };
const CM_MAX_TILES = 60000;
const dbDelPrefix = (st, prefix) => tx(st, 'readwrite', s => s.delete(IDBKeyRange.bound(prefix, prefix + '￿')));

function registerCustomSource(m) {
  if (m.vec) { if (!vpStores.some(st => st.p === 'cm_' + m.id)) vpStores.push({ p: 'cm_' + m.id, B: m.B }); return; }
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
  const okSrc = Object.entries(SOURCES).filter(([, S]) => (S.dl || S.drawOn) && !S.noCors && !S.hidden);
  const baseDef = SOURCES[settings.base]?.dl ? settings.base : 'bdtq';
  const lat = (B.s + B.n) / 2;
  const zOpts = [];
  const natMax = Math.max(...okSrc.filter(([, S]) => S.kind === 'base').map(([, S]) => S.cmMax ?? S.zmax));
  for (let z = natMax; z >= 10; z--) {
    const n = cmTiles(B, poly, z).length, tot = Math.round(n * 1.34);
    if (tot > CM_MAX_TILES) continue;
    const res = 156543.034 * Math.cos(lat * D2R) / 2 ** z;
    zOpts.push([String(z), `${z === natMax ? 'Détail maximal · ' : ''}${res < 1 ? res.toFixed(2).replace('.', ',') : res.toFixed(1).replace('.', ',')} m/pixel · ${tot.toLocaleString('fr-CA')} tuiles · ≈ ${Math.max(1, Math.round(tot * 0.03))} Mo`]);
  }
  if (poly) { settings.lastPoly = poly; saveSettings(); }
  if (!zOpts.length) return toast('Zone trop grande : réduis-la ou trace un polygone plus petit', 4500);
  const r = await form({ title: 'Créer une carte', html: '<p class="hint">La carte est stockée sur le téléphone en tuiles (rapide à ouvrir, même très détaillée) et utilisable hors ligne. Tu peux l\'exporter en GeoPDF depuis la liste des cartes. Seules les sources dont la licence permet la copie sont proposées.</p><div id="cmVec" class="cmvec"></div>', onChange: (v, body) => cmVecInfo(v, body, B, poly), fields: [
    { id: 'name', label: 'Nom', value: 'Carte ' + new Date().toLocaleDateString('fr-CA') },
    { id: 'base', label: 'Fond', type: 'select', value: baseDef, options: [...okSrc.filter(([, S]) => S.kind === 'base').map(([id, S]) => [id, `${S.name} (détail natif z${S.cmMax ?? S.zmax})`]), ['', 'Aucun (blanc)']] },
    ...okSrc.filter(([, S]) => S.kind === 'overlay').map(([id, S]) => ({ id: 'ov_' + id, label: S.name, type: 'check', value: settings.overlays.includes(id) })),
    { id: 'feats', label: 'Inclure mes éléments visibles', type: 'check', value: true },
    { id: 'z', label: 'Détail (au-delà du détail natif du fond, l\'image est agrandie)', type: 'select', options: zOpts, value: zOpts[0][0] }],
    buttons: [{ label: 'Créer', value: 'ok', cls: 'pri', icon: 'check' }] });
  if (!r) return;
  const v = r.values;
  const srcs = [v.base, ...okSrc.filter(([id, S]) => S.kind === 'overlay' && v['ov_' + id]).map(([id]) => id)].filter(Boolean);
  if (v.base === 'vplan') return buildVectorMap({ name: v.name, B, poly, srcs: srcs.filter(id => id !== 'vplan'), withFeats: v.feats });
  try { await buildCustomMap({ name: v.name, B, poly, z: +v.z, srcs, withFeats: v.feats }); }
  catch (e) { console.error(e); busy(false); toast('Création impossible : ' + e.message, 5000); }
}
async function tileBitmap(id, i, z, x, y, hd = false) {
  const k = tkey(id, i, z, x, y) + (hd ? '@hd' : '');
  let blob = (await dbGet('tiles', k))?.blob;
  if (!blob) {
    if (!navigator.onLine || SOURCES[id].local) return null;
    if (SOURCES[id].combo) blob = await comboTile(SOURCES[id], z, x, y, hd).catch(() => null);
    else { const r = await fetchTile(SOURCES[id], i, z, x, y, hd); if (!r.ok) return null; blob = await r.blob(); }
    if (!blob) return null;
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
async function buildPyramid(sid, z, tiles, TS = 256) {
  let level = tiles.map(([x, y]) => [x, y]), zmin = z, bytes = 0;
  for (let zz = z - 1; zz >= Math.max(3, z - 10) && level.length > 1; zz--) {
    const parents = [...new Map(level.map(([x, y]) => [`${x >> 1}_${y >> 1}`, [x >> 1, y >> 1]])).values()];
    let n = 0;
    for (const [px, py] of parents) {
      // les 4 enfants assemblés à pleine résolution, puis réduits d'un coup (pas de liseré clair entre les tuiles)
      const big = document.createElement('canvas'); big.width = big.height = TS * 2; const bx = big.getContext('2d');
      let opaque = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const rec = await dbGet('tiles', `${sid}:0/${zz + 1}/${px * 2 + dx}/${py * 2 + dy}`);
        if (rec) { if (rec.blob.type === 'image/jpeg') opaque++; const bm = await createImageBitmap(rec.blob); bx.drawImage(bm, dx * TS, dy * TS, TS, TS); bm.close?.(); }
      }
      const c = document.createElement('canvas'); c.width = c.height = TS; const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(big, 0, 0, TS, TS); big.width = big.height = 1;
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
    const bm = await createImageBitmap(rec.blob); ctx.drawImage(bm, x * 256 - a[0], y * 256 - a[1], 256, 256); bm.close?.();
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
const CM_TS = 512; // tuiles des cartes perso en double résolution (nettes sur écran Retina)
// opt (impression) : TS taille en px, sty agrandissement des traits/textes vectoriels, zs zoom de style, labels:false (étiquettes du plan faites à part)
async function composeTile(srcs, z, x, y, poly, withFeats, cache, opt = {}) {
  const TS = opt.TS || CM_TS, sty = opt.sty || 1, c = document.createElement('canvas'); c.width = c.height = TS; const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, TS, TS); ctx.imageSmoothingQuality = 'high';
  let got = 0, want = 0;
  const ox = x * 256, oy = y * 256;
  const toPx = (lon, lat) => { const p = mercPx(lon, lat, z); return [p[0] - ox, p[1] - oy]; };
  const toPxS = sty === 1 ? toPx : (lon, lat) => { const p = mercPx(lon, lat, z); return [(p[0] - ox) / sty, (p[1] - oy) / sty]; }, U = TS / 256 * sty;
  const bmOf = async (id, i, zt, tx, ty, hd = false) => {
    const key = `${id}:${i}/${zt}/${tx}/${ty}${hd ? '@hd' : ''}`; let bm = cache.get(key);
    if (bm === undefined) { bm = await tileBitmap(id, i, zt, tx, ty, hd).catch(() => null); cache.set(key, bm); if (cache.size > 400) cache.delete(cache.keys().next().value); }
    return bm;
  };
  for (const id of srcs) {
    const S = SOURCES[id];
    if (S.mvt) { want++; ctx.save(); ctx.scale(TS / 256, TS / 256); if (await vplanDrawOn(ctx, z, x, y, toPx, { sty, zs: opt.zs, labels: opt.labels, seen: opt.seen }).catch(() => false)) got++; ctx.restore(); continue; }
    if (S.vector) {
      ctx.save(); ctx.scale(U, U);
      if (S.drawOn) { want++; if (await S.drawOn(ctx, z, x, y, toPxS)) got++; }
      else { const zv = Math.max(5, Math.min(11, z - 2)); want++; const t = await trqPreload(zv, x >> Math.max(0, z - zv), y >> Math.max(0, z - zv)); if (t.st === 'ok') got++; trqDrawOn(ctx, toPxS, z, x, y, x, y); }
      ctx.restore(); continue;
    }
    // services dynamiques (cadastre, géodésie) : une image 512 px rendue pour ce niveau, traits et textes plus marqués
    if (S.export && z >= S.zmin && z <= S.zmax) { want++; const bm = await bmOf(id, 0, z, x, y, true); if (bm) { got++; ctx.drawImage(bm, 0, 0, TS, TS); } continue; }
    // niveau source : un cran plus détaillé que la carte (2 × 2 tuiles) si la source le permet
    const zt = Math.min(z + Math.log2(TS / 256), S.printMax ?? S.zmax); if (zt < S.zmin) continue;
    for (let i = 0; i < nUrls(S); i++) {
      if (zt >= z) {
        const d = zt - z, n = 2 ** d, sz = TS / n;
        for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) { want++; const bm = await bmOf(id, i, zt, x * n + a, y * n + b); if (bm) { got++; ctx.drawImage(bm, 0, 0, bm.width, bm.height, a * sz, b * sz, sz, sz); } }
      } else {
        const dz = z - zt, k = 2 ** dz, px = x >> dz, py = y >> dz; want++;
        const bm = await bmOf(id, i, zt, px, py); if (!bm) continue; got++;
        const sub = bm.width / k, sx = (x - (px << dz)) * sub, sy = (y - (py << dz)) * sub;
        ctx.drawImage(bm, sx, sy, sub, sub, 0, 0, TS, TS);
      }
    }
  }
  ctx.save(); ctx.scale(U, U);
  if (srcs.includes('cadastre')) { try { await cadlDrawOn(ctx, z, x, y, toPxS); } catch (e) { console.warn(e); } }
  let edge = false;
  if (poly) {
    const n = 2 ** z; edge = !tileInsidePoly(x, y, n, poly);
    if (edge) {
      ctx.save(); ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath(); ctx.rect(0, 0, 256 / sty, 256 / sty);
      poly.forEach((p, i) => { const q = toPxS(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
      ctx.fill('evenodd'); ctx.restore();
    }
    ctx.beginPath(); poly.forEach((p, i) => { const q = toPxS(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); }); ctx.closePath();
    ctx.lineWidth = 2; ctx.strokeStyle = '#1f2328'; ctx.stroke();
  }
  if (withFeats) drawFeatsOn(ctx, toPxS, 256 / sty, 256 / sty);
  ctx.restore();
  return { canvas: c, got, want, edge };
}
async function buildCustomMap({ name, B, poly, z, srcs, withFeats }) {
  const id = uid(), sid = 'cm_' + id;
  const tiles = cmTiles(B, poly, z);
  busy(true, 'Création de la carte…');
  const cache = new Map(); let done = 0, got = 0, want = 0, bytes = 0;
  // Chaque niveau (jusqu'à 4 crans sous le détail max) est rendu pour son échelle : traits, symboles et étiquettes restent lisibles
  const zLow = Math.max(3, z - 4); let total = 0, zDone = z, lvTiles = tiles;
  for (let zz = z; zz >= zLow; zz--) total += cmTiles(B, poly, zz).length;
  for (let zz = z; zz >= zLow; zz--) {
    lvTiles = zz === z ? tiles : cmTiles(B, poly, zz); zDone = zz;
    const jobs = lvTiles.slice();
    const work = async () => { while (jobs.length) { const [x, y] = jobs.shift();
      const t = await composeTile(srcs, zz, x, y, poly, withFeats, cache); got += t.got; want += t.want;
      const blob = t.edge ? await toPng(t.canvas) : await toJpeg(t.canvas); bytes += blob.size;
      await dbPut('tiles', { k: `${sid}:0/${zz}/${x}/${y}`, blob, t: Date.now() });
      if (++done % 10 === 0) $('busyText').textContent = `Carte : ${done} / ${total} tuiles (zoom ${zz})…`; } };
    await Promise.all(Array.from({ length: 4 }, work));
    if (zz === z && want && !got) { await dbDelPrefix('tiles', sid + ':'); throw new Error('aucune tuile source disponible (hors ligne ou service bloqué)'); }
    if (lvTiles.length <= 1) break;
  }
  // niveaux plus généraux : réduction des tuiles
  const { zmin, bytes: pb } = await buildPyramid(sid, zDone, lvTiles, CM_TS); bytes += pb;
  const thumb = await tileMapThumb(sid, B, zmin, z);
  const meta = { id, v: 3, ts: CM_TS, name, kind: 'tiles', B, poly, zmin, zmax: z, srcs, withFeats, size: bytes, count: done, added: Date.now(), thumb,
    attr: [...new Set(srcs.map(s => SOURCES[s]?.attr))].join(' · '), geo: { crs: { name: 'Web Mercator (tuiles)' } } };
  await dbPut('maps', meta); registerCustomSource(meta);
  busy(false);
  const rr = await form({ title: 'Carte créée', html: `<p>« ${escapeHtml(name)} » : ${done.toLocaleString('fr-CA')} tuiles au zoom ${z}, ${(bytes / 1048576).toFixed(1).replace('.', ',')} Mo${want && got < want ? ` (${want - got} tuiles source manquantes)` : ''}. Elle est dans la liste de tes cartes, utilisable hors ligne.</p>`,
    buttons: [{ label: 'Ouvrir', value: 'open', cls: 'pri', icon: 'map' }, { label: 'Exporter en GeoPDF', value: 'share', icon: 'share' }] });
  if (rr?.action === 'open') { closeMap(); openTileMap(meta); }
  if (rr?.action === 'share') exportTileMapPdf(meta);
}
// Superpositions gardées avec une carte vectorielle (dans le cache commun, comme une zone hors ligne)
const VEC_OV_LEVELS = { libre: [5, 14], cadastre: [15, 16], moto: [6, 15], quad: [6, 15], geod: [11, 16], trq: [5, 11] };
function vecMapLists(B, poly, ovs) {
  const v = [], d = []; let o = [];
  for (let z = 3; z <= VP_MAXD; z++) { if (z === 13) continue; for (const [x, y] of cmTiles(B, poly, z)) v.push(['v', z, x, y]); }
  for (let z = 3; z <= VP_DEM_MAX; z++) { const set = new Set(); for (const [x, y] of cmTiles(B, poly, z)) for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) set.add(`${x + a}/${y + b}`); for (const k of set) { const [x, y] = k.split('/').map(Number); d.push(['d', z, x, y]); } }
  const ids = ovs.filter(id => VEC_OV_LEVELS[id]), lv = {}; for (const id of ids) lv[id] = VEC_OV_LEVELS[id];
  ids.push('aqrf'); lv.aqrf = [12, 12]; // chemins forestiers officiels (complètent le plan)
  if (ids.includes('cadastre')) { ids.push('cadl'); lv.cadl = [16, 16]; }
  if (ids.length) o = tilesFor(ids, B, lv, poly).map(t => ['o', ...t]);
  return { v, d, o };
}
const vecMapEst = (L) => L.v.length * 30e3 + L.d.length * 70e3 + L.o.reduce((t, x) => t + (x[1] === 'cadastre' ? 9e3 : x[1] === 'cadl' ? 4e3 : x[1] === 'aqrf' ? 60e3 : 2e3), 0);
function cmVecInfo(v, body, B, poly) {
  const vec = v.base === 'vplan', zf = body.querySelector('[data-id=z]'), box = body.querySelector('#cmVec'); if (zf) zf.style.display = vec ? 'none' : '';
  if (!box) return; if (!vec) { box.innerHTML = ''; return; }
  const ovs = Object.keys(v).filter(k => k.startsWith('ov_') && v[k]).map(k => k.slice(3)), L = vecMapLists(B, poly, ovs), est = vecMapEst(L);
  box.innerHTML = L.v.length > VP_DL_MAX
    ? `<b>Zone trop grande pour la carte de base</b> : ${L.v.length.toLocaleString('fr-CA')} tuiles, le service en permet ${VP_DL_MAX.toLocaleString('fr-CA')} (environ 80 × 80 km). Trace un polygone plus petit.`
    : `<b>Carte vectorielle ≈ ${fmtMo(est)}</b> · nette à tout zoom, hors ligne${ovs.some(id => VEC_OV_LEVELS[id]) ? ' (superpositions comprises)' : ''}. Le détail ne se choisit qu'à l'export PDF.`;
}
// Carte perso vectorielle (Plan topo) : on garde les données (z3–14 sans z13) et le relief (z3–12) de la zone, redessinés à chaque zoom
async function buildVectorMap({ name, B, poly, srcs, withFeats }) {
  try { await vplanTJ(); } catch { return toast('Carte de base : service injoignable, réessaie plus tard', 5000); }
  const id = uid(), sid = 'cm_' + id, L = vecMapLists(B, poly, srcs), nv = L.v.length;
  if (nv > VP_DL_MAX) return form({ title: 'Zone trop grande pour la carte de base', html: `<p>Cette zone demande ${nv.toLocaleString('fr-CA')} tuiles ; le service gratuit qui fournit la carte de base en permet ${VP_DL_MAX.toLocaleString('fr-CA')} par téléchargement (environ 80 × 80 km). Trace un polygone plus petit, ou fais plusieurs cartes.</p>`, buttons: [{ label: 'OK', value: 'ok', cls: 'pri' }] });
  const list = [];
  { const n = Math.max(L.v.length, L.d.length, L.o.length); for (let i = 0; i < n; i++) for (const a of [L.v, L.d, L.o]) if (i < a.length) list.push(a[i]); } // alterné : tous les serveurs travaillent
  if (srcs.includes('hydro')) hydroPrefetch(B).catch(() => {});
  if (srcs.includes('bathy')) bathyPrefetch(B).catch(() => {});
  const pg = progress('Création de la carte', `${name} · carte de base vectorielle`, 'map'); let done = 0, bytes = 0, fail = 0, idx = 0, vIn = 0;
  const work = async () => {
    while (idx < list.length && !pg.cancelled) {
      const item = list[idx++];
      if (item[0] === 'o') { // superposition : cache commun (clé habituelle), comme une zone hors ligne
        const [, oid, i, z, x, y] = item, S = SOURCES[oid], k = tkey(oid, i, z, x, y);
        try { if (!(await dbGet('tiles', k))) { let blob = null;
          if (S.vector) blob = textBlob(await fetchArcText(tileUrl(S, i, z, x, y))); else if (S.combo) blob = await comboTile(S, z, x, y); else { const r = await fetchTile(S, i, z, x, y); if (r.ok) blob = await r.blob(); }
          if (blob) { await dbPut('tiles', { k, blob, t: Date.now() }); bytes += blob.size; } } } catch {}
        done++; if (done % 6 === 0 || done === list.length) pg.set(done / list.length, `${done} / ${list.length} tuiles · ${fmtMo(bytes)}`); continue;
      }
      const [kind, z, x, y] = item, v = kind === 'v', k = `${sid}:${kind}/${z}/${x}/${y}`;
      if (v) { while (vIn >= 4) await new Promise(r => setTimeout(r, 20)); vIn++; } // OpenFreeMap : 4 requêtes à la fois
      try {
        let blob = (await dbGet('tiles', tkey(v ? 'vplan' : 'vdem', 0, z, x, y)).catch(() => null))?.blob; // déjà en cache : pas de réseau
        if (!blob) { const r = v ? await fetchTile(SOURCES.vplan, 0, z, x, y) : await fetch(tileUrl(SOURCES.vdem, 0, z, x, y), { mode: 'cors' }); if (r.ok) blob = await r.blob(); }
        if (blob) { await dbPut('tiles', { k, blob, t: Date.now() }); bytes += blob.size; } else fail++;
      } catch { fail++; } finally { if (v) vIn--; }
      done++; if (done % 6 === 0 || done === list.length) pg.set(done / list.length, `${done} / ${list.length} tuiles · ${fmtMo(bytes)}`);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  if (pg.cancelled) { pg.done(); await dbDelPrefix('tiles', sid + ':'); return toast('Création annulée'); }
  if (fail > (L.v.length + L.d.length) * 0.5) { pg.done(); await dbDelPrefix('tiles', sid + ':'); return toast('Création impossible : service injoignable (hors ligne ?)', 5000); }
  pg.indet('Aperçu…');
  const meta = { id, v: 4, vec: true, ts: CM_TS, name, kind: 'tiles', B, poly, zmin: 3, zmax: 17, srcs, withFeats, size: bytes, count: done, added: Date.now(),
    attr: [SOURCES.vplan.attr, ...srcs.map(s => SOURCES[s]?.attr)].filter(Boolean).join(' · '), geo: { crs: { name: 'Web Mercator (vectoriel)' } } };
  registerCustomSource(meta);
  meta.thumb = await vecMapThumb(meta).catch(() => '');
  await dbPut('maps', meta);
  const go = await pg.finish('Carte créée', `${fmtMo(bytes)} · nette à tout zoom, utilisable hors ligne${fail ? ` · ${fail} tuiles manquantes` : ''}`, 'Ouvrir', 'map');
  renderList?.();
  if (go) { closeMap(); openTileMap(meta); }
}
async function vecMapThumb(m) {
  let z = 16; while (z > 3) { const a = mercPx(m.B.w, m.B.n, z), b = mercPx(m.B.e, m.B.s, z); if (Math.max(b[0] - a[0], b[1] - a[1]) <= 320) break; z--; }
  const a = mercPx(m.B.w, m.B.n, z), b = mercPx(m.B.e, m.B.s, z), W = Math.max(1, Math.ceil(b[0] - a[0])), H = Math.max(1, Math.ceil(b[1] - a[1]));
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); const cache = new Map();
  for (let x = Math.floor(a[0] / 256); x <= Math.floor(b[0] / 256); x++) for (let y = Math.floor(a[1] / 256); y <= Math.floor(b[1] / 256); y++) {
    const t = await composeTile(['vplan'], z, x, y, m.poly, false, cache); ctx.drawImage(t.canvas, x * 256 - a[0], y * 256 - a[1], 256, 256);
  }
  const s = Math.min(1, 160 / Math.max(W, H)), t = document.createElement('canvas'); t.width = Math.max(1, Math.round(W * s)); t.height = Math.max(1, Math.round(H * s));
  t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.75);
}
async function openTileMap(m) {
  if (m.vec) { // carte vectorielle : le Plan topo dessiné en direct à partir des données gardées
    registerCustomSource(m); showMapView(m.name, true);
    cur = null; G = null; frame = mercFrame(); frame.baseOverride = 'vplan'; frame.tileMap = m; frame.extraOv = (m.srcs || []).filter(id => SOURCES[id]?.kind === 'overlay'); frameGen++;
    resize(); minZ = 2 ** (3 - 20); maxZ = 2 ** (21 - 20); fitBounds(m.B); startGps(); return;
  }
  if (!m.v || m.v < 2) await repairTileMap(m);
  registerCustomSource(m);
  showMapView(m.name, true);
  cur = null; G = null; frame = mercFrame(); frame.baseOverride = 'cm_' + m.id; frame.tileMap = m; frameGen++;
  resize();
  minZ = 2 ** (m.zmin - 2 - 20); maxZ = 2 ** (Math.min(m.zmax + 3, 22) - 20);
  fitBounds(m.B);
  startGps();
}
// Partage de plusieurs fichiers d'un coup (feuille de partage), sinon téléchargements successifs
async function shareFiles(files) {
  if (files.length === 1) return shareBlob(files[0].name, files[0]);
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  for (const f of files) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 8000); await new Promise(r => setTimeout(r, 500));
  }
}
function drawFeatsOn(ctx, toPx, W, H) {
  for (const pass of ['polygon', 'line']) for (const f of feats) {
    if (f.geom !== pass || !featVisible(f) || f.coords.length < 2) continue;
    const l = styleOf(f); ctx.beginPath(); f.coords.forEach((p, i) => { const q = toPx(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
    if (pass === 'polygon') { ctx.closePath(); ctx.globalAlpha = l.fill; ctx.fillStyle = l.color; ctx.fill(); ctx.globalAlpha = 1; }
    ctx.setLineDash(dashOf(l)); ctx.lineWidth = l.width; ctx.strokeStyle = l.color; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.font = '600 13px sans-serif';
  for (const f of feats) {
    if (f.geom !== 'point' || !featVisible(f)) continue;
    const l = styleOf(f), [x, y] = toPx(f.coords[0][0], f.coords[0][1]); if (x < -150 || y < -40 || x > W + 40 || y > H + 40) continue;
    drawSymbol(ctx, l.symbol, x, y, l.color, l.size);
    if (settings.labels) { const dy = l.symbol === 'pin' || l.symbol === 'flag' ? -16 : 4; ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.strokeText(f.name, x + 10, y + dy); ctx.fillStyle = '#111'; ctx.fillText(f.name, x + 10, y + dy); }
  }
}
// ============================================================ Impression : PDF soignés des cartes perso
// Deux façons : format papier (Lettre, Tabloïd, A4, A3) à une échelle standard, ou taille libre (toute la zone, détail au choix,
// feuillets si l'image est trop grosse). Mise en page : cadre gradué en degrés, cartouche (titre, échelle, nord), légende de ce qui
// est réellement dessiné. Traits et textes gardent la même taille imprimée à toutes les échelles (1 px écran = 1/96 po).
const PR_FMT = { letter: ['Lettre (8,5 × 11 po)', 612, 792], tabloid: ['Tabloïd (11 × 17 po)', 792, 1224], a4: ['A4', 595.28, 841.89], a3: ['A3', 841.89, 1190.55] };
const PR_SCALES = [500, 1000, 2000, 2500, 5000, 7500, 10000, 15000, 20000, 25000, 30000, 40000, 50000, 75000, 100000, 125000, 150000, 200000, 250000, 300000, 400000, 500000, 750000, 1000000, 1500000, 2000000, 3000000, 5000000];
const PR_DPI = 200, PR_M = 18, PR_T = 11, PR_IN = 0.0254; // résolution des cartes papier, marge, place des graduations (pt)
const prNum = (v) => Math.round(v).toLocaleString('fr-CA').replace(/\s/g, ' ');
const prScaleTxt = (s) => '1:' + prNum(s);
const prZIdeal = (S, lat) => Math.log2((156543.034 * Math.cos(lat * D2R) * 96) / (S * PR_IN)); // zoom écran équivalent à l'échelle S
const prImagery = (m) => !m.vec && ['esri', 'orthoqc'].includes(m.srcs?.[0]);

// ---- Mise en page : la carte occupe presque toute la page ; bandeau discret en bas (titre · légende · échelle et nord)
const prBand = (big, w = 0) => ({ h0: big ? 64 : 58, max: big ? 118 : 98, TW: (big ? 186 : 136) * (w > 700 ? 1.3 : 1), RW: big ? 132 : 106 });
function prPaperLayout(fmt, ori, hb) {
  const [, a, b] = PR_FMT[fmt], land = ori === 'land', pw = land ? b : a, ph = land ? a : b, big = fmt === 'tabloid' || fmt === 'a3', m = PR_M, t = PR_T, h = hb || prBand(big).h0;
  return { pw, ph, big, frame: { x: m + t, y: m + h + 5 + t, w: pw - 2 * (m + t), h: ph - 2 * (m + t) - h - 5 }, panel: { x: m, y: m, w: pw - 2 * m, h } };
}
function prFit(B, fr) { // échelle à laquelle toute la zone entre dans le cadre
  const a = mercM(B.w, B.s), b = mercM(B.e, B.n), k = Math.cos(((B.s + B.n) / 2) * D2R);
  return Math.max(((b[0] - a[0]) * k) / ((fr.w / 72) * PR_IN), ((b[1] - a[1]) * k) / ((fr.h / 72) * PR_IN)) * 1.04;
}
function prPaperChoice(m, fmt, ori) { // orientation retenue, échelle « zone entière », échelles proposées
  const oris = ori === 'auto' ? ['port', 'land'] : [ori];
  let best = null; for (const o of oris) { const L = prPaperLayout(fmt, o), f = prFit(m.B, L.frame); if (!best || f < best.fit) best = { ori: o, L, fit: f }; }
  const lat = (m.B.s + m.B.n) / 2, i0 = PR_SCALES.findIndex(s => s >= best.fit), iF = i0 < 0 ? PR_SCALES.length - 1 : i0, fitS = PR_SCALES[iF], opts = [];
  for (let i = Math.max(0, iF - 3); i <= Math.min(PR_SCALES.length - 1, iF + 2); i++) {
    const s = PR_SCALES[i], zI = prZIdeal(s, lat);
    if (!m.vec && zI > m.zmax + 0.6) continue; // carte en images : pas plus détaillé que ce qu'elle contient
    if (m.vec && zI > 18.5) continue;
    opts.push([String(s), prScaleTxt(s) + (s === fitS ? ' · zone entière' : s < fitS ? ' · plus détaillé (zone en partie)' : ' · plus de contexte')]);
  }
  if (!opts.length) opts.push([String(fitS), prScaleTxt(fitS) + ' · zone entière']);
  return { ...best, fitS, opts };
}

// ---- Paramètres de rendu d'une image (px) : zoom des tuiles, taille réelle d'une tuile, origine
function prSpecPaper(m, L, S) {
  const fr = L.frame, lat = (m.B.s + m.B.n) / 2, lon = (m.B.w + m.B.e) / 2, zI = prZIdeal(S, lat), W = Math.round((fr.w / 72) * PR_DPI), H = Math.round((fr.h / 72) * PR_DPI), u = PR_DPI / 96;
  let sp;
  if (m.vec) { const zi = Math.min(18, Math.max(3, Math.ceil(zI - 1e-6))), sty = 2 ** (zi - zI), TSf = (256 * u) / sty; sp = { vec: true, zi, sty, zs: zI, TS: Math.ceil(TSf), k: TSf / 256 }; }
  else { const zi = Math.max(m.zmin, Math.min(m.zmax, Math.ceil(zI - 0.15))); sp = { vec: false, zi, k: 2 ** (zI - zi) * u, zs: zI }; }
  const c = mercPx(lon, lat, sp.zi);
  return { ...sp, ox: c[0] * sp.k - W / 2, oy: c[1] * sp.k - H / 2, W, H, dpi: PR_DPI, u };
}
function prSpecFree(m, z) { // toute la zone au niveau z (cartes vectorielles : traits comme à l'écran à ce zoom ; 2 px par px écran)
  const k = m.vec ? 2 : (m.ts || 256) / 256, a = mercPx(m.B.w, m.B.n, z), b = mercPx(m.B.e, m.B.s, z);
  return { vec: !!m.vec, zi: z, sty: 1, zs: z, TS: 512, k, ox: a[0] * k, oy: a[1] * k, W: Math.ceil((b[0] - a[0]) * k), H: Math.ceil((b[1] - a[1]) * k), dpi: 96 * k, u: k };
}
const prSub = (sp, X0, Y0, W, H) => ({ ...sp, ox: sp.ox + X0, oy: sp.oy + Y0, W, H });
function prBounds(sp) { const [w, n] = pxLonLat(sp.ox / sp.k, sp.oy / sp.k, sp.zi), [e, s] = pxLonLat((sp.ox + sp.W) / sp.k, (sp.oy + sp.H) / sp.k, sp.zi); return { w, e, n, s }; }

// ---- Rendu d'une partie de l'image (X0, Y0 en px depuis l'origine)
async function prRender(m, sp, X0, Y0, bw, bh, cache, tick) {
  const c = document.createElement('canvas'); c.width = bw; c.height = bh; const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, bw, bh); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const ax = sp.ox + X0, ay = sp.oy + Y0, k = sp.k, T = 256 * k;
  const toPx = (lon, lat) => { const p = mercPx(lon, lat, sp.zi); return [p[0] * k - ax, p[1] * k - ay]; };
  const x0 = Math.floor(ax / T), x1 = Math.floor((ax + bw - 1) / T), y0 = Math.floor(ay / T), y1 = Math.floor((ay + bh - 1) / T);
  const srcs = m.vec ? ['vplan', ...(m.srcs || [])] : null;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    tick?.();
    const dx = x * T - ax, dy = y * T - ay;
    if (srcs) { const t = await composeTile(srcs, sp.zi, x, y, null, false, cache, { TS: sp.TS, sty: sp.sty, zs: sp.zs, labels: false, seen: sp.seen }); ctx.drawImage(t.canvas, dx, dy, T + 0.6, T + 0.6); t.canvas.width = 1; }
    else { const rec = await dbGet('tiles', `cm_${m.id}:0/${sp.zi}/${x}/${y}`); if (rec) { const bm = await createImageBitmap(rec.blob); ctx.drawImage(bm, dx, dy, T + 0.6, T + 0.6); bm.close?.(); } }
  }
  const u = sp.u;
  if (srcs) { // étiquettes du plan : une seule passe pour toute l'image (pas de doublons aux joints)
    const zd = Math.min(sp.zi, VP_MAXD), d0 = sp.zi - zd, set = new Map();
    for (let x = x0 - 1; x <= x1 + 1; x++) for (let y = y0 - 1; y <= y1 + 1; y++) set.set(`${x >> d0}/${y >> d0}`, [x >> d0, y >> d0]);
    await vplanLabelsOn(ctx, zd, [...set.values()], toPx, u, sp.zs, [4, 4, bw - 4, bh - 4], (m.srcs || []).includes('hydro') ? 'all' : false);
  }
  ctx.save(); ctx.scale(u, u); const tu = (lon, lat) => { const p = toPx(lon, lat); return [p[0] / u, p[1] / u]; };
  const ring = m.poly || [[m.B.w, m.B.n], [m.B.e, m.B.n], [m.B.e, m.B.s], [m.B.w, m.B.s]];
  const path = () => ring.forEach((p, i) => { const q = tu(p[0], p[1]); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); });
  ctx.beginPath(); ctx.rect(-20, -20, bw / u + 40, bh / u + 40); path(); ctx.closePath(); ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.fill('evenodd'); // hors zone : voile clair
  if (m.poly) { ctx.beginPath(); path(); ctx.closePath(); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(31,35,40,.8)'; ctx.setLineDash([6, 3]); ctx.stroke(); ctx.setLineDash([]); }
  if (m.vec && m.withFeats) drawFeatsOn(ctx, tu, bw / u, bh / u);
  ctx.restore();
  return c;
}
// Image complète d'une page, en blocs si elle est très grande ; renvoie la liste des JPEG placés
async function prImages(m, sp, pg, base, span) {
  const out = [], cache = new Map(), BL = sp.W * sp.H <= 16e6 && Math.max(sp.W, sp.H) <= 8192 ? Math.max(sp.W, sp.H) : 2048;
  const T = 256 * sp.k, nT = Math.max(1, Math.ceil(sp.W / T + 1) * Math.ceil(sp.H / T + 1)); let n = 0;
  for (let Y0 = 0; Y0 < sp.H; Y0 += BL) for (let X0 = 0; X0 < sp.W; X0 += BL) {
    const bw = Math.min(BL, sp.W - X0), bh = Math.min(BL, sp.H - Y0);
    const c = await prRender(m, sp, X0, Y0, bw, bh, cache, () => { if (pg.cancelled) throw new DOMException('Annulé', 'AbortError'); n++; pg.set(base + span * Math.min(0.97, n / nT), 'Dessin de la carte…'); });
    sp.deco?.(c.getContext('2d'), X0, Y0);
    out.push({ X0, Y0, bw, bh, jpg: await (await toJpeg(c, 0.92)).arrayBuffer() }); c.width = c.height = 1;
  }
  return out;
}

// ---- Légende : ce qui est réellement dessiné (plan, superpositions, mes éléments)
const PR_SW = [26, 12]; // échantillon (pt)
async function prSwatch(doc, draw) {
  const K = 4, W = PR_SW[0] * K, H = PR_SW[1] * K, c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d');
  draw(ctx, W, H, K * 0.75); // q : px par px écran (1 px écran = 0,75 pt)
  return doc.embedPng(await (await toPng(c)).arrayBuffer());
}
const prLine = (ctx, W, H, w, col, dash, cap = 'round') => { ctx.beginPath(); ctx.moveTo(W * 0.06, H * 0.66); ctx.bezierCurveTo(W * 0.38, H * 0.82, W * 0.6, H * 0.18, W * 0.94, H * 0.36);
  ctx.lineWidth = w; ctx.strokeStyle = col; ctx.setLineDash(dash || []); ctx.lineCap = cap; ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]); };
const prBox = (ctx, W, H, q, fill, stroke, sw = 1) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(1, 1, W - 2, H - 2, 2.5 * q) : ctx.rect(1, 1, W - 2, H - 2); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.lineWidth = sw * q; ctx.strokeStyle = stroke; ctx.stroke(); } };
const prPaper = (ctx, W, H, q) => prBox(ctx, W, H, q, '#f7f6f2', 'rgba(0,0,0,.12)', 0.8);
let prArcLeg = new Map();
async function prArcLegend(url) { // symboles d'un service ArcGIS (gardés pour le hors-ligne)
  if (prArcLeg.has(url)) return prArcLeg.get(url);
  let j = null; const k = 'legend:' + url;
  try { const rec = await dbGet('tiles', k); if (rec) j = JSON.parse(await rec.blob.text()); } catch {}
  if (!j && navigator.onLine) { try { const t = await fetchArcText(url + '/legend?f=json'); j = JSON.parse(t); if (j.layers) dbPut('tiles', { k, blob: textBlob(t), t: Date.now() }).catch(() => {}); } catch {} }
  prArcLeg.set(url, j); return j;
}
async function prLegendItems(doc, m, sp, seenV, seenO, dry = false) {
  const items = [], add = async (label, draw, head) => items.push({ label, head: !!head, img: draw && !dry ? await prSwatch(doc, draw) : null, sw: !!draw });
  const baseItems = async () => { if (m.vec && seenV) for (const [k, l] of vpLegendKeys(seenV)) await add(l, (ctx, W, H, q) => vpLegendSwatch(ctx, k, W, H, q, seenV.zs ?? sp.zs)); };
  const ovItems = async () => {
  const ovs = m.vec ? (m.srcs || []) : (m.srcs || []).slice(1);
  if (!m.vec && SOURCES[m.srcs?.[0]]) await add('Fond : ' + SOURCES[m.srcs[0]].name, null);
  for (const id of ovs) {
    const S = SOURCES[id]; if (!S) continue;
    if (id === 'libre') await add('Territoire libre (approx.)', (ctx, W, H, q) => { prPaper(ctx, W, H, q); prBox(ctx, W, H, q, 'rgba(46,160,67,.25)', 'rgba(34,125,45,.85)', 1.8); });
    else if (id === 'trq' && !seenO?.trq?.size) await add('Zec, réserve faunique, parc', (ctx, W, H, q) => { prPaper(ctx, W, H, q); ctx.globalAlpha = 0.12; prBox(ctx, W, H, q, '#6a1b9a'); ctx.globalAlpha = 1; prBox(ctx, W, H, q, null, '#6a1b9a', 2); });
    else if (id === 'trq') { const ls = [...seenO.trq]; for (const l of ls) { const t = TRQ_TYPES[l]; if (t) await add(t[0], (ctx, W, H, q) => { prPaper(ctx, W, H, q); ctx.globalAlpha = 0.14; prBox(ctx, W, H, q, t[1]); ctx.globalAlpha = 1; prBox(ctx, W, H, q, null, t[1], 2); }); } }
    else if (id === 'cadastre') await add('Lot (cadastre)', (ctx, W, H, q) => { prPaper(ctx, W, H, q); ctx.strokeStyle = '#c62828'; ctx.lineWidth = 1.1 * q; ctx.beginPath(); ctx.moveTo(W * 0.36, 2); ctx.lineTo(W * 0.4, H - 2); ctx.moveTo(W * 0.68, 2); ctx.lineTo(W * 0.64, H - 2); ctx.moveTo(2, H * 0.55); ctx.lineTo(W - 2, H * 0.48); ctx.stroke(); });
    else if (id === 'moto' || id === 'quad') {
      await add(id === 'moto' ? 'Motoneige (FCMQ)' : 'Quad (FQCQ)', null, true);
      const dash = id === 'quad' ? (q) => [5 * q, 3 * q] : () => null;
      for (const [lab, w, col] of [[id === 'moto' ? 'Trans-Québec' : 'Provincial', 3.2, 'rgb(0,77,168)'], ['Régional', 2, 'rgb(61,123,95)'], ['Local', 1.6, 'rgb(255,140,0)']])
        await add(lab, (ctx, W, H, q) => { prPaper(ctx, W, H, q); prLine(ctx, W, H, (w + 1.6) * q * 1.33, 'rgba(255,255,255,.85)'); prLine(ctx, W, H, w * q * 1.33, col, dash(q), id === 'quad' ? 'butt' : 'round'); });
    }
    else if (id === 'geod') {
      const j = await prArcLegend(GEOD_URL), seen = new Set(); let n = 0;
      for (const L of j?.layers || []) for (const e of L.legend || []) { const lab = e.label || L.layerName; if (!e.imageData || seen.has(lab) || n >= 5) continue; seen.add(lab); n++;
        if (dry) { items.push({ label: lab, sw: true }); continue; }
        try { const img = await doc.embedPng(Uint8Array.from(atob(e.imageData), ch => ch.charCodeAt(0))); items.push({ label: lab, img, icon: true, sw: true }); } catch {} }
      if (!n) await add('Point géodésique', (ctx, W, H, q) => { prPaper(ctx, W, H, q); ctx.beginPath(); ctx.moveTo(W / 2, H * 0.18); ctx.lineTo(W / 2 + 5 * q, H * 0.82); ctx.lineTo(W / 2 - 5 * q, H * 0.82); ctx.closePath(); ctx.fillStyle = '#2e7d32'; ctx.fill(); ctx.lineWidth = q; ctx.strokeStyle = '#fff'; ctx.stroke(); });
    }
    else if (id === 'hydro') { if (!seenO || seenO.hydro) await add('Toponyme (eau)', (ctx, W, H, q) => { prPaper(ctx, W, H, q); ctx.font = `italic 600 ${8.5 * q}px sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 2.4 * q; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText('Lac', W / 2, H / 2); ctx.fillStyle = 'rgba(25,86,160,.95)'; ctx.fillText('Lac', W / 2, H / 2); }); }
    else if (id === 'bathy') { if (!seenO || seenO.bathy) await add('Isobathe (lac)', (ctx, W, H, q) => { prBox(ctx, W, H, q, VPC.water, VPC.shore); for (const [dy, maj] of [[0.32, true], [0.7, false]]) { ctx.beginPath(); ctx.moveTo(W * 0.08, H * dy); ctx.bezierCurveTo(W * 0.4, H * (dy + 0.2), W * 0.6, H * (dy - 0.2), W * 0.92, H * dy); ctx.lineWidth = (maj ? 1.4 : 0.9) * q; ctx.strokeStyle = maj ? 'rgba(13,71,161,.8)' : 'rgba(30,136,229,.6)'; ctx.stroke(); } }); }
    else await add(S.name, (ctx, W, H, q) => { prPaper(ctx, W, H, q); prLine(ctx, W, H, 2 * q, S.zc || '#555'); });
  }
  };
  const featItems = async () => {
  // mes éléments (visibles dans le cadre)
  if (m.withFeats) {
    const B = prBounds(sp), inB = (f) => f.coords.some(p => p[0] >= B.w && p[0] <= B.e && p[1] >= B.s && p[1] <= B.n);
    const groups = new Map();
    for (const f of feats) { if (!featVisible(f) || !f.coords?.length || !inB(f)) continue; const l = styleOf(f), kd = kindOf(f);
      const key = `${f.groupId || ''}|${kd}|${l.color}|${l.symbol || ''}|${l.width || ''}|${l.dash || ''}`; const g = groups.get(key); if (g) g.n++; else groups.set(key, { f, l, kd, n: 1 }); }
    if (groups.size) {
      await add('Mes éléments', null, true);
      const KN = { point: 'Points', line: 'Lignes', polygon: 'Polygones', track: 'Traces' };
      for (const { f, l, kd, n } of [...groups.values()].slice(0, 14)) {
        const g = groupOf(f), multi = [...groups.values()].filter(v => (v.f.groupId || '') === (f.groupId || '')).length > 1;
        const label = n === 1 && (multi || !g) ? f.name || KN[kd] : g ? g.name + (multi ? ` (${KN[kd].toLowerCase()})` : '') : KN[kd];
        await add(label, (ctx, W, H, q) => { prPaper(ctx, W, H, q);
          if (f.geom === 'point') drawSymbol(ctx, l.symbol, W / 2, l.symbol === 'pin' || l.symbol === 'flag' ? H * 0.86 : H / 2, l.color, q * 0.5 * (l.size || 1));
          else if (f.geom === 'line') prLine(ctx, W, H, Math.min(H * 0.4, (l.width || 3) * q * 0.75), l.color, dashOf(l).map(v => v * q * 0.75));
          else { ctx.globalAlpha = l.fill ?? 0.3; prBox(ctx, W, H, q, l.color); ctx.globalAlpha = 1; prBox(ctx, W, H, q, null, l.color, Math.min(2.5, (l.width || 2) * 0.6)); } });
      }
    }
  }
  };
  await featItems(); await ovItems(); await baseItems(); // priorité : mes éléments, superpositions, puis le plan
  return items;
}

// ---- Dessin PDF : textes sûrs (jeu de caractères des polices standard), retour à la ligne
function prFonts(F) {
  let cs = null; try { cs = new Set(F.r.getCharacterSet()); } catch {}
  const rep = { '\u2032': "'", '\u2033': '"', '\u2019': "'", '\u2018': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u2248': '~', '\u202f': ' ', '\u2009': ' ', '\u2026': '...', '\u2212': '-' };
  F.safe = (t) => [...String(t ?? '')].map(ch => rep[ch] ?? ch).join('').split('').filter(ch => (cs ? cs.has(ch.codePointAt(0)) : ch.charCodeAt(0) <= 255) || ch === ' ').join('');
  F.wrap = (t, f, size, w, max = 3) => { const words = F.safe(t).split(/\s+/).filter(Boolean), lines = []; let cur = '';
    for (const wd of words) { const tr = cur ? cur + ' ' + wd : wd; if (f.widthOfTextAtSize(tr, size) <= w || !cur) cur = tr; else { lines.push(cur); cur = wd; } }
    if (cur) lines.push(cur); if (lines.length > max) { lines.length = max; let l = lines[max - 1]; while (l && f.widthOfTextAtSize(l + '...', size) > w) l = l.slice(0, -1); lines[max - 1] = l + '...'; } return lines; };
  F.fit = (t, f, size, w) => { let s = F.safe(t); if (f.widthOfTextAtSize(s, size) <= w) return s; while (s && f.widthOfTextAtSize(s + '...', size) > w) s = s.slice(0, -1); return s + '...'; };
  return F;
}
const PR_INK = () => PDFLib.rgb(0.11, 0.13, 0.15), PR_GREY = () => PDFLib.rgb(0.42, 0.45, 0.5), PR_RULE = () => PDFLib.rgb(0.78, 0.8, 0.83);
function prDms(v, lat, step) {
  const h = lat ? (v >= 0 ? 'N' : 'S') : v >= 0 ? 'E' : 'O'; const a = Math.abs(v) + 1e-9; let d = Math.floor(a), mi = Math.floor((a - d) * 60), s = Math.round(((a - d) * 60 - mi) * 60);
  if (s === 60) { s = 0; mi++; } if (mi === 60) { mi = 0; d++; }
  return step < 1 / 60 - 1e-9 ? `${d}°${String(mi).padStart(2, '0')}'${String(s).padStart(2, '0')}"${h}` : step < 1 ? `${d}°${String(mi).padStart(2, '0')}'${h}` : `${d}°${h}`;
}
// Cadre : image, grille (degrés), graduations et coordonnées, double filet
function prFrame(page, F, fr, B, grid, light) {
  const { rgb, degrees } = PDFLib, a = mercM(B.w, B.s), b = mercM(B.e, B.n);
  const X = (lon) => fr.x + ((mercM(lon, B.s)[0] - a[0]) / (b[0] - a[0])) * fr.w, Y = (lat) => fr.y + ((mercM(B.w, lat)[1] - a[1]) / (b[1] - a[1])) * fr.h;
  const span = Math.max(B.e - B.w, B.n - B.s), steps = [1 / 240, 1 / 120, 1 / 60, 2 / 60, 5 / 60, 10 / 60, 15 / 60, 0.5, 1, 2, 5, 10];
  const want = Math.max(3, Math.round(Math.max(fr.w, fr.h) / 150)), step = steps.find(s => span / s <= want) || 10;
  const lons = [], lats = []; for (let v = Math.ceil(B.w / step) * step; v <= B.e + 1e-9; v += step) lons.push(v); for (let v = Math.ceil(B.s / step) * step; v <= B.n + 1e-9; v += step) lats.push(v);
  const ink = rgb(0.13, 0.14, 0.16);
  for (const lon of lons) { const x = X(lon); if (x < fr.x + 2 || x > fr.x + fr.w - 2) continue;
    if (grid) page.drawLine({ start: { x, y: fr.y }, end: { x, y: fr.y + fr.h }, thickness: 0.35, color: light ? rgb(1, 1, 1) : ink, opacity: light ? 0.55 : 0.28 });
    for (const [y0, y1] of [[fr.y, fr.y - 3.5], [fr.y + fr.h, fr.y + fr.h + 3.5]]) page.drawLine({ start: { x, y: y0 }, end: { x, y: y1 }, thickness: 0.5, color: ink });
    if (x < fr.x + 16 || x > fr.x + fr.w - 16) continue; const t = F.safe(prDms(lon, false, step)), w = F.r.widthOfTextAtSize(t, 5.8);
    page.drawText(t, { x: x - w / 2, y: fr.y + fr.h + 5, size: 5.8, font: F.r, color: PR_GREY() }); page.drawText(t, { x: x - w / 2, y: fr.y - 9.5, size: 5.8, font: F.r, color: PR_GREY() }); }
  for (const lat of lats) { const y = Y(lat); if (y < fr.y + 2 || y > fr.y + fr.h - 2) continue;
    if (grid) page.drawLine({ start: { x: fr.x, y }, end: { x: fr.x + fr.w, y }, thickness: 0.35, color: light ? rgb(1, 1, 1) : ink, opacity: light ? 0.55 : 0.28 });
    for (const [x0, x1] of [[fr.x, fr.x - 3.5], [fr.x + fr.w, fr.x + fr.w + 3.5]]) page.drawLine({ start: { x: x0, y }, end: { x: x1, y }, thickness: 0.5, color: ink });
    if (y < fr.y + 16 || y > fr.y + fr.h - 16) continue; const t = F.safe(prDms(lat, true, step)), w = F.r.widthOfTextAtSize(t, 5.8);
    page.drawText(t, { x: fr.x - 5, y: y - w / 2, size: 5.8, font: F.r, color: PR_GREY(), rotate: degrees(90) }); page.drawText(t, { x: fr.x + fr.w + 9.5, y: y - w / 2, size: 5.8, font: F.r, color: PR_GREY(), rotate: degrees(90) }); }
  page.drawRectangle({ x: fr.x, y: fr.y, width: fr.w, height: fr.h, borderColor: ink, borderWidth: 0.9 });
  page.drawRectangle({ x: fr.x - PR_T + 1.5, y: fr.y - PR_T + 1.5, width: fr.w + 2 * PR_T - 3, height: fr.h + 2 * PR_T - 3, borderColor: rgb(0.55, 0.57, 0.6), borderWidth: 0.4 });
}
function prNorth(page, x, y, h) { // flèche du nord (pointe en haut à x,y), moitié pleine / moitié claire
  const { rgb } = PDFLib, w = h * 0.36;
  page.drawSvgPath(`M 0 0 L ${-w / 2} ${h} L 0 ${h * 0.78} Z`, { x, y, color: rgb(0.11, 0.13, 0.15) });
  page.drawSvgPath(`M 0 0 L ${w / 2} ${h} L 0 ${h * 0.78} Z`, { x, y, color: rgb(1, 1, 1), borderColor: rgb(0.11, 0.13, 0.15), borderWidth: 0.6 });
}
function prScaleBar(page, F, x, y, maxW, mPerPt) { // barre graphique à 4 segments ; renvoie sa largeur
  const { rgb } = PDFLib, nice = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10000, 20000, 25000, 50000, 100000, 200000, 250000, 500000];
  let L = nice[0]; for (const v of nice) if (v / mPerPt <= maxW) L = v;
  const w = L / mPerPt, seg = w / 4, fmt = (v) => (L >= 2000 ? (v / 1000).toLocaleString('fr-CA') : prNum(v)), unit = L >= 2000 ? 'km' : 'm';
  for (let i = 0; i < 4; i++) page.drawRectangle({ x: x + i * seg, y, width: seg, height: 3.6, color: i % 2 ? rgb(1, 1, 1) : rgb(0.11, 0.13, 0.15), borderColor: rgb(0.11, 0.13, 0.15), borderWidth: 0.5 });
  for (const [v, xx] of [[0, x], [L / 2, x + w / 2], [L, x + w]]) { const t = F.safe(fmt(v) + (v === L ? ' ' + unit : '')), tw = F.r.widthOfTextAtSize(t, 6.2); page.drawText(t, { x: v === L ? xx - tw / 2 + (unit.length * 1.6) : xx - tw / 2, y: y - 8.5, size: 6.2, font: F.r, color: PR_INK() }); }
  return w;
}
// Légende du bandeau : colonnes remplies de haut en bas, taille la plus lisible qui tient
const PR_LT = [{ rh: 9.4, ts: 6.1, sw: 16, sh: 7.2, cw: 94 }, { rh: 8.5, ts: 5.6, sw: 14.5, sh: 6.6, cw: 84 }];
const prCells = (items, rows) => { const c = []; for (const it of items) { if (it.head && c.length % rows === rows - 1) c.push(null); c.push(it); } return c; };
function prLegendFit(items, w, h) {
  for (const t of PR_LT) { const nc = Math.max(1, Math.floor((w + 8) / (t.cw + 8))), rows = Math.max(1, Math.floor(h / t.rh));
    if (prCells(items, rows).length <= rows * nc) { let r = rows; while (r > 1 && prCells(items, r - 1).length <= (r - 1) * nc) r--; return { t, nc, rows: r, ok: true }; } }
  const t = PR_LT[PR_LT.length - 1]; return { t, nc: Math.max(1, Math.floor((w + 8) / (t.cw + 8))), rows: Math.max(1, Math.floor(h / t.rh)), ok: false };
}
function prLegendDraw(page, F, items, x, yTop, w, h) {
  if (!items.length) return;
  const { t, nc, rows } = prLegendFit(items, w, h), cap = rows * nc;
  let list = items, cells = prCells(list, rows);
  if (cells.length > cap) { while (list.length && prCells(list, rows).length > cap - 1) list = list.slice(0, -1); cells = prCells(list, rows); cells.push({ label: `+ ${items.length - list.length} autres`, more: true }); }
  const cw = (w - (nc - 1) * 8) / nc;
  cells.forEach((it, i) => { if (!it) return;
    const col = Math.floor(i / rows), row = i % rows, cx = x + col * (cw + 8), cy = yTop - row * t.rh - t.rh / 2;
    if (it.head) { page.drawText(F.fit(it.label, F.b, t.ts, cw), { x: cx, y: cy - t.ts * 0.33, size: t.ts, font: F.b, color: PR_INK() }); return; }
    let tx = cx;
    if (it.img) { const iw = it.icon ? Math.min(t.sh * (it.img.width / it.img.height), t.sw) : t.sw, ih = it.icon ? iw * (it.img.height / it.img.width) : t.sh;
      page.drawImage(it.img, { x: cx + (t.sw - iw) / 2, y: cy - ih / 2, width: iw, height: ih }); tx = cx + t.sw + 4; }
    page.drawText(F.fit(it.label, it.more ? F.i : F.r, t.ts, cw - (tx - cx)), { x: tx, y: cy - t.ts * 0.34, size: t.ts, font: it.more ? F.i : F.r, color: it.more ? PR_GREY() : PR_INK() });
  });
}
// Sources regroupées (le Gouvernement du Québec une seule fois)
function prSources(attr) {
  const qc = [], other = [], seen = new Set();
  for (const p of String(attr || '').split(' · ').map(x => x.trim()).filter(Boolean)) {
    const k = p.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    const mm = p.match(/^(.*?)\s*©\s*Gouvernement du Québec(\s*\(CC BY 4\.0\))?\s*$/i);
    if (mm) { const t = mm[1].trim(); if (t && !qc.some(q => q.toLowerCase() === t.toLowerCase())) qc.push(t.charAt(0).toLowerCase() + t.slice(1)); } else other.push(p);
  }
  return [...other, ...(qc.length ? [`© Gouvernement du Québec (CC BY 4.0) : ${qc.join(', ')}`] : [])].join(' · ');
}
const PR_SRC = 11; // pied du bandeau : sources
const prLegendBox = (P, big) => { const B = prBand(big, P.w); return { x: P.x + B.TW + 12, w: P.w - B.TW - B.RW - 24, h: P.h - PR_SRC - 5 }; };
function prBandH(items, pw, big) { // hauteur du bandeau pour la légende prévue (bornée : la carte garde la place)
  const B = prBand(big, pw - 2 * PR_M); if (!items.length) return B.h0;
  const lb = prLegendBox({ x: 0, w: pw - 2 * PR_M, h: 0 }, big);
  for (const t of PR_LT) { const nc = Math.max(1, Math.floor((lb.w + 8) / (t.cw + 8))); for (let rows = 1; rows < 30; rows++) if (prCells(items, rows).length <= rows * nc) {
    const h = rows * t.rh + PR_SRC + 7; if (h <= B.max) return Math.max(B.h0, Math.ceil(h)); break; } }
  return B.max;
}
function prPanel(page, F, P, info) {
  const { rgb } = PDFLib, top = P.y + P.h, big = info.big, B = prBand(big, P.w), rule = (x0, y0, x1, y1, w = 0.35) => page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: w, color: PR_RULE() });
  // titre
  let ts = big ? 13.5 : 11.5, tl = F.wrap(info.title, F.b, ts, B.TW - 8, 2); if (tl.length > 1) { ts *= 0.9; tl = F.wrap(info.title, F.b, ts, B.TW - 8, 2); }
  page.drawRectangle({ x: P.x, y: top - ts - 2 - (tl.length - 1) * ts * 1.1, width: 2, height: ts + 2 + (tl.length - 1) * ts * 1.1, color: rgb(0.11, 0.13, 0.15) });
  let y = top - ts + 0.5; tl.forEach((l, i) => page.drawText(l, { x: P.x + 7, y: y - i * ts * 1.1, size: ts, font: F.b, color: PR_INK() })); y -= (tl.length - 1) * ts * 1.1 + 10;
  for (const s of info.sub) for (const l of F.wrap(s, F.r, 6, B.TW - 8, 2)) { page.drawText(l, { x: P.x + 7, y, size: 6, font: F.r, color: PR_GREY() }); y -= 7.6; }
  // légende
  const lb = prLegendBox(P, big);
  if (info.legend.length) { rule(lb.x - 6, top, lb.x - 6, P.y + PR_SRC + 1); prLegendDraw(page, F, info.legend, lb.x, top + 1, lb.w, lb.h); }
  // échelle et nord
  const rx = P.x + P.w - B.RW; rule(rx - 6, top, rx - 6, P.y + PR_SRC + 1);
  page.drawText(F.safe(info.scaleTxt), { x: rx, y: top - 8, size: big ? 9 : 8, font: F.b, color: PR_INK() });
  prScaleBar(page, F, rx, top - 20, B.RW - 26, info.mPerPt);
  let yy = top - 37; for (const l of F.wrap(info.crs, F.r, 4.9, B.RW - 4, 3)) { page.drawText(l, { x: rx, y: yy, size: 4.9, font: F.r, color: PR_GREY() }); yy -= 6; }
  prNorth(page, P.x + P.w - 6, top - 9, 16); page.drawText('N', { x: P.x + P.w - 8.4, y: top - 6.8, size: 6.4, font: F.b, color: PR_INK() });
  // pied : sources et crédit
  rule(P.x, P.y + PR_SRC - 1.5, P.x + P.w, P.y + PR_SRC - 1.5, 0.3);
  const cr = F.safe(info.credit), crw = F.b.widthOfTextAtSize(cr, 4.9);
  const src = F.wrap('Sources : ' + prSources(info.sources), F.r, 4.6, P.w - crw - 14, 2);
  src.forEach((l, i) => page.drawText(l, { x: P.x, y: P.y + 5.2 * (src.length - 1 - i) + (src.length === 1 ? 2 : 0), size: 4.6, font: F.r, color: PR_GREY() }));
  page.drawText(cr, { x: P.x + P.w - crw, y: P.y + 2, size: 4.9, font: F.b, color: PR_GREY() });
}
// Une page complète : image(s), cadre, cartouche, géoréférencement (GeoPDF)
async function prPage(doc, F, m, sp, L, imgs, info) {
  const page = doc.addPage([L.pw, L.ph]), fr = L.frame, sx = fr.w / sp.W, sy = fr.h / sp.H;
  for (const b of imgs) { const img = await doc.embedJpg(b.jpg); page.drawImage(img, { x: fr.x + b.X0 * sx, y: fr.y + fr.h - (b.Y0 + b.bh) * sy, width: b.bw * sx, height: b.bh * sy }); }
  const B = prBounds(sp);
  prFrame(page, F, fr, B, info.grid, prImagery(m));
  prPanel(page, F, L.panel, { ...info, big: L.big });
  const cx = doc.context, gcs = cx.obj({ Type: 'PROJCS', EPSG: 3857, WKT: PDFLib.PDFString.of(WKT_3857) });
  const measure = cx.obj({ Type: 'Measure', Subtype: 'GEO', Bounds: [0, 0, 0, 1, 1, 1, 1, 0], LPTS: [0, 0, 0, 1, 1, 1, 1, 0], GPTS: [B.s, B.w, B.n, B.w, B.n, B.e, B.s, B.e], GCS: gcs, PDU: ['M', 'SQM', 'DEG'] });
  page.node.set(PDFName.of('VP'), cx.obj([cx.obj({ Type: 'Viewport', Name: PDFLib.PDFString.of('Carte'), BBox: [fr.x, fr.y, fr.x + fr.w, fr.y + fr.h], Measure: measure })]));
  return page;
}
function prFreeLayout(sp, hb) { // taille libre : la page suit l'image
  const iw = (sp.W * 72) / sp.dpi, ih = (sp.H * 72) / sp.dpi, big = iw > 900, h = hb || prBand(big).h0, m = PR_M, t = PR_T, pw = Math.max(iw, 560) + 2 * (m + t);
  return { pw, ph: ih + 2 * (m + t) + h + 5, big, frame: { x: (pw - iw) / 2, y: m + h + 5 + t, w: iw, h: ih }, panel: { x: m, y: m, w: pw - 2 * m, h } };
}

async function prPrescan(m, sp) {
  const seen = { tiles: new Set(), aqr: new Set(), iv: 0, relief: true, zs: sp.zs };
  if (!m.vec) return seen;
  const zd = Math.min(sp.zi, VP_MAXD), d0 = sp.zi - zd, T = 256 * sp.k, set = new Map();
  for (let x = Math.floor(sp.ox / T); x <= Math.floor((sp.ox + sp.W) / T); x++) for (let y = Math.floor(sp.oy / T); y <= Math.floor((sp.oy + sp.H) / T); y++) set.set(`${x >> d0}/${y >> d0}`, [x >> d0, y >> d0]);
  for (const [x, y] of [...set.values()].slice(0, 300)) { const r = await vpFind(zd, x, y); if (!r) continue; seen.tiles.add(r.t); if (sp.zs >= 11) { const a = await aqfFor(r).catch(() => null); if (a) for (const f of a) seen.aqr.add(f.c); } }
  seen.iv = vpInterval(sp.zs) || 0; return seen;
}
// ---- Export (dialogue, rendu, partage)
async function exportTileMapPdf(m) { // PDF : carte de base toujours claire (impression)
  vpForceLight = true; try { return await exportTileMapPdf0(m); } finally { vpForceLight = false; prSeen = null; }
}
async function exportTileMapPdf0(m) {
  const lat0 = (m.B.s + m.B.n) / 2, fmtRes = (v) => (v < 1 ? v.toFixed(2) : v.toFixed(1)).replace('.', ',') + ' m/px';
  const zOpts = []; if (m.vec) for (let z = 18; z >= 11; z--) { const n = cmTiles(m.B, m.poly, z).length, res = 156543.034 * Math.cos(lat0 * D2R) / 2 ** z / 2;
    zOpts.push([String(z), `${(res < 1 ? res.toFixed(2) : res.toFixed(1)).replace('.', ',')} m/pixel · ≈ ${prScaleTxt(156543.034 * Math.cos(lat0 * D2R) / 2 ** z * 96 / PR_IN)} · ${n.toLocaleString('fr-CA')} tuiles`]); }
  const prefs = settings.prPdf || {};
  const r = await form({ title: 'Exporter en PDF',
    html: '<p class="hint" style="margin-top:0">Carte prête à imprimer : cadre gradué, échelle, nord et légende de ce qui est affiché. Le PDF est géoréférencé (utilisable dans Avenza et les logiciels SIG).</p><div id="prSum" class="prsum"></div>',
    fields: [
      { id: 'title', label: 'Titre', value: m.name },
      { id: 'fmt', label: 'Format', type: 'select', value: prefs.fmt || 'letter', options: [...Object.entries(PR_FMT).map(([k, v]) => [k, v[0]]), ['free', 'Taille libre : toute la zone, détail au choix']] },
      { id: 'ori', label: 'Orientation', type: 'seg', value: prefs.ori || 'auto', options: [['auto', 'Auto'], ['port', 'Portrait'], ['land', 'Paysage']] },
      { id: 'scale', label: 'Échelle', type: 'select', options: [['', '…']], value: '' },
      ...(m.vec ? [{ id: 'z', label: 'Détail', type: 'select', options: zOpts, value: String(prefs.z || 16) }] : []),
      { id: 'legend', label: 'Légende', type: 'check', value: prefs.legend !== false },
      { id: 'grid', label: 'Grille de coordonnées (degrés)', type: 'check', value: prefs.grid !== false }],
    onChange: (v, body) => {
      const paper = v.fmt !== 'free', show = (id, on) => { const w = body.querySelector(`[data-id=${id}]`); if (w) w.style.display = on ? '' : 'none'; };
      show('ori', paper); show('scale', paper); show('z', !paper);
      const sum = body.querySelector('#prSum');
      if (paper) {
        const ch = prPaperChoice(m, v.fmt, v.ori), sel = body.querySelector('[data-id=scale] select'), key = v.fmt + v.ori;
        if (sel.dataset.k !== key) { const old = sel.value; sel.innerHTML = ''; for (const [val, lab] of ch.opts) { const o = document.createElement('option'); o.value = val; o.textContent = lab; sel.appendChild(o); }
          sel.value = ch.opts.some(o => o[0] === old) ? old : String(ch.fitS); if (!sel.value) sel.value = ch.opts[0][0]; sel.dataset.k = key; }
        const S = +sel.value, L = ch.L, sp = prSpecPaper(m, L, S);
        sum.innerHTML = `<b>${escapeHtml(PR_FMT[v.fmt][0])} · ${ch.ori === 'land' ? 'paysage' : 'portrait'}</b> · carte de ${Math.round(L.frame.w / 72 * 25.4)} × ${Math.round(L.frame.h / 72 * 25.4)} mm<br>${prScaleTxt(S)} : 1 cm = ${fmtDist(S / 100)} · ${PR_DPI} ppp · ≈ ${fmtMo(sp.W * sp.H * 0.3 + 150000)}`;
      } else {
        const z = m.vec ? +v.z : m.zmax, sp = prSpecFree(m, z);
        sum.innerHTML = `<b>Toute la zone</b> · ${fmtRes(156543.034 * Math.cos(lat0 * D2R) / 2 ** z / sp.k)} · ${prNum(sp.W)} × ${prNum(sp.H)} px<br>Échelle à l'impression ≈ ${prScaleTxt(156543.034 * Math.cos(lat0 * D2R) / 2 ** z / sp.k * sp.dpi / PR_IN)}`;
      }
    },
    buttons: [{ label: 'Continuer', value: 'ok', cls: 'pri', icon: 'doc' }] });
  if (!r) return;
  const v = r.values; settings.prPdf = { fmt: v.fmt, ori: v.ori, z: +v.z || prefs.z, legend: v.legend, grid: v.grid }; saveSettings();
  const title = (v.title || m.name).trim() || m.name, base = title.replace(/[^\p{L}\p{N} ._-]/gu, '_').trim() || 'carte';
  const date = new Date().toLocaleDateString('fr-CA', { day: 'numeric', month: 'long', year: 'numeric' });
  const area = m.poly ? polyArea(m.poly) : null;
  const common = { title, grid: v.grid, sources: m.attr || '', credit: 'Groma · ' + new Date().toLocaleDateString('fr-CA'),
    crs: 'Web Mercator (WGS 84) · grille en degrés', sub0: [`Imprimée le ${date}`, area ? `Zone de ${area >= 1e6 ? (area / 1e6).toFixed(area >= 1e7 ? 1 : 2).replace('.', ',') + ' km²' : fmtArea(area)}` : ''].filter(Boolean) };
  const jobs = [], mdoc = await PDFDocument.create();
  const MF = prFonts({ r: await mdoc.embedFont(PDFLib.StandardFonts.Helvetica), b: await mdoc.embedFont(PDFLib.StandardFonts.HelveticaBold), i: await mdoc.embedFont(PDFLib.StandardFonts.HelveticaOblique) });
  if (v.fmt !== 'free') {
    const ch = prPaperChoice(m, v.fmt, v.ori); let S = +v.scale || ch.fitS, L = ch.L;
    if (v.legend) { // bandeau à la hauteur de la légende prévue, dans une limite (la zone entière reste entière)
      busy(true, 'Préparation de la légende…');
      try { const sp0 = prSpecPaper(m, L, S), dry = await prLegendItems(null, m, sp0, await prPrescan(m, sp0), null, true);
        const hp = prBandH(dry, L.pw, L.big);
        if (hp > L.panel.h + 1) { const L2 = prPaperLayout(v.fmt, ch.ori, hp); if (S === ch.fitS) { const f2 = prFit(m.B, L2.frame); S = PR_SCALES.find(x => x >= f2) || S; } L = L2; }
      } finally { busy(false); }
    }
    jobs.push({ sp: prSpecPaper(m, L, S), L, name: `${base}.pdf`, sub: common.sub0, S });
  } else {
    // taille libre : même logique qu'avant (feuillets si l'image est trop grosse pour un téléphone)
    const z = m.vec ? +v.z : m.zmax, sp = prSpecFree(m, z), LIGHT = window.__expLight || 36e6, SHEET = window.__expSheet || 6144;
    const big = sp.W * sp.H > LIGHT * 1.15, nx = Math.ceil(sp.W / SHEET), ny = Math.ceil(sp.H / SHEET), sw = Math.ceil(sp.W / nx), sh = Math.ceil(sp.H / ny);
    let zr = z; while (zr > (m.vec ? 8 : m.zmin) && (() => { const s = prSpecFree(m, zr); return s.W * s.H > LIGHT; })()) zr--;
    let mode = 'full';
    if (big) {
      const est = sp.W * sp.H * 0.3, ns = nx * ny, spr = prSpecFree(m, zr);
      const rr = await form({ title: 'Image très grande', html: `<p class="hint">Toute la zone à ce détail fait ${prNum(sp.W)} × ${prNum(sp.H)} px (≈ ${fmtMo(est)}) : un seul PDF de cette taille risque de ne pas s'ouvrir sur un téléphone.</p>`,
        buttons: [{ label: `${ns} feuillets au détail choisi (+ un index)`, value: 'sheets', cls: 'pri', icon: 'frame' }, { label: `1 PDF allégé · ${fmtRes(156543.034 * Math.cos(lat0 * D2R) / 2 ** zr / spr.k)}`, value: 'light', icon: 'doc' }, { label: '1 PDF complet quand même', value: 'full', icon: 'doc' }] });
      if (!rr) return; mode = rr.action;
    }
    if (mode === 'light') { const s2 = prSpecFree(m, zr); jobs.push({ sp: s2, name: `${base}.pdf`, sub: common.sub0 }); }
    else if (mode === 'sheets') {
      let zi = z; while (zi > 3 && (() => { const s = prSpecFree(m, zi); return Math.max(s.W, s.H) > 2400; })()) zi--;
      const spi = prSpecFree(m, zi), kk = spi.W / sp.W, cells = [];
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const X0 = i * sw, Y0 = j * sh, W = Math.min(sw, sp.W - X0), H = Math.min(sh, sp.H - Y0), s2 = prSub(sp, X0, Y0, W, H), b2 = prBounds(s2);
        if (m.poly && !rectHitsPoly(b2, m.poly)) continue; cells.push({ t: String.fromCharCode(65 + j) + (i + 1), X0, Y0, W, H, s2 });
      }
      spi.deco = (ctx, X0, Y0) => { ctx.save(); ctx.translate(-X0, -Y0); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        for (const c of cells) { const x = c.X0 * kk, y = c.Y0 * kk, w = c.W * kk, h = c.H * kk; ctx.lineWidth = 2.5; ctx.strokeStyle = '#c62828'; ctx.strokeRect(x, y, w, h);
          ctx.font = `bold ${Math.max(16, Math.min(w, h) * 0.2)}px Helvetica, Arial, sans-serif`; ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.strokeText(c.t, x + w / 2, y + h / 2); ctx.fillStyle = '#c62828'; ctx.fillText(c.t, x + w / 2, y + h / 2); }
        ctx.restore(); };
      jobs.push({ sp: spi, name: `${base} - index.pdf`, sub: [`Index des ${cells.length} feuillets`, ...common.sub0] });
      for (const c of cells) jobs.push({ sp: c.s2, name: `${base} - ${c.t}.pdf`, sub: [`Feuillet ${c.t} (voir l'index)`, ...common.sub0], tt: `${title} · ${c.t}` });
    } else jobs.push({ sp, name: `${base}.pdf`, sub: common.sub0 });
  }
  const pg = progress('Export PDF', `${title}${jobs.length > 1 ? ` · ${jobs.length} PDF` : ''}`, 'doc'); const files = [];
  try {
    for (const [jn, j] of jobs.entries()) {
      if (jobs.length > 1) pg.sub(`${j.name.replace(/\.pdf$/, '')} · PDF ${jn + 1} / ${jobs.length}`);
      const seenV = { tiles: new Set(), aqr: new Set(), iv: 0, relief: false, zs: j.sp.zs }, seenO = { trq: new Set(), hydro: false, bathy: false }; j.sp.seen = seenV; prSeen = seenO;
      const imgs = await prImages(m, j.sp, pg, jn / jobs.length, 0.9 / jobs.length); prSeen = null;
      pg.indet(`Mise en page${jobs.length > 1 ? ` ${jn + 1} / ${jobs.length}` : ''}…`);
      const doc = await PDFDocument.create();
      const F = prFonts({ r: await doc.embedFont(PDFLib.StandardFonts.Helvetica), b: await doc.embedFont(PDFLib.StandardFonts.HelveticaBold), i: await doc.embedFont(PDFLib.StandardFonts.HelveticaOblique) });
      const legend = v.legend ? await prLegendItems(doc, m, j.sp, seenV, seenO) : [];
      if (!j.L) { const L0 = prFreeLayout(j.sp); j.L = prFreeLayout(j.sp, prBandH(legend, L0.pw, L0.big)); }
      const bb = prBounds(j.sp), mPerPt = ((156543.034 * Math.cos(((bb.n + bb.s) / 2) * D2R)) / 2 ** j.sp.zi / j.sp.k) * (j.sp.W / j.L.frame.w); // m au sol par point
      const S = j.S || Math.round((mPerPt * 72) / PR_IN);
      await prPage(doc, F, m, j.sp, j.L, imgs, { ...common, title: j.tt || title, sub: j.sub, legend, mPerPt, scaleTxt: `Échelle ${prScaleTxt(S)}`, crs: common.crs + ' · imprimer à 100 %' });
      doc.setTitle(j.tt || title); doc.setProducer('Groma'); doc.setCreator('Groma');
      files.push(new File([await doc.save()], j.name, { type: 'application/pdf' }));
    }
    const tot = files.reduce((t, f) => t + f.size, 0); pg.sub(title);
    if (window.__prOut) window.__prOut(files); // (tests)
    if (await pg.finish(files.length > 1 ? `${files.length} PDF prêts` : 'PDF prêt', `${fmtMo(tot)}${files.length > 1 ? ' au total' : ''}`, files.length > 1 ? 'Partager tout' : 'Partager')) shareFiles(files);
  } catch (e) { pg.done(); if (e.name === 'AbortError') toast('Export annulé'); else { console.error(e); toast('Export impossible : ' + e.message, 5000); } }
}

// ============================================================ Cartes 3D : maquette d'une zone (LiDAR, forêt, eau, chemins), gardée sur le téléphone
const V3D = 'cce22f92ed'; // empreinte du dossier 3d/, mise à jour par maj3d.py
const F3D = ['index.html', 'three.min.js', 'OrbitControls.js', 'moteur.js', 'arbres.jpg', 'arbresa.jpg', 'detail.jpg', 'vagues.png', 'herbes.jpg', 'herbesa.jpg'], P3D = ['cg600', 'eb500', 'eb600', 'eb600i'].map((f) => `polices/${f}.woff2`);
let fab3dP = null; const fab3d = () => fab3dP || (fab3dP = import(`./3d/fabrique.js?v=${V3D}`).catch((e) => { fab3dP = null; throw e; }));
const url3d = (f) => new URL(`3d/${f}${f.startsWith('polices/') ? '' : '?v=' + V3D}`, location.href).href;
// Le moteur et les textures (5 Mo) sont gardés à part : ils restent disponibles hors ligne après une mise à jour de l'app
async function garder3d(suivi) {
  if (!('caches' in window)) return; const c = await caches.open('geopdf-3d'), L = [...F3D, ...P3D].map(url3d); let n = 0;
  await Promise.all(L.map(async (u) => { if (!(await c.match(u))) { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error('HTTP ' + r.status); await c.put(u, r); } suivi?.(++n / L.length); }));
  for (const k of await c.keys()) if (!L.includes(k.url)) c.delete(k);
}
const km1 = (v) => (v / 1000).toFixed(1).replace('.', ',');
async function create3dDialog({ bounds, poly }) {
  if (frame?.type !== 'base') return toast('Ouvre la Carte de base pour créer une carte 3D');
  if (!navigator.onLine) return toast('Il faut internet pour créer une carte 3D ; elle fonctionne ensuite hors ligne', 4500);
  const B = poly ? { w: Math.min(...poly.map((p) => p[0])), e: Math.max(...poly.map((p) => p[0])), s: Math.min(...poly.map((p) => p[1])), n: Math.max(...poly.map((p) => p[1])) } : bounds;
  if (poly) { settings.lastPoly = poly; saveSettings(); }
  let fab; try { fab = await fab3d(); } catch { return toast('Impossible de charger le module 3D. Vérifie la connexion.', 4500); }
  const Z = fab.cadrer(B), mo = (p) => Math.max(5, Math.round((Z.mo.lidar + Z.mo.autres + (p ? Z.mo.photo : 0)) / 5) * 5);
  const txt = `<p class="hint">${poly ? 'Le rectangle autour de ta zone' : 'La zone affichée'} : <b>${km1(Z.gw)} × ${km1(Z.gh)} km</b>${Z.reduite ? ` (réduite autour du centre, le maximum est d'environ 15 km de côté ou 125 km²)` : ''}. Relief et arbres mesurés au LiDAR, lacs, chemins et bâtiments, avec les saisons, l'heure et ta position en suivi.</p><p class="hint" id="t3d"></p>`;
  const r = await form({ title: 'Créer une carte 3D', html: txt, onChange: (v, b) => { const e = b.querySelector('#t3d'); if (e) e.textContent = `Téléchargement d'environ ${mo(v.photo)} Mo, une à trois minutes selon le réseau. Garde Groma ouvert pendant la création ; ensuite la carte fonctionne même hors ligne.`; }, fields: [
    { id: 'name', label: 'Nom', value: 'Carte 3D ' + new Date().toLocaleDateString('fr-CA') }, { id: 'photo', label: 'Photo aérienne détaillée au sol (Québec)', type: 'check', value: true }], buttons: [{ label: 'Créer', value: 'ok', cls: 'pri', icon: 'check' }] });
  if (!r) return;
  const nom = r.values.name.trim() || 'Carte 3D', ac = new AbortController(), pr = progress('Création de la carte 3D', nom, 'cube'); pr.onCancel = () => ac.abort(); let eveil = null; try { eveil = await navigator.wakeLock?.request('screen'); } catch {}
  try {
    const moteur = garder3d().catch((e) => console.warn('moteur 3D', e)), o = await fab.fabriquer({ bounds: B, nom, photo: r.values.photo, signal: ac.signal, proj4: window.proj4, avance: (f, t) => pr.set(f * 0.97, t) }); pr.set(0.98, 'Enregistrement…'); await moteur;
    const id = uid(); await dbPut('files', { id, c3: o.paquet }); await dbPut('maps', { id, name: nom, kind: '3d', added: Date.now(), size: o.taille, thumb: o.vignette, B: o.bounds }); try { eveil?.release(); } catch {} eveil = null; navigator.storage?.persist?.().catch(() => {});
    if (!$('mapsSheet').classList.contains('hidden')) fillMaps();
    if (await pr.finish('Carte 3D prête', `${fmtMo(o.taille)} sur le téléphone, utilisable hors ligne`, 'Ouvrir', 'cube')) open3d({ id });
  } catch (e) { pr.done(); if (e.name === 'AbortError') toast('Création annulée'); else { console.error(e); toast(/quota/i.test(e.name + e.message) ? 'Pas assez de place sur le téléphone pour garder la carte' : 'Création impossible : ' + e.message, 6000); } }
  finally { try { eveil?.release(); } catch {} }
}
function open3d(m) {
  if ($('vue3d')) return; for (const [k, e] of tcache) if (e.st !== 'load') { try { e.img?.close?.(); } catch {} tcache.delete(k); } // rend la mémoire des tuiles à la 3D
  const f = document.createElement('iframe'); f.id = 'vue3d'; f.title = 'Carte 3D'; f.allow = 'geolocation; accelerometer; gyroscope; magnetometer; screen-wake-lock; fullscreen'; f.src = `3d/index.html?v=${V3D}#${encodeURIComponent(m.id)}`; document.body.append(f); history.pushState({ v3d: 1 }, '');
}
function close3d() { const f = $('vue3d'); if (!f) return; f.remove(); requestDraw(); }
addEventListener('popstate', close3d);
addEventListener('message', (e) => { if (e.origin === location.origin && e.data?.groma3d === 'fermer' && $('vue3d')) { if (history.state?.v3d) history.back(); else close3d(); } });
async function delete3d(m) { await dbDel('maps', m.id); await dbDel('files', m.id); }
// Liste des cartes 3D dans la fiche Cartes
async function fill3d(box, close) {
  const maps = (await dbAll('maps')).filter((m) => m.kind === '3d').sort((a, b) => b.added - a.added); if (!maps.length) return;
  const ls = document.createElement('div'); ls.className = 'mlist';
  for (const m of maps) {
    const d = document.createElement('div'); d.className = 'mrow'; d.innerHTML = `<div class="mth"></div><div class="t"><span></span><small>${fmtMo(m.size || 0)} · ${new Date(m.added).toLocaleDateString('fr-CA')}</small></div><button class="o">Ouvrir</button><button class="ib x" aria-label="Supprimer">${icon('trash')}</button>`;
    d.querySelector('span').textContent = m.name; if (m.thumb) d.querySelector('.mth').style.backgroundImage = `url(${m.thumb})`;
    d.querySelector('.o').onclick = () => { close(); open3d(m); }; d.querySelector('.x').onclick = async () => { if (!(await confirmBox(`Supprimer la carte 3D « ${m.name} » ?`))) return; await delete3d(m); fillMaps(); };
    ls.appendChild(d);
  }
  box.appendChild(ls);
}
// Après une mise à jour : le moteur gardé hors ligne est rafraîchi en arrière-plan, seulement si une carte 3D existe
setTimeout(async () => { try { if (navigator.onLine && (await dbAll('maps')).some((m) => m.kind === '3d')) await garder3d(); } catch {} }, 6000);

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
  const pg = progress('Téléchargement CanTopo', `Feuillet ${sheet}`, 'download'); const ac = new AbortController(); pg.onCancel = () => ac.abort();
  try {
    pg.indet('Recherche du feuillet…', true);
    const dir = ntsDir(sheet);
    const html = await (await fetch(dir, { mode: 'cors', signal: ac.signal })).text();
    const files = [...html.matchAll(/href="([^"]*cantopo_geopdf\.zip)"/gi)].map(m => m[1]).sort();
    if (!files.length) { pg.done(); toast(`Pas de GeoPDF CanTopo pour ${sheet} (RNCan n'en publie pas pour tous les feuillets)`, 5000); return; }
    const url = new URL(files[files.length - 1], dir).href;
    const res = await fetch(url, { mode: 'cors', signal: ac.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const total = +res.headers.get('content-length') || 0, parts = []; let got = 0;
    if (!total) pg.indet('Téléchargement…', true);
    const rd = res.body.getReader();
    for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); got += value.length; if (total) pg.set((got / total) * 0.95, `${fmtMo(got)} / ${fmtMo(total)}`); else pg.indet(`Téléchargement… ${fmtMo(got)}`, true); }
    pg.indet('Décompression…');
    const { name, bytes } = await unzipPdf(await new Blob(parts).arrayBuffer());
    pg.done();
    await importFile(new File([bytes], `${sheet} ${name.replace(/^.*\//, '')}`, { type: 'application/pdf' }));
    renderList();
  } catch (e) {
    pg.done();
    if (e.name === 'AbortError') { toast('Téléchargement annulé'); return; }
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
