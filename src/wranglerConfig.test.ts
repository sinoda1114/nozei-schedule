import { unstable_readConfig } from 'wrangler';
import { describe, expect, it } from 'vitest';

const kvIds = (env: 'production' | 'preview') =>
  unstable_readConfig({ config: 'wrangler.toml', env }, { hideWarnings: true }).kv_namespaces.map(
    (kv) => kv.id,
  );

describe('wrangler.toml の保存先', () => {
  it('プレビューは本番の KV につながらない', () => {
    const production = kvIds('production');
    expect(production).toHaveLength(1);
    expect(kvIds('preview')).not.toContain(production[0]);
  });
});
