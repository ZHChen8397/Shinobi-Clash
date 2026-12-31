import os from 'node:os';
import { ShinobiRoomServer } from './ShinobiRoomServer.js';

function getLanIpv4Addresses(): string[] {
  const result: string[] = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        result.push(entry.address);
      }
    }
  }
  return result;
}

async function main(): Promise<void> {
  const rawPort = process.env.PORT ?? process.env.SHINOBI_ROOM_PORT;
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : 8787;
  const port = Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535 ? parsedPort : 8787;
  const host = process.env.HOST ?? process.env.SHINOBI_ROOM_HOST ?? '0.0.0.0';

  const server = new ShinobiRoomServer({ port, host, autoTick: true });
  const bound = await server.listen();

  console.log(`[Shinobi Clash room-server] 權威房間伺服器已啟動（${server.config.balance.tickRate}Hz / 地圖 ${server.config.map.id}）`);
  console.log(`  本機連線：ws://127.0.0.1:${bound.port}`);
  console.log(`  健康檢查：http://127.0.0.1:${bound.port}/health`);
  const lanIps = getLanIpv4Addresses();
  if (lanIps.length > 0) {
    for (const ip of lanIps) {
      console.log(`  區網連線：ws://${ip}:${bound.port}`);
    }
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[Shinobi Clash room-server] 收到 ${signal}，正在關閉伺服器...`);
    await server.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[Shinobi Clash room-server] 啟動失敗：', err);
  process.exit(1);
});
