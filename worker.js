const DEFAULT_BOT_ORIGIN = 'https://sonora-bot.onrender.com';
const ONLINE_WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const WRITE_THROTTLE_MS = 3 * 60 * 1000;

const GUEST_ACCOUNT_IDS = new Set([
  '',
  'guest',
  'guest_default',
  'default',
  'demo_session',
  'anonymous',
  'null',
  'undefined',
]);

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With, X-Sonora-Key',
    ...extra,
  };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: corsHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    }),
  });
}

function isGuestIdentifier(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return true;
  if (GUEST_ACCOUNT_IDS.has(clean)) return true;
  if (clean.startsWith('guest_') || clean.startsWith('demo_')) return true;
  return false;
}

async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = Array.from(new Uint8Array(digest));
  return arr.map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function timingSafeEqual(a, b) {
  const ha = await sha256Hex(String(a || ''));
  const hb = await sha256Hex(String(b || ''));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) {
    diff |= ha.charCodeAt(i) ^ hb.charCodeAt(i);
  }
  return diff === 0;
}

async function isAuthorizedSyncRequest(request, env) {
  const secret = String(env.SONORA_SYNC_SECRET || '').trim();
  if (!secret) return true;
  const headerKey =
    request.headers.get('X-Sonora-Key') ||
    (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!headerKey) return false;
  return timingSafeEqual(headerKey, secret);
}

function parseIsoMs(value) {
  if (!value) return 0;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : 0;
}

function pickEarliestIso(a, b) {
  const ma = parseIsoMs(a);
  const mb = parseIsoMs(b);
  if (!ma) return b || new Date().toISOString();
  if (!mb) return a;
  return ma <= mb ? a : b;
}

function pickLatestIso(a, b) {
  const ma = parseIsoMs(a);
  const mb = parseIsoMs(b);
  if (!ma) return b || null;
  if (!mb) return a;
  return ma >= mb ? a : b;
}

