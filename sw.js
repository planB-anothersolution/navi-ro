// ナビ郎のService Worker
// ・アプリ本体：ネット優先（更新をすぐ反映）、圏外ならキャッシュ
// ・地図タイル／写真タイル／地図ライブラリ：キャッシュ優先（同じ道は通信しない）
// ・それ以外（ルート検索など）：そのまま通すが通信量だけ数える
const VER = 'v0.9.1';
const APP = 'navi-ro-app-' + VER;
const TILES = 'navi-ro-tiles-v1';
const PHOTO = 'navi-ro-photo-v1';
const LOGO = 'navi-ro-logo-v1';
const MAX_TILES = 6000;   // 地図タイルの保存上限（古いものから消す）
const MAX_PHOTO = 800;    // 写真タイルは重いので少なめ

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(APP).then(c => c.addAll([
    './', './index.html', './manifest.webmanifest', './favicon.svg', './favicon-32.png',
    './apple-touch-icon.png', './icon-192.png', './lib/maplibre-gl.js', './lib/maplibre-gl.css'
  ]).catch(() => {})));
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('navi-ro-app-') && k !== APP) await caches.delete(k);
    await self.clients.claim();
  })());
});

// ---- 通信量（この起動中の合計） ----
let bytes = 0, lastPost = 0;
async function report(n) {
  bytes += n;
  const now = Date.now();
  if (now - lastPost < 1000) return;
  lastPost = now;
  for (const c of await self.clients.matchAll()) c.postMessage({ type: 'bytes', total: bytes });
}
async function sizeOf(res) {
  const len = +res.headers.get('content-length');
  if (len > 0) return len;
  try { return (await res.clone().blob()).size; } catch (e) { return 0; }
}

function kind(url) {
  if (url.hostname === 'tiles.openfreemap.org')
    return /\/\d+\/\d+\/\d+(\.pbf|\.mvt)?$/.test(url.pathname) ? 'tile' : 'tilemeta';
  if (url.hostname === 'cyberjapandata.gsi.go.jp') return 'photo';
  if (url.hostname === 'commons.wikimedia.org' || url.hostname === 'upload.wikimedia.org') return 'logo';
  if (url.hostname === 'cdn.jsdelivr.net') return 'lib';
  if (url.origin === self.location.origin) return 'app';
  return 'net';
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url), k = kind(url);
  if (k === 'tile') e.respondWith(cacheFirst(req, TILES, MAX_TILES));
  else if (k === 'logo') e.respondWith(cacheFirst(req, LOGO, 400));
  else if (k === 'photo') e.respondWith(cacheFirst(req, PHOTO, MAX_PHOTO));
  else if (k === 'lib') e.respondWith(cacheFirst(req, APP, 0));
  else if (k === 'tilemeta' || k === 'app') e.respondWith(networkFirst(req, k === 'app' ? APP : TILES));
  else e.respondWith(countOnly(req));
});

const puts = {};
async function cacheFirst(req, name, max) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') {   // ロゴ画像は中身の見えない応答になることがある
    report(await sizeOf(res));
    await c.put(req, res.clone());
    puts[name] = (puts[name] || 0) + 1;
    if (max && puts[name] % 100 === 0) trim(c, max);
  }
  return res;
}
async function networkFirst(req, name) {
  const c = await caches.open(name);
  try {
    const res = await fetch(req);
    if (res.ok) { report(await sizeOf(res)); c.put(req, res.clone()); }
    return res;
  } catch (err) {
    const hit = await c.match(req, { ignoreSearch: name === APP });
    if (hit) return hit;
    throw err;
  }
}
async function countOnly(req) {
  const res = await fetch(req);
  report(await sizeOf(res));
  return res;
}
async function trim(c, max) {
  const keys = await c.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
}

self.addEventListener('message', async e => {
  if (e.data === 'stats') {
    const t = await (await caches.open(TILES)).keys();
    const p = await (await caches.open(PHOTO)).keys();
    e.source.postMessage({ type: 'stats', tiles: t.length, photo: p.length, total: bytes });
  }
  if (e.data === 'clear') {
    await caches.delete(TILES); await caches.delete(PHOTO);
    e.source.postMessage({ type: 'cleared' });
  }
});
