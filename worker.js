/**
 * Cloudflare Workers entrypoint (with Static Assets in `public/`).
 * Reuses the exact same handlers as Cloudflare Pages Functions (`functions/api/*`),
 * so this repository deploys seamlessly via either:
 *  - Cloudflare Workers Builds (`npx wrangler deploy`, default in Cloudflare Dashboard)
 *  - Cloudflare Pages (`public/` + `functions/`)
 */

import { onRequestGet as handleReportGet } from './functions/api/report.js';
import { onRequestPost as handleArticlesPost } from './functions/api/articles.js';
import { onRequestGet as handleConfigGet } from './functions/api/config.js';
import { onRequestPost as handleShowcasePost } from './functions/api/showcase.js';

function jsonError(status, error) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const context = {
      request,
      env,
      waitUntil: (promise) => ctx?.waitUntil?.(promise),
    };

    if (url.pathname === '/api/report') {
      if (request.method !== 'GET') return jsonError(405, '仅支持 GET 请求');
      return handleReportGet(context);
    }

    if (url.pathname === '/api/articles') {
      if (request.method !== 'POST') return jsonError(405, '仅支持 POST 请求');
      return handleArticlesPost(context);
    }

    if (url.pathname === '/api/config') {
      if (request.method !== 'GET') return jsonError(405, '仅支持 GET 请求');
      return handleConfigGet(context);
    }

    if (url.pathname === '/api/showcase') {
      if (request.method !== 'POST') return jsonError(405, '仅支持 POST 请求');
      return handleShowcasePost(context);
    }

    if (url.pathname.startsWith('/api/')) {
      return jsonError(404, 'Not Found');
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not Found', { status: 404 });
  },
};
