import { afterEach, describe, expect, test, vi } from 'vitest';
import { GeminiAnalyzer, StubAnalyzer, createAnalyzer, extractGeminiText } from './analyzer';

describe('extractGeminiText', () => {
  test('candidates[0] の parts.text を連結', () => {
    const res = {
      candidates: [{ content: { parts: [{ text: '[{"a":1}]' }] } }],
    };
    expect(extractGeminiText(res)).toBe('[{"a":1}]');
  });

  test('壊れた応答は空文字', () => {
    expect(extractGeminiText(null)).toBe('');
    expect(extractGeminiText({})).toBe('');
    expect(extractGeminiText({ candidates: [] })).toBe('');
  });
});

describe('createAnalyzer', () => {
  test('キー無しは StubAnalyzer', () => {
    expect(createAnalyzer({})).toBeInstanceOf(StubAnalyzer);
  });

  test('キーありは GeminiAnalyzer', () => {
    expect(createAnalyzer({ ANALYZER_API_KEY: 'x' })).toBeInstanceOf(GeminiAnalyzer);
  });
});

describe('StubAnalyzer', () => {
  test('画像なら画像サンプル候補を返す', async () => {
    const r = await new StubAnalyzer().analyze({
      bytes: new ArrayBuffer(1),
      contentType: 'image/png',
      fileName: 'a.png',
    });
    expect(r.items.length).toBeGreaterThanOrEqual(1);
    expect(r.items[0].label).toContain('画像');
  });

  test('動画なら動画サンプル候補を返す', async () => {
    const r = await new StubAnalyzer().analyze({
      bytes: new ArrayBuffer(1),
      contentType: 'video/mp4',
      fileName: 'a.mp4',
    });
    expect(r.items[0].label).toContain('動画');
  });
});

describe('GeminiAnalyzer', () => {
  afterEach(() => vi.unstubAllGlobals());

  test('出力トークン上限を付けて generateContent を呼ぶ', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json({ candidates: [{ content: { parts: [{ text: '[]' }] } }] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
    await new GeminiAnalyzer('k').analyze({ bytes: png, contentType: 'image/png', fileName: 'a.png' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.generationConfig.maxOutputTokens).toBeGreaterThan(0);
    expect(body.generationConfig.maxOutputTokens).toBeLessThanOrEqual(8192);
  });

  test('途中で切れた応答は、候補なしではなく失敗にする', async () => {
    vi.stubGlobal('fetch', async () =>
      Response.json({
        candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '[{"label":"a' }] } }],
      }),
    );
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
    await expect(
      new GeminiAnalyzer('k').analyze({ bytes: png, contentType: 'image/png', fileName: 'a.png' }),
    ).rejects.toThrow('MAX_TOKENS');
  });
});
