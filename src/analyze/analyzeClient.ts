// 解析エンドポイント /api/analyze のフロント側クライアント。
// 失敗時は日本語メッセージの Error を投げる。

import { assertNotLoginRedirect } from '../lib/repository';
import { validateMedia, type ProposedItem } from './types';

function messageForStatus(status: number): string {
  if (status === 401) return '認証の有効期限が切れました。再度ログインしてください。';
  if (status === 415) return '対応していない形式です（JPG / PNG / MP4 のみ）';
  if (status === 413) return 'ファイルが大きすぎます（50MB まで）';
  return '解析に失敗しました';
}

export async function analyzeFile(token: string, file: File): Promise<ProposedItem[]> {
  const valid = validateMedia(file.type, file.size);
  if (!valid.ok) throw new Error(messageForStatus(valid.status));

  const form = new FormData();
  form.append('file', file);

  let res: Response;
  try {
    res = await fetch('/api/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
      redirect: 'manual',
    });
  } catch {
    throw new Error('サーバーに接続できませんでした');
  }

  assertNotLoginRedirect(res);
  if (!res.ok) throw new Error(messageForStatus(res.status));

  const data = (await res.json().catch(() => ({}))) as { items?: ProposedItem[] };
  return Array.isArray(data.items) ? data.items : [];
}
