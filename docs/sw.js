// Keeps a copy of the app on the phone so it opens with no internet. Change VERSION when files change.
const VERSION = 'duka-v1';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'store.js', 'jsQR.js', 'qrcode.js', 'app.webmanifest', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, {cache: 'reload'})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(
  k.filter(n => n.startsWith('duka-') && n !== VERSION).map(n => caches.delete(n)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => e.respondWith(caches.match(e.request, {ignoreSearch: true}).then(r => r || fetch(e.request))));
