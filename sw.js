/* 离线可用 + 构建产物更新不白屏：
 *  - 导航/index.html/sw.js/manifest：network-first（拿到新版立刻生效），断网才回缓存
 *  - /past-texts/ 文本、/data/ JSON：同样 network-first。这些是「会被脚本重新发布」的内容，
 *    cache-first 会让发布出去的新文本在用户端永远看不到（实测：post-ocr-publish 换掉题目册文本、
 *    dist 与 serve 都已送出新文件，页面仍是上次的乱码，因为命中的是旧缓存条目）；
 *    文件只有 10KB 量级，多一次网络请求换「改完立刻可见」值得，断网时仍回缓存
 *  - /assets/ 带 hash 的产物：cache-first（文件名变了就是另一份，永远不会读到旧的）
 *  - 其余静态：stale-while-revalidate（先给缓存，后台悄悄更新，下次进就是新的）
 *  - 换 CACHE 版本号即可整体失效旧缓存 */
const CACHE = 'nihongo-v6';
const FRESH = ['/', '/index.html', '/sw.js', '/manifest.webmanifest'];
// 会被重新发布、且体积小的内容：每次先问网络
const FRESH_PREFIX = ['/past-texts/', '/data/'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function keyOf(request) {
  const url = new URL(request.url);
  url.search = ''; // ?v= 参数忽略
  return url.href;
}

async function networkFirst(request) {
  const key = keyOf(request);
  try {
    const res = await fetch(request);
    const copy = res.clone();
    const cache = await caches.open(CACHE);
    await cache.put(key, copy);
    return res;
  } catch {
    return (await caches.match(key)) || Response.error();
  }
}

async function staleRevalidate(request) {
  const key = keyOf(request);
  const cache = await caches.open(CACHE);
  const hit = await caches.match(key);
  const net = fetch(request)
    .then(async (res) => {
      if (res.ok) await cache.put(key, res.clone());
      return res;
    })
    .catch(() => null);
  return hit || (await net) || Response.error();
}

async function cacheFirst(request) {
  const key = keyOf(request);
  const hit = await caches.match(key);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) {
    const copy = res.clone();
    const cache = await caches.open(CACHE);
    await cache.put(key, copy);
  }
  return res;
}

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;
  const path = url.pathname;
  // 音频/带 Range 的请求一律直连网络：
  //  1) Cache 里存的是整包 200，媒体元素发 bytes=0- 时拿到 200 会被拒（表现为跟读页 loadedmetadata 不发、readyState 卡 0）
  //  2) seek 用的分段响应不能进缓存，否则后续区间请求会命中错的那一份
  // /past-texts/audio/ 是整套真题听力（单文件 20～99MB），进缓存会把整个 Cache Storage 撑爆
  if (e.request.headers.has('range') || path.startsWith('/audio/') || path.startsWith('/past-texts/audio/')) return;
  const wantsFresh = e.request.mode === 'navigate' || FRESH.includes(path) || FRESH_PREFIX.some((p) => path.startsWith(p));
  const hashedAsset = path.startsWith('/assets/');
  e.respondWith(
    wantsFresh
      ? networkFirst(e.request)
      : hashedAsset
        ? cacheFirst(e.request)
        : staleRevalidate(e.request),
  );
});
