/**
 * 开机自启：写 HKCU 的 Run 键，不需要管理员权限，随时可撤销。
 * 用 wscript 跑一个 vbs，这样登录时不会闪黑窗口。
 */
import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.ts';

const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const VALUE_NAME = 'CoopanionStandalone';
const VBS_FILE = join(ROOT, 'autostart.vbs');

function run(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile('reg', args, { windowsHide: true, timeout: 10_000 }, (error, stdout) => {
      resolve({ code: error ? 1 : 0, out: String(stdout ?? '') });
    });
  });
}

/** 生成 vbs：以隐藏窗口方式启动 启动.bat。每次都重写，保证内容与编码始终正确。
 *  必须写成 UTF-16 LE 且带 BOM：Windows Script Host 不认 UTF-8，若按 GBK 去读
 *  路径里的中文「启动.bat」就会乱码，开机时报「系统找不到指定的文件」(80070002)。 */
function ensureVbs(): void {
  const body = [
    "' 由「弹幕助手」生成：开机时静默启动",
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run """${join(ROOT, '启动.bat')}""", 0, False`,
    '',
  ].join('\r\n');
  // 开头补 BOM（\uFEFF），utf16le 编码后文件以 FF FE 起头，WSH 才会按 UTF-16 正确解析中文路径。
  writeFileSync(VBS_FILE, '\uFEFF' + body, 'utf16le');
}

/** 当前是否已开启。 */
export async function isAutostartEnabled(): Promise<boolean> {
  const { out } = await run(['query', RUN_KEY, '/v', VALUE_NAME]);
  return out.includes(VALUE_NAME);
}

/** 开启 / 关闭。 */
export async function setAutostart(enabled: boolean): Promise<{ ok: boolean; detail: string }> {
  if (!enabled) {
    const { code } = await run(['delete', RUN_KEY, '/v', VALUE_NAME, '/f']);
    return { ok: code === 0 || !(await isAutostartEnabled()), detail: code === 0 ? '已关闭开机自启' : '本来就未开启' };
  }
  ensureVbs();
  const command = `wscript.exe "${VBS_FILE}"`;
  const { code } = await run(['add', RUN_KEY, '/v', VALUE_NAME, '/t', 'REG_SZ', '/d', command, '/f']);
  return { ok: code === 0, detail: code === 0 ? '已开启开机自启' : '写入注册表失败' };
}
