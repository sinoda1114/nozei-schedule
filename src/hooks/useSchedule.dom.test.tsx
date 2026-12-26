// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { EXPECTED_UPDATED_AT_HEADER } from '../lib/concurrency';
import { type ScheduleDoc, type ScheduleItem } from '../types';
import { useSchedule } from './useSchedule';

function item(id: string): ScheduleItem {
  return {
    id,
    dueDate: '2026-06-30',
    dueApprox: false,
    category: 'other',
    label: id,
    amount: 1,
    amountApprox: false,
    status: 'confirmed',
    paid: false,
    paidDate: null,
    note: '',
  };
}

/** functions/api/schedule.ts と同じ楽観ロックを持つ、応答の遅いサーバー。 */
function fakeServer() {
  const state = { doc: { version: 1, updatedAt: 'v0', items: [] } as ScheduleDoc, putStatus: 200 };
  let version = 0;
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'PUT') return Response.json(state.doc);
    await new Promise((r) => setTimeout(r, 20));
    if (state.putStatus !== 200) return new Response('', { status: state.putStatus });
    const expected = new Headers(init.headers).get(EXPECTED_UPDATED_AT_HEADER);
    if (expected !== state.doc.updatedAt) return Response.json({}, { status: 409 });
    state.doc = { ...JSON.parse(String(init.body)), updatedAt: `v${++version}` };
    return Response.json({ ok: true, updatedAt: state.doc.updatedAt });
  });
  return { state, fetchMock };
}

let server: ReturnType<typeof fakeServer>;
const alertMock = vi.fn();

beforeEach(() => {
  server = fakeServer();
  vi.stubGlobal('fetch', server.fetchMock);
  window.alert = alertMock;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  alertMock.mockReset();
});

async function mount() {
  const { result } = renderHook(() => useSchedule());
  await waitFor(() => expect(result.current.phase).toBe('app'));
  return result;
}

describe('useSchedule の保存', () => {
  test('保存中に続けて編集しても、競合にならず最後の内容が残る', async () => {
    const result = await mount();
    await act(async () => {
      await Promise.all([
        result.current.commit([item('a')]),
        result.current.commit([item('a'), item('b')]),
        result.current.commit([item('a'), item('b'), item('c')]),
      ]);
    });
    expect(alertMock).not.toHaveBeenCalled();
    expect(server.state.doc.items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(result.current.doc.items).toHaveLength(3);
  });

  test('保存中の再読込は、保存が終わってから読む', async () => {
    const result = await mount();
    await act(async () => {
      await Promise.all([result.current.commit([item('a')]), result.current.reload()]);
    });
    expect(result.current.doc.items.map((i) => i.id)).toEqual(['a']);
  });

  test('他の端末の更新とぶつかったら、知らせて最新を読み直す', async () => {
    const result = await mount();
    server.state.doc = { version: 1, updatedAt: 'other', items: [item('other')] };
    await act(() => result.current.commit([item('mine')]));
    expect(alertMock).toHaveBeenCalledOnce();
    expect(result.current.doc.items.map((i) => i.id)).toEqual(['other']);
  });

  test('取り込みの保存に失敗したら、画面を元の内容へ戻す', async () => {
    const result = await mount();
    await act(() => result.current.commit([item('a')]));
    server.state.putStatus = 422;
    await act(() => result.current.importDoc({ items: [item('x'), item('y')] }));
    expect(result.current.doc.items.map((i) => i.id)).toEqual(['a']);
    expect(result.current.saveStatus).toContain('保存に失敗しました');
  });

  test('Access のログイン画面へのリダイレクトは、期限切れとして案内する', async () => {
    server.fetchMock.mockResolvedValue({ type: 'opaqueredirect', status: 0, ok: false } as Response);
    const { result } = renderHook(() => useSchedule());
    await waitFor(() => expect(result.current.phase).toBe('fatal'));
    expect(result.current.fatalMessage).toContain('有効期限が切れました');
  });
});
