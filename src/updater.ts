/**
 * 检查更新 / 下载代码包 / 覆盖并重启。
 *
 * 更新源是一份 update.json:
 * {
 *   "version": "0.2.0",
 *   "notes": "修复了 xxx",
 *   "codeUrl": "https://.../code-0.2.0.zip",   // 只含 src\ app\，约 1 MB
 *   "fullUrl": "https://.../弹幕助手.zip"        // 完整包，380 MB（可选）
 * }
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './config.ts';
import { log, warn } from './log.ts';

/** 国内 GitHub 加速镜像（顺序：先直连，失败再按这个顺序试） */
export const GITHUB_MIRRORS = ['https://gh-proxy.com/', 'https://ghfast.top/', 'https://ghproxy.net/'];

/** 上次成功的镜像下标（-1 = 直连），下次优先试它 */
let preferredMirror = -1;

function isGithubUrl(url: string): boolean {
  return /(^|\/\/)(github\.com|raw\.githubusercontent\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)/i.test(url);
}

/** 生成候选地址：直连在前，然后镜像（把上一次成功的排最前） */
function candidates(url: string, useMirror: boolean): string[] {
  const list = [url];
  if (useMirror && isGithubUrl(url)) {
    const order = [...GITHUB_MIRRORS.keys()];
    if (preferredMirror >= 0) {
      order.sort((a, b) => (a === preferredMirror ? -1 : b === preferredMirror ? 1 : 0));
    }
    for (const i of order) list.push(GITHUB_MIRRORS[i] + url);
  }
  return list;
}

/** 拿一个地址：直连失败自动换镜像，记得哪个能用 */
async function fetchWithFallback(url: string, useMirror: boolean, timeoutMs: number): Promise<Response> {
  let lastError = '';
  const list = candidates(url, useMirror);
  for (let i = 0; i < list.length; i += 1) {
    const target = list[i];
    try {
      const res = await fetch(target, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      if (res.ok) {
        preferredMirror = i === 0 ? -1 : i - 1;
        return res;
      }
      lastError = `HTTP ${res.status}`;
      log('[update] 地址失败，换下一个', { url: target.slice(0, 80), status: res.status });
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      log('[update] 地址连不上，换下一个', { url: target.slice(0, 80), err: lastError });
    }
  }
  throw new Error(lastError || '所有地址都失败');
}
export interface UpdateManifest {
  version: string;
  notes?: string;
  codeUrl?: string;
  fullUrl?: string;
  codeSha256?: string;
}

export interface UpdateCheckResult {
  ok: boolean;
  current: string;
  latest: string;
  hasUpdate: boolean;
  notes: string;
  codeUrl: string;
  fullUrl: string;
  error?: string;
}

/** 当前版本（从 package.json 读） */
export function localVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: string };
    return String(pkg.version ?? '0.0.0');
  } catch {
    return '0.0.0';
  }
}

