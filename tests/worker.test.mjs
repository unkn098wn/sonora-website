import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import worker from '../worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEBSITE_DIR = path.resolve(__dirname, '..');

class MockKV {
  constructor(initial = {}) {
    this.store = new Map();
    for (const [k, v] of Object.entries(initial)) {
      if (typeof v === 'string') {
        this.store.set(k, { value: v, metadata: null });
      } else {
        this.store.set(k, { value: v.value, metadata: v.metadata ?? null });
      }
    }
  }

  async get(key) {
    const entry = this.store.get(key);
    return entry ? entry.value : null;
  }

  async put(key, value, options = {}) {
    this.store.set(key, {
      value: String(value),
      metadata: options && options.metadata ? structuredClone(options.metadata) : null,
    });
  }

  async delete(key) {
    this.store.delete(key);
  }

  async list({ prefix = '', cursor } = {}) {
    const all = Array.from(this.store.entries())
      .filter(([k]) => k.startsWith(prefix))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, entry]) => ({
        name,
        metadata: entry.metadata,
      }));
    const start = cursor ? Number(cursor) : 0;
    const pageSize = 3; // small page size to exercise cursor pagination
    const slice = all.slice(start, start + pageSize);
    const next = start + slice.length;
    const list_complete = next >= all.length;
    return {
      keys: slice,
      list_complete,
      cursor: list_complete ? undefined : String(next),
    };
  }
}

function makeEnv(kvInitial = {}, extra = {}) {
  return {
    SONORA_KV: new MockKV(kvInitial),
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(req.url);
        if (u.pathname === '/version.json') {
          return new Response(JSON.stringify({ version: '3.0.0', build_number: 10 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('Not Found', { status: 404 });
      },
    },
    ...extra,
  };
}

function makeCtx() {
  const promises = [];
  return {
    waitUntil(p) {
      promises.push(Promise.resolve(p));
    },
    async flush() {
      await Promise.all(promises);
    },
  };
}

test('GET /health and /api/version return 200 JSON (offline fetch mocked)', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"status":"online"}', { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv();
  const ctx = makeCtx();

  const hRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/health'), env, ctx);
  assert.equal(hRes.status, 200);
  const hJson = await hRes.json();
  assert.equal(hJson.status, 'online');
  assert.equal(hJson.kv_available, true);

  const vRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/version'), env, ctx);
  assert.equal(vRes.status, 200);
  const vJson = await vRes.json();
  assert.equal(vJson.version, '3.0.0');
  await ctx.flush();
});

test('Legacy library:* migration, guest filtering, and deduplication against TG users', async () => {
  const recentIso = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  const oldIso = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
  const env = makeEnv({
    'library:@wezreg': JSON.stringify({ account_id: '@wezreg', library: { playlists: [], favorites: [] }, updated_at: recentIso }),
    'library:960674720': JSON.stringify({ account_id: '960674720', library: { playlists: [], favorites: [] }, updated_at: recentIso }),
    'library:email_abcd1234': JSON.stringify({ account_id: 'email_abcd1234', library: { playlists: [{}], favorites: [] }, updated_at: recentIso }),
    'library:google_55667788': JSON.stringify({ account_id: 'google_55667788', library: { playlists: [], favorites: [] }, updated_at: oldIso }),
    'library:guest_default': JSON.stringify({ account_id: 'guest_default', library: { playlists: [], favorites: [] }, updated_at: recentIso }),
  });
  const ctx = makeCtx();

  const upRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        telegram_id: 960674720,
        username: 'wezreg',
        first_name: 'Admin',
        source: 'bot',
        event: 'login',
        bot_used: true,
        last_seen_at: recentIso,
      }),
    }),
    env,
    ctx
  );
  assert.equal(upRes.status, 200);
  const upJson = await upRes.json();
  assert.equal(upJson.user_id, 'tg_960674720');

  const statsRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/stats'), env, ctx);
  assert.equal(statsRes.status, 200);
  const stats = await statsRes.json();

  assert.equal(stats.success, true);
  assert.equal(stats.total_users, 3);
  assert.equal(stats.telegram_bot_users, 1);
  assert.equal(stats.app_users, 3);
  assert.equal(stats.breakdown.telegram, 1);
  assert.equal(stats.breakdown.email, 1);
  assert.equal(stats.breakdown.google, 1);
  assert.equal(stats.breakdown.cloud_sync, 3);
  assert.equal(stats.activity.online_now, 2);
  assert.equal(stats.activity.active_7d, 2);
  assert.equal(stats.activity.active_30d, 3);
  assert.equal(stats.storage.migrated_legacy_count, 2);
});

