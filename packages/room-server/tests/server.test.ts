import { describe, expect, it } from 'vitest';
import { createServerBootstrapInfo } from '../src/server.js';

describe('[S0.1] room-server — 骨架與共享核心串接', () => {
  it('建立伺服器啟動資訊：應正確引用 shared-sim 並載入 30Hz 與預設地圖', () => {
    const info = createServerBootstrapInfo();

    expect(info.status).toBe('stub');
    expect(info.tickRate).toBe(30);
    expect(info.mapId).toBe('arena_01');
  });
});
