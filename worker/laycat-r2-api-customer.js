/**
 * LayCAT R2 プロキシ Worker — 顧客自前版（lightweight edition）
 *
 * 【目的】
 *   顧客（テナント）が自前で Cloudflare アカウント＋ R2 バケットを用意して
 *   LayCAT のストレージを独立運用するための軽量 Worker。運営版（laycat-r2-api.js）
 *   から Firestore／Service Account／laynaAccess グローバル許可の依存を全て外した
 *   「Firebase 認証 ＋ _access.json ACL のみ」の最小構成。
 *
 * 【運営版との違い】
 *   - Firestore アクセス一切なし（SA JSON secret 不要）
 *   - laynaAccess グローバル許可の判定なし（_access.json のメンバーリストのみ）
 *   - テナントメンバーシップ同期なし（Firestore laycatMemberships を書かない）
 *   - URL ルートに tenants/<tid>/ プレフィックス無し（この R2 は 1 テナント専用の前提）
 *     - 顧客側は: /api/r2/projects/<pid>/<path>
 *     - 運営側は: /api/r2/tenants/<tid>/projects/<pid>/<path>
 *   - R2 key も projects/<pid>/<path>（tenants/<tid>/ 無し）
 *
 * 【認可】
 *   1. Firebase ID トークン（LayCAT 本体の laycat-54ee4 プロジェクト）を検証
 *   2. 対象プロジェクトの _access.json を R2 から読み、owner/members に自分が
 *      いれば allow、いなければ 403
 *   3. _access.json 未存在のプロジェクトは「ブートストラップ書き込み」として、
 *      PUT /_access.json の場合のみ本人が owner で書き始められる（最初のオーナー登録）
 *
 * 【セットアップ】
 *   wrangler.customer.toml.example を参照。R2 バケット作成＋ wrangler deploy のみ。
 *   secret 登録は不要。LayCAT 側の tenants/<tid>.r2Endpoint にこの Worker の URL を
 *   設定すれば、以降そのテナントの全プロジェクトがこの Worker 経由になる。
 *
 * 【URL 一覧】
 *   GET     /api/r2/mine                            → 参加可能プロジェクト一覧
 *   GET     /api/r2/projects/<pid>/<path>           → R2 GET
 *   PUT     /api/r2/projects/<pid>/<path>           → R2 PUT
 *   DELETE  /api/r2/projects/<pid>/<path>           → R2 DELETE
 *   GET     /api/r2/list/projects/<pid>/<prefix>    → R2 LIST（prefix 配下）
 *   DELETE  /api/r2/purge/projects/<pid>/           → R2 LIST→ DELETE 全消し（オーナーのみ）
 *   POST/PUT/DELETE /api/r2/projects/<pid>/<path>?mpu=… → 分割アップロード（メディアのみ）
 *
 * 【2026-12-16 更新：運営版 v2.2.0 と同じ守り・機能】
 *   - 全削除（purge）・参加者名簿（_access.json）の書き換えと削除・laycat.project.json の削除は、オーナーだけ。
 *     （個々のファイルの保存・削除は、動画の差し替えや版の削除に必要なため、従来どおり参加者ができる）
 *   - 名簿を R2 から読めなかったときは「名簿が無い」と扱わない（その間に他人がオーナーとして作り直せないように）。
 *     名簿の変更・全削除は、覚えている内容ではなく必ず最新の名簿で判定する。
 *   - 条件付き PUT（If-Match）：読んだ後に他の人が書いていたら 412（同時保存の上書き防止）。ETag をブラウザに公開する。
 *   - 分割アップロード（?mpu=create|part|complete|abort）：1 リクエスト 100MB を超える動画用。
 *   - list の続き取得（cursor）、purge は 1,000 件ずつまとめて削除し名簿を最後に消す、動画・画像の cache-control。
 *   いずれも古い LayCAT の動作は変わらない（ヘッダー・クエリを付けたときだけ働く）。
 *   同日（徹底解析の指摘）：「無いときだけ作る」保存（If-None-Match: *・x-laycat-cap で対応を知らせる）、壊れた名簿は 503、
 *   オーナーの無い名簿は新規作成扱いにしない、有効期限の無いトークンを断る、知らない鍵 ID は 1 回だけ鍵を取り直す。
 *
 * 【バインディング／環境変数】
 *   [[r2_buckets]] binding = "R2"（顧客の R2 バケット）
 *   [vars]
 *     FIREBASE_PROJECT_ID   LayCAT 本体の Firebase projectId（通常 "laycat-54ee4"）
 *     ALLOW_ORIGIN          CORS 許可オリジン（カンマ区切り）
 */

