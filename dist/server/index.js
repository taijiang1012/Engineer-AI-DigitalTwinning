import assets from './assets.js';
import { apiRoutes } from './api.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const route = apiRoutes.get(url.pathname);
    if (route) return route(request, env, url);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (!['GET', 'HEAD'].includes(request.method) || !Object.hasOwn(assets, path)) {
      return new Response('Not found', { status: 404 });
    }
    const [type, data] = assets[path];
    return new Response(request.method === 'HEAD' ? null : Uint8Array.from(atob(data), c => c.charCodeAt(0)), {
      headers: { 'Content-Type': type, 'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' },
    });
  },
};