test('Nameless Telegram users with identical first_name never overwrite each other', async () => {
  const env = makeEnv();
  const ctx = makeCtx();

  for (const tgId of [100001, 100002]) {
    const res = await worker.fetch(
      new Request('https://sonora-website.sonoramusic.workers.dev/api/users/upsert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          telegram_id: tgId,
          username: '',
          first_name: 'Максим',
          display_name: 'Максим',
          source: 'bot',
          event: 'register',
        }),
      }),
      env,
      ctx
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.user_id, `tg_${tgId}`);
  }

  const statsRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/stats'), env, ctx);
  const stats = await statsRes.json();
  assert.equal(stats.total_users, 2);
  assert.equal(stats.telegram_bot_users, 2);
});

test('Email + Google sign-in with same email deduplicates while preserving both providers', async () => {
  const env = makeEnv();
  const ctx = makeCtx();

  await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SonoraAuthBot/2.8' },
      body: JSON.stringify({
        email: 'same@gmail.com',
        provider: 'email',
        source: 'app',
        event: 'register',
      }),
    }),
    env,
    ctx
  );

  await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SonoraAuthBot/2.8' },
      body: JSON.stringify({
        email: 'same@gmail.com',
        provider: 'google',
        source: 'app',
        event: 'login',
      }),
    }),
    env,
    ctx
  );

  const statsRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/stats'), env, ctx);
  const stats = await statsRes.json();
  assert.equal(stats.total_users, 1);
  assert.equal(stats.app_users, 1);
  assert.equal(stats.breakdown.email, 1);
  assert.equal(stats.breakdown.google, 1);
});

test('POST /api/library/sync ignores guests and tracks real app users with write throttling', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"status":"online"}', { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv();
  const ctx = makeCtx();

  const gRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/library/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: 'guest_default', library: { playlists: [], favorites: [] } }),
    }),
    env,
    ctx
  );
  assert.equal(gRes.status, 200);
  await ctx.flush();
  assert.equal(env.SONORA_KV.store.has('user:guest_default'), false);

  const uRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/library/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: 'email_test123', library: { playlists: [{}], favorites: [] } }),
    }),
    env,
    ctx
  );
  assert.equal(uRes.status, 200);
  await ctx.flush();
  assert.equal(env.SONORA_KV.store.has('user:email_test123'), true);

  const hbRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/heartbeat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: 'email_test123', source: 'app' }),
    }),
    env,
    ctx
  );
  const hbJson = await hbRes.json();
  assert.equal(hbJson.throttled, true);
});

test('Protected export pagination & lookup sanitize password_hash and honor SONORA_SYNC_SECRET', async () => {
  const env = makeEnv({}, { SONORA_SYNC_SECRET: 'super-secret-token' });
  const ctx = makeCtx();

  const unauthUpsert = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ account_id: 'email_abc', email: 'test@sonora.app' }),
    }),
    env,
    ctx
  );
  assert.equal(unauthUpsert.status, 401);

  const unauthExport = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/export'),
    env,
    ctx
  );
  assert.equal(unauthExport.status, 401);

  for (let i = 1; i <= 5; i++) {
    const authUpsert = await worker.fetch(
      new Request('https://sonora-website.sonoramusic.workers.dev/api/users/upsert', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Sonora-Key': 'super-secret-token',
        },
        body: JSON.stringify({
          email: `listener${i}@sonora.app`,
          provider: 'email',
          display_name: `Listener ${i}`,
          source: 'app',
          password_hash: 'should_not_leak',
          salt: 'secret_salt',
        }),
      }),
      env,
      ctx
    );
    assert.equal(authUpsert.status, 200);
  }

  const page1 = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/export?offset=0&limit=3', {
      headers: { 'X-Sonora-Key': 'super-secret-token' },
    }),
    env,
    ctx
  );
  assert.equal(page1.status, 200);
  const p1 = await page1.json();
  assert.equal(p1.total_keys, 5);
  assert.equal(p1.users.length, 3);
  assert.equal(p1.has_more, true);
  assert.equal(p1.next_offset, 3);
  assert.equal(p1.users[0].password_hash, undefined);
  assert.equal(p1.users[0].salt, undefined);

  const page2 = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/export?offset=3&limit=3', {
      headers: { 'X-Sonora-Key': 'super-secret-token' },
    }),
    env,
    ctx
  );
  const p2 = await page2.json();
  assert.equal(p2.users.length, 2);
  assert.equal(p2.has_more, false);

  const lookupRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/lookup?email=listener1@sonora.app'),
    env,
    ctx
  );
  assert.equal(lookupRes.status, 200);
  const lookupJson = await lookupRes.json();
  assert.equal(lookupJson.found, true);
  assert.equal(lookupJson.user.display_name, 'Listener 1');
});

