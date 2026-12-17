/**
 * 桌宠：起 7799 的桌宠服务（Electron 桌宠窗和 OBS 的 /pet-obs 都连它）。
 *
 * 桌面鱼鱼窗口显隐由 pet.enabled 决定，服务照开 ——
 * 关掉桌面鱼鱼后 OBS 里那条还在。
 */
import type { AppConfig } from './config.ts';
import { log, warn } from './log.ts';

/** 完整形象的服务（7799） */
let fullServer: { say: (text: string) => void; stop: () => void; port: number } | null = null;
/** 桌面外壳要不要开桌宠窗（由 /api/petwindow 读） */
let petWanted = false;

/** 让桌宠说一句话（后一句接在前面队列后面）。 */
export function petSay(text: string): void {
  const line = String(text ?? '').trim();
  if (!line) return;
  if (!fullServer) return;
  try {
    fullServer.say(line);
  } catch (error) {
    warn('[pet] 说话失败', { err: String(error) });
  }
}

/** 启动桌宠服务（重复调用不会起第二个）。 */
export function startPet(cfg?: AppConfig): boolean {
  petWanted = cfg?.pet?.enabled !== false;
  if (!fullServer) {
    void (async () => {
      try {
        const mod = await import('./petserver.ts');
        const srv = await mod.startPetServer();
        if (srv) fullServer = srv;
      } catch (error) {
        warn('[pet] 桌宠服务启动失败', { err: String(error) });
      }
    })();
  }
  log('[pet] 已请求桌面外壳打开桌宠窗口');
  return true;
}

/** 关掉桌宠窗口（服务留着，OBS 还要用）。 */
export function stopPet(): void {
  petWanted = false;
}

/** 停掉桌宠服务（退出时用）。 */
export function stopPetServer(): void {
  try {
    fullServer?.stop();
  } catch {
    // 忽略
  }
  fullServer = null;
  petWanted = false;
}

/** 桌面外壳轮询：现在要不要显示桌宠窗口。 */
export function petWindowWanted(): boolean {
  return petWanted;
}

/** 桌宠服务（7799）起好了没有——外壳要等它好了再开窗口。 */
export function petServerReady(): boolean {
  return fullServer !== null;
}
