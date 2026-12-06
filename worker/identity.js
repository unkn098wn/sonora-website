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

export function isGuestIdentifier(raw) {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return true;
  if (GUEST_ACCOUNT_IDS.has(clean)) return true;
  if (clean.startsWith('guest_') || clean.startsWith('demo_')) return true;
  return false;
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function parseIsoMs(value) {
  if (!value) return 0;
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : 0;
}

export function pickEarliestIso(a, b) {
  const ma = parseIsoMs(a);
  const mb = parseIsoMs(b);
  if (!ma) return b || new Date().toISOString();
  if (!mb) return a;
  return ma <= mb ? a : b;
}

export function pickLatestIso(a, b) {
  const ma = parseIsoMs(a);
  const mb = parseIsoMs(b);
  if (!ma) return b || null;
  if (!mb) return a;
  return ma >= mb ? a : b;
}

export function uniqueNonEmpty(list) {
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

export function cleanTgUsername(raw) {
  const clean = String(raw || '').trim().replace(/^@+/, '');
  if (!clean) return '';
  if (/^[a-zA-Z0-9_]{3,64}$/.test(clean)) return clean;
  return '';
}

export function parseNumericTgId(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  const s = String(raw).trim().toLowerCase().replace(/^@+/, '');
  if (/^\d{5,15}$/.test(s)) return Number(s);
  if (/^(tg_|id)(\d{5,15})$/.test(s)) {
    return Number(s.replace(/^(tg_|id)/, ''));
  }
  return null;
}

export async function listAllKVKeys(kv, prefix, maxPages = 10) {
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

export async function buildAliasesFromUser(record) {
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
    aliases.add(`tg_${(await sha256Hex(low)).slice(0, 12)}`);
    aliases.add(`tg_${(await sha256Hex(`@${low}`)).slice(0, 12)}`);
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

export async function buildAliasesFromMetadata(keyName, meta) {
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
        aliases.add(`tg_${(await sha256Hex(low)).slice(0, 12)}`);
        aliases.add(`tg_${(await sha256Hex(`@${low}`)).slice(0, 12)}`);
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

export async function buildKVMetadata(record) {
  const email = String(record.email || record.linked_email || '').trim().toLowerCase();
  const eh = email && email.includes('@') ? (await sha256Hex(email)).slice(0, 8) : '';
  return {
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
}

export async function resolveCanonicalIdentity(payload) {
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

export async function inferLegacyLibraryInfo(rawAccountId) {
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
  for (const [prefix, provider] of [
    ['email_', 'email'],
    ['google_', 'google'],
    ['apple_', 'apple'],
  ]) {
    if (acc.startsWith(prefix)) {
      return { canonicalId: acc, tgId: null, username: '', email: '', provider, aliases: [acc] };
    }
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

export function sanitizeUserForExport(record, includeSecrets = false) {
  if (!record || typeof record !== 'object') return null;
  const copy = { ...record };
  if (!includeSecrets) {
    delete copy.password_hash;
    delete copy.salt;
  }
  return copy;
}
