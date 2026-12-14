/**
 * 按用户记的发言记忆：
 *   memory/users/<昵称>/recent.md   ← 最近 10 条（鱼鱼平时只读这个）
 *   memory/users/<昵称>/block-<日期>-<起时>-<止时>.md  ← 归档块（每 10 条一块，原文不压缩）
 *   memory/users/<昵称>/index.md    ← 本用户的归档块清单（新→旧）
 *
 * 昵称被 B 站遮罩（含 ***）的用户不记录。
 * 归档块按天清理：每天第一次启动时删掉 N 天以前的块。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const RECENT_MAX = 10;
const BLOCK_MIN_SIZE = 10;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 2026-11-05 21:18 */
function fmtDayMin(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 20261105 */
function fmtDay(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
}

/** 2118 */
function fmtMin(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** 昵称 → 安全的目录名。 */
export function userDirName(uname: string): string {
  return uname.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40) || 'unknown';
}

function userDir(wsDir: string, uname: string): string {
  return join(wsDir, 'memory', 'users', userDirName(uname));
}

function parseAt(line: string): number {
  const m = /^- (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(line);
  if (!m) return 0;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])).getTime();
}

/** 重建某个用户的 index.md（归档块清单，新→旧）。 */
function rebuildUserIndex(dir: string, uname: string, uid: string): void {
  const blocks = existsSync(dir)
    ? readdirSync(dir).filter((n) => /^block-\d{8}-\d{4}-\d{4}\.md$/.test(n)).sort().reverse()
    : [];
  const lines = [`# ${uname}${uid ? `（UID ${uid}）` : ''} · 归档块（新→旧）`, ''];
  if (!blocks.length) {
    lines.push('（还没有归档块）');
  } else {
    for (const name of blocks) {
      const m = /^block-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})-(\d{2})(\d{2})\.md$/.exec(name);
      const label = m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}–${m[6]}:${m[7]}` : name;
      let count = 0;
      try {
        count = readFileSync(join(dir, name), 'utf8').split('\n').filter((l) => l.startsWith('- ')).length;
      } catch {
        // 忽略
      }
      lines.push(`- ${label}（${count} 条）→ \`${name}\``);
    }
  }
  lines.push('');
  try {
    writeFileSync(join(dir, 'index.md'), lines.join('\n'), 'utf8');
  } catch {
    // 忽略
  }
}

/** 记一条用户发言：写进 recent.md；满了 10 条就把最旧 10 条切成归档块。 */
export function appendUserMessage(
  wsDir: string,
  uname: string,
  uid: string,
  text: string,
  at: number,
): void {
  const name = String(uname ?? '').trim();
  if (!name || name.includes('***')) return; // 遮罩昵称不记录
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return;

  const dir = userDir(wsDir, name);
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    return;
  }
  const recentPath = join(dir, 'recent.md');
  let lines: string[] = [];
  try {
    lines = readFileSync(recentPath, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('- ') && parseAt(l) > 0);
  } catch {
    lines = [];
  }
  lines.push(`- ${fmtDayMin(at)} ${clean.slice(0, 200)}`);

  // 超过 10 条 → 把最旧的 10 条切成一个归档块（原文不压缩）。
  let wroteBlock = false;
  while (lines.length > RECENT_MAX) {
    const chunk = lines.splice(0, BLOCK_MIN_SIZE);
    if (!chunk.length) break;
    const firstAt = parseAt(chunk[0]);
    const lastAt = parseAt(chunk[chunk.length - 1]) || firstAt;
    const fileName = `block-${fmtDay(firstAt)}-${fmtMin(firstAt)}-${fmtMin(lastAt)}.md`;
    const header = `# ${name}${uid ? `（UID ${uid}）` : ''} · ${fmtDayMin(firstAt)}–${fmtDayMin(lastAt)}（${chunk.length} 条）\n\n`;
    try {
      writeFileSync(join(dir, fileName), header + `${chunk.join('\n')}\n`, 'utf8');
      wroteBlock = true;
    } catch {
      // 写失败就把这些行放回去，别丢
      lines.unshift(...chunk);
      break;
    }
  }

  try {
    const header = `# ${name}${uid ? `（UID ${uid}）` : ''} · 最近 ${Math.min(lines.length, RECENT_MAX)} 条\n\n`;
    writeFileSync(recentPath, header + `${lines.join('\n')}\n`, 'utf8');
  } catch {
    // 忽略
  }
  if (wroteBlock) rebuildUserIndex(dir, name, uid);
}