const ACCESS_JSON_NAME = '_access.json';
const DEFAULT_MAX_JSON = 10 * 1024 * 1024;      // 10 MB
const DEFAULT_MAX_MEDIA = 500 * 1024 * 1024;    // 500 MB
const DEFAULT_MAX_ANY = 2 * 1024 * 1024 * 1024; // 2 GB

const PID_FORMAT = /^[a-zA-Z0-9_-]+$/;

function sizeLimitFor(env, key) {
  const isJson = /\.json$/i.test(key);
  const maxJson = parseInt(env.MAX_JSON_BYTES || '0', 10) || DEFAULT_MAX_JSON;
  const maxMedia = parseInt(env.MAX_MEDIA_BYTES || '0', 10) || DEFAULT_MAX_MEDIA;
  const maxAny = parseInt(env.MAX_ANY_BYTES || '0', 10) || DEFAULT_MAX_ANY;
  const cat = isJson ? maxJson : maxMedia;
  return Math.min(cat, maxAny);
}

function isValidPid(pid) {
  if (!pid || typeof pid !== 'string') return false;
  if (pid.length > 200) return false;
  return PID_FORMAT.test(pid);
}

// ---------- URL パス抽出 ----------
// path から { pid, kind, keySuffix } を抽出する。
//   kind: 'object' | 'list' | 'purge' | null
function parsePath(path) {
  // /api/r2/projects/<pid>/<path>
  let m = path.match(/^\/api\/r2\/projects\/([^/]+)\/(.+)$/);
  if (m) return { pid: m[1], kind: 'object', keySuffix: m[2] };
  // /api/r2/list/projects/<pid>/<path>?
  m = path.match(/^\/api\/r2\/list\/projects\/([^/]+)\/(.*)$/);
  if (m) return { pid: m[1], kind: 'list', keySuffix: m[2] };
  // /api/r2/purge/projects/<pid>/
  m = path.match(/^\/api\/r2\/purge\/projects\/([^/]+)\/$/);
  if (m) return { pid: m[1], kind: 'purge', keySuffix: '' };
  return null;
}

function projectPrefix(pid) { return 'projects/' + pid + '/'; }
function r2KeyFor(pid, suffix) { return projectPrefix(pid) + (suffix || ''); }

// ---------- プロジェクト ACL（_access.json） ----------
const _aclCache = new Map(); // pid -> { at, access }
async function loadProjectAccess(env, pid) {
  const cached = _aclCache.get(pid);
  if (cached && (Date.now() - cached.at) < 30 * 1000) return cached.access;
  const key = r2KeyFor(pid, ACCESS_JSON_NAME);
  // R2 を読めなかったときは「名簿が無い」と扱わない（覚えもしない）
  let txt = null;
  try {
    const obj = await env.R2.get(key);
    txt = obj ? await obj.text() : null;
  } catch (_) {
    throw new Error('access-read-failed');
  }
  if (txt === null) { _aclCache.set(pid, { at: Date.now(), access: null }); return null; }
  // 壊れた名簿は「無い」と扱わない（無いと扱うと、誰でも新規作成としてオーナーになれる）
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch (_) { parsed = null; }
  if (!parsed || typeof parsed !== 'object') throw new Error('access-corrupt');
  _aclCache.set(pid, { at: Date.now(), access: parsed });
  return parsed;
}
function invalidateProjectAccess(pid) { _aclCache.delete(pid); }
// オーナーだけの操作（全削除・名簿の変更）を許すか
function isProjectOwner(aclResult, email) {
  const owner = String((aclResult.access && aclResult.access.owner) || '').toLowerCase();
  return !!owner && owner === String(email || '').toLowerCase();
}

