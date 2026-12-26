// アプリの単一状態とサーバー同期を集約するフック。

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApiError,
  AuthError,
  ConflictError,
  RemoteRepository,
  normalizeDoc,
} from '../lib/repository';
import { clearToken, getToken, setToken } from '../lib/token';
import { DOC_VERSION, type ScheduleDoc, type ScheduleItem } from '../types';

export type Phase = 'loading' | 'gate' | 'app' | 'fatal';

const EMPTY_DOC: ScheduleDoc = {
  version: DOC_VERSION,
  updatedAt: new Date(0).toISOString(),
  items: [],
};

export interface ScheduleApi {
  phase: Phase;
  doc: ScheduleDoc;
  saveStatus: string;
  gateMessage: string;
  fatalMessage: string;
  /** サーバーから読み込み直す（初回ブート・再読込・競合後の復帰）。 */
  reload: () => Promise<void>;
  /** items を確定し、即サーバー保存する（楽観ロック付き）。 */
  commit: (items: ScheduleItem[]) => Promise<void>;
  /** 外部JSON取り込み（生データを正規化してから保存）。 */
  importDoc: (incoming: unknown) => Promise<void>;
  /** ログイン成功時：トークン保存→読み込み。 */
  loginSuccess: (token: string) => Promise<void>;
  /** ログアウト：保存を終えてからトークンを破棄し、Access のログアウトへ移る。 */
  logout: () => Promise<void>;
}

// Workers KV は同じキーへの書き込みを毎秒1回までしか受け付けない。
// https://developers.cloudflare.com/kv/platform/limits/
const MIN_SAVE_INTERVAL_MS = 1100;

interface QueuedSave {
  doc: ScheduleDoc;
  /** 保存に失敗したとき画面をこの内容へ戻す（取り込み用。通常の編集は画面に残す）。 */
  revertTo?: ScheduleDoc;
}

