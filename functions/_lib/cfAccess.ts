// Cloudflare Access の JWT（Cf-Access-Jwt-Assertion）を検証して利用者の email を得る。
//
// CF-Access-Authenticated-User-Email ヘッダーは読まない。Access を通らないホスト
// （例: Access 未適用のプレビュー *.nozei-schedule.pages.dev）では誰でも付けられるため。
// 署名・aud・iss・期限を検証した JWT のクレームだけを信用する。
//
// 設定（wrangler.toml [vars]。秘密ではない）:
//   CF_ACCESS_TEAM_DOMAIN  例: sinoda1114.cloudflareaccess.com
//   CF_ACCESS_AUD          Access アプリの AUD タグ。複数アプリ（本番とプレビュー）を許すならカンマ区切り
// どちらかが無ければ Access 経路は absent（パスフレーズ/パスキー認証へフォールバック）。


export interface CfAccessEnv {
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
  DEV_USER_EMAIL?: string; // ローカル開発専用（localhost へのリクエストでのみ有効）
}

const JWT_HEADER = 'cf-access-jwt-assertion';
const JWT_COOKIE = 'CF_Authorization';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const JWKS_TTL_MS = 60 * 60 * 1000;
// 未知の kid で JWKS を取り直す間隔の下限。偽 kid の連打で certs を叩かせないため。
const JWKS_MIN_REFETCH_MS = 60 * 1000;

const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

interface JwksState {
  /** 最後に取得に成功した鍵。取り直しに失敗しても捨てない。 */
  keys: Map<string, CryptoKey> | null;
  fetchedAt: number;
  /** 最後に取得を試みた時刻（成否を問わない）。取り直しの間隔の基準。 */
  attemptedAt: number;
  /** 取得中の Promise。同時要求の取得を 1 本にまとめる。 */
  inflight: Promise<Map<string, CryptoKey>> | null;
}

// isolate ごとの状態。キーは JWKS の URL。
const jwksStates = new Map<string, JwksState>();

/** JWKS を取得できなかった（Access 側の障害）。JWT の不正とは区別して呼び出し元で 503 にする。 */
export class AccessUnavailableError extends Error {}

interface AccessConfig {
  teamDomain: string;
  auds: string[];
}

function readConfig(env: CfAccessEnv): AccessConfig | null {
  const teamDomain = (env.CF_ACCESS_TEAM_DOMAIN ?? '')
    .trim()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '');
  const auds = (env.CF_ACCESS_AUD ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!teamDomain || auds.length === 0) return null;
  return { teamDomain, auds };
}

function tokenFromRequest(request: Request): string | null {
  const header = request.headers.get(JWT_HEADER)?.trim();
  if (header) return header;
  const cookie = request.headers.get('cookie') ?? '';
  for (const part of cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === JWT_COOKIE) {
      const value = part.slice(eq + 1).trim();
      if (value) return value;
    }
  }
  return null;
}

async function loadJwks(url: string): Promise<Map<string, CryptoKey>> {
  const res = await fetch(url);
  if (!res.ok) throw new AccessUnavailableError(`access certs ${res.status}`);
  const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    keys.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, RS256, false, ['verify']));
  }
  return keys;
}

function refresh(url: string, state: JwksState, now: number): Promise<Map<string, CryptoKey>> {
  if (state.inflight) return state.inflight;
  state.attemptedAt = now;
  const inflight = loadJwks(url).then((keys) => {
    state.keys = keys;
    state.fetchedAt = now;
    return keys;
  });
  state.inflight = inflight;
  inflight
    .finally(() => {
      state.inflight = null;
    })
    .catch(() => {});
  return inflight;
}

/**
 * kid に対応する公開鍵。取得は初回・TTL 切れ・未知の kid（鍵ローテーション）のときだけ行い、
 * 前回の試行から JWKS_MIN_REFETCH_MS 経つまでは取り直さない。取り直しに失敗しても前回の鍵を使い続け、
 * 一度も取得できていないときだけ AccessUnavailableError を投げる。
 */
async function keyForKid(teamDomain: string, kid: string, now: number): Promise<CryptoKey | null> {
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  let state = jwksStates.get(url);
  if (!state) {
    state = { keys: null, fetchedAt: 0, attemptedAt: -Infinity, inflight: null };
    jwksStates.set(url, state);
  }
  const stale = !state.keys || now - state.fetchedAt > JWKS_TTL_MS || !state.keys.has(kid);
  const mayRetry = now - state.attemptedAt > JWKS_MIN_REFETCH_MS;
  if (state.inflight || (stale && mayRetry)) {
    try {
      await refresh(url, state, now);
    } catch (err) {
      console.error('cloudflare access certs refresh failed', err);
    }
  }
  if (!state.keys) throw new AccessUnavailableError('cloudflare access certs unavailable');
  return state.keys.get(kid) ?? null;
}

function b64urlBytes(segment: string): Uint8Array<ArrayBuffer> {
  const bin = atob(segment.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function decodeJson(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(b64urlBytes(segment)));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 検証済み JWT のクレームから email を返す。検証失敗・email 無しは null。 */
async function verifiedEmail(token: string, config: AccessConfig, nowMs: number): Promise<string | null> {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const header = decodeJson(h);
  const claims = decodeJson(p);
  if (!header || !claims || header.alg !== 'RS256' || typeof header.kid !== 'string') return null;

  const key = await keyForKid(config.teamDomain, header.kid, nowMs);
  if (!key) return null;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = b64urlBytes(s);
  } catch {
    return null;
  }
  const signed = new TextEncoder().encode(`${h}.${p}`);
  if (!(await crypto.subtle.verify(RS256, key, signature, signed))) return null;

  const nowSec = Math.floor(nowMs / 1000);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.some((a) => typeof a === 'string' && config.auds.includes(a))) return null;
  if (claims.iss !== `https://${config.teamDomain}`) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) return null;
  if (typeof claims.nbf === 'number' && claims.nbf > nowSec) return null;

  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  return email || null;
}

/**
 * Cloudflare Access による利用者の識別結果。
 * - absent: JWT が無い、または Access の設定が無い（他の認証方式へ回してよい）
 * - verified: 署名・aud・iss・期限を検証できた JWT の email
 * - invalid: JWT はあるが検証に失敗した（他の認証方式へ回さず拒否する）
 * JWKS を取得できないときは AccessUnavailableError を投げる。
 */
export type AccessIdentity = { kind: 'absent' } | { kind: 'verified'; email: string } | { kind: 'invalid' };

/** DEV_USER_EMAIL は localhost へのリクエストでのみ使う（wrangler pages dev 用）。 */
export async function cfAccessIdentity(
  request: Request,
  env: CfAccessEnv,
  nowMs: number = Date.now(),
): Promise<AccessIdentity> {
  const devEmail = env.DEV_USER_EMAIL?.trim().toLowerCase();
  if (devEmail && LOCAL_HOSTS.has(new URL(request.url).hostname)) return { kind: 'verified', email: devEmail };

  const config = readConfig(env);
  const token = tokenFromRequest(request);
  if (!config || !token) return { kind: 'absent' };
  const email = await verifiedEmail(token, config, nowMs);
  return email ? { kind: 'verified', email } : { kind: 'invalid' };
}