test('Bot gateway proxy routes forward to SONORA_BOT_URL and return 502 on failure', async (t) => {
  const originalFetch = globalThis.fetch;
  let calledUrl = '';
  globalThis.fetch = async (url) => {
    calledUrl = String(url);
    if (calledUrl.includes('/api/check-user')) {
      return new Response(JSON.stringify({ exists: true, registered: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error('upstream down');
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv({}, { SONORA_BOT_URL: 'https://bot.example.com' });
  const ctx = makeCtx();

  const okRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/check-user?handle=wezreg'),
    env,
    ctx
  );
  assert.equal(okRes.status, 200);
  const okJson = await okRes.json();
  assert.equal(okJson.exists, true);
  assert.ok(calledUrl.startsWith('https://bot.example.com/api/check-user'));

  const errRes = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: 'wezreg', code: '123456' }),
    }),
    env,
    ctx
  );
  assert.equal(errRes.status, 502);
  await ctx.flush();
});

test('Orphaned placeholder user:tg_wezreg merges cleanly into user:tg_960674720 on bot upsert', async () => {
  const recentIso = new Date().toISOString();
  const env = makeEnv({
    'library:960674720': JSON.stringify({ account_id: '960674720', library: {}, updated_at: recentIso }),
    'library:@wezreg': JSON.stringify({ account_id: '@wezreg', library: {}, updated_at: recentIso }),
  });
  const ctx = makeCtx();

  // Stats runs FIRST before bot ever pushed @wezreg
  const s1 = await (await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/stats'), env, ctx)).json();
  assert.equal(s1.total_users, 2);

  // Now bot pushes tg_id=960674720 with username='wezreg' -> placeholder user:tg_wezreg merges & deletes!
  await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/users/upsert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        telegram_id: 960674720,
        username: 'wezreg',
        first_name: 'Admin',
        source: 'bot',
        event: 'login',
      }),
    }),
    env,
    ctx
  );

  assert.equal(env.SONORA_KV.store.has('user:tg_wezreg'), false);
  assert.equal(env.SONORA_KV.store.has('user:tg_960674720'), true);

  const s2 = await (await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/stats'), env, ctx)).json();
  assert.equal(s2.total_users, 1);
  assert.equal(s2.telegram_bot_users, 1);
  assert.equal(s2.app_users, 1);
  assert.equal(s2.breakdown.cloud_sync, 1);
});

test('Feedback, roadmap voting, redirects, and dynamic KV pages work cleanly', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"success":true}', { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const env = makeEnv({
    'page:index': '<html>edge-index</html>',
  });
  const ctx = makeCtx();

  // Feedback empty message -> 400; valid -> 200
  const badFb = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    }),
    env,
    ctx
  );
  assert.equal(badFb.status, 400);

  const okFb = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/feedback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'idea', name: 'Tester', contact: '@tester', message: 'Great sound' }),
    }),
    env,
    ctx
  );
  assert.equal(okFb.status, 200);
  const fbJson = await okFb.json();
  assert.equal(fbJson.success, true);
  assert.match(fbJson.ticket_id, /^SON-\d{4}$/);

  // Roadmap vote increments persisted count
  await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/api/roadmap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feature_id: 'carplay_auto' }),
    }),
    env,
    ctx
  );
  const rmRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/roadmap'), env, ctx);
  const rmJson = await rmRes.json();
  const carplay = rmJson.items.find((i) => i.id === 'carplay_auto');
  assert.equal(carplay.votes, 149);

  // Redirects for /downloads/* and /telegram
  const apkRedir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-v3.0.0-Android-ARM64.apk'),
    env,
    ctx
  );
  assert.equal(apkRedir.status, 302);
  assert.equal(
    apkRedir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v3.0.0/Sonora-v3.0.0-Android-ARM64.apk'
  );

  const fallbackApkRedir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-latest.apk'),
    env,
    ctx
  );
  assert.equal(fallbackApkRedir.status, 302);
  assert.equal(
    fallbackApkRedir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v3.0.0/Sonora-v3.0.0-Android.apk'
  );

  const armv7Redir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-v3.0.0-Android-armeabi-v7a.apk'),
    env,
    ctx
  );
  assert.equal(armv7Redir.status, 302);
  assert.equal(
    armv7Redir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v3.0.0/Sonora-v3.0.0-Android-armeabi-v7a.apk'
  );

  const portableRedir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-v3.0.0-Windows-x64-Portable.zip'),
    env,
    ctx
  );
  assert.equal(portableRedir.status, 302);
  assert.equal(
    portableRedir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v3.0.0/Sonora-v3.0.0-Windows-x64-Portable.zip'
  );

  const legacyV29Redir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-v2.9.0-Setup.exe'),
    env,
    ctx
  );
  assert.equal(legacyV29Redir.status, 302);
  assert.equal(
    legacyV29Redir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v2.9.0/Sonora-v2.9.0-Setup.exe'
  );

  const legacyRedir = await worker.fetch(
    new Request('https://sonora-website.sonoramusic.workers.dev/downloads/Sonora-v2.8.0-Setup.exe'),
    env,
    ctx
  );
  assert.equal(legacyRedir.status, 302);
  assert.equal(
    legacyRedir.headers.get('location'),
    'https://github.com/unkn098wn/sonora-website/releases/download/v2.8.0/Sonora-v2.8.0-Setup.exe'
  );

  const tgRedir = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/telegram'), env, ctx);
  assert.equal(tgRedir.status, 302);
  assert.equal(tgRedir.headers.get('location'), 'https://t.me/sonoramus1c_bot');

  // Dynamic KV page
  const idxRes = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/'), env, ctx);
  assert.equal(idxRes.status, 200);
  assert.equal(await idxRes.text(), '<html>edge-index</html>');

  await ctx.flush();
});

