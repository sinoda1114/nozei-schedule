// パスキー認証情報(credential)の KV ストレージ層。
// キー: cred:<credentialID(base64url)> 値: StoredCredential(JSON)

import type { AuthEnv } from './auth';

export interface StoredCredential {
  /** credentialID (base64url) */
  id: string;
  /** 公開鍵 (base64url) */
  publicKey: string;
  /** 署名カウンタ（クローン検出用） */
  counter: number;
  /** authenticator transports ヒント */
  transports?: string[];
  /** ユーザーが付ける端末名（例: MacBook Touch ID） */
  label: string;
  createdAt: string;
}

const PREFIX = 'cred:';

export async function listCredentials(env: AuthEnv): Promise<StoredCredential[]> {
  const list = await env.SCHEDULE_KV.list({ prefix: PREFIX });
  const creds = await Promise.all(list.keys.map((key) => getCredential(env, key.name.slice(PREFIX.length))));
  return creds.filter((c) => c !== null);
}

/** 未登録・壊れたエントリは null。 */
export async function getCredential(env: AuthEnv, id: string): Promise<StoredCredential | null> {
  const raw = await env.SCHEDULE_KV.get(PREFIX + id);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredCredential;
  } catch {
    return null;
  }
}

export async function putCredential(env: AuthEnv, cred: StoredCredential): Promise<void> {
  await env.SCHEDULE_KV.put(PREFIX + cred.id, JSON.stringify(cred));
}
