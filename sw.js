/*
 * sw.js: faz o app abrir sem internet
 * ------------------------------------------------------------
 * Estratégia "rede primeiro": com internet, busca sempre a versão mais nova
 * e guarda uma cópia; sem internet, usa a cópia. Assim, uma atualização no
 * GitHub aparece no app sem precisar reinstalar.
 */
const CACHE = 'bead-builder';
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/palette.js', 'js/convert.js', 'js/grid.js', 'js/app.js',
  'icons/icon-192.png', 'icons/icon-512.png',
];

// Instalação: guarda todos os arquivos do site.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  const ours = url.origin === location.origin;
  const font = /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (e.request.method !== 'GET' || !(ours || font)) return;

  e.respondWith(
    // 'no-cache' confirma com o servidor se o arquivo mudou.
    fetch(e.request, ours ? { cache: 'no-cache' } : {})
      .then(res => {
        if (res.ok || res.type === 'opaque') {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then(c => c.put(e.request, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(e.request, { ignoreSearch: ours })) || Response.error()),
  );
});
