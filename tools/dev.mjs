/**
 * 开发模式：监听 src/ 和 app/ 改动，自动重启服务。
 *
 * 用法：双击「启动-开发.bat」，或者
 *      runtime\node.exe tools\dev.mjs
 *
 * 保存文件后 1~2 秒生效，不用手动杀进程、不用等开机。
 * 正常使用还是走「启动.bat」（不带监听，省资源）。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, watch } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NODE = existsSync(join(ROOT, 'runtime', 'node.exe')) ? join(ROOT, 'runtime', 'node.exe') : process.execPath;
const APP = join(ROOT, 'src', 'app.ts');

const DEBOUNCE_MS = 400;

let child = null;
let restarting = false;
let timer = null;

function say(msg) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log(`[dev ${t}] ${msg}`);
}

/** 关掉旧的 Electron 外壳（面板+桌宠），不然会叠出两个窗口 */
function killShell() {
  try {
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile', '-Command',
        "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*app\\main.cjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
      ],
      { stdio: 'ignore', windowsHide: true },
    );
  } catch {
    // 忽略
  }
}

function killChild() {
  if (!child) return;
  const pid = child.pid;
  child = null;
  try {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
  } catch {
    // 忽略
  }
}

function startChild() {
  child = spawn(NODE, ['--experimental-strip-types', APP], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: false,
  });
  child.on('exit', (code) => {
    if (!restarting) say(`服务退出 (code=${code})，按 Ctrl+C 结束，或保存文件触发重启`);
  });
}

function restart(reason) {
  if (restarting) return;
  restarting = true;
  say(`重启：${reason}`);
  killChild();
  killShell();
  setTimeout(() => {
    startChild();
    restarting = false;
    say('已重新启动，保存文件即可自动重启');
  }, 1200);
}

function scheduleRestart(file) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    restart(`${file} 有改动`);
  }, DEBOUNCE_MS);
}

// 监听 src/ 和 app/（改这两个目录才需要重启）
for (const dir of [join(ROOT, 'src'), join(ROOT, 'app')]) {
  if (!existsSync(dir)) continue;
  try {
    watch(dir, { recursive: true }, (_evt, file) => {
      if (!file) return;
      if (/\.(ts|js|cjs|mjs|html)$/.test(file)) scheduleRestart(`${dir.slice(ROOT.length + 1)}\\${file}`);
    });
    say('监听 ' + dir);
  } catch (error) {
    console.log(`[dev] 监听 ${dir} 失败：${error.message}`);
  }
}

process.on('SIGINT', () => {
  say('退出');
  killChild();
  killShell();
  process.exit(0);
});

say('开发模式启动');
startChild();