// _access.json を見てこの email がアクセス可能か判定。
async function checkProjectAcl(env, pid, email) {
  if (!isValidPid(pid)) return { allowed: false, reason: 'invalid-pid', access: null };
  const access = await loadProjectAccess(env, pid);
  if (!access) return { allowed: false, reason: 'no-access-json', access: null };
  const lower = String(email || '').toLowerCase();
  if (String(access.owner || '').toLowerCase() === lower) return { allowed: true, reason: 'owner', access };
  const members = Array.isArray(access.members) ? access.members : [];
  if (members.map(m => String(m || '').toLowerCase()).includes(lower)) return { allowed: true, reason: 'member', access };
  return { allowed: false, reason: 'not-a-member', access };
}

// ブートストラップ：_access.json が無い新規プロジェクトの初回 PUT のみ許可（owner=自分で body 指定）
async function isBootstrapWrite(req, keySuffix, email) {
  if (keySuffix !== ACCESS_JSON_NAME) return { ok: false, reason: 'not-access-json' };
  if (req.method !== 'PUT') return { ok: false, reason: 'not-put' };
  try {
    const clone = req.clone();
    const body = await clone.json();
    const bodyOwner = String((body && body.owner) || '').toLowerCase();
    if (bodyOwner !== String(email || '').toLowerCase()) {
      return { ok: false, reason: 'owner-mismatch' };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: 'invalid-body' };
  }
}

// ---------- Firebase JWT 検証（公開鍵のみ、SA 不要） ----------
let _jwksCache = { at: 0, keys: null };
async function getFirebaseJWKS() {
  const now = Date.now();
  if (_jwksCache.keys && (now - _jwksCache.at) < 60 * 60 * 1000) return _jwksCache.keys;
  const r = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!r.ok) throw new Error('failed to fetch jwks');
  const j = await r.json();
  _jwksCache = { at: now, keys: j.keys || [] };
  return _jwksCache.keys;
}

function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}
function b64urlDecodeText(s) {
  return new TextDecoder().decode(b64urlDecode(s));
}

async function verifyIdToken(token, projectId) {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  const header = JSON.parse(b64urlDecodeText(parts[0]));
  const payload = JSON.parse(b64urlDecodeText(parts[1]));
  const sig = b64urlDecode(parts[2]);

  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < now) throw new Error('token expired');
  if (payload.iat && payload.iat > now + 300) throw new Error('token iat in future');
  if (payload.aud !== projectId) throw new Error('aud mismatch');
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) throw new Error('iss mismatch');
  if (!payload.sub) throw new Error('no sub');

  let jwks = await getFirebaseJWKS();
  let jwk = jwks.find(k => k.kid === header.kid);
  if (!jwk && (Date.now() - _jwksCache.at) > 60 * 1000) { _jwksCache.at = 0; jwks = await getFirebaseJWKS(); jwk = jwks.find(k => k.kid === header.kid); } // 鍵の入れ替え直後
  if (!jwk) throw new Error('kid not found');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signedBytes = new TextEncoder().encode(parts[0] + '.' + parts[1]);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, signedBytes);
  if (!ok) throw new Error('signature invalid');
  return payload;
}

// ---------- CORS ----------
function corsHeaders(env, req) {
  const origin = req.headers.get('origin') || '';
  const allowed = (env.ALLOW_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  const allow = allowed.includes('*') || allowed.includes(origin) ? origin : (allowed[0] || '');
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET,PUT,DELETE,POST,OPTIONS',
    'access-control-allow-headers': 'authorization,content-type,x-laycat-content-type,if-match,if-none-match',
    'access-control-expose-headers': 'etag,x-laycat-cap',
    'x-laycat-cap': 'inm',
    'access-control-max-age': '86400',
    'vary': 'Origin',
  };
}

function json(env, req, obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json', ...corsHeaders(env, req) },
  });
}

