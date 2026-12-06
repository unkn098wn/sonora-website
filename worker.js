import {
  DEFAULT_BOT_ORIGIN,
  corsHeaders,
  jsonResponse,
  proxyToBot,
  shouldProxyToBot,
} from './worker/http.js';
import {
  handleDownloadsRedirect,
  handleFeedback,
  handleLibrarySync,
  handleMigrateLegacy,
  handleRoadmap,
  handleStats,
  handleUserLookup,
  handleUserTrackOrUpsert,
  handleUsersExport,
  handleVersion,
  tryServeDynamicKvPage,
} from './worker/routes.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const botOrigin = (env.SONORA_BOT_URL || DEFAULT_BOT_ORIGIN).replace(/\/+$/, '');

    const isInternalBotCall =
      url.pathname.startsWith('/api/users') ||
      url.pathname === '/api/stats' ||
      url.pathname === '/health' ||
      (request.headers.get('User-Agent') || '').includes('SonoraAuthBot');
    if (ctx && ctx.waitUntil && !isInternalBotCall) {
      ctx.waitUntil(fetch(`${botOrigin}/health`).catch(() => {}));
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (url.pathname === '/health') {
      return jsonResponse({
        status: 'online',
        service: 'Sonora Cloud Edge',
        version: '2.8.0',
        kv_available: Boolean(env.SONORA_KV),
        time: new Date().toISOString(),
      });
    }

    if (url.pathname === '/api/version') {
      return handleVersion(env, url);
    }

    if (url.pathname === '/api/stats') {
      return handleStats(env, url);
    }

    if (url.pathname === '/api/users/migrate-legacy' && request.method === 'POST') {
      return handleMigrateLegacy(request, env);
    }

    if (
      (url.pathname === '/api/users/track' ||
        url.pathname === '/api/auth/track' ||
        url.pathname === '/api/users/heartbeat' ||
        url.pathname === '/api/users/upsert') &&
      request.method === 'POST'
    ) {
      return handleUserTrackOrUpsert(request, env, url);
    }

    if (url.pathname === '/api/users/lookup' && request.method === 'GET') {
      return handleUserLookup(env, url);
    }

    if (url.pathname === '/api/users/export' && request.method === 'GET') {
      return handleUsersExport(request, env, url);
    }

    if (url.pathname === '/api/library/sync' || url.pathname === '/api/user/library') {
      return handleLibrarySync(request, env, ctx, url);
    }

    if (url.pathname === '/api/feedback') {
      return handleFeedback(request, env, ctx, botOrigin);
    }

    if (url.pathname === '/api/roadmap') {
      return handleRoadmap(request, env);
    }

    if (shouldProxyToBot(url.pathname)) {
      return proxyToBot(request, env, url);
    }

    if (url.pathname.startsWith('/downloads/')) {
      return handleDownloadsRedirect(url.pathname);
    }

    if (url.pathname === '/telegram' || url.pathname === '/bot') {
      return Response.redirect('https://t.me/sonoramus1c_bot', 302);
    }

    const kvPage = await tryServeDynamicKvPage(env, url.pathname);
    if (kvPage) return kvPage;

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    const botOrigin = (env.SONORA_BOT_URL || DEFAULT_BOT_ORIGIN).replace(/\/+$/, '');
    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(fetch(`${botOrigin}/health`).catch(() => {}));
    }
  },
};
