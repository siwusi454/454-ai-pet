/**
 * 抓帧 → Windows 自带 OCR → 文字。
 *
 * 为什么不用视觉模型：本地 Strata 这版引擎 `images: false`，读不了图。
 * Windows 的 WinRT OCR 免费、离线、约 1 秒，能读出画面里的界面文字/价格/排队板。
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unlink, writeFile } from 'node:fs/promises';

const PS1 = fileURLToPath(new URL('./ocr-frame.ps1', import.meta.url));

/** 去掉汉字之间的空格（Windows OCR 会把每个字拆开）。 */
function squeeze(text: string): string {
  return text
    .replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 清掉明显的噪音行（太短、纯符号、误识别）。 */
function useful(line: string): boolean {
  const t = squeeze(line);
  if (t.length < 3) return false;
  const han = (t.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const alnum = (t.match(/[A-Za-z0-9]/g) ?? []).length;
  // 至少要有 2 个汉字或 3 个字母数字，否则多半是误识别
  return han >= 2 || alnum >= 3;
}

/** 把一张图 OCR 成若干行文字。失败返回空数组（不影响主流程）。 */
export async function ocrFrame(jpeg: Buffer): Promise<string[]> {
  const file = join(tmpdir(), `bili-frame-${randomUUID()}.jpg`);
  try {
    await writeFile(file, jpeg);
    const raw = await new Promise<string>((resolve, reject) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS1, '-Path', file],
        { timeout: 20_000, maxBuffer: 1024 * 1024, windowsHide: true },
        (error, stdout) => {
          if (error) reject(error);
          else resolve(String(stdout ?? ''));
        },
      );
    });
    const trimmed = raw.trim();
    if (!trimmed) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const out: string[] = [];
    for (const item of list) {
      const text = squeeze(String(item ?? ''));
      if (!text || text.startsWith('[ocr-error]')) continue;
      if (!useful(text)) continue;
      if (!out.includes(text)) out.push(text);
    }
    return out.slice(0, 24);
  } catch {
    return [];
  } finally {
    void unlink(file).catch(() => {
      // 删不掉就算了
    });
  }
}
