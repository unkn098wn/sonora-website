import { corsHeaders, isAuthorizedSyncRequest, jsonResponse } from './http.js';
import {
  isGuestIdentifier,
  listAllKVKeys,
  resolveCanonicalIdentity,
  sanitizeUserForExport,
} from './identity.js';
import { computeStatsAndMaybeMigrate, findExistingUserKey, upsertUserInKV } from './users_kv.js';

const DEFAULT_ROADMAP = [
  { id: 'carplay_auto', title: 'Поддержка Android Auto и Apple CarPlay', category: 'Платформы', votes: 148 },
  { id: 'airplay_cast', title: 'Беспроводной стриминг (AirPlay, Chromecast, DLNA)', category: 'Связь', votes: 122 },
  { id: 'smart_lyrics', title: 'Синхронный перевод иностранных песен на русский язык', category: 'Караоке', votes: 99 },
  { id: 'listen_together', title: 'Комнаты совместного прослушивания (Listen Along с друзьями)', category: 'Сообщество', votes: 89 },
  { id: 'smart_ai_wave', title: 'Умная Моя Волна: фильтрация по BPM, настроению и эпохам', category: 'Рекомендации', votes: 139 },
];

const KV_PAGE_MAP = {
  '/': { key: 'page:index', type: 'text/html; charset=utf-8', noCache: true },
  '/index.html': { key: 'page:index', type: 'text/html; charset=utf-8', noCache: true },
  '/privacy': { key: 'page:privacy', type: 'text/html; charset=utf-8', noCache: true },
  '/privacy.html': { key: 'page:privacy', type: 'text/html; charset=utf-8', noCache: true },
  '/terms': { key: 'page:terms', type: 'text/html; charset=utf-8', noCache: true },
  '/terms.html': { key: 'page:terms', type: 'text/html; charset=utf-8', noCache: true },
};

const kvUnavailable = () => jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);

function parseVersionManifest(rawJson) {
  try {
    const parsed = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object') return null;
    const rawVer = String(parsed.version || parsed.tag_name || '')
      .trim()
      .replace(/^[vV]/, '')
      .split('+')[0];
    if (!rawVer) return null;
    const parts = rawVer.split('.').map((p) => Number.parseInt(p, 10) || 0);
    const build = Number.parseInt(String(parsed.build_number ?? parsed.buildNumber ?? 0), 10) || 0;
    return { parts, build };
  } catch (_) {
    return null;
  }
}

function compareVersionManifests(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const len = Math.max(a.parts.length, b.parts.length);
  for (let i = 0; i < len; i++) {
    const va = a.parts[i] || 0;
    const vb = b.parts[i] || 0;
    if (va !== vb) return va - vb;
  }
  return a.build - b.build;
}

export async function handleVersion(env, url) {
  let kvVersion = null;
  if (env.SONORA_KV) {
    try {
      kvVersion = await env.SONORA_KV.get('page:version');
    } catch (_) {}
  }

  let assetText = null;
  let assetHeaders = null;
  let assetStatus = 200;
  if (env.ASSETS) {
    try {
      const assetReq = new Request(new URL('/version.json', url.origin), { method: 'GET' });
      const assetResp = await env.ASSETS.fetch(assetReq);
      if (assetResp.ok) {
        assetText = await assetResp.text();
        assetHeaders = new Headers(assetResp.headers);
        assetHeaders.set('Access-Control-Allow-Origin', '*');
        assetHeaders.set('Content-Type', 'application/json; charset=utf-8');
        assetStatus = assetResp.status;
      }
    } catch (_) {}
  }

  if (kvVersion && assetText) {
    const kvMeta = parseVersionManifest(kvVersion);
    const assetMeta = parseVersionManifest(assetText);
    if (compareVersionManifests(kvMeta, assetMeta) > 0) {
      return new Response(kvVersion, {
        status: 200,
        headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
      });
    }
    return new Response(assetText, {
      status: assetStatus,
      headers: assetHeaders,
    });
  }

  if (assetText) {
    return new Response(assetText, {
      status: assetStatus,
      headers: assetHeaders,
    });
  }

  if (kvVersion) {
    return new Response(kvVersion, {
      status: 200,
      headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
    });
  }

  return jsonResponse({ error: 'version manifest unavailable' }, 404);
}

export async function handleStats(env, url) {
  if (!env.SONORA_KV) return kvUnavailable();
  try {
    const migrate = url.searchParams.get('migrate') !== '0';
    const stats = await computeStatsAndMaybeMigrate(env, { migrateLimit: migrate ? 8 : 0 });
    return jsonResponse(stats, 200);
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 500);
  }
}

