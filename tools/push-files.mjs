/**
 * 用 GitHub API 更新仓库里的几个文件（不用 git push）。
 * 用法：GH_TOKEN=... node tools/push-files.mjs <相对路径1> <相对路径2> ...
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const OWNER = 'siwusi454';
const REPO = '454-ai-pet';
const BRANCH = 'main';
const TOKEN = process.env.GH_TOKEN || '';
if (!TOKEN) { console.error('缺少 GH_TOKEN'); process.exit(1); }
const message = process.env.GH_COMMIT || 'update files';

async function api(method, path, body) {
  const res = await fetch('https://api.github.com' + path, {
    method,
    headers: {
      authorization: 'Bearer ' + TOKEN,
      accept: 'application/vnd.github+json',
      'user-agent': 'danmaku-assistant',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { }
  return { status: res.status, json, text };
}

let failed = 0;
for (const rel of process.argv.slice(2)) {
  const local = join(ROOT, rel);
  const bytes = readFileSync(local);
  const content = bytes.toString('base64');
  const path = `/repos/${OWNER}/${REPO}/contents/${rel.split('\\').join('/')}`;
  const cur = await api('GET', `${path}?ref=${BRANCH}`);
  const body = {
    message: `${message}: ${rel}`,
    content,
    branch: BRANCH,
    ...(cur.status === 200 ? { sha: cur.json.sha } : {}),
  };
  const put = await api('PUT', path, body);
  console.log((put.status === 200 || put.status === 201 ? 'OK  ' : 'FAIL') + ' ' + rel + ' → ' + put.status + (put.status >= 400 ? ' ' + put.text.slice(0, 120) : ''));
  if (put.status >= 400) failed += 1;
}
process.exitCode = failed ? 1 : 0;
