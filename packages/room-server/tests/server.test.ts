import { describe, expect, it } from 'vitest';
import { createServerBootstrapInfo } from '../src/server.js';

describe('S0.1 room-server 骨架串接測試', () => {
  it('能正確引用 @shinobi-clash/shared-sim 並載入 30Hz 設定與地圖', () => {
    const info = createServerBootstrapInfo();

    expect(info.status).toBe('stub');
    expect(info.tickRate).toBe(30);
    expect(info.mapId).toBe('arena_01');
  });
});
