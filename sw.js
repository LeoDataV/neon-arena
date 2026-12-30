// NEON ARENA — Service Worker（PWA 离线 + 版本更新策略）
// 构建时由 vite.config.ts 的 neon-pwa-sw 插件注入 BUILD_VERSION 与 PRECACHE_URLS；
// 开发服务器直接使用下面的默认值（dev：网络优先，保证改代码即时生效）。
//
// 策略：
//  - install：预缓存全部构建产物（生产）/ 核心壳（开发），逐项缓存失败不阻塞；skipWaiting 立即接管。
//  - activate：清理所有旧版本 cache（避免用户卡在旧版本）；clients.claim 立即控制现有页面。
//  - navigate：网络优先，离线回退缓存的 index.html（绝不白屏）。
//  - 生产：hash 资源 cache-first；公共文件 stale-while-revalidate。
//  - 开发：全部网络优先，离线回退缓存。
const BUILD_VERSION = /* __BUILD_VERSION__ */ '0.2.0-898b4d13';
const PRECACHE_URLS = /* __PRECACHE__ */ [
  "./assets/browserAll-B126lWjV.js",
  "./assets/index-BqhRi_5p.css",
  "./assets/index-CHLCSFzt.js",
  "./assets/perf-panel-B6AiRGJH.js",
  "./assets/pixi-DKUk2_dn.js",
  "./assets/webworkerAll-oT3FoRrP.js",
  "./favicon.svg",
  "./icons/apple-touch-icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./index.html",
  "./manifest.webmanifest",
  "./pwa.css"
];
const CACHE_PREFIX = 'neon-arena-';
const CACHE_NAME = CACHE_PREFIX + BUILD_VERSION;
const OFFLINE_FALLBACK = './index.html';
const IS_DEV = BUILD_VERSION === 'dev';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(PRECACHE_URLS.map(async (url) => {
      try {
        await cache.add(new Request(url, { cache: 'reload' }));
      } catch (err) {
        console.warn('[sw] precache failed:', url, err);
      }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
        .map((k) => caches.delete(k)),
    );
    await self.clients.claim();
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) client.postMessage({ type: 'SW_ACTIVATED', version: BUILD_VERSION });
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch { return; }
  if (url.origin !== self.location.origin) return;
  // SW 自身脚本不走缓存（浏览器更新检查需直连）
  if (url.pathname.endsWith('/sw.js')) return;

  if (req.mode === 'navigate') {
    event.respondWith(networkFirstNavigation(req));
    return;
  }
  if (IS_DEV) {
    event.respondWith(networkFirst(req));
    return;
  }
  // 生产：带 hash 的构建产物 content-addressed → cache-first；公共文件 → stale-while-revalidate
  if (url.pathname.includes('/assets/')) {
    event.respondWith(cacheFirst(req));
  } else {
    event.respondWith(staleWhileRevalidate(req));
  }
});

async function networkFirstNavigation(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const resp = await fetch(req);
    // 只缓存「生产构建」的 HTML：开发服务器的页面引用了 /src/*.ts 模块，
    // 一旦被缓存并在之后的生产环境中回放，启动脚本 404 → 永远卡在启动屏。
    if (resp && resp.ok) {
      const body = await resp.clone().text();
      const isDevShell = body.includes('/@vite/client') || body.includes('/src/main.ts');
      if (!isDevShell) cache.put(OFFLINE_FALLBACK, resp.clone()).catch(() => {});
    }
    return resp;
  } catch {
    const cached = await cache.match(OFFLINE_FALLBACK);
    if (cached) return cached;
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>NEON ARENA</title>' +
      '<body style="background:#05070D;color:#8fb3d9;font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;margin:0">' +
      '<p>离线中 · 首次启动需要联网缓存资源，请连网后重试。</p></body>',
      { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }
}

async function networkFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const resp = await fetch(req);
    if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone()).catch(() => {});
    return resp;
  } catch {
    const cached = await cache.match(req);
    if (cached) return cached;
    if (req.mode === 'navigate') {
      const shell = await cache.match(OFFLINE_FALLBACK);
      if (shell) return shell;
    }
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const resp = await fetch(req);
    if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone()).catch(() => {});
    return resp;
  } catch {
    return new Response('', { status: 504, statusText: 'Offline' });
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(req);
  const network = fetch(req)
    .then((resp) => {
      if (resp && resp.ok && resp.type === 'basic') cache.put(req, resp.clone()).catch(() => {});
      return resp;
    })
    .catch(() => null);
  if (cached) return cached;
  const resp = await network;
  return resp || new Response('', { status: 504, statusText: 'Offline' });
}
