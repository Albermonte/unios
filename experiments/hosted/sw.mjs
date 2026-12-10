import { diskResponse, isolationHeaders } from './disk-range.mjs';
import { base, diskPath } from './disk-storage.mjs';

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  if (url.pathname === diskPath.pathname) {
    event.respondWith(diskResponse(request, url.searchParams.get('disk')));
  } else if (request.mode === 'navigate' || request.destination === 'worker' || request.destination === 'sharedworker') {
    event.respondWith(isolated(request));
  }
});

async function isolated(request) {
  const response = await fetch(request);
  if (response.type === 'opaque' || response.type === 'opaqueredirect' || response.type === 'error') return response;
  if (Object.entries(isolationHeaders).every(([name, value]) => response.headers.get(name) === value)) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(isolationHeaders)) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