function uniqueNonEmpty(list) {
  const out = [];
  const seen = new Set();
  for (const item of list || []) {
    const clean = String(item || '').trim().toLowerCase();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function cleanTgUsername(raw) {
  const clean = String(raw || '').trim().replace(/^@+/, '');
  if (!clean) return '';
  if (/^[a-zA-Z0-9_]{3,64}$/.test(clean)) return clean;
  return '';
}

function parseNumericTgId(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  const s = String(raw).trim().toLowerCase().replace(/^@+/, '');
  if (/^\d{5,15}$/.test(s)) return Number(s);
  if (/^(tg_|id)(\d{5,15})$/.test(s)) {
    return Number(s.replace(/^(tg_|id)/, ''));
  }
  return null;
}

async function listAllKVKeys(kv, prefix, maxPages = 10) {
  const keys = [];
  let cursor = undefined;
  for (let page = 0; page < maxPages; page++) {
    const res = await kv.list({ prefix, cursor });
    if (Array.isArray(res.keys)) {
      keys.push(...res.keys);
    }
    if (res.list_complete || !res.cursor) break;
    cursor = res.cursor;
  }
  return keys;
}

async function buildAliasesFromUser(record) {
  const aliases = new Set(Array.isArray(record.aliases) ? record.aliases.map((x) => String(x).toLowerCase()) : []);
  if (record.user_id) aliases.add(String(record.user_id).toLowerCase());
  const tgId = parseNumericTgId(record.telegram_id);
  if (tgId) {
    aliases.add(String(tgId));
    aliases.add(`tg_${tgId}`);
    aliases.add(`id${tgId}`);
  }
  const uname = cleanTgUsername(record.username || record.linked_telegram || '');
  if (uname) {
    const low = uname.toLowerCase();
    aliases.add(low);
    aliases.add(`@${low}`);
    aliases.add(`tg_${low}`);
    const h1 = (await sha256Hex(low)).slice(0, 12);
    const h2 = (await sha256Hex(`@${low}`)).slice(0, 12);
    aliases.add(`tg_${h1}`);
    aliases.add(`tg_${h2}`);
  }
  const email = String(record.email || record.linked_email || '').trim().toLowerCase();
  if (email && email.includes('@')) {
    aliases.add(email);
    const eHash = (await sha256Hex(email)).slice(0, 8);
    const aHash = (await sha256Hex(email)).slice(0, 12);
    aliases.add(`email_${eHash}`);
    aliases.add(`google_${eHash}`);
    aliases.add(`apple_${aHash}`);
  }
  return Array.from(aliases).filter(Boolean);
}

async function buildAliasesFromMetadata(keyName, meta) {
  const aliases = new Set();
  const idFromKey = keyName.startsWith('user:') ? keyName.slice(5).toLowerCase() : keyName.toLowerCase();
  if (idFromKey) aliases.add(idFromKey);
  if (meta && typeof meta === 'object') {
    if (meta.id) aliases.add(String(meta.id).toLowerCase());
    if (meta.tg) {
      aliases.add(String(meta.tg));
      aliases.add(`tg_${meta.tg}`);
      aliases.add(`id${meta.tg}`);
    }
    if (meta.u) {
      const low = String(meta.u).toLowerCase().replace(/^@+/, '');
      if (low) {
        aliases.add(low);
        aliases.add(`@${low}`);
        aliases.add(`tg_${low}`);
        const h1 = (await sha256Hex(low)).slice(0, 12);
        const h2 = (await sha256Hex(`@${low}`)).slice(0, 12);
        aliases.add(`tg_${h1}`);
        aliases.add(`tg_${h2}`);
      }
    }
    if (meta.eh) {
      const eh = String(meta.eh).toLowerCase();
      aliases.add(`email_${eh}`);
      aliases.add(`google_${eh}`);
    }
    if (Array.isArray(meta.al)) {
      for (const a of meta.al) {
        if (a) aliases.add(String(a).toLowerCase());
      }
    }
  }
  return Array.from(aliases);
}

async function buildKVMetadata(record) {
  const email = String(record.email || record.linked_email || '').trim().toLowerCase();
  const eh = email && email.includes('@') ? (await sha256Hex(email)).slice(0, 8) : '';
  const meta = {
    id: record.user_id,
    tg: record.telegram_id || null,
    u: (record.username || '').replace(/^@+/, '').slice(0, 40),
    e: Boolean(email),
    eh,
    p: record.provider || 'app',
    provs: (record.providers || []).slice(0, 5),
    srcs: (record.sources || []).slice(0, 5),
    bot: Boolean(record.bot_used),
    app: Boolean(record.app_used),
    cs: Boolean(record.cloud_sync_used),
    reg: record.registered_at || null,
    seen: record.last_seen_at || record.last_login_at || record.registered_at || null,
    b_seen: record.last_bot_seen_at || null,
    a_seen: record.last_app_seen_at || null,
    lc: Number(record.login_count || 0),
  };
  return meta;
}

async function resolveCanonicalIdentity(payload) {
  const rawAccId = String(payload.account_id || payload.user_id || '').trim();
  const lowAccId = rawAccId.toLowerCase();
  const rawEmail = String(payload.email || payload.linked_email || '').trim().toLowerCase();
  const cleanEmail = rawEmail.includes('@') ? rawEmail : '';
  const providerHint = String(payload.provider || '').trim().toLowerCase();
  const rawUsername = payload.username || payload.handle || payload.linked_telegram || '';
  const uname = cleanTgUsername(rawUsername);
  const tgId =
    parseNumericTgId(payload.telegram_id) ||
    parseNumericTgId(rawAccId) ||
    parseNumericTgId(rawUsername);

  let canonicalId = '';
  let inferredProvider = providerHint;

  if (tgId) {
    canonicalId = `tg_${tgId}`;
    if (!inferredProvider) inferredProvider = 'telegram';
  } else if (lowAccId.startsWith('email_')) {
    canonicalId = lowAccId;
    if (!inferredProvider) inferredProvider = 'email';
  } else if (lowAccId.startsWith('google_')) {
    canonicalId = lowAccId;
    if (!inferredProvider) inferredProvider = 'google';
  } else if (lowAccId.startsWith('apple_')) {
    canonicalId = lowAccId;
    if (!inferredProvider) inferredProvider = 'apple';
  } else if (lowAccId.startsWith('tg_')) {
    canonicalId = lowAccId;
    if (!inferredProvider) inferredProvider = 'telegram';
  } else if (cleanEmail) {
    const h8 = (await sha256Hex(cleanEmail)).slice(0, 8);
    if (inferredProvider === 'google') {
      canonicalId = `google_${h8}`;
    } else if (inferredProvider === 'apple') {
      canonicalId = `apple_${(await sha256Hex(cleanEmail)).slice(0, 12)}`;
    } else {
      canonicalId = `email_${h8}`;
      if (!inferredProvider) inferredProvider = 'email';
    }
  } else if (uname) {
    canonicalId = `tg_${uname.toLowerCase()}`;
    if (!inferredProvider) inferredProvider = 'telegram';
  } else if (lowAccId) {
    canonicalId = lowAccId.replace(/[^a-z0-9_@.-]/g, '_');
    if (!inferredProvider) inferredProvider = 'app';
  }

  return {
    canonicalId,
    tgId,
    uname,
    cleanEmail,
    inferredProvider: inferredProvider || 'app',
    rawAccId: lowAccId,
  };
}

async function inferLegacyLibraryInfo(rawAccountId) {
  const acc = String(rawAccountId || '').trim().toLowerCase();
  if (isGuestIdentifier(acc)) return null;

  const tgId = parseNumericTgId(acc);
  if (tgId) {
    return {
      canonicalId: `tg_${tgId}`,
      tgId,
      username: '',
      email: '',
      provider: 'telegram',
      aliases: [String(tgId), `tg_${tgId}`, `id${tgId}`],
    };
  }
  if (acc.startsWith('email_')) {
    return {
      canonicalId: acc,
      tgId: null,
      username: '',
      email: '',
      provider: 'email',
      aliases: [acc],
    };
  }
  if (acc.startsWith('google_')) {
    return {
      canonicalId: acc,
      tgId: null,
      username: '',
      email: '',
      provider: 'google',
      aliases: [acc],
    };
  }
  if (acc.startsWith('apple_')) {
    return {
      canonicalId: acc,
      tgId: null,
      username: '',
      email: '',
      provider: 'apple',
      aliases: [acc],
    };
  }
  if (acc.startsWith('tg_')) {
    const suffix = acc.slice(3);
    return {
      canonicalId: acc,
      tgId: null,
      username: /^[a-f0-9]{12}$/.test(suffix) ? '' : suffix,
      email: '',
      provider: 'telegram',
      aliases: [acc, ...(suffix ? [suffix, `@${suffix}`] : [])],
    };
  }
  if (acc.includes('@') && acc.includes('.')) {
    const h8 = (await sha256Hex(acc)).slice(0, 8);
    return {
      canonicalId: `email_${h8}`,
      tgId: null,
      username: '',
      email: acc,
      provider: 'email',
      aliases: [acc, `email_${h8}`, `google_${h8}`],
    };
  }
  const cleanHandle = acc.replace(/^@+/, '');
  if (cleanHandle) {
    return {
      canonicalId: `tg_${cleanHandle}`,
      tgId: null,
      username: cleanHandle,
      email: '',
      provider: 'telegram',
      aliases: [acc, cleanHandle, `@${cleanHandle}`, `tg_${cleanHandle}`],
    };
  }
  return null;
}

async function findExistingUserKey(kv, identity) {
  // 1. Direct canonical key check
  const directKey = `user:${identity.canonicalId}`;
  const directRaw = await kv.get(directKey);
  if (directRaw) {
    return { key: directKey, record: JSON.parse(directRaw) };
  }

  // 2. Check alias keys via list({ prefix: 'user:' })
  const userKeys = await listAllKVKeys(kv, 'user:', 10);
  const candidates = new Set([identity.canonicalId, identity.rawAccId].filter(Boolean));
  if (identity.tgId) {
    candidates.add(String(identity.tgId));
    candidates.add(`tg_${identity.tgId}`);
  }
  if (identity.cleanEmail) {
    const e8 = (await sha256Hex(identity.cleanEmail)).slice(0, 8);
    candidates.add(`email_${e8}`);
    candidates.add(`google_${e8}`);
  }
  if (identity.uname) {
    const low = identity.uname.toLowerCase();
    candidates.add(low);
    candidates.add(`@${low}`);
    candidates.add(`tg_${low}`);
    candidates.add(`tg_${(await sha256Hex(low)).slice(0, 12)}`);
    candidates.add(`tg_${(await sha256Hex(`@${low}`)).slice(0, 12)}`);
  }

  for (const k of userKeys) {
    const meta = k.metadata || {};
    // Never overwrite a user record with a DIFFERENT telegram_id
    if (identity.tgId && meta.tg && Number(meta.tg) !== Number(identity.tgId)) {
      continue;
    }
    const aliases = await buildAliasesFromMetadata(k.name, meta);
    if (aliases.some((a) => candidates.has(a))) {
      // Wait: if candidate only matched username, ensure no conflicting telegram_id
      const raw = await kv.get(k.name);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (identity.tgId && parsed.telegram_id && Number(parsed.telegram_id) !== Number(identity.tgId)) {
        continue;
      }
      return { key: k.name, record: parsed };
    }
  }

  return { key: directKey, record: null };
}

async function upsertUserInKV(kv, payload, options = {}) {
  const rawId = payload.account_id || payload.user_id || payload.telegram_id || payload.email || payload.username || payload.handle;
  if (isGuestIdentifier(rawId) && !payload.telegram_id && !payload.email) {
    return { ignored: 'guest' };
  }
  if (isGuestIdentifier(payload.account_id) && payload.account_id) {
    return { ignored: 'guest' };
  }

  const identity = await resolveCanonicalIdentity(payload);
  if (!identity.canonicalId) {
    return { ignored: 'empty_identity' };
  }

  const nowIso = new Date().toISOString();
  const eventType = String(payload.event || 'upsert').toLowerCase();
  const source = String(payload.source || '').trim().toLowerCase();
  const isPureThrottleable =
    options.throttleIfRecent && (eventType === 'heartbeat' || eventType === 'sync');

  const found = await findExistingUserKey(kv, identity);
  let existing = found.record;
  let targetKey = found.key;

  // Upgrade placeholder key (e.g. user:tg_username or user:tg_<hash>) to user:tg_<tg_id>
  const extraKeysToDelete = [];
  if (existing && identity.tgId && targetKey !== `user:tg_${identity.tgId}`) {
    extraKeysToDelete.push(targetKey);
    targetKey = `user:tg_${identity.tgId}`;
  }

  // Merge any orphaned handle-placeholder key (e.g., migrated from library:@handle before tg_id was known)
  if (identity.tgId && identity.uname) {
    const lowU = identity.uname.toLowerCase();
    const h1 = (await sha256Hex(lowU)).slice(0, 12);
    const h2 = (await sha256Hex(`@${lowU}`)).slice(0, 12);
    for (const candidatePlaceholder of [`user:tg_${lowU}`, `user:tg_${h1}`, `user:tg_${h2}`]) {
      if (candidatePlaceholder === targetKey || extraKeysToDelete.includes(candidatePlaceholder)) continue;
      const pRaw = await kv.get(candidatePlaceholder);
      if (!pRaw) continue;
      try {
        const pRec = JSON.parse(pRaw);
        if (pRec.telegram_id && Number(pRec.telegram_id) !== Number(identity.tgId)) continue;
        if (existing) {
          existing.sources = uniqueNonEmpty([...(existing.sources || []), ...(pRec.sources || [])]);
          existing.providers = uniqueNonEmpty([...(existing.providers || []), ...(pRec.providers || [])]);
          existing.cloud_sync_used = Boolean(existing.cloud_sync_used || pRec.cloud_sync_used);
          existing.app_used = Boolean(existing.app_used || pRec.app_used);
          existing.bot_used = Boolean(existing.bot_used || pRec.bot_used);
          existing.registered_at = pickEarliestIso(existing.registered_at, pRec.registered_at);
          existing.last_seen_at = pickLatestIso(existing.last_seen_at, pRec.last_seen_at);
          existing.last_app_seen_at = pickLatestIso(existing.last_app_seen_at, pRec.last_app_seen_at);
          existing.login_count = Math.max(Number(existing.login_count || 0), Number(pRec.login_count || 0));
        } else {
          existing = pRec;
        }
        extraKeysToDelete.push(candidatePlaceholder);
      } catch (_) {}
    }
  }

  if (existing && isPureThrottleable) {
    const prevSeenMs = parseIsoMs(existing.last_seen_at);
    const hasNewSource = source && !(existing.sources || []).includes(source);
    const hasNewProvider =
      identity.inferredProvider && !(existing.providers || []).includes(identity.inferredProvider);
    if (!hasNewSource && !hasNewProvider && extraKeysToDelete.length === 0 && nowIso && Date.now() - prevSeenMs < WRITE_THROTTLE_MS) {
      return {
        success: true,
        throttled: true,
        user_id: existing.user_id,
        record: existing,
      };
    }
  }

  const incomingSources = [];
  if (Array.isArray(payload.sources)) incomingSources.push(...payload.sources);
  if (source) incomingSources.push(source);
  if (payload.bot_used) incomingSources.push('bot');
  if (payload.app_used) incomingSources.push('app');
  if (payload.cloud_sync_used) incomingSources.push('cloud_sync');
  if (!incomingSources.length) incomingSources.push('app');

  const mergedSources = uniqueNonEmpty([...(existing?.sources || []), ...incomingSources]);
  if (mergedSources.includes('cloud_sync') && !mergedSources.includes('app')) {
    mergedSources.push('app');
  }

  const incomingProviders = [];
  if (Array.isArray(payload.providers)) incomingProviders.push(...payload.providers);
  if (identity.inferredProvider && identity.inferredProvider !== 'cloud_sync' && identity.inferredProvider !== 'app') {
    incomingProviders.push(identity.inferredProvider);
  }
  if (payload.telegram_id || existing?.telegram_id) incomingProviders.push('telegram');
  if (identity.cleanEmail || existing?.email) {
    if (!incomingProviders.includes('google') && !incomingProviders.includes('apple')) {
      incomingProviders.push('email');
    }
  }
  const mergedProviders = uniqueNonEmpty([...(existing?.providers || []), ...incomingProviders]);

  const botUsed = Boolean(existing?.bot_used || mergedSources.includes('bot') || payload.bot_used);
  const cloudSyncUsed = Boolean(existing?.cloud_sync_used || mergedSources.includes('cloud_sync') || payload.cloud_sync_used);
  const appUsed = Boolean(
    existing?.app_used ||
      mergedSources.includes('app') ||
      cloudSyncUsed ||
      mergedProviders.some((p) => p === 'email' || p === 'google' || p === 'apple') ||
      payload.app_used
  );

  const incomingLoginCount = Number(payload.login_count || 0);
  const baseLoginCount = Number(existing?.login_count || 0);
  const nextLoginCount =
    eventType === 'login' || eventType === 'register'
      ? Math.max(baseLoginCount + 1, incomingLoginCount, 1)
      : Math.max(baseLoginCount, incomingLoginCount);

  const eventTs = payload.last_seen_at || payload.updated_at || nowIso;
  const regAt = pickEarliestIso(existing?.registered_at, payload.registered_at || eventTs);
  const lastSeenAt = pickLatestIso(existing?.last_seen_at, eventTs) || nowIso;
  const lastBotSeenAt =
    source === 'bot' || payload.bot_used
      ? pickLatestIso(existing?.last_bot_seen_at, payload.last_bot_seen_at || eventTs)
      : existing?.last_bot_seen_at || payload.last_bot_seen_at || null;
  const lastAppSeenAt =
    source === 'app' || source === 'cloud_sync' || payload.app_used || payload.cloud_sync_used
      ? pickLatestIso(existing?.last_app_seen_at, payload.last_app_seen_at || eventTs)
      : existing?.last_app_seen_at || payload.last_app_seen_at || null;

  const finalCanonicalId = targetKey.replace(/^user:/, '');
  const finalUsername = identity.uname || existing?.username || '';
  const finalEmail = identity.cleanEmail || existing?.email || '';
  const finalLinkedEmail = String(payload.linked_email || existing?.linked_email || finalEmail || '').trim().toLowerCase();
  const finalLinkedTg =
    String(payload.linked_telegram || existing?.linked_telegram || '').trim() ||
    (finalUsername ? `@${finalUsername}` : '');

  const record = {
    user_id: finalCanonicalId,
    telegram_id: identity.tgId || existing?.telegram_id || null,
    username: finalUsername,
    first_name: String(payload.first_name || existing?.first_name || '').trim(),
    last_name: String(payload.last_name || existing?.last_name || '').trim(),
    display_name:
      String(payload.display_name || '').trim() ||
      existing?.display_name ||
      (finalUsername ? `@${finalUsername}` : finalCanonicalId),
    email: finalEmail,
    linked_email: finalLinkedEmail,
    linked_telegram: finalLinkedTg,
    provider: existing?.provider || identity.inferredProvider || mergedProviders[0] || 'app',
    providers: mergedProviders,
    sources: mergedSources,
    bot_used: botUsed,
    app_used: appUsed,
    cloud_sync_used: cloudSyncUsed,
    registered_at: regAt,
    last_seen_at: lastSeenAt,
    last_login_at: pickLatestIso(existing?.last_login_at, payload.last_login_at || (eventType === 'login' ? nowIso : null)) || lastSeenAt,
    last_bot_seen_at: lastBotSeenAt,
    last_app_seen_at: lastAppSeenAt,
    login_count: nextLoginCount,
    device: String(payload.device || existing?.device || '').trim() || null,
    app_version: String(payload.app_version || existing?.app_version || '').trim() || null,
    avatar_file: payload.avatar_file || existing?.avatar_file || null,
    aliases: uniqueNonEmpty([
      ...(existing?.aliases || []),
      identity.rawAccId,
      finalCanonicalId,
    ]),
    updated_at: nowIso,
  };

  record.aliases = await buildAliasesFromUser(record);
  const metadata = await buildKVMetadata(record);

  await kv.put(targetKey, JSON.stringify(record), { metadata });
  for (const delKey of extraKeysToDelete) {
    if (delKey && delKey !== targetKey) {
      await kv.delete(delKey).catch(() => {});
    }
  }

  return {
    success: true,
    created: !existing,
    user_id: record.user_id,
    record,
  };
}

async function computeStatsAndMaybeMigrate(env, options = {}) {
  const kv = env.SONORA_KV;
  if (!kv) {
    return {
      success: false,
      error: 'KV storage binding unavailable',
      storage: { kv_connected: false, source: 'unavailable' },
    };
  }

  const migrateLimit = Number.isFinite(options.migrateLimit) ? options.migrateLimit : 8;
  const nowMs = Date.now();
  const userKeys = await listAllKVKeys(kv, 'user:', 10);
  const libraryKeys = await listAllKVKeys(kv, 'library:', 10);

  const users = [];
  const aliasToUserIdx = new Map();
  let getBudget = 16;
  let putBudget = migrateLimit;

  for (const k of userKeys) {
    let meta = k.metadata;
    if (!meta || typeof meta !== 'object' || !meta.id) {
      if (getBudget > 0) {
        getBudget--;
        try {
          const raw = await kv.get(k.name);
          if (raw) {
            const parsed = JSON.parse(raw);
            meta = await buildKVMetadata(parsed);
            if (putBudget > 0) {
              putBudget--;
              await kv.put(k.name, raw, { metadata: meta });
            }
          }
        } catch (_) {}
      }
    }
    if (!meta || !meta.id) {
      meta = {
        id: k.name.replace(/^user:/, ''),
        p: 'app',
        provs: [],
        srcs: ['app'],
        app: true,
        bot: false,
        cs: false,
      };
    }

    const userSummary = {
      key: k.name,
      id: String(meta.id).toLowerCase(),
      tg: meta.tg || null,
      u: String(meta.u || '').toLowerCase(),
      e: Boolean(meta.e),
      eh: String(meta.eh || '').toLowerCase(),
      p: String(meta.p || 'app').toLowerCase(),
      provs: Array.isArray(meta.provs) ? meta.provs.map((x) => String(x).toLowerCase()) : [],
      srcs: Array.isArray(meta.srcs) ? meta.srcs.map((x) => String(x).toLowerCase()) : [],
      bot: Boolean(meta.bot),
      app: Boolean(meta.app),
      cs: Boolean(meta.cs),
      seenMs: parseIsoMs(meta.seen || meta.a_seen || meta.b_seen || meta.reg),
    };

    const idx = users.length;
    users.push(userSummary);
    const aliases = await buildAliasesFromMetadata(k.name, meta);
    for (const a of aliases) {
      if (!aliasToUserIdx.has(a)) aliasToUserIdx.set(a, idx);
    }
  }

  // Pick up legacy library:* keys and deduplicate against user:* records
  let migratedCount = 0;
  let pendingMigrationCount = 0;
  let validLibraryCount = 0;

  for (const lk of libraryKeys) {
    const rawAccId = lk.name.slice('library:'.length).trim().toLowerCase();
    if (isGuestIdentifier(rawAccId)) continue;
    validLibraryCount++;

    const inferred = await inferLegacyLibraryInfo(rawAccId);
    if (!inferred) continue;

    let matchedIdx = undefined;
    for (const alias of [rawAccId, inferred.canonicalId, ...inferred.aliases]) {
      if (aliasToUserIdx.has(alias)) {
        matchedIdx = aliasToUserIdx.get(alias);
        break;
      }
    }

    if (matchedIdx !== undefined) {
      const u = users[matchedIdx];
      u.cs = true;
      u.app = true;
      if (!u.srcs.includes('cloud_sync')) u.srcs.push('cloud_sync');
      if (!u.srcs.includes('app')) u.srcs.push('app');
      continue;
    }

    // Unmigrated library:* key -> include immediately in stats & materialize user:* up to budget
    let seenMs = 0;
    let updatedAtIso = new Date().toISOString();
    if (putBudget > 0 && getBudget > 0) {
      putBudget--;
      getBudget--;
      try {
        const rawLib = await kv.get(lk.name);
        if (rawLib) {
          const parsedLib = JSON.parse(rawLib);
          if (parsedLib && parsedLib.updated_at) {
            updatedAtIso = parsedLib.updated_at;
            seenMs = parseIsoMs(parsedLib.updated_at);
          }
        }
        const newRecord = {
          user_id: inferred.canonicalId,
          telegram_id: inferred.tgId,
          username: inferred.username,
          first_name: '',
          last_name: '',
          display_name: inferred.username ? `@${inferred.username}` : inferred.canonicalId,
          email: inferred.email,
          linked_email: inferred.email,
          linked_telegram: inferred.username ? `@${inferred.username}` : '',
          provider: inferred.provider,
          providers: [inferred.provider],
          sources: ['app', 'cloud_sync'],
          bot_used: false,
          app_used: true,
          cloud_sync_used: true,
          registered_at: updatedAtIso,
          last_seen_at: updatedAtIso,
          last_login_at: updatedAtIso,
          last_bot_seen_at: null,
          last_app_seen_at: updatedAtIso,
          login_count: 1,
          device: null,
          app_version: null,
          avatar_file: null,
          aliases: uniqueNonEmpty([rawAccId, inferred.canonicalId, ...inferred.aliases]),
          updated_at: new Date().toISOString(),
        };
        newRecord.aliases = await buildAliasesFromUser(newRecord);
        const newMeta = await buildKVMetadata(newRecord);
        await kv.put(`user:${inferred.canonicalId}`, JSON.stringify(newRecord), { metadata: newMeta });
        migratedCount++;
      } catch (_) {
        pendingMigrationCount++;
      }
    } else {
      pendingMigrationCount++;
    }

    const newSummary = {
      key: `user:${inferred.canonicalId}`,
      id: inferred.canonicalId,
      tg: inferred.tgId,
      u: inferred.username,
      e: Boolean(inferred.email),
      eh: inferred.email ? (await sha256Hex(inferred.email)).slice(0, 8) : '',
      p: inferred.provider,
      provs: [inferred.provider],
      srcs: ['app', 'cloud_sync'],
      bot: false,
      app: true,
      cs: true,
      seenMs,
    };
    const newIdx = users.length;
    users.push(newSummary);
    for (const a of [rawAccId, inferred.canonicalId, ...inferred.aliases]) {
      aliasToUserIdx.set(a, newIdx);
    }
  }

  let tgBotUsers = 0;
  let appUsers = 0;
  let bothUsers = 0;
  let emailUsers = 0;
  let googleUsers = 0;
  let telegramProviderUsers = 0;
  let appleUsers = 0;
  let cloudSyncUsers = 0;
  let onlineNow = 0;
  let active24h = 0;
  let active7d = 0;
  let active30d = 0;

  for (const u of users) {
    const isBot = u.bot || u.srcs.includes('bot');
    const isCs = u.cs || u.srcs.includes('cloud_sync');
    const provs = new Set(u.provs);
    if (u.p) provs.add(u.p);
    if (u.tg || u.id.startsWith('tg_')) provs.add('telegram');
    if (u.id.startsWith('email_')) provs.add('email');
    if (u.id.startsWith('google_')) provs.add('google');
    if (u.id.startsWith('apple_')) provs.add('apple');

    const isApp =
      u.app ||
      u.srcs.includes('app') ||
      isCs ||
      provs.has('email') ||
      provs.has('google') ||
      provs.has('apple');

    if (isBot) tgBotUsers++;
    if (isApp) appUsers++;
    if (isBot && isApp) bothUsers++;
    if (provs.has('email')) emailUsers++;
    if (provs.has('google')) googleUsers++;
    if (provs.has('telegram')) telegramProviderUsers++;
    if (provs.has('apple')) appleUsers++;
    if (isCs) cloudSyncUsers++;

    if (u.seenMs > 0) {
      const age = nowMs - u.seenMs;
      if (age <= ONLINE_WINDOW_MS) onlineNow++;
      if (age <= DAY_MS) active24h++;
      if (age <= WEEK_MS) active7d++;
      if (age <= MONTH_MS) active30d++;
    }
  }

  return {
    success: true,
    total_users: users.length,
    telegram_bot_users: tgBotUsers,
    app_users: appUsers,
    both_bot_and_app_users: bothUsers,
    breakdown: {
      email: emailUsers,
      google: googleUsers,
      telegram: telegramProviderUsers,
      apple: appleUsers,
      cloud_sync: cloudSyncUsers,
    },
    activity: {
      online_now: onlineNow,
      active_24h: active24h,
      active_7d: active7d,
      active_30d: active30d,
    },
    storage: {
      kv_connected: true,
      kv_users_count: userKeys.length + migratedCount,
      kv_legacy_libraries_count: validLibraryCount,
      migrated_legacy_count: migratedCount,
      pending_migration_count: pendingMigrationCount,
      source: 'cloudflare_kv',
    },
    updated_at: new Date().toISOString(),
  };
}

function sanitizeUserForExport(record, includeSecrets = false) {
  if (!record || typeof record !== 'object') return null;
  const copy = { ...record };
  if (!includeSecrets) {
    delete copy.password_hash;
    delete copy.salt;
  }
  return copy;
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

function shouldProxyToBot(pathname) {
  return BOT_PROXY_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname === prefix
  );
}

async function proxyToBot(request, env, url) {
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

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    reqInit.signal = controller.signal;
    const upstream = await fetch(targetUrl, reqInit);
    clearTimeout(timer);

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
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const botOrigin = (env.SONORA_BOT_URL || DEFAULT_BOT_ORIGIN).replace(/\/+$/, '');

    // Keep-alive ping to Render cloud bot (skip internal KV/stats/health routes to prevent feedback loops)
    const isInternalBotCall =
      url.pathname.startsWith('/api/users') ||
      url.pathname === '/api/stats' ||
      url.pathname === '/health' ||
      (request.headers.get('User-Agent') || '').includes('SonoraAuthBot');
    if (ctx && ctx.waitUntil && !isInternalBotCall) {
      ctx.waitUntil(fetch(`${botOrigin}/health`).catch(() => {}));
    }

    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(),
      });
    }

    // Health endpoint
    if (url.pathname === '/health') {
      return jsonResponse({
        status: 'online',
        service: 'Sonora Cloud Edge',
        version: '2.8.0',
        kv_available: Boolean(env.SONORA_KV),
        time: new Date().toISOString(),
      });
    }

    // Version endpoint (alias for UpdateService fallback)
    if (url.pathname === '/api/version') {
      if (env.SONORA_KV) {
        const kvVersion = await env.SONORA_KV.get('page:version');
        if (kvVersion) {
          return new Response(kvVersion, {
            status: 200,
            headers: corsHeaders({ 'Content-Type': 'application/json; charset=utf-8' }),
          });
        }
      }
      if (env.ASSETS) {
        const assetReq = new Request(new URL('/version.json', url.origin), { method: 'GET' });
        const assetResp = await env.ASSETS.fetch(assetReq);
        const clonedHeaders = new Headers(assetResp.headers);
        clonedHeaders.set('Access-Control-Allow-Origin', '*');
        return new Response(assetResp.body, {
          status: assetResp.status,
          headers: clonedHeaders,
        });
      }
      return jsonResponse({ error: 'version manifest unavailable' }, 404);
    }

    // Live Statistics Endpoint (backed by SONORA_KV + automatic legacy library:* pickup)
    if (url.pathname === '/api/stats') {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }
      try {
        const migrate = url.searchParams.get('migrate') !== '0';
        const stats = await computeStatsAndMaybeMigrate(env, {
          migrateLimit: migrate ? 8 : 0,
        });
        return jsonResponse(stats, 200);
      } catch (err) {
        return jsonResponse({ success: false, error: String(err) }, 500);
      }
    }

    // Migrate legacy library:* keys into user:* records
    if (url.pathname === '/api/users/migrate-legacy' && request.method === 'POST') {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }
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

    // Track / Upsert / Heartbeat User into SONORA_KV
    if (
      (url.pathname === '/api/users/track' ||
        url.pathname === '/api/auth/track' ||
        url.pathname === '/api/users/heartbeat' ||
        url.pathname === '/api/users/upsert') &&
      request.method === 'POST'
    ) {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }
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

    // Single User Lookup from SONORA_KV (sanitized, no password_hash/salt)
    if (url.pathname === '/api/users/lookup' && request.method === 'GET') {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }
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

    // Export Users Directory for Bot Hydration (paginated to stay under subrequest limits)
    if (url.pathname === '/api/users/export' && request.method === 'GET') {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }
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
              const parsed = JSON.parse(raw);
              const safe = sanitizeUserForExport(parsed, false);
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

    // Cloud Library Sync Endpoints (plus /api/user/library alias)
    if (url.pathname === '/api/library/sync' || url.pathname === '/api/user/library') {
      if (!env.SONORA_KV) {
        return jsonResponse({ success: false, error: 'KV storage binding unavailable' }, 503);
      }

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
            library: library,
            updated_at: new Date().toISOString(),
          };

          await env.SONORA_KV.put(
            `library:${accountId.toLowerCase()}`,
            JSON.stringify(record)
          );

          // Automatically track/update real (non-guest) user in SONORA_KV for live stats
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

    // Feedback & Bug Reports API
    if (url.pathname === '/api/feedback') {
      if (request.method === 'POST') {
        try {
          const body = await request.json();
          const category = (body.category || 'bug').trim().toLowerCase();
          const name = (body.name || 'Слушатель Sonora').trim();
          const contact = (body.contact || '').trim();
          const message = (body.message || '').trim();
          const version = (body.version || 'v2.8.0').trim();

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
            await env.SONORA_KV.put(
              `feedback:${Date.now()}:${ticketId}`,
              JSON.stringify(report)
            );
          }

          // Forward to Render cloud bot so Admin (@wezreg, ID: 960674720) receives instant Telegram alert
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

      return jsonResponse({ success: false, error: 'Method not allowed' }, 405);
    }

    // Public Interactive Roadmap API
    if (url.pathname === '/api/roadmap') {
      const defaultRoadmap = [
        { id: 'carplay_auto', title: 'Поддержка Android Auto и Apple CarPlay', category: 'Платформы', votes: 148 },
        { id: 'airplay_cast', title: 'Беспроводной стриминг (AirPlay, Chromecast, DLNA)', category: 'Связь', votes: 122 },
        { id: 'smart_lyrics', title: 'Синхронный перевод иностранных песен на русский язык', category: 'Караоке', votes: 99 },
        { id: 'listen_together', title: 'Комнаты совместного прослушивания (Listen Along с друзьями)', category: 'Сообщество', votes: 89 },
        { id: 'smart_ai_wave', title: 'Умная Моя Волна: фильтрация по BPM, настроению и эпохам', category: 'Рекомендации', votes: 139 },
      ];

      if (request.method === 'GET') {
        let items = defaultRoadmap;
        if (env.SONORA_KV) {
          try {
            const stored = await env.SONORA_KV.get('roadmap_votes');
            if (stored) {
              const voteMap = JSON.parse(stored);
              items = defaultRoadmap.map((item) => ({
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

    // Proxy Bot Auth / Avatar / OAuth / Playlist requests if routed through Cloudflare Edge
    if (shouldProxyToBot(url.pathname)) {
      return proxyToBot(request, env, url);
    }

    // Downloads redirect to official GitHub Releases (2 official installers)
    if (url.pathname.startsWith('/downloads/')) {
      const fileName = url.pathname.replace('/downloads/', '');
      let targetFile = fileName;
      if (fileName.toLowerCase().includes('android') || fileName.toLowerCase().endsWith('.apk')) {
        targetFile = 'Sonora-v2.8.0-Android.apk';
      } else if (fileName.toLowerCase().includes('setup') || fileName.toLowerCase().includes('windows') || fileName.toLowerCase().endsWith('.exe')) {
        targetFile = 'Sonora-v2.8.0-Setup.exe';
      }
      return Response.redirect(
        `https://github.com/unkn098wn/sonora-website/releases/download/v2.8.0/${targetFile}`,
        302
      );
    }

    // Telegram and Bot shortcuts
    if (url.pathname === '/telegram' || url.pathname === '/bot') {
      return Response.redirect('https://t.me/sonoramus1c_bot', 302);
    }

    // Dynamic Edge Page Serving via SONORA_KV
    if (env.SONORA_KV) {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const page = await env.SONORA_KV.get('page:index');
        if (page) {
          return new Response(page, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=0, must-revalidate',
            },
          });
        }
      }
      if (url.pathname === '/privacy' || url.pathname === '/privacy.html') {
        const page = await env.SONORA_KV.get('page:privacy');
        if (page) {
          return new Response(page, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=0, must-revalidate',
            },
          });
        }
      }
      if (url.pathname === '/terms' || url.pathname === '/terms.html') {
        const page = await env.SONORA_KV.get('page:terms');
        if (page) {
          return new Response(page, {
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'public, max-age=0, must-revalidate',
            },
          });
        }
      }
      if (url.pathname === '/version.json') {
        const page = await env.SONORA_KV.get('page:version');
        if (page) {
          return new Response(page, {
            headers: {
              'Content-Type': 'application/json; charset=utf-8',
              'Access-Control-Allow-Origin': '*',
            },
          });
        }
      }
    }

    return env.ASSETS.fetch(request);
  },

  async scheduled(event, env, ctx) {
    const botOrigin = (env.SONORA_BOT_URL || DEFAULT_BOT_ORIGIN).replace(/\/+$/, '');
    if (ctx && ctx.waitUntil) {
      ctx.waitUntil(fetch(`${botOrigin}/health`).catch(() => {}));
    }
  },
};
