import {
  buildAliasesFromMetadata,
  buildAliasesFromUser,
  buildKVMetadata,
  inferLegacyLibraryInfo,
  isGuestIdentifier,
  listAllKVKeys,
  parseIsoMs,
  pickEarliestIso,
  pickLatestIso,
  resolveCanonicalIdentity,
  sha256Hex,
  uniqueNonEmpty,
} from './identity.js';

const ONLINE_WINDOW_MS = 15 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;
const MONTH_MS = 30 * DAY_MS;
const WRITE_THROTTLE_MS = 3 * 60 * 1000;

export async function findExistingUserKey(kv, identity) {
  const directKey = `user:${identity.canonicalId}`;
  const directRaw = await kv.get(directKey);
  if (directRaw) {
    return { key: directKey, record: JSON.parse(directRaw) };
  }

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
    if (identity.tgId && meta.tg && Number(meta.tg) !== Number(identity.tgId)) {
      continue;
    }
    const aliases = await buildAliasesFromMetadata(k.name, meta);
    if (aliases.some((a) => candidates.has(a))) {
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

export async function upsertUserInKV(kv, payload, options = {}) {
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

  const extraKeysToDelete = [];
  if (existing && identity.tgId && targetKey !== `user:tg_${identity.tgId}`) {
    extraKeysToDelete.push(targetKey);
    targetKey = `user:tg_${identity.tgId}`;
  }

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
    aliases: uniqueNonEmpty([...(existing?.aliases || []), identity.rawAccId, finalCanonicalId]),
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

export async function computeStatsAndMaybeMigrate(env, options = {}) {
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
