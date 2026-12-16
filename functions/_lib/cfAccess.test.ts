import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { b64urlEncode } from './auth';
import { AccessUnavailableError, type CfAccessEnv, cfAccessIdentity } from './cfAccess';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-production';
const KID = 'test-kid';
const NOW_MS = Date.UTC(2026, 11, 16);
const NOW = NOW_MS / 1000;
const RS256 = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;

const env: CfAccessEnv = { CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };

let privateKey: CryptoKey;
let publicJwk: JsonWebKey;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { ...RS256, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
  privateKey = pair.privateKey;
  publicJwk = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey;
});

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input) !== `https://${TEAM}/cdn-cgi/access/certs`) return new Response('', { status: 404 });
  return Response.json({ keys: [{ ...publicJwk, kid: KID, alg: 'RS256', use: 'sig' }] });
});

afterEach(() => vi.unstubAllGlobals());

function stubCerts() {
  vi.stubGlobal('fetch', fetchMock);
}

const b64json = (v: unknown) => b64urlEncode(new TextEncoder().encode(JSON.stringify(v)));

async function signJwt(claims: Record<string, unknown>, kid = KID): Promise<string> {
  const head = `${b64json({ alg: 'RS256', kid, typ: 'JWT' })}.${b64json(claims)}`;
  const sig = await crypto.subtle.sign(RS256, privateKey, new TextEncoder().encode(head));
  return `${head}.${b64urlEncode(new Uint8Array(sig))}`;
}

const validClaims = (over: Record<string, unknown> = {}) => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  email: 'Owner@Example.com',
  iat: NOW - 60,
  nbf: NOW - 60,
  exp: NOW + 3600,
  ...over,
});

/** verified なら email、それ以外は kind を返す（期待値を 1 行で書くため）。 */
async function cfAccessEmail(r: Request, e: CfAccessEnv, now: number): Promise<string> {
  const identity = await cfAccessIdentity(r, e, now);
  return identity.kind === 'verified' ? identity.email : identity.kind;
}

function req(headers: Record<string, string> = {}, url = 'https://feat-x.nozei-schedule.pages.dev/api/analyze') {
  return new Request(url, { headers });
}

