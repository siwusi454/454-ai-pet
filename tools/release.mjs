/**
 * 把 dist\ 里的更新文件发到 GitHub Releases。
 *
 * 用法：
 *   $env:GH_TOKEN = '...'
 *   node tools\release.mjs --owner siwusi454 --repo 454-ai-pet [--notes "本次更新说明"]
 *
 * 大文件用 curl.exe 上传（Node fetch 传 380MB 容易超时）。
 * 完整包上传失败不会让整个发布失败：update.json 会继续指向上一版能下载的完整包。
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const DIST = join(ROOT, 'dist');

const argv = process.argv.slice(2);
const arg = (name, fallback = '') => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const OWNER = arg('owner', process.env.GH_OWNER || 'siwusi454');
const REPO = arg('repo', process.env.GH_REPO || '454-ai-pet');
const NOTES = arg('notes', '');
const TOKEN = process.env.GH_TOKEN || '';
const CREATE_REPO = argv.includes('--create-repo');
const RETRIES = 3;

if (!TOKEN) {
  console.error('缺少 GH_TOKEN 环境变量（一个 GitHub 访问令牌）');
  process.exit(1);
}

const H = {
  authorization: 'Bearer ' + TOKEN,
  accept: 'application/vnd.github+json',
  'user-agent': 'danmaku-assistant-release',
};

async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function api(method, path, body) {
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    try {
      const res = await fetch('https://api.github.com' + path, {
        method,
        headers: { ...H, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { }
      return { status: res.status, json, text };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.log(`  请求失败（第 ${attempt} 次）：${msg}`);
      if (attempt < RETRIES) await sleep(2000 * attempt);
      else throw error;
    }
  }
  throw new Error('unreachable');
}

/** 用 curl 上传单个资产（比 fetch 稳，大文件也不超时） */
function uploadAsset(name, file, releaseId) {
  const url = `https://uploads.github.com/repos/${OWNER}/${REPO}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  for (let attempt = 1; attempt <= RETRIES; attempt += 1) {
    const r = spawnSync('curl.exe', [
      '-sS', '--ssl-no-revoke', '-4',
      '--connect-timeout', '30',
      '--max-time', '1800',
      '-X', 'POST',
      '-H', `Authorization: Bearer ${TOKEN}`,
      '-H', 'Content-Type: application/octet-stream',
      '-H', 'User-Agent: danmaku-assistant-release',
      '--data-binary', '@' + file,
      url,
    ], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    const out = (r.stdout || '') + (r.stderr || '');
    if (out.includes('"state":"uploaded"') || out.includes('"id"')) {
      return { ok: true, detail: out.slice(0, 120) };
    }
    console.log(`  上传 ${name} 失败（第 ${attempt} 次）：${out.slice(0, 160)}`);
    if (attempt < RETRIES) spawnSync('cmd', ['/c', 'timeout', '/t', String(attempt * 3), '/nobreak'], { stdio: 'ignore' });
  }
  return { ok: false, detail: '重试多次仍失败' };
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
const FULL_NAME = `454-ai-pet-v${VERSION}.zip`;
/** 上一版能用的完整包地址（兜底用） */
const prevFullUrl = String(upd.fullUrl ?? '');

console.log(`准备发布 v${VERSION} 到 ${OWNER}/${REPO}`);

// ---------- 1) 可选：建仓库 ----------
if (CREATE_REPO) {
  const check = await api('GET', `/repos/${OWNER}/${REPO}`);
  if (check.status === 404) {
    const created = await api('POST', '/user/repos', {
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

// ---------- 2) 建 Release ----------
const base = `https://github.com/${OWNER}/${REPO}/releases/download/v${VERSION}`;
if (NOTES) upd.notes = NOTES;
upd.codeUrl = `${base}/code-${VERSION}.zip`;
const tag = `v${VERSION}`;
let rel = await api('GET', `/repos/${OWNER}/${REPO}/releases/tags/${tag}`);
if (rel.status === 200) {
  console.log('Release 已存在，往里面补文件');
} else {
  const created = await api('POST', `/repos/${OWNER}/${REPO}/releases`, {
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

// ---------- 3) 先传代码包 ----------
let failed = 0;
async function replaceAsset(name, file) {
  const assets = rel.json.assets ?? [];
  const old = assets.find((a) => a.name === name);
  if (old) {
    const d = await api('DELETE', `/repos/${OWNER}/${REPO}/releases/assets/${old.id}`);
    console.log('删旧资产:', name, d.status);
  }
  console.log(`上传 ${name}…`);
  const up = uploadAsset(name, file, releaseId);
  if (up.ok) console.log(`上传 ${name}: OK`);
  else console.log(`上传 ${name}: 失败 ${up.detail}`);
  return up.ok;
}

if (existsSync(CODE)) {
  if (!(await replaceAsset(`code-${VERSION}.zip`, CODE))) failed += 1;
} else {
  console.log('跳过（不存在）:', `code-${VERSION}.zip`);
  failed += 1;
}

// ---------- 4) 再传完整包（失败则回退到上一版地址） ----------
let fullOk = false;
if (existsSync(PACKAGE)) {
  fullOk = await replaceAsset(FULL_NAME, PACKAGE);
  if (!fullOk) failed += 1;
} else {
  console.log('跳过（不存在）: 弹幕助手.zip');
}

upd.fullUrl = fullOk || !prevFullUrl ? `${base}/${FULL_NAME}` : prevFullUrl;
writeFileSync(join(DIST, 'update.json'), JSON.stringify(upd, null, 2) + '\n', 'utf8');

// ---------- 5) 最后传 update.json ----------
if (!(await replaceAsset('update.json', join(DIST, 'update.json')))) failed += 1;

console.log('');
console.log('发布完成。更新源地址（发给别人填）：');
console.log(`https://github.com/${OWNER}/${REPO}/releases/latest/download/update.json`);
console.log(`完整包地址：${upd.fullUrl}`);
console.log('仓库首页：' + `https://github.com/${OWNER}/${REPO}`);
process.exitCode = failed ? 1 : 0;