export function useSchedule(): ScheduleApi {
  const [phase, setPhase] = useState<Phase>('loading');
  const [doc, setDocState] = useState<ScheduleDoc>(EMPTY_DOC);
  const [saveStatus, setSaveStatus] = useState('');
  const [gateMessage, setGateMessage] = useState('');
  const [fatalMessage, setFatalMessage] = useState('');

  // 最後にサーバーが確定した updatedAt（楽観ロックの期待値）。ローカル編集で doc.updatedAt は先走るため別管理。
  const baseUpdatedAt = useRef(EMPTY_DOC.updatedAt);
  const repo = useRef(new RemoteRepository(getToken));
  const queued = useRef<QueuedSave | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const lastSaveAt = useRef(-Infinity);
  const hasUnsaved = useRef(false);
  const latestDoc = useRef(EMPTY_DOC);
  const statusTimer = useRef<number | undefined>(undefined);

  const setDoc = useCallback((next: ScheduleDoc) => {
    latestDoc.current = next;
    setDocState(next);
  }, []);

  const flashStatus = useCallback((text: string, clearAfterMs?: number) => {
    setSaveStatus(text);
    if (statusTimer.current) window.clearTimeout(statusTimer.current);
    if (clearAfterMs) {
      statusTimer.current = window.setTimeout(() => setSaveStatus(''), clearAfterMs);
    }
  }, []);

  const load = useCallback(async () => {
    setPhase('loading');
    try {
      const loaded = await repo.current.load();
      baseUpdatedAt.current = loaded.updatedAt;
      hasUnsaved.current = false;
      setDoc(loaded);
      setSaveStatus('');
      setPhase('app');
    } catch (err) {
      if (err instanceof AuthError) {
        setPhase('gate');
      } else {
        setFatalMessage(err instanceof Error ? err.message : '不明なエラー');
        setPhase('fatal');
      }
    }
  }, [setDoc]);

  const drainQueue = useCallback(async () => {
    while (queued.current) {
      flashStatus('保存中…');
      const wait = lastSaveAt.current + MIN_SAVE_INTERVAL_MS - performance.now();
      if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
      const { doc: current, revertTo } = queued.current;
      queued.current = null;
      try {
        const confirmed = await repo.current.save(current, baseUpdatedAt.current);
        baseUpdatedAt.current = confirmed;
        hasUnsaved.current = false;
        setDoc({ ...latestDoc.current, updatedAt: confirmed });
        flashStatus('保存しました', 1800);
      } catch (err) {
        if (err instanceof AuthError) {
          queued.current = null;
          setGateMessage(
            '認証の有効期限が切れたため、直前の変更は保存されていません。再度ログインしてください。',
          );
          setPhase('gate');
          return;
        }
        if (err instanceof ConflictError) {
          queued.current = null;
          flashStatus('⚠ 他の端末で更新されました');
          window.alert(
            '他の端末でデータが更新されていたため、この変更は保存できませんでした。\n' +
              '最新の状態を読み込み直します。お手数ですが、もう一度編集してください。',
          );
          await load();
          return;
        }
        if (revertTo) {
          queued.current = null;
          setDoc(revertTo);
        } else {
          hasUnsaved.current = true;
        }
        const msg = err instanceof ApiError ? err.message : '保存に失敗しました';
        flashStatus(`⚠ ${msg}`);
      } finally {
        lastSaveAt.current = performance.now();
      }
    }
  }, [flashStatus, load, setDoc]);

  // 保存は 1 本ずつ行う。並行に送ると 2 本目が古い updatedAt を持ち、自分自身と競合して変更を失う。
  // 保存中に届いた変更は最新の 1 件だけ残せばよい（毎回ドキュメント全体を送るため）。
  const save = useCallback(
    async (entry: QueuedSave) => {
      setDoc(entry.doc);
      queued.current = entry;
      saving.current ??= drainQueue().finally(() => {
        saving.current = null;
      });
      await saving.current;
    },
    [drainQueue, setDoc],
  );

  // 保存の途中で読み込むと、古い内容に新しい updatedAt が組み合わさり、次の保存で巻き戻る。
  const reload = useCallback(async () => {
    await saving.current;
    await load();
  }, [load]);

  const commit = useCallback(
    (items: ScheduleItem[]) =>
      save({ doc: { version: DOC_VERSION, updatedAt: new Date().toISOString(), items } }),
    [save],
  );

  const importDoc = useCallback(
    async (incoming: unknown) => {
      // 待機中の編集を取り込みで置き換えないよう、先に保存を終わらせる。
      while (saving.current) await saving.current;
      await save({ doc: normalizeDoc(incoming), revertTo: latestDoc.current });
    },
    [save],
  );

  const loginSuccess = useCallback(
    async (token: string) => {
      setToken(token);
      setGateMessage('');
      await reload();
    },
    [reload],
  );

  const logout = useCallback(async () => {
    while (saving.current) await saving.current;
    if (
      hasUnsaved.current &&
      !window.confirm('保存できていない変更があります。破棄してログアウトしますか？')
    ) {
      return;
    }
    clearToken();
    // CF Access のログアウトエンドポイントにリダイレクト（Cloudflare が Google セッションを無効化）
    window.location.href = '/cdn-cgi/access/logout';
  }, []);

  useEffect(() => {
    const warnUnsaved = (e: BeforeUnloadEvent): void => {
      if (saving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warnUnsaved);
    return () => window.removeEventListener('beforeunload', warnUnsaved);
  }, []);

  // 初回ブート
  useEffect(() => {
    void reload();
    return () => {
      if (statusTimer.current) window.clearTimeout(statusTimer.current);
    };
  }, [reload]);

  return {
    phase,
    doc,
    saveStatus,
    gateMessage,
    fatalMessage,
    reload,
    commit,
    importDoc,
    loginSuccess,
    logout,
  };
}