describe('cfAccessIdentity', () => {
  test('正しい署名・aud・iss・期限の JWT からは email を返す', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims());
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), env, NOW_MS)).toBe('owner@example.com');
  });

  test('CF_Authorization クッキーの JWT も受け付ける', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims());
    const r = req({ cookie: `other=1; CF_Authorization=${jwt}` });
    expect(await cfAccessEmail(r, env, NOW_MS)).toBe('owner@example.com');
  });

  test('JWT の無い偽装 email ヘッダーは信用しない', async () => {
    stubCerts();
    const r = req({ 'CF-Access-Authenticated-User-Email': 'owner@example.com' });
    expect(await cfAccessEmail(r, env, NOW_MS)).toBe('absent');
  });

  test('aud が違えば拒否する', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims({ aud: ['aud-other-app'] }));
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), env, NOW_MS)).toBe('invalid');
  });

  test('CF_ACCESS_AUD のカンマ区切りのどれかに一致すれば受け付ける', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims({ aud: 'aud-preview' }));
    const multi = { ...env, CF_ACCESS_AUD: `${AUD}, aud-preview` };
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), multi, NOW_MS)).toBe('owner@example.com');
  });

  test('期限切れは拒否する', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims({ exp: NOW - 1 }));
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), env, NOW_MS)).toBe('invalid');
  });

  test('iss が別チームなら拒否する', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims({ iss: 'https://evil.cloudflareaccess.com' }));
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), env, NOW_MS)).toBe('invalid');
  });

  test('クレームを書き換えた JWT は署名不一致で拒否する', async () => {
    stubCerts();
    const [h, , s] = (await signJwt(validClaims())).split('.');
    const forged = `${h}.${b64json(validClaims({ email: 'attacker@example.com' }))}.${s}`;
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': forged }), env, NOW_MS)).toBe('invalid');
  });

  test('JWKS に無い kid は拒否する', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims(), 'unknown-kid');
    expect(await cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), env, NOW_MS)).toBe('invalid');
  });

  test('設定が無ければ正しい JWT でも null（ヘッダーを信用しない）', async () => {
    stubCerts();
    const jwt = await signJwt(validClaims());
    const r = req({ 'cf-access-jwt-assertion': jwt, 'CF-Access-Authenticated-User-Email': 'owner@example.com' });
    expect(await cfAccessEmail(r, {}, NOW_MS)).toBe('absent');
    expect(await cfAccessEmail(r, { CF_ACCESS_TEAM_DOMAIN: TEAM }, NOW_MS)).toBe('absent');
  });

  test('DEV_USER_EMAIL は localhost でだけ使う', async () => {
    const dev = { ...env, DEV_USER_EMAIL: 'Dev@Example.com' };
    expect(await cfAccessEmail(req({}, 'http://localhost:8788/api/schedule'), dev, NOW_MS)).toBe('dev@example.com');
    expect(await cfAccessEmail(req(), dev, NOW_MS)).toBe('absent');
  });

  test('JWKS を取得できなければ AccessUnavailableError、60 秒は取り直さない', async () => {
    const down = { CF_ACCESS_TEAM_DOMAIN: 'down.cloudflareaccess.com', CF_ACCESS_AUD: AUD };
    const failing = vi.fn(async () => new Response('', { status: 503 }));
    vi.stubGlobal('fetch', failing);
    const jwt = await signJwt(validClaims({ iss: 'https://down.cloudflareaccess.com' }));
    const r = () => req({ 'cf-access-jwt-assertion': jwt });

    await expect(cfAccessIdentity(r(), down, NOW_MS)).rejects.toBeInstanceOf(AccessUnavailableError);
    await expect(cfAccessIdentity(r(), down, NOW_MS + 30_000)).rejects.toBeInstanceOf(AccessUnavailableError);
    expect(failing).toHaveBeenCalledTimes(1);
    await expect(cfAccessIdentity(r(), down, NOW_MS + 61_000)).rejects.toBeInstanceOf(AccessUnavailableError);
    expect(failing).toHaveBeenCalledTimes(2);
  });

  test('同時に来たリクエストの JWKS 取得は 1 回にまとまる', async () => {
    const team = 'burst.cloudflareaccess.com';
    const certs = vi.fn(async () => Response.json({ keys: [{ ...publicJwk, kid: KID }] }));
    vi.stubGlobal('fetch', certs);
    const jwt = await signJwt(validClaims({ iss: `https://${team}` }));
    const burst = { CF_ACCESS_TEAM_DOMAIN: team, CF_ACCESS_AUD: AUD };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), burst, NOW_MS)),
    );
    expect(results).toEqual(Array(5).fill('owner@example.com'));
    expect(certs).toHaveBeenCalledTimes(1);
  });

  test('未知の kid での取り直しに失敗しても、前回の鍵で検証を続け、60 秒は取り直さない', async () => {
    const team = 'rotate.cloudflareaccess.com';
    const rotate = { CF_ACCESS_TEAM_DOMAIN: team, CF_ACCESS_AUD: AUD };
    const certs = vi.fn(async () => Response.json({ keys: [{ ...publicJwk, kid: KID }] }));
    vi.stubGlobal('fetch', certs);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const claims = validClaims({ iss: `https://${team}` });
    const good = await signJwt(claims);
    const unknownKid = await signJwt(claims, 'attacker-kid');
    const check = (jwt: string, at: number) => cfAccessEmail(req({ 'cf-access-jwt-assertion': jwt }), rotate, at);

    expect(await check(good, NOW_MS)).toBe('owner@example.com');
    certs.mockImplementation(async () => new Response('', { status: 503 }));

    expect(await check(unknownKid, NOW_MS + 61_000)).toBe('invalid');
    expect(certs).toHaveBeenCalledTimes(2);
    expect(await check(good, NOW_MS + 62_000)).toBe('owner@example.com');
    for (let i = 0; i < 5; i++) expect(await check(unknownKid, NOW_MS + 63_000)).toBe('invalid');
    expect(certs).toHaveBeenCalledTimes(2);
  });
});

