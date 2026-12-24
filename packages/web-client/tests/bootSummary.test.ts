import { describe, expect, it } from 'vitest';
import { loadDefaultGameConfig } from '@shinobi-clash/shared-sim';
import { buildBootSummary } from '../src/bootSummary.js';

describe('[S0.1] web-client — 啟動設定摘要', () => {
  it('從 shared-sim 載入預設設定：應產出 4 張完整摘要卡片資訊', () => {
    const config = loadDefaultGameConfig();
    const summary = buildBootSummary(config);

    expect(summary).toHaveLength(4);
    expect(summary[0]?.value).toContain('30 Hz');
    expect(summary[1]?.value).toContain('21×15');
    expect(summary[2]?.value).toContain('苦無');
    expect(summary[2]?.value).toContain('太刀');
    expect(summary[3]?.value).toContain('鋼鐵');
    expect(summary[3]?.value).toContain('錢鏢');
  });
});
