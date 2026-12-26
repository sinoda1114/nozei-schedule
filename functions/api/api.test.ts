import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EXPECTED_UPDATED_AT_HEADER } from '../../src/lib/concurrency';
import { type AuthEnv, issueSession } from '../_lib/auth';
import { onRequestPost as analyze } from './analyze';
import { onRequestPost as passkeyLogin } from './auth/passkey/login/verify';
import { onRequestPost as passphraseLogin } from './auth/passphrase/login';
import { onRequestGet as getSchedule, onRequestPut as putSchedule } from './schedule';

const URL_BASE = 'https://preview.example.dev';

function setup() {
  const store = new Map<string, string>();
  const env = {
    APP_PASSPHRASE: 'pass',
    SESSION_SECRET: 'secret',
    SCHEDULE_KV: {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    },
  } as unknown as AuthEnv;
  return { store, env };
}

let store: Map<string, string>;
let env: AuthEnv;
let auth: Record<string, string>;
beforeEach(async () => {
  ({ store, env } = setup());
  auth = { authorization: `Bearer ${await issueSession(env)}` };
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const put = (body: unknown, headers: Record<string, string>) =>
  putSchedule({ env, request: new Request(`${URL_BASE}/api/schedule`, { method: 'PUT', body: JSON.stringify(body), headers }) });
const get = (headers: Record<string, string>) =>
  getSchedule({ env, request: new Request(`${URL_BASE}/api/schedule`, { headers }) });

describe('/api/schedule', () => {
  test('Access のメールヘッダーを偽装しても、読み書きできない（#38）', async () => {
    store.set('schedule:doc:owner@example.com', '{"secret":true}');
    const forged = {
      'cf-access-authenticated-user-email': 'owner@example.com',
      [EXPECTED_UPDATED_AT_HEADER]: new Date(0).toISOString(),
    };
    expect((await get(forged)).status).toBe(401);
    expect((await put({ items: [] }, forged)).status).toBe(401);
    expect(store.get('schedule:doc:owner@example.com')).toBe('{"secret":true}');
  });

  test('保存した内容を読み返せる。応答はキャッシュさせない', async () => {
    const { updatedAt } = await (await get(auth)).json<{ updatedAt: string }>();
    const items = [{ id: 'a', label: '固定資産税', category: 'property', dueDate: '2027-04-30', amount: 100 }];
    const saved = await put({ items }, { ...auth, [EXPECTED_UPDATED_AT_HEADER]: updatedAt });
    expect(saved.status).toBe(200);
    const res = await get(auth);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ items });
  });

  test('古い内容からの保存は 409 で拒み、保存済みの内容を残す', async () => {
    const epoch = new Date(0).toISOString();
    const headers = { ...auth, [EXPECTED_UPDATED_AT_HEADER]: epoch };
    await put({ items: [{ id: 'first' }] }, headers);
    expect((await put({ items: [] }, headers)).status).toBe(409);
    expect(await (await get(auth)).json()).toMatchObject({ items: [{ id: 'first' }] });
  });
});

test('本文が null のログイン要求は、例外ではなく 400', async () => {
  const request = () => new Request(URL_BASE, { method: 'POST', body: 'null' });
  expect((await passphraseLogin({ env, request: request() })).status).toBe(400);
  expect((await passkeyLogin({ env, request: request() })).status).toBe(400);
});

test('解析サービスが失敗したら、例外ではなく 502', async () => {
  vi.stubGlobal('fetch', async () => new Response('', { status: 429 }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const body = new FormData();
  body.append('file', new File([png], 'a.png', { type: 'image/png' }));
  const request = new Request(`${URL_BASE}/api/analyze`, { method: 'POST', body, headers: auth });
  const res = await analyze({ request, env: { ...env, ANALYZER_API_KEY: 'k' } });
  expect(res.status).toBe(502);
});
