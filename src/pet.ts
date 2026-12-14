/**
 * 桌宠：一个 Windows 原生透明窗口（pet.ps1），不用 Electron。
 *
 * 通信方式很简单：主程序把要说的话写进 data\pet-say.txt，
 * 桌宠每秒轮询这个文件，变了就显示气泡。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT } from './config.ts';
import { spawn as spawnProcess } from 'node:child_process';
import type { AppConfig } from './config.ts';
import { log, warn } from './log.ts';

const SAY_FILE = join(ROOT, 'data', 'pet-say.txt');
const SCRIPT = fileURLToPath(new URL('../pet.ps1', import.meta.url));

let child: ChildProcess | null = null;

/** 完整形象（Electron）用的服务和进程 */
let fullServer: { say: (text: string) => void; stop: () => void; port: number } | null = null;
let fullChild: ChildProcess | null = null;
/** 桌面外壳要不要开桌宠窗（由 /api/petwindow 读） */
let petWanted = false;

/** 让桌宠说一句话（覆盖式，后一句顶掉前一句）。 */
export function petSay(text: string): void {
  const line = String(text ?? '').trim();
  if (!line) return;
  // 完整形象：走 WebSocket 指令
  if (fullServer) {
    try {
      fullServer.say(line);
      return;
    } catch {
      // 落到文件方式
    }
  }
  try {
    mkdirSync(dirname(SAY_FILE), { recursive: true });
    // 加一个随机后缀，保证 mtime 一定变
    writeFileSync(SAY_FILE, line + ' ', 'utf8');
  } catch (error) {
    warn('[pet] 写气泡失败', { err: String(error) });
  }
}

/** 启动桌宠窗口（重复调用不会起第二个）。 */
/** 写当前模式，让两个桌宠窗口互斥 */
function writePetMode(mode: string): void {
  try {
    mkdirSync(join(ROOT, 'data'), { recursive: true });
    writeFileSync(join(ROOT, 'data', 'pet-mode.txt'), mode, 'utf8');
  } catch {
    // 忽略
  }
}

export function startPet(cfg?: AppConfig): boolean {
  writePetMode(String(cfg?.pet?.mode ?? 'simple'));
  if (cfg?.pet?.mode === 'full') return startFullPet(cfg);
  if (child && !child.killed) return true;
  try {
    mkdirSync(dirname(SAY_FILE), { recursive: true });
    // 用 wscript 起：控制台隐藏，WPF 窗口正常显示（和开机自启同一招）
    const scale = String(cfg?.pet?.scale ?? 1);
    const corner = String(cfg?.pet?.corner ?? 'right-bottom');
    const vbs = join(ROOT, 'data', 'pet-launch.vbs');
    const cmd = [
      'powershell.exe -NoProfile -STA -ExecutionPolicy Bypass',
      `-File "${SCRIPT}"`,
      `-Scale ${scale}`,
      `-Corner ${corner}`,
    ].join(' ');
    mkdirSync(dirname(vbs), { recursive: true });
    writeFileSync(
      vbs,
      ['Set sh = CreateObject("WScript.Shell")', `sh.Run "${cmd.replace(/"/g, '""')}", 0, False`, ''].join('\r\n'),
      'utf8',
    );
    child = spawn('wscript.exe', [vbs], { detached: true, stdio: 'ignore', windowsHide: true });
    log('[pet] 桌宠窗口已启动');
    return true;
  } catch (error) {
    warn('[pet] 桌宠启动失败', { err: String(error) });
    return false;
  }
}

/** 关掉桌宠窗口。 */
export function stopPet(): void {
  stopFullPet();
  if (!child) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
      child.kill();
    }
    log('[pet] 桌宠窗口已关闭');
  } catch {
    // 忽略
  }
  child = null;
}

export function petRunning(): boolean {
  try {
    const file = join(ROOT, 'data', 'pet.pid');
    const pid = Number(readFileSync(file, 'utf8').trim());
    if (!Number.isFinite(pid) || pid <= 0) return false;
    process.kill(pid, 0); // 存在就返回 true，不存在会抛
    return true;
  } catch {
    return false;
  }
}


/** 完整形象：起桌宠服务（7799）+ 告诉桌面外壳「该开桌宠窗了」。 */
function startFullPet(cfg: AppConfig): boolean {
  petWanted = true;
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

/** 关掉完整形象窗口。 */
function stopFullPet(): void {
  petWanted = false;
  fullChild = null;
}

/** 桌面外壳轮询：现在要不要显示桌宠窗口。 */
export function petWindowWanted(): boolean {
  return petWanted;
}

/** 桌宠服务（7799）起好了没有——外壳要等它好了再开窗口。 */
export function petServerReady(): boolean {
  return fullServer !== null;
}