function normalizeEtag(v) {
  return String(v || '').trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

// ---------- 分割アップロード（運営版と同じ） ----------
const MPU_MAX_PARTS = 10000;
async function handleMultipart(env, req, url, key, mpu) {
  // JSON（プロジェクトデータ・_access.json）は対象外。メディアだけ
  if (/\.json$/i.test(key)) return json(env, req, { error: 'mpu-not-allowed' }, 400);
  const maxAny = parseInt(env.MAX_ANY_BYTES || '0', 10) || DEFAULT_MAX_ANY;
  try {
    if (mpu === 'create' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      const size = Number(b && b.size) || 0;
      if (size > maxAny) return json(env, req, { error: 'payload-too-large', limit: maxAny, size }, 413);
      const contentType = String((b && b.contentType) || 'application/octet-stream').slice(0, 200);
      const up = await env.R2.createMultipartUpload(key, { httpMetadata: { contentType } });
      return json(env, req, { ok: true, uploadId: up.uploadId, limit: maxAny });
    }
    const uploadId = url.searchParams.get('uploadId') || '';
    if (!uploadId) return json(env, req, { error: 'no-upload-id' }, 400);
    const up = env.R2.resumeMultipartUpload(key, uploadId);
    if (mpu === 'part' && req.method === 'PUT') {
      const n = parseInt(url.searchParams.get('part') || '0', 10);
      if (!(n >= 1 && n <= MPU_MAX_PARTS)) return json(env, req, { error: 'invalid-part' }, 400);
      const p = await up.uploadPart(n, req.body);
      return json(env, req, { ok: true, partNumber: p.partNumber, etag: p.etag });
    }
    if (mpu === 'complete' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      const parts = (Array.isArray(b && b.parts) ? b.parts : [])
        .map(p => ({ partNumber: Number(p && p.partNumber), etag: String((p && p.etag) || '') }))
        .filter(p => p.partNumber >= 1 && p.etag)
        .sort((x, y) => x.partNumber - y.partNumber);
      if (!parts.length) return json(env, req, { error: 'no-parts' }, 400);
      const obj = await up.complete(parts);
      if (obj.size > maxAny) {
        await env.R2.delete(key);
        return json(env, req, { error: 'payload-too-large', limit: maxAny, size: obj.size }, 413);
      }
      return json(env, req, { ok: true, key, size: obj.size });
    }
    if (mpu === 'abort' && req.method === 'DELETE') {
      await up.abort();
      return json(env, req, { ok: true });
    }
    return json(env, req, { error: 'method-not-allowed' }, 405);
  } catch (e) {
    return json(env, req, { error: 'multipart-failed', detail: String(e && e.message || e).slice(0, 200) }, 502);
  }
}

// ---------- Router ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname;
    const start = Date.now();
    let auditEmail = '-';
    const audit = (status, extra) => {
      try {
        const dur = Date.now() - start;
        const ex = extra ? ' ' + extra : '';
        console.log('[audit] ' + new Date().toISOString() + ' ' + req.method + ' ' + path + ' email=' + auditEmail + ' status=' + status + ' dur=' + dur + 'ms' + ex);
      } catch (_) {}
    };
    const respond = (resp, extra) => { audit(resp.status, extra); return resp; };

    // CORS preflight
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, req) });
    }

    // health check
    if (path === '/api/r2/health' && req.method === 'GET') {
      return respond(json(env, req, { ok: true, edition: 'customer', ts: new Date().toISOString() }));
    }

    // すべての API エンドポイントは Authorization: Bearer <firebase-id-token> 必須
    const auth = req.headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) {
      return respond(json(env, req, { error: 'unauthorized', detail: 'no bearer' }, 401), 'no_bearer');
    }
    let payload;
    try {
      payload = await verifyIdToken(auth.slice(7), env.FIREBASE_PROJECT_ID);
    } catch (e) {
      return respond(json(env, req, { error: 'unauthorized', detail: String(e.message || e) }, 401), 'auth_fail=' + String(e.message || e).slice(0, 40));
    }
    auditEmail = (payload && payload.email) || '-';

    // /api/r2/mine — 参加可能プロジェクト一覧（この R2 バケットを全走査して _access.json を見る）
    if (path === '/api/r2/mine' && req.method === 'GET') {
      const me = String(payload.email || '').toLowerCase();
      const results = [];
      let cursor = undefined;
      // projects/* の _access.json を全列挙
      while (true) {
        const list = await env.R2.list({ prefix: 'projects/', cursor });
        for (const obj of list.objects) {
          if (!obj.key.endsWith('/' + ACCESS_JSON_NAME)) continue;
          // projects/<pid>/_access.json → pid 抽出
          const m = obj.key.match(/^projects\/([^/]+)\/_access\.json$/);
          if (!m) continue;
          const pid = m[1];
          try {
            const r2obj = await env.R2.get(obj.key);
            if (!r2obj) continue;
            const txt = await r2obj.text();
            const access = JSON.parse(txt);
            const isOwner = String(access.owner || '').toLowerCase() === me;
            const members = Array.isArray(access.members) ? access.members : [];
            const isMember = members.map(x => String(x || '').toLowerCase()).includes(me);
            if (isOwner || isMember) {
              results.push({
                pid,
                owner: access.owner || null,
                members,
                role: isOwner ? 'owner' : 'member',
              });
            }
          } catch (_) { /* broken _access.json はスキップ */ }
        }
        if (!list.truncated) break;
        cursor = list.cursor;
      }
      return respond(json(env, req, { projects: results, source: 'customer' }), 'count=' + results.length);
    }

    // /api/r2/projects/<pid>/... のパース
    const parsed = parsePath(path);
    if (!parsed) {
      return respond(json(env, req, { error: 'not-found' }, 404));
    }
    const { pid, kind, keySuffix } = parsed;
    if (!isValidPid(pid)) return respond(json(env, req, { error: 'invalid-pid' }, 400));

    // プロジェクト ACL。名簿の変更・全削除は、覚えている内容（最大 30 秒前）ではなく必ず最新の名簿で判定する
    if (kind === 'purge' || (keySuffix === ACCESS_JSON_NAME && req.method !== 'GET')) invalidateProjectAccess(pid);
    let aclResult = null;
    try { aclResult = await checkProjectAcl(env, pid, payload.email); } catch (_) {
      return respond(json(env, req, { error: 'access-temporarily-unavailable' }, 503), 'pid=' + pid + ' access_read_failed');
    }
    let willBootstrap = false;
    if (!aclResult.allowed) {
      if (aclResult.reason === 'no-access-json' && kind === 'object') {
        const boot = await isBootstrapWrite(req, keySuffix, payload.email);
        if (!boot.ok) {
          return respond(json(env, req, { error: 'project-not-initialized', detail: boot.reason }, 403), 'pid=' + pid + ' bootstrap_fail=' + boot.reason);
        }
        willBootstrap = true;
      } else {
        return respond(json(env, req, { error: 'not-a-project-member', pid }, 403), 'pid=' + pid + ' acl=' + aclResult.reason);
      }
    }

    // list
    if (kind === 'list' && req.method === 'GET') {
      const prefix = r2KeyFor(pid, keySuffix);
      const list = await env.R2.list({ prefix, cursor: url.searchParams.get('cursor') || undefined });
      return respond(json(env, req, {
        objects: list.objects.map(o => ({ key: o.key, size: o.size, uploaded: o.uploaded })),
        truncated: list.truncated,
        cursor: list.truncated ? list.cursor : undefined,
      }), 'count=' + list.objects.length);
    }

    // purge
    if (kind === 'purge' && req.method === 'DELETE') {
      if (!isProjectOwner(aclResult, payload.email)) {
        return respond(json(env, req, { error: 'owner-only' }, 403), 'pid=' + pid + ' purge_denied');
      }
      const prefix = projectPrefix(pid);
      const accessKey = r2KeyFor(pid, ACCESS_JSON_NAME);
      let total = 0;
      // 1,000 件ずつまとめて消す（1 件ずつだと無料プランの「1 回の処理で 1,000 回まで」に当たって途中で止まる）
      while (true) {
        const list = await env.R2.list({ prefix, limit: 1000 });
        const keys = list.objects.map(o => o.key).filter(k => k !== accessKey);
        if (!keys.length) break;
        await env.R2.delete(keys);
        total += keys.length;
        if (!list.truncated) break;
      }
      await env.R2.delete(accessKey); // 名簿は最後（途中で止まっても、オーナーがもう一度実行できる）
      total++;
      invalidateProjectAccess(pid);
      return respond(json(env, req, { deleted: total }), 'purged=' + total + ' prefix=' + prefix);
    }

    // object (GET / PUT / DELETE)
    if (kind === 'object') {
      const key = r2KeyFor(pid, keySuffix);

      // 分割アップロード（100MB を超えるメディア用）。書き込み権限は上の ACL 判定を通った人だけ
      const mpu = url.searchParams.get('mpu');
      if (mpu) return respond(await handleMultipart(env, req, url, key, mpu), 'key=' + key + ' mpu=' + mpu);

      if (req.method === 'GET') {
        const obj = await env.R2.get(key);
        if (!obj) return respond(json(env, req, { error: 'not-found' }, 404), 'key=' + key);
        const h = new Headers(corsHeaders(env, req));
        obj.writeHttpMetadata(h);
        if (!h.get('content-type')) h.set('content-type', 'application/octet-stream');
        h.set('etag', obj.httpEtag);
        if (/^(media|thumbnails|reference\/Media)\//.test(keySuffix)) h.set('cache-control', 'private, max-age=31536000, immutable');
        audit(200, 'key=' + key + ' size=' + obj.size);
        return new Response(obj.body, { status: 200, headers: h });
      }
      if (req.method === 'PUT') {
        const cl = parseInt(req.headers.get('content-length') || '0', 10);
        const limit = sizeLimitFor(env, key);
        if (cl > 0 && cl > limit) {
          return respond(json(env, req, { error: 'payload-too-large', limit, size: cl }, 413), 'key=' + key + ' size=' + cl + ' limit=' + limit);
        }
        const contentType = req.headers.get('x-laycat-content-type') || req.headers.get('content-type') || 'application/octet-stream';
        const isAccessJson = (keySuffix === ACCESS_JSON_NAME);
        let bodyText = null;
        if (isAccessJson) {
          bodyText = await req.text();
          let next = null;
          try { next = JSON.parse(bodyText); } catch (_) {}
          const nextOwner = String((next && next.owner) || '').toLowerCase();
          if (!nextOwner) return respond(json(env, req, { error: 'invalid-access-json' }, 400), 'key=' + key);
          // まだ名簿が無いプロジェクトは、自分をオーナーにして作る場合だけ。ある場合はオーナーだけ
          const exists = !!aclResult.access; // 名簿はあるのにオーナーが無い場合も、新規作成扱いにはしない
          const me = String(payload.email || '').toLowerCase();
          if (!((!exists && nextOwner === me) || isProjectOwner(aclResult, payload.email))) {
            return respond(json(env, req, { error: 'owner-only' }, 403), 'key=' + key + ' access_denied');
          }
        }
        // 条件付き PUT：If-Match が付いていれば、その ETag のまま変わっていないときだけ書く
        // If-None-Match: * なら、まだ無いときだけ作る
        const ifMatch = normalizeEtag(req.headers.get('if-match'));
        const ifNoneStar = String(req.headers.get('if-none-match') || '').trim() === '*';
        const putOpts = { httpMetadata: { contentType } };
        if (ifMatch) putOpts.onlyIf = { etagMatches: ifMatch };
        else if (ifNoneStar) putOpts.onlyIf = new Headers({ 'if-none-match': '*' });
        const putRes = await env.R2.put(key, isAccessJson ? bodyText : req.body, putOpts);
        if ((ifMatch || ifNoneStar) && !putRes) {
          return respond(json(env, req, { error: 'precondition-failed' }, 412), 'key=' + key + ' if_match_failed');
        }
        if (isAccessJson) invalidateProjectAccess(pid);
        return respond(json(env, req, { ok: true, key, bootstrap: willBootstrap || undefined }), 'key=' + key + ' size=' + cl + (willBootstrap ? ' bootstrap=1' : ''));
      }
      if (req.method === 'DELETE') {
        const isAccessJson = (keySuffix === ACCESS_JSON_NAME);
        if ((isAccessJson || keySuffix === 'laycat.project.json') && !isProjectOwner(aclResult, payload.email)) {
          return respond(json(env, req, { error: 'owner-only' }, 403), 'key=' + key + ' delete_denied');
        }
        await env.R2.delete(key);
        if (isAccessJson) invalidateProjectAccess(pid);
        return respond(json(env, req, { ok: true }), 'key=' + key);
      }
      return respond(json(env, req, { error: 'method-not-allowed' }, 405));
    }

    return respond(json(env, req, { error: 'not-found' }, 404));
  }
};