test('Server-side JS modules are excluded from env.ASSETS and index.html preserves all 7 init* IIFEs', () => {
  const assetsIgnore = fs.readFileSync(path.join(WEBSITE_DIR, '.assetsignore'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  assert.ok(assetsIgnore.includes('worker/'), '.assetsignore must exclude worker/ directory');
  assert.ok(assetsIgnore.includes('worker.js'), '.assetsignore must exclude worker.js');
  assert.ok(assetsIgnore.includes('.wrangler/'), '.assetsignore must exclude .wrangler/');
  assert.ok(assetsIgnore.includes('node_modules/'), '.assetsignore must exclude node_modules/');

  const appJs = fs.readFileSync(path.join(WEBSITE_DIR, 'assets', 'app.js'), 'utf8');
  for (const fnName of [
    'init3DSpectrogramCanvas',
    'init3DHeroTilt',
    'initAnimeCounters',
    'initEqTouchControls',
    'initCookieBanner',
    'initScrollFadeRays',
    'initAbyssSparks',
  ]) {
    assert.ok(appJs.includes(`function ${fnName}()`), `Missing preserved IIFE ${fnName}`);
  }

  const indexHtml = fs.readFileSync(path.join(WEBSITE_DIR, 'index.html'), 'utf8');
  assert.ok(!indexHtml.includes('sonoramusic.ru'), 'index.html must not contain stale sonoramusic.ru URLs');
  assert.ok(
    indexHtml.includes('https://sonora-website.sonoramusic.workers.dev/'),
    'index.html must reference workers.dev canonical/og URL'
  );
  for (const relPath of ['privacy.html', 'terms.html', 'assets/app.js', 'assets/styles.css']) {
    const full = path.join(WEBSITE_DIR, relPath);
    assert.ok(fs.existsSync(full), `Required website asset missing: ${relPath}`);
    const content = fs.readFileSync(full, 'utf8');
    assert.ok(!content.includes('sonoramusic.ru'), `${relPath} must not contain stale sonoramusic.ru URLs`);
  }
  assert.equal(fs.existsSync(path.join(WEBSITE_DIR, 'CNAME')), false, 'Unused sonoramusic.ru CNAME must be removed');
});

test('GET /api/version ignores stale KV page:version when static ASSETS version.json is newer, while allowing newer KV hotfix', async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('{"status":"online"}', { status: 200 });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const staleEnv = makeEnv({
    'page:version': JSON.stringify({ version: '2.9.0', build_number: 9 }),
  });
  const ctx = makeCtx();

  const res1 = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/version'), staleEnv, ctx);
  assert.equal(res1.status, 200);
  const v1 = await res1.json();
  assert.equal(v1.version, '3.0.0');
  assert.equal(v1.build_number, 10);

  const newerKvEnv = makeEnv({
    'page:version': JSON.stringify({ version: '3.0.1', build_number: 11 }),
  });
  const res2 = await worker.fetch(new Request('https://sonora-website.sonoramusic.workers.dev/api/version'), newerKvEnv, ctx);
  assert.equal(res2.status, 200);
  const v2 = await res2.json();
  assert.equal(v2.version, '3.0.1');
  assert.equal(v2.build_number, 11);

  await ctx.flush();
});
