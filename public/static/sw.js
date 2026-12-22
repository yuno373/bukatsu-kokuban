/* 部活動黒板 Service Worker v5 - PWA
   登録されるのは /sw.js（public/sw.js）。public/static/sw.js は同じ内容の控えで、
   どちらか一方だけ古くならないよう必ず両方をそろえること。 */
const CACHE_NAME = 'jochu-kokuban-v54';
const STATIC_ASSETS = [
  '/',
  '/static/app.js?v=85',
  '/static/style.css?v=24',
  '/static/tailwind-compiled.css?v=9',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/badge-72.png',
];

// インストール（1つ失敗しても他はキャッシュする）
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(STATIC_ASSETS.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

// アクティベート（古いキャッシュを消してすぐ制御する）
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ページ側から即時更新を指示された場合
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// フェッチ
// - HTML（画面遷移）: ネットワーク優先。更新がすぐ届き、オフライン時のみキャッシュを使う
// - API: ネットワークのみ。失敗時は 503 を返し、フロントが失敗と分かるようにする
//   （以前は 200 で {error} を返していたため成功扱いになっていた）
// - 静的ファイル: キャッシュをすぐ返しつつ裏で更新する（stale-while-revalidate）
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // 外部リソース（CDN等）はSWでインターセプトしない
  if (url.origin !== self.location.origin) return;

  // APIリクエストはネットワークのみ（キャッシュしない）
  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(event.request).catch(() => new Response(
        JSON.stringify({ error: 'オフラインです。接続を確認してください', offline: true }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      ))
    );
    return;
  }

  if (event.request.method !== 'GET') return;

  // HTMLはネットワーク優先、オフライン時のみキャッシュ
  if (event.request.mode === 'navigate' || url.pathname === '/') {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(event.request);
          if (res.ok) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then(c => c.put('/', clone)).catch(() => {});
            return res;
          }
          const cached = await caches.match('/');
          return cached || res;
        } catch {
          const cached = await caches.match('/');
          if (cached) return cached;
          return new Response('オフラインです。接続を確認して再読み込みしてください。', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        }
      })()
    );
    return;
  }

  // 静的アセットはキャッシュ優先＋裏で更新
  event.respondWith(
    (async () => {
      const cached = await caches.match(event.request);
      const network = fetch(event.request).then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(event.request, clone)).catch(() => {});
        }
        return res;
      });
      if (cached) {
        // ?v=付きは版管理済みなので裏で再取得しない（往復削減）
        if (!url.searchParams.has('v')) event.waitUntil(network.catch(() => {}));
        return cached;
      }
      return network;
    })()
  );
});

// プッシュ通知受信
self.addEventListener('push', (event) => {
  let data = { title: '部活動黒板', body: '新しい通知があります', type: 'normal' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {}

  const isEmergency = data.level === 'emergency';
  const options = {
    body: data.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-72.png',
    tag: data.type || 'normal',
    data: { url: data.url || '/' },
    requireInteraction: isEmergency || data.type === 'disaster',
    vibrate: isEmergency ? [500, 200, 500, 200, 500, 200, 1000, 500, 1000] : (data.type === 'disaster' ? [300, 100, 300, 100, 300] : [200, 100]),
    actions: [
      { action: 'open', title: '開く' },
      { action: 'close', title: '閉じる' }
    ]
  };

  if (data.type === 'disaster') {
    options.badge = '/icons/badge-72.png';
    options.renotify = true;
  }

  if (isEmergency) {
    options.renotify = true;
    options.tag = 'earthquake-emergency-' + Date.now();
    options.silent = false;
  }

  event.waitUntil(
    self.registration.showNotification(data.title, options)
  );
});

// 通知クリック
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'close') return;
  
  const targetUrl = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if (client.url && client.url.startsWith(self.location.origin)) {
          if (client.navigate) await client.navigate(targetUrl).catch(() => {})
          return client.focus()
        }
      }
      if (clients.openWindow) return clients.openWindow(targetUrl)
    })
  );
});

// 購読がブラウザ側で更新・失効したとき、新しい購読を作ってサーバーへ登録し直す。
// これが無いと、許可済みでも古い宛先に送り続けて届かなくなる。
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    try {
      const oldSub = event.oldSubscription;
      const key = (oldSub && oldSub.options && oldSub.options.applicationServerKey) || null;
      let sub = event.newSubscription || null;
      if (!sub && key) {
        sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      }
      if (!sub) return;
      const body = { push_enabled: true, push_subscription: JSON.stringify(sub) };
      if (oldSub && oldSub.endpoint && oldSub.endpoint !== sub.endpoint) body.old_endpoint = oldSub.endpoint;
      await fetch('/api/admin/notifications/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body)
      });
    } catch {}
  })());
});

// バックグラウンド同期
self.addEventListener('sync', (event) => {
  if (event.tag === 'background-sync') {
    event.waitUntil(doBackgroundSync());
  }
});

async function doBackgroundSync() {
  // バックグラウンドでデータを同期
}
