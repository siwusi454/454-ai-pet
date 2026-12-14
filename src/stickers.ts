/**
 * 表情包：读 stickers-index.md，按对话内容挑几个候选给模型选。
 *
 * 索引文件每行形如：
 *   - `mem:blobs/stickers/xxx.gif` — 画面描述。适合：什么时候用。
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export interface Sticker {
  /** 给模型看的文件名（不含目录） */
  name: string;
  /** 磁盘路径 */
  path: string;
  /** 完整描述 */
  desc: string;
}

const LINE_RE = /^-\s+`mem:([^`]+)`\s*[—-]\s*(.+)$/;

/** 读索引；目录不存在就返回空数组。 */
export function loadStickers(indexFile: string, stickerDir: string): Sticker[] {
  if (!existsSync(indexFile)) return [];
  const out: Sticker[] = [];
  for (const line of readFileSync(indexFile, 'utf8').split('\n')) {
    const m = LINE_RE.exec(line.trim());
    if (!m) continue;
    const rel = m[1];
    const desc = m[2].trim();
    const name = basename(rel);
    const path = join(stickerDir, name);
    if (!existsSync(path)) continue;
    out.push({ name, path, desc });
  }
  return out;
}

/** 中文按 2 字切块，英文数字按词切；用来算重合度。 */
function tokens(text: string): Set<string> {
  const set = new Set<string>();
  const han = text.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of han) {
    for (let i = 0; i + 2 <= run.length; i += 1) set.add(run.slice(i, i + 2));
  }
  const words = text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  for (const w of words) set.add(w);
  return set;
}

/** 「适合：」后面的部分权重更高。 */
function splitDesc(desc: string): { scene: string; main: string } {
  const idx = desc.indexOf('适合');
  if (idx < 0) return { scene: '', main: desc };
  return { scene: desc.slice(idx), main: desc.slice(0, idx) };
}

/** 按对话内容挑 topN 个候选。 */
export function pickCandidates(text: string, stickers: Sticker[], limit = 8): Sticker[] {
  if (!stickers.length) return [];
  const want = tokens(text);
  if (!want.size) return stickers.slice(0, limit);
  const scored = stickers.map((s) => {
    const { scene, main } = splitDesc(s.desc);
    let score = 0;
    for (const t of tokens(scene)) if (want.has(t)) score += 3;
    for (const t of tokens(main)) if (want.has(t)) score += 1;
    return { s, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const hit = scored.filter((x) => x.score > 0).slice(0, limit);
  // 一个都没命中时给前几个当参考，别让模型没得选
  return (hit.length ? hit : scored.slice(0, Math.min(limit, 4))).map((x) => x.s);
}

/** 给模型看的候选清单（越短越好）。 */
export function candidatesBlock(list: Sticker[]): string {
  return list.map((s) => `- ${s.name}：${s.desc.slice(0, 46)}`).join('\n');
}
