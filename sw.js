/* E&C Dispatch – notification helper and computer install helper.
   It shows and handles alert notifications.
   Its fetch handler only looks at page loads: it always asks the internet first (nothing is cached,
   so a merge still shows up as before) and, only when there is no internet, shows a short
   "No internet" page instead of the browser's error. Browsers need this to offer "Install app". */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
const OFFLINE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<title>E&amp;C Dispatch</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b0b;color:#f3f2ec;'
  + 'font:16px system-ui,sans-serif;text-align:center}button{margin-top:14px;font:600 15px system-ui,sans-serif;padding:10px 18px;border:0;'
  + 'border-radius:10px;background:#FFD100;color:#000;cursor:pointer}</style></head><body><div><h1 style="font-size:20px">No internet</h1>'
  + '<p style="color:#a7a59e">E&amp;C Dispatch needs the internet. It will open again when the connection is back.</p>'
  + '<button onclick="location.reload()">Try again</button></div><script>addEventListener("online",()=>location.reload())</script></body></html>';
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.mode !== 'navigate' || req.method !== 'GET') return; // everything else: the browser as normal
  event.respondWith(fetch(req).catch(() => new Response(OFFLINE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } })));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) {
      if ('focus' in w) { await w.focus(); return; }
    }
    await self.clients.openWindow('./');
  })());
});