function parts(v: string): number[] {
  return String(v ?? '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
}

/** 比较两个版本号：a > b 返回 1 */
export function compareVersion(a: string, b: string): number {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 拿 update.json 比较版本。 */
export async function checkUpdate(manifestUrl: string, useMirror = true): Promise<UpdateCheckResult> {
  const current = localVersion();
  const url = String(manifestUrl ?? '').trim();
  if (!url) {
    return { ok: false, current, latest: current, hasUpdate: false, notes: '', codeUrl: '', fullUrl: '', error: '还没填更新地址' };
  }
  try {
    const res = await fetchWithFallback(url, useMirror, 8_000);
    if (!res.ok) throw new Error(`更新源返回 ${res.status}`);
    const text = await res.text();
    const json = JSON.parse(text.replace(/^\uFEFF/, '')) as UpdateManifest;
    const latest = String(json.version ?? current);
    return {
      ok: true,
      current,
      latest,
      hasUpdate: compareVersion(latest, current) > 0,
      notes: String(json.notes ?? ''),
      codeUrl: String(json.codeUrl ?? ''),
      fullUrl: String(json.fullUrl ?? ''),
    };
  } catch (error) {
    return {
      ok: false,
      current,
      latest: current,
      hasUpdate: false,
      notes: '',
      codeUrl: '',
      fullUrl: '',
      error: `检查更新失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * 下载代码包、解压、覆盖 src\ app\，然后重启程序。
 * 不会动 config.json / data\ / workspace\。
 */
export async function applyUpdate(zipUrl: string, expectSha256 = '', useMirror = true): Promise<{ ok: boolean; detail: string }> {
  const url = String(zipUrl ?? '').trim();
  if (!url) return { ok: false, detail: '没有下载地址' };

  const updateDir = join(ROOT, 'data', 'update');
  const zipPath = join(updateDir, 'code.zip');
  const stageDir = join(updateDir, 'stage');
  try {
    mkdirSync(updateDir, { recursive: true });
  } catch {
    return { ok: false, detail: '建不了 data\\update 目录' };
  }

  try {
    const res = await fetchWithFallback(url, useMirror, 120_000);
    if (!res.ok) return { ok: false, detail: `下载失败：HTTP ${res.status}` };
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length < 100) return { ok: false, detail: '下载到的文件太小，可能不是压缩包' };
    if (expectSha256) {
      const got = createHash('sha256').update(bytes).digest('hex');
      if (got.toLowerCase() !== expectSha256.toLowerCase()) {
        return { ok: false, detail: '校验失败（文件不完整或被篡改）' };
      }
    }
    writeFileSync(zipPath, bytes);
    log('[update] 代码包已下载', { kb: Math.round(bytes.length / 1024) });
  } catch (error) {
    return { ok: false, detail: `下载失败：${error instanceof Error ? error.message : String(error)}` };
  }

  try {
    const unpack = spawnSync(
      'powershell.exe',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${stageDir}' -Force`],
      { stdio: 'ignore', windowsHide: true },
    );
    if (unpack.status !== 0) return { ok: false, detail: '解压失败' };
  } catch (error) {
    return { ok: false, detail: `解压失败：${error instanceof Error ? error.message : String(error)}` };
  }

  // 写一个更新脚本：等程序退出 → 覆盖 src / app → 重新启动
  const script = join(updateDir, 'apply.ps1');
  const ps = [
    "Start-Sleep -Seconds 2",
    "Get-CimInstance Win32_Process -Filter \"Name='electron.exe'\" | Where-Object { $_.CommandLine -like '*app\\main.cjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
    'Start-Sleep -Seconds 1',
    `$src = '${stageDir}'`,
    `$dst = '${ROOT}'`,
    "foreach ($d in @('src', 'app')) {",
    "  $from = Join-Path $src $d",
    "  $to = Join-Path $dst $d",
    '  if (Test-Path $from) {',
    '    if (Test-Path $to) { Remove-Item $to -Recurse -Force -ErrorAction SilentlyContinue }',
    '    Copy-Item $from $to -Recurse -Force',
    '  }',
    '}',
    "Remove-Item (Join-Path $dst 'data\\update\\stage') -Recurse -Force -ErrorAction SilentlyContinue",
    "Remove-Item (Join-Path $dst 'data\\update\\code.zip') -Force -ErrorAction SilentlyContinue",
    "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c','启动.bat' -WorkingDirectory $dst",
    "Remove-Item $PSCommandPath -Force -ErrorAction SilentlyContinue",
  ].join('\r\n');
  try {
    writeFileSync(script, '\uFEFF' + ps, 'utf8');
  } catch (error) {
    return { ok: false, detail: `写更新脚本失败：${error instanceof Error ? error.message : String(error)}` };
  }

  spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', `Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script}' -WindowStyle Hidden`],
    { stdio: 'ignore', windowsHide: true },
  );

  warn('[update] 已安排覆盖并重启，本进程即将退出');
  return { ok: true, detail: '更新包已准备好，程序将在 3 秒后退出并自动重启' };
}
