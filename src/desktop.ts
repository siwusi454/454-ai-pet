/**
 * 桌面外壳：用自带的 Electron 起面板窗口（不再依赖系统浏览器）。
 *
 * 一个 Electron 进程同时管面板窗口和桌宠窗口，桌宠开不开由
 * 服务端的 /api/petwindow 决定（外壳每秒问一次）。
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.ts';
import { log, warn } from './log.ts';

let child: ChildProcess | null = null;
/** 是不是我们自己要关的（退出流程里为 true，不触发自退） */
let stopping = false;

/** Electron 可执行文件 */
function electronPath(): string {
  const win = join(ROOT, 'electron', 'electron.exe');
  if (existsSync(win)) return win;
  return '';
}

/** 起桌面外壳（面板窗口）。已经起过就复用。 */
export function startDesktop(port: number): boolean {
  if (child && !child.killed) return true;
  const exe = electronPath();
  if (!exe) {
    warn('[desktop] 找不到 electron，面板请手动打开 http://127.0.0.1:' + port);
    return false;
  }
  const main = join(ROOT, 'app', 'main.cjs');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    child = spawn(exe, [main, '--panel', `--base=http://127.0.0.1:${port}`, '--peturl=http://127.0.0.1:7799/pet'], {
      detached: false,
      stdio: 'ignore',
      windowsHide: false,
      env,
    });
    child.on('exit', () => {
      child = null;
      if (!stopping) {
        // 用户把面板窗口关了：整个程序一起退，别留后台服务
        log('[desktop] 面板已关闭，服务退出');
        setTimeout(() => process.exit(0), 300);
      }
    });
    log('[desktop] 桌面窗口已启动');
    return true;
  } catch (error) {
    warn('[desktop] 桌面窗口启动失败', { err: String(error) });
    return false;
  }
}

/** 关掉桌面外壳。 */
export function stopDesktop(): void {
  stopping = true;
  try {
    child?.kill();
  } catch {
    // 忽略
  }
  child = null;
}

/** 外壳还在不在。 */
export function desktopRunning(): boolean {
  return child !== null && !child.killed;
}