export async function handleMigrateLegacy(request, env) {
  if (!env.SONORA_KV) return kvUnavailable();
  if (!(await isAuthorizedSyncRequest(request, env))) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  try {
    const stats = await computeStatsAndMaybeMigrate(env, { migrateLimit: 12 });
    return jsonResponse({ success: true, ...stats }, 200);
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 500);
  }
}

export async function handleUserTrackOrUpsert(request, env, url) {
  if (!env.SONORA_KV) return kvUnavailable();
  if (url.pathname === '/api/users/upsert' && !(await isAuthorizedSyncRequest(request, env))) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  try {
    const body = await request.json();
    const isHeartbeat = url.pathname === '/api/users/heartbeat';
    if (isHeartbeat && !body.event) {
      body.event = 'heartbeat';
    }
    const res = await upsertUserInKV(env.SONORA_KV, body, {
      throttleIfRecent: isHeartbeat || body.event === 'heartbeat' || body.event === 'sync',
    });
    return jsonResponse({ success: true, ...res }, 200);
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 400);
  }
}

export async function handleUserLookup(env, url) {
  if (!env.SONORA_KV) return kvUnavailable();
  try {
    const identity = await resolveCanonicalIdentity({
      user_id: url.searchParams.get('user_id') || '',
      telegram_id: url.searchParams.get('tg_id') || '',
      handle: url.searchParams.get('handle') || '',
      email: url.searchParams.get('email') || '',
    });
    if (!identity.canonicalId) {
      return jsonResponse({ success: true, found: false, user: null }, 200);
    }
    const found = await findExistingUserKey(env.SONORA_KV, identity);
    if (!found.record) {
      return jsonResponse({ success: true, found: false, user: null }, 200);
    }
    return jsonResponse({
      success: true,
      found: true,
      user: sanitizeUserForExport(found.record, false),
    });
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 500);
  }
}

export async function handleUsersExport(request, env, url) {
  if (!env.SONORA_KV) return kvUnavailable();
  if (!(await isAuthorizedSyncRequest(request, env))) {
    return jsonResponse({ success: false, error: 'Unauthorized' }, 401);
  }
  try {
    const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0);
    const limit = Math.min(40, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '35', 10) || 35));
    const userKeys = await listAllKVKeys(env.SONORA_KV, 'user:', 10);
    const slice = userKeys.slice(offset, offset + limit);
    const exported = [];
    for (const k of slice) {
      try {
        const raw = await env.SONORA_KV.get(k.name);
        if (raw) {
          const safe = sanitizeUserForExport(JSON.parse(raw), false);
          if (safe) exported.push(safe);
        }
      } catch (_) {}
    }
    const nextOffset = offset + slice.length;
    const hasMore = nextOffset < userKeys.length;
    return jsonResponse({
      success: true,
      total_keys: userKeys.length,
      offset,
      returned: exported.length,
      has_more: hasMore,
      next_offset: hasMore ? nextOffset : null,
      users: exported,
    });
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 500);
  }
}

export async function handleLibrarySync(request, env, ctx, url) {
  if (!env.SONORA_KV) return kvUnavailable();

  if (request.method === 'GET') {
    const accountId = (url.searchParams.get('account_id') || url.searchParams.get('user_id') || '').trim();
    if (!accountId) {
      return jsonResponse({ success: false, error: 'Missing account_id parameter' }, 400);
    }
    try {
      const raw = await env.SONORA_KV.get(`library:${accountId.toLowerCase()}`);
      if (!raw) {
        return jsonResponse({ success: true, account_id: accountId, library: null }, 200);
      }
      const parsed = JSON.parse(raw);
      return jsonResponse({
        success: true,
        account_id: accountId,
        library: parsed.library || parsed,
        updated_at: parsed.updated_at || null,
      });
    } catch (err) {
      return jsonResponse({ success: false, error: String(err) }, 500);
    }
  }

  if (request.method === 'POST') {
    try {
      const body = await request.json();
      const accountId = (body.account_id || body.user_id || '').trim();
      const library = body.library;
      if (!accountId || !library) {
        return jsonResponse({ success: false, error: 'Missing account_id or library payload' }, 400);
      }

      const record = {
        account_id: accountId,
        library,
        updated_at: new Date().toISOString(),
      };
      await env.SONORA_KV.put(`library:${accountId.toLowerCase()}`, JSON.stringify(record));

      if (!isGuestIdentifier(accountId)) {
        const trackPromise = upsertUserInKV(
          env.SONORA_KV,
          {
            account_id: accountId,
            source: 'cloud_sync',
            event: 'sync',
            app_used: true,
            cloud_sync_used: true,
            last_seen_at: record.updated_at,
            last_app_seen_at: record.updated_at,
          },
          { throttleIfRecent: true }
        ).catch(() => {});
        if (ctx && ctx.waitUntil) {
          ctx.waitUntil(trackPromise);
        } else {
          await trackPromise;
        }
      }

      return jsonResponse({
        success: true,
        account_id: accountId,
        saved_at: record.updated_at,
        playlist_count: Array.isArray(library.playlists) ? library.playlists.length : 0,
        favorite_count: Array.isArray(library.favorites) ? library.favorites.length : 0,
      });
    } catch (err) {
      return jsonResponse({ success: false, error: String(err) }, 400);
    }
  }

  return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
}

