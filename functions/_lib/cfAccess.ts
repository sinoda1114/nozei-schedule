// Cloudflare Access の JWT（Cf-Access-Jwt-Assertion）を検証して利用者の email を得る。
//
// CF-Access-Authenticated-User-Email ヘッダーは読まない。Access を通らないホスト
// （例: Access 未適用のプレビュー *.nozei-schedule.pages.dev）では誰でも付けられるため。
// 署名・aud・iss・期限を検証した JWT のクレームだけを信用する。
//
// 設定（wrangler.toml [vars]。秘密ではない）:
//   CF_ACCESS_TEAM_DOMAIN  例: sinoda1114.cloudflareaccess.com
//   CF_ACCESS_AUD          Access アプリの AUD タグ。複数アプリ（本番とプレビュー）を許すならカンマ区切り
// どちらかが無ければ Access 経路は常に null（パスフレーズ/パスキー認証へフォールバック）。

import { b64urlDecode } from './auth';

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

interface JwksCacheEntry {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
}

// isolate ごとのキャッシュ。キーは JWKS の URL。
const jwksCache = new Map<string, JwksCacheEntry>();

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

async function fetchJwks(url: string, now: number): Promise<JwksCacheEntry> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`access certs ${res.status}`);
  const body = (await res.json()) as { keys?: (JsonWebKey & { kid?: string })[] };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys ?? []) {
    if (!jwk.kid || jwk.kty !== 'RSA') continue;
    keys.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, RS256, false, ['verify']));
  }
  const entry = { keys, fetchedAt: now };
  jwksCache.set(url, entry);
  return entry;
}

async function keyForKid(teamDomain: string, kid: string, now: number): Promise<CryptoKey | null> {
  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  let entry = jwksCache.get(url);
  if (!entry || now - entry.fetchedAt > JWKS_TTL_MS) {
    entry = await fetchJwks(url, now);
  } else if (!entry.keys.has(kid) && now - entry.fetchedAt > JWKS_MIN_REFETCH_MS) {
    entry = await fetchJwks(url, now); // 鍵ローテーション直後
  }
  return entry.keys.get(kid) ?? null;
}

function decodeJson(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(b64urlDecode(segment)));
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
    signature = b64urlDecode(s);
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
 * Cloudflare Access で認証済みの利用者 email。
 * JWT を検証できたときだけ返す。設定不足・JWT 無し・検証失敗・JWKS 取得失敗は null。
 * DEV_USER_EMAIL は localhost へのリクエストでのみ使う（wrangler pages dev 用）。
 */
export async function cfAccessEmail(
  request: Request,
  env: CfAccessEnv,
  nowMs: number = Date.now(),
): Promise<string | null> {
  const devEmail = env.DEV_USER_EMAIL?.trim().toLowerCase();
  if (devEmail && LOCAL_HOSTS.has(new URL(request.url).hostname)) return devEmail;

  const config = readConfig(env);
  const token = tokenFromRequest(request);
  if (!config || !token) return null;
  try {
    return await verifiedEmail(token, config, nowMs);
  } catch (err) {
    console.error('cf access jwt verification failed', err);
    return null;
  }
}