/** 每天一次：删掉 keepDays 天以前的归档块；返回删除个数。 */
export function cleanupOldBlocks(wsDir: string, keepDays: number): number {
  if (!Number.isFinite(keepDays) || keepDays <= 0) return 0;
  const usersRoot = join(wsDir, 'memory', 'users');
  if (!existsSync(usersRoot)) return 0;
  const cutoff = Date.now() - keepDays * 86_400_000;
  let removed = 0;
  let dirs: string[] = [];
  try {
    dirs = readdirSync(usersRoot).filter((n) => !n.startsWith('.'));
  } catch {
    return 0;
  }
  for (const user of dirs) {
    const dir = join(usersRoot, user);
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => /^block-\d{8}-\d{4}-\d{4}\.md$/.test(n));
    } catch {
      continue;
    }
    let touched = false;
    for (const name of names) {
      const m = /^block-(\d{4})(\d{2})(\d{2})-/.exec(name);
      if (!m) continue;
      const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
      if (day >= cutoff) continue;
      try {
        rmSync(join(dir, name), { force: true });
        removed += 1;
        touched = true;
      } catch {
        // 忽略
      }
    }
    if (touched) {
      const recentText = (() => {
        try {
          return readFileSync(join(dir, 'recent.md'), 'utf8');
        } catch {
          return '';
        }
      })();
      const uidMatch = /（UID (\d+)）/.exec(recentText);
      rebuildUserIndex(dir, user, uidMatch?.[1] ?? '');
    }
  }
  return removed;
}

/** 今天（本地）的 YYYY-MM-DD。 */
export function todayKey(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 是不是今天还没清理过。 */
export function shouldCleanupToday(wsDir: string): boolean {
  try {
    const state = JSON.parse(readFileSync(join(wsDir, 'memory', 'users', '.state.json'), 'utf8')) as { day?: string };
    return state.day !== todayKey();
  } catch {
    return true;
  }
}

/** 标记今天清理过。 */
export function markCleanupToday(wsDir: string): void {
  try {
    const dir = join(wsDir, 'memory', 'users');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.state.json'), JSON.stringify({ day: todayKey() }), 'utf8');
  } catch {
    // 忽略
  }
}

/** 统计当前用户记忆占用（调试/展示用）。 */
export function userMemoryStats(wsDir: string): { users: number; blocks: number; kb: number } {
  const usersRoot = join(wsDir, 'memory', 'users');
  if (!existsSync(usersRoot)) return { users: 0, blocks: 0, kb: 0 };
  let users = 0;
  let blocks = 0;
  let bytes = 0;
  for (const n of readdirSync(usersRoot)) {
    const dir = join(usersRoot, n);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    users += 1;
    for (const f of readdirSync(dir)) {
      try {
        bytes += statSync(join(dir, f)).size;
      } catch {
        // 忽略
      }
      if (/^block-/.test(f)) blocks += 1;
    }
  }
  return { users, blocks, kb: Math.round(bytes / 1024) };
}

// ---------------------------------------------------------------- 读（回复时用）

/** 去掉「- 2026-12-14 01:27 」这个前缀，只留说话内容 */
function stripPrefix(line: string): string {
  return line.replace(/^-\s*\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+/, '').trim();
}

function readLines(file: string): string[] {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter((l) => l.startsWith('- ') && parseAt(l) > 0);
  } catch {
    return [];
  }
}

/** 某个观众最近说过的话（新的在最后）。遮罩昵称 / 空名直接返回空。 */
export function recentUserLines(wsDir: string, uname: string, limit = 4): string[] {
  const name = String(uname ?? '').trim();
  if (!name || name.includes('***')) return [];
  const dir = userDir(wsDir, name);
  if (!existsSync(dir)) return [];
  const lines = readLines(join(dir, 'recent.md'));
  return lines.slice(-Math.max(1, limit)).map(stripPrefix).filter(Boolean);
}

export interface MemoryHit {
  uname: string;
  text: string;
  at: number;
}

/**
 * 在所有观众的记忆里搜关键词（只返回匹配行，省 token）。
 * 先搜 recent.md，没搜到再翻归档块（最多翻 3 个最新的块）。
 */
export function searchUserMemory(wsDir: string, keywords: string[], limit = 5): MemoryHit[] {
  const words = (keywords ?? []).map((w) => String(w).trim()).filter((w) => w.length >= 2);
  if (!words.length) return [];
  const usersRoot = join(wsDir, 'memory', 'users');
  if (!existsSync(usersRoot)) return [];
  const hits: MemoryHit[] = [];
  let dirs: string[] = [];
  try {
    dirs = readdirSync(usersRoot).filter((n) => !n.startsWith('.'));
  } catch {
    return [];
  }
  for (const dirName of dirs) {
    const dir = join(usersRoot, dirName);
    let files: string[] = [];
    try {
      const names = readdirSync(dir);
      const blocks = names.filter((n) => /^block-\d{8}-/.test(n)).sort().reverse().slice(0, 3);
      files = ['recent.md', ...blocks].filter((n) => names.includes(n));
    } catch {
      continue;
    }
    for (const file of files) {
      const lines = readLines(join(dir, file));
      for (const line of lines) {
        const text = stripPrefix(line);
        if (!text) continue;
        if (!words.some((w) => text.includes(w))) continue;
        hits.push({ uname: dirName, text, at: parseAt(line) });
        if (hits.length >= limit * 3) break;
      }
    }
  }
  return hits.sort((a, b) => b.at - a.at).slice(0, limit);
}
