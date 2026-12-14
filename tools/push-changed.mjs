/**
 * 把「改过的源码」推到 GitHub 仓库（只推变动的，不重复传 800 个文件）。
 *
 * 做法：
 *   1. 用 git trees API 拿仓库里每个文件的 blob sha
 *   2. 本地算同样的 blob sha（sha1("blob <size>\0<content>")）
 *   3. 不一样的才 PUT；本地删掉的也 DELETE
 *
 * 用法：GH_TOKEN=... node tools\push-changed.mjs [--dry-run]
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const OWNER = 'siwusi454';
const REPO = '454-ai-pet';
const BRANCH = 'main';
const TOKEN = process.env.GH_TOKEN || '';
const DRY = process.argv.includes('--dry-run');

if (!TOKEN) { console.error('缺少 GH_TOKEN'); process.exit(1); }

/** 要同步的目录 / 文件（跟 .gitignore 一致，不带大件和个人配置） */
const INCLUDE_DIRS = ['src', 'app', 'tools', 'pet'];
const INCLUDE_FILES = [
  'package.json',
  'README.md',
  'LICENSE',
  'NOTICE.md',
  '使用说明.md',
  'QQ机器人配置说明.md',
  '.gitignore',
  'pet.ps1',
  '启动.bat',
  '启动-开发.bat',
  '打包.bat',
  '更新服务.bat',
  '发布.bat',
];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'data', 'workspace', 'runtime', 'electron']);

function walk(dir, acc) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, acc);
    else acc.push(full);
  }
}

function blobSha(buf) {
  return createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex');
}

const files = new Map();
for (const d of INCLUDE_DIRS) {
  const full = join(ROOT, d);
  const acc = [];
  walk(full, acc);
  for (const f of acc) {
    const rel = relative(ROOT, f).split('\\').join('/');
    files.set(rel, f);
  }
}
for (const f of INCLUDE_FILES) {
  const full = join(ROOT, f);
  try {
    if (statSync(full).isFile()) files.set(f.split('\\').join('/'), full);
  } catch { /* 没有就算了 */ }
}

const H = {
  authorization: 'Bearer ' + TOKEN,
  accept: 'application/vnd.github+json',
  'user-agent': 'danmaku-assistant',
  'content-type': 'application/json',
};

const treeRes = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/git/trees/${BRANCH}?recursive=1`, { headers: H });
const treeJson = await treeRes.json();
if (!treeRes.ok) {
  console.error('拿仓库文件树失败:', treeRes.status, JSON.stringify(treeJson).slice(0, 200));
  process.exit(1);
}
const remote = new Map();
for (const e of treeJson.tree ?? []) {
  if (e.type === 'blob') remote.set(e.path, e.sha);
}

const changed = [];
const unchanged = [];
for (const [rel, full] of files) {
  const buf = readFileSync(full);
  const sha = blobSha(buf);
  if (remote.get(rel) === sha) unchanged.push(rel);
  else changed.push({ rel, full, buf });
}
const deleted = [...remote.keys()].filter((p) => {
  if (files.has(p)) return false;
  // 只处理我们负责的目录/文件，别动别人的
  return INCLUDE_DIRS.some((d) => p.startsWith(d + '/')) || INCLUDE_FILES.includes(p);
});

console.log(`仓库文件 ${remote.size} 个 | 本地 ${files.size} 个 | 变动 ${changed.length} 个 | 删除 ${deleted.length} 个`);
if (DRY) {
  for (const c of changed) console.log('  改:', c.rel);
  for (const d of deleted) console.log('  删:', d);
  process.exit(0);
}

let failed = 0;
for (const c of changed) {
  const cur = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${c.rel}?ref=${BRANCH}`, { headers: H });
  const curJson = await cur.json();
  const body = {
    message: 'sync sources',
    content: c.buf.toString('base64'),
    branch: BRANCH,
    ...(cur.ok && curJson.sha ? { sha: curJson.sha } : {}),
  };
  const put = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${c.rel}`, {
    method: 'PUT', headers: H, body: JSON.stringify(body),
  });
  if (put.ok) console.log('  推:', c.rel);
  else { failed += 1; console.log('  推失败:', c.rel, put.status, (await put.text()).slice(0, 100)); }
}
for (const d of deleted) {
  const cur = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${d}?ref=${BRANCH}`, { headers: H });
  const curJson = await cur.json();
  if (!cur.ok || !curJson.sha) { continue; }
  const del = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/contents/${d}`, {
    method: 'DELETE', headers: H,
    body: JSON.stringify({ message: 'remove file', sha: curJson.sha, branch: BRANCH }),
  });
  if (del.ok) console.log('  删:', d);
  else { failed += 1; console.log('  删失败:', d, del.status); }
}
console.log(failed ? `有 ${failed} 个文件没推上去` : '源码已同步到仓库');
process.exitCode = failed ? 1 : 0;
