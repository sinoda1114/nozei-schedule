import { unstable_readConfig } from 'wrangler';
import { describe, expect, it } from 'vitest';

const kvIds = (env: 'production' | 'preview') =>
  unstable_readConfig({ config: 'wrangler.toml', env }, { hideWarnings: true }).kv_namespaces.map(
    (kv) => kv.id,
  );

describe('wrangler.toml の保存先', () => {
  it('プレビューは本番の KV につながらない', () => {
    const production = kvIds('production');
    expect(production.length).toBe(1);
    // 真偽値で比べる。id のまま比べると、失敗したときに本番の id がログに出る
    expect(kvIds('preview').some((id) => id === production[0])).toBe(false);
  });
});
