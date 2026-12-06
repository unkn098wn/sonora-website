import { sha256Hex } from './identity.js';

export const DEFAULT_BOT_ORIGIN = 'https://sonora-bot.onrender.com';

export function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Sonora-Key',
    ...extra,
  };
}

export function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: corsHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    }),
  });
}

export async function timingSafeEqual(a, b) {
  const ha = await sha256Hex(String(a || ''));
  const hb = await sha256Hex(String(b || ''));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) {
    diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  }
  return diff === 0;
}

export async function isAuthorizedSyncRequest(request, env) {
  const secret = String(env.SONORA_SYNC_SECRET || '').trim();
  if (!secret) return true;
  const headerKey =
    request.headers.get('X-Sonora-Key') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!headerKey) return false;
  return timingSafeEqual(headerKey, secret);
}

const BOT_PROXY_PREFIXES = [
  '/api/check-user',
  '/api/request-otp',
  '/api/verify-otp',
  '/api/send-email-otp',
  '/api/verify-email-otp',
  '/api/account/',
  '/api/set-password',
  '/api/public-endpoint',
  '/api/playlist/',
  '/api/avatar/',
  '/auth/google',
  '/api/google-complete',
  '/api/oauth-status',
];

export function shouldProxyToBot(pathname) {
  return BOT_PROXY_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix
  );
}

export async function proxyToBot(request, env, url) {
  const botOrigin = (env.SONORA_BOT_URL || DEFAULT_BOT_ORIGIN).replace(/\/+$/, '');
  const targetUrl = `${botOrigin}${url.pathname}${url.search}`;
  const reqInit = {
    method: request.method,
    headers: new Headers(request.headers),
  };
  reqInit.headers.delete('host');
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    reqInit.body = request.body;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 25000);
  reqInit.signal = controller.signal;
  try {
    const upstream = await fetch(targetUrl, reqInit);
    const outHeaders = new Headers(upstream.headers);
    outHeaders.set('Access-Control-Allow-Origin', '*');
    return new Response(upstream.body, {
      status: upstream.status,
      headers: outHeaders,
    });
  } catch (err) {
    return jsonResponse(
      {
        success: false,
        error: 'Bot gateway is waking up or temporarily unreachable',
        detail: String(err),
      },
      502
    );
  } finally {
    clearTimeout(timer);
  }
}
