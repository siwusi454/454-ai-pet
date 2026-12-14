/**
 * 把 dist\ 里的更新文件发到 GitHub Releases。
 *
 * 用法（先设置 token 环境变量）：
 *   $env:GH_TOKEN = 'ghp_xxxxxxxx'
 *   node tools\release.mjs --owner <你的GitHub用户名> --repo <仓库名> [--notes "本次更新说明"]
 *
 * 需要 token：GitHub 网页 → Settings → Developer settings → Personal access tokens
 *   Fine-grained token：给这个仓库 Contents: Read and write、Administration: Read and write
 *   （要建仓库的话还需要 Administration，或者你先在网页上建好仓库）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const DIST = join(ROOT, 'dist');

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const OWNER = arg('owner', process.env.GH_OWNER || '');
const REPO = arg('repo', process.env.GH_REPO || '');
const NOTES = arg('notes', '');
const TOKEN = process.env.GH_TOKEN || '';
const CREATE_REPO = argv.includes('--create-repo');

if (!TOKEN) {
  console.error('缺少 GH_TOKEN 环境变量（一个 GitHub 访问令牌）');
  process.exit(1);
}
if (!OWNER || !REPO) {
  console.error('用法：node tools\\release.mjs --owner <用户> --repo <仓库> [--notes "更新说明"] [--create-repo]');
  process.exit(1);
}

const api = 'https://api.github.com';
async function call(method, path, body, upload = false) {
  const url = (upload ? 'https://uploads.github.com' : api) + path;
  const res = await fetch(url, {
    method,
    headers: {
      authorization: 'Bearer ' + TOKEN,
      accept: 'application/vnd.github+json',
      'user-agent': 'danmaku-assistant-release',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { }
  return { status: res.status, json, text };
}

// ---------- 0) 读版本 ----------
if (!existsSync(join(DIST, 'update.json'))) {
  console.error('dist\\update.json 不存在 —— 先跑一遍 打包.bat');
  process.exit(1);
}
const upd = JSON.parse(readFileSync(join(DIST, 'update.json'), 'utf8').replace(/^\uFEFF/, ''));
const VERSION = String(upd.version);
const PACKAGE = join(DIST, '弹幕助手.zip');
const CODE = join(DIST, `code-${VERSION}.zip`);

console.log(`准备发布 v${VERSION} 到 ${OWNER}/${REPO}`);

// ---------- 1) 可选：建仓库 ----------
if (CREATE_REPO) {
  const check = await call('GET', `/repos/${OWNER}/${REPO}`);
  if (check.status === 404) {
    const created = await call('POST', '/user/repos', {
      name: REPO,
      description: '肆伍肆的 AI 桌宠 · B 站弹幕直播助手',
      private: false,
      auto_init: false,
    });
    console.log('建仓库:', created.status, created.status === 201 ? '成功' : created.text.slice(0, 200));
  } else {
    console.log('仓库已存在:', check.status);
  }
}

// ---------- 2) 更新 update.json 里的地址 ----------
const base = `https://github.com/${OWNER}/${REPO}/releases/download/v${VERSION}`;
if (NOTES) upd.notes = NOTES;
upd.codeUrl = `${base}/code-${VERSION}.zip`;
const fullName = `454-ai-pet-v${VERSION}.zip`;
upd.fullUrl = `${base}/${fullName}`;
writeFileSync(join(DIST, 'update.json'), JSON.stringify(upd, null, 2) + '\n', 'utf8');

// ---------- 3) 建 Release ----------
const tag = `v${VERSION}`;
let rel = await call('GET', `/repos/${OWNER}/${REPO}/releases/tags/${tag}`);
if (rel.status === 200) {
  console.log('Release 已存在，往里面补文件');
} else {
  const created = await call('POST', `/repos/${OWNER}/${REPO}/releases`, {
    tag_name: tag,
    name: `v${VERSION}`,
    body: NOTES || upd.notes || `v${VERSION}`,
    draft: false,
    prerelease: false,
  });
  if (created.status !== 201) {
    console.error('建 Release 失败:', created.status, created.text.slice(0, 300));
    process.exit(1);
  }
  rel = created;
  console.log('Release 已创建:', created.json.html_url);
}
const releaseId = rel.json.id;

// ---------- 4) 上传文件 ----------
const files = [
  ['update.json', join(DIST, 'update.json')],
  [`code-${VERSION}.zip`, CODE],
  [fullName, PACKAGE],
];

for (const [name, file] of files) {
  if (!existsSync(file)) { console.log('跳过（不存在）:', name); continue; }
  // 先删同名旧资产
  const assets = rel.json.assets ?? [];
  const old = assets.find((a) => a.name === name);
  if (old) {
    await call('DELETE', `/repos/${OWNER}/${REPO}/releases/assets/${old.id}`);
    console.log('删旧资产:', name);
  }
  const bytes = readFileSync(file);
  const res = await fetch(
    `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`,
    {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + TOKEN,
        'content-type': 'application/octet-stream',
        'user-agent': 'danmaku-assistant-release',
      },
      body: bytes,
    },
  );
  const text = await res.text();
  console.log(`上传 ${name}: ${res.status} ${res.ok ? 'OK' : text.slice(0, 160)}`);
  if (!res.ok) process.exitCode = 1;
}

console.log('');
console.log('发布完成。更新源地址（发给别人填）：');
console.log(`https://github.com/${OWNER}/${REPO}/releases/latest/download/update.json`);
console.log('');
console.log('仓库首页：' + `https://github.com/${OWNER}/${REPO}`);
