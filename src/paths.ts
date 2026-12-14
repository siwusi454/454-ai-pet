/**
 * 路径解析：让程序搬到任何机器都能跑。
 *
 * 规则：
 *   1. 优先用应用自己的 data 目录
 *   2. 有个「常见安装位置」兜底（本机开发时 Coopanion 那边已经有 cookie / 模型 / 表情包）
 *   3. 都没有就留空，让用户自己填
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.ts';

/** 本机已有的 Coopanion 数据（只为开发/迁移方便，分发时不存在也没关系）。 */
const LEGACY_ROOTS = [
  'D:/Coopanion/data/home/companion',
  'D:/Coopanion/data/home/models',
];

function firstExisting(candidates: string[], fallback = ''): string {
  for (const p of candidates) {
    if (p && existsSync(p)) return p;
  }
  return fallback;
}

/** B 站 cookie 文件 */
export function cookieFile(): string {
  return firstExisting(
    [
      join(ROOT, 'data', 'bili-cookie.json'),
      ...LEGACY_ROOTS.map((r) => join(r, 'bili-cookie.json')),
    ],
    join(ROOT, 'data', 'bili-cookie.json'),
  );
}

/** SenseVoice 模型目录（要含 model.int8.onnx 和 tokens.txt） */
export function asrModelDir(): string {
  return firstExisting(
    [
      join(ROOT, 'data', 'models', 'sensevoice'),
      ...LEGACY_ROOTS.map((r) => join(r, 'desktop-pet', 'sensevoice-small-int8-2024-07-17')),
    ],
    join(ROOT, 'data', 'models', 'sensevoice'),
  );
}

/** 表情包索引 */
export function stickerIndex(): string {
  return firstExisting(
    [
      join(ROOT, 'data', 'stickers-index.md'),
      ...LEGACY_ROOTS.map((r) => join(r, 'workspace', 'stickers-index.md')),
    ],
    '',
  );
}

/** 表情包图片目录 */
export function stickerDir(): string {
  return firstExisting(
    [
      join(ROOT, 'data', 'stickers'),
      ...LEGACY_ROOTS.map((r) => join(r, 'workspace', 'blobs', 'stickers')),
    ],
    '',
  );
}

/** ffmpeg 可执行文件：先找应用目录，再找常见安装 */
export function ffmpegPath(): string {
  return firstExisting(
    [
      join(ROOT, 'runtime', 'ffmpeg.exe'),
      join(ROOT, 'data', 'ffmpeg.exe'),
      'D:/bilibot-live/.venv/Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg-win-x86_64-v9.0.2.exe',
    ],
    join(ROOT, 'runtime', 'ffmpeg.exe'),
  );
}

/** sherpa-onnx 的入口（可在应用目录自带，也可退回本机 Coopanion） */
export function sherpaCandidates(): string[] {
  return [
    join(ROOT, 'runtime', 'sherpa-onnx-node', 'sherpa-onnx.js'),
    'D:/Coopanion/resources/app/node_modules/sherpa-onnx-node/sherpa-onnx.js',
    'sherpa-onnx-node',
  ];
}
