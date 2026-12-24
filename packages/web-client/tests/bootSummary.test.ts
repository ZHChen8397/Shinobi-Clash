import { describe, expect, it } from 'vitest';
import { loadDefaultGameConfig } from '@shinobi-clash/shared-sim';
import { buildBootSummary } from '../src/bootSummary.js';

describe('S0.1 web-client 啟動摘要測試', () => {
  it('能從 shared-sim 讀取預設設定並產生 4 張摘要資訊', () => {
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