export async function handleFeedback(request, env, ctx, botOrigin) {
  if (request.method !== 'POST') {
    return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
  }
  try {
    const body = await request.json();
    const category = (body.category || 'bug').trim().toLowerCase();
    const name = (body.name || 'Слушатель Sonora').trim();
    const contact = (body.contact || '').trim();
    const message = (body.message || '').trim();
    const version = (body.version || 'v3.0.0').trim();

    if (!message) {
      return jsonResponse({ success: false, error: 'Текст обращения не может быть пустым' }, 400);
    }

    const ticketId = `SON-${Math.floor(1000 + Math.random() * 9000)}`;
    const report = {
      ticket_id: ticketId,
      timestamp: new Date().toISOString(),
      category,
      name,
      contact,
      message,
      version,
      source: 'website',
      status: 'new',
    };

    if (env.SONORA_KV) {
      await env.SONORA_KV.put(`feedback:${Date.now()}:${ticketId}`, JSON.stringify(report));
    }

    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(
        fetch(`${botOrigin}/api/feedback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(report),
        }).catch(() => {})
      );
    }

    return jsonResponse({
      success: true,
      ticket_id: ticketId,
      message: 'Обращение успешно принято и передано разработчикам',
    });
  } catch (err) {
    return jsonResponse({ success: false, error: String(err) }, 400);
  }
}

export async function handleRoadmap(request, env) {
  if (request.method === 'GET') {
    let items = DEFAULT_ROADMAP;
    if (env.SONORA_KV) {
      try {
        const stored = await env.SONORA_KV.get('roadmap_votes');
        if (stored) {
          const voteMap = JSON.parse(stored);
          items = DEFAULT_ROADMAP.map((item) => ({
            ...item,
            votes: (item.votes || 0) + (voteMap[item.id] || 0),
          }));
        }
      } catch (_) {}
    }
    return jsonResponse({ success: true, items });
  }

  if (request.method === 'POST') {
    try {
      const body = await request.json();
      const featureId = body.feature_id;
      if (!featureId) {
        return jsonResponse({ success: false, error: 'feature_id required' }, 400);
      }
      if (env.SONORA_KV) {
        let voteMap = {};
        try {
          const stored = await env.SONORA_KV.get('roadmap_votes');
          if (stored) voteMap = JSON.parse(stored);
        } catch (_) {}
        voteMap[featureId] = (voteMap[featureId] || 0) + 1;
        await env.SONORA_KV.put('roadmap_votes', JSON.stringify(voteMap));
      }
      return jsonResponse({ success: true });
    } catch (e) {
      return jsonResponse({ success: false, error: String(e) }, 400);
    }
  }

  return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
}

const EXACT_RELEASE_ASSETS = new Map([
  ['sonora-v3.0.0-setup.exe', 'v3.0.0/Sonora-v3.0.0-Setup.exe'],
  ['sonora-v3.0.0-windows-x64-setup.exe', 'v3.0.0/Sonora-v3.0.0-Windows-x64-Setup.exe'],
  ['sonora-v3.0.0-windows-x64-portable.zip', 'v3.0.0/Sonora-v3.0.0-Windows-x64-Portable.zip'],
  ['sonora-v3.0.0-android-armeabi-v7a.apk', 'v3.0.0/Sonora-v3.0.0-Android-armeabi-v7a.apk'],
  ['sonora-v3.0.0-android-armv7.apk', 'v3.0.0/Sonora-v3.0.0-Android-ARMv7.apk'],
  ['sonora-v3.0.0-android-arm64-v8a.apk', 'v3.0.0/Sonora-v3.0.0-Android-arm64-v8a.apk'],
  ['sonora-v3.0.0-android-arm64.apk', 'v3.0.0/Sonora-v3.0.0-Android-ARM64.apk'],
  ['sonora-v3.0.0-android-x86_64.apk', 'v3.0.0/Sonora-v3.0.0-Android-x86_64.apk'],
  ['sonora-v3.0.0-android.apk', 'v3.0.0/Sonora-v3.0.0-Android.apk'],
  ['sonora-v3.0.0-android-universal.apk', 'v3.0.0/Sonora-v3.0.0-Android-Universal.apk'],
  ['sonora-v3.0.0-android-universal-release.apk', 'v3.0.0/Sonora-v3.0.0-Android-Universal-Release.apk'],
  ['sonora-v2.9.0-setup.exe', 'v2.9.0/Sonora-v2.9.0-Setup.exe'],
  ['sonora-v2.9.0-windows-x64-setup.exe', 'v2.9.0/Sonora-v2.9.0-Windows-x64-Setup.exe'],
  ['sonora-v2.9.0-windows-x64-portable.zip', 'v2.9.0/Sonora-v2.9.0-Windows-x64-Portable.zip'],
  ['sonora-v2.9.0-android-armeabi-v7a.apk', 'v2.9.0/Sonora-v2.9.0-Android-armeabi-v7a.apk'],
  ['sonora-v2.9.0-android-armv7.apk', 'v2.9.0/Sonora-v2.9.0-Android-ARMv7.apk'],
  ['sonora-v2.9.0-android-arm64-v8a.apk', 'v2.9.0/Sonora-v2.9.0-Android-arm64-v8a.apk'],
  ['sonora-v2.9.0-android-arm64.apk', 'v2.9.0/Sonora-v2.9.0-Android-ARM64.apk'],
  ['sonora-v2.9.0-android-x86_64.apk', 'v2.9.0/Sonora-v2.9.0-Android-x86_64.apk'],
  ['sonora-v2.9.0-android.apk', 'v2.9.0/Sonora-v2.9.0-Android.apk'],
  ['sonora-v2.9.0-android-universal.apk', 'v2.9.0/Sonora-v2.9.0-Android-Universal.apk'],
  ['sonora-v2.9.0-android-universal-release.apk', 'v2.9.0/Sonora-v2.9.0-Android-Universal-Release.apk'],
  ['sonora-v2.8.0-setup.exe', 'v2.8.0/Sonora-v2.8.0-Setup.exe'],
  ['sonora-v2.8.0-windows-x64-setup.exe', 'v2.8.0/Sonora-v2.8.0-Windows-x64-Setup.exe'],
  ['sonora-v2.8.0-windows-x64-portable.zip', 'v2.8.0/Sonora-v2.8.0-Windows-x64-Portable.zip'],
  ['sonora-v2.8.0-android-armeabi-v7a.apk', 'v2.8.0/Sonora-v2.8.0-Android-armeabi-v7a.apk'],
  ['sonora-v2.8.0-android-armv7.apk', 'v2.8.0/Sonora-v2.8.0-Android-ARMv7.apk'],
  ['sonora-v2.8.0-android-arm64-v8a.apk', 'v2.8.0/Sonora-v2.8.0-Android-arm64-v8a.apk'],
  ['sonora-v2.8.0-android-x86_64.apk', 'v2.8.0/Sonora-v2.8.0-Android-x86_64.apk'],
  ['sonora-v2.8.0-android.apk', 'v2.8.0/Sonora-v2.8.0-Android.apk'],
  ['checksums.sha256', 'v3.0.0/checksums.sha256'],
]);

export function handleDownloadsRedirect(pathname) {
  const fileName = pathname.replace('/downloads/', '');
  const low = fileName.toLowerCase();
  let targetFile = EXACT_RELEASE_ASSETS.get(low) || fileName;
  if (!EXACT_RELEASE_ASSETS.has(low)) {
    if (low.includes('android') || low.endsWith('.apk')) {
      targetFile = 'v3.0.0/Sonora-v3.0.0-Android.apk';
    } else if (low.includes('setup') || low.includes('windows') || low.endsWith('.exe')) {
      targetFile = 'v3.0.0/Sonora-v3.0.0-Setup.exe';
    } else {
      targetFile = `v3.0.0/${targetFile}`;
    }
  }
  return Response.redirect(
    `https://github.com/unkn098wn/sonora-website/releases/download/${targetFile}`,
    302
  );
}

export async function tryServeDynamicKvPage(env, pathname) {
  if (!env.SONORA_KV) return null;
  const spec = KV_PAGE_MAP[pathname];
  if (!spec) return null;
  const page = await env.SONORA_KV.get(spec.key);
  if (!page) return null;
  const headers = {
    'Content-Type': spec.type,
    'Access-Control-Allow-Origin': '*',
  };
  if (spec.noCache) {
    headers['Cache-Control'] = 'public, max-age=0, must-revalidate';
  }
  return new Response(page, { headers });
}
