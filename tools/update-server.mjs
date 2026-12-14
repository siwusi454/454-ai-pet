/**
 * 更新服务：把 dist\ 目录用 HTTP 发出去，别人的程序用这个地址检查更新。
 *
 * 用法：
 *   双击「更新服务.bat」   （或者 runtime\node.exe tools\update-server.mjs）
 *   默认端口 8899，监听 0.0.0.0（局域网 / Radmin VPN / 公网映射都能连）
 *
 * 别人的面板填：
 *   http://<你的地址>:8899/update.json
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = process.env.UPDATE_DIR ? resolve(process.env.UPDATE_DIR) : join(ROOT, 'dist');
const PORT = Number(process.env.UPDATE_PORT ?? 8899);

/** 列出本机可用于别人访问的 IPv4（Radmin/局域网排前面） */
function addresses() {
  const out = [];
  const nets = networkInterfaces();
  for (const [name, list] of Object.entries(nets)) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue;
      if (net.address.startsWith('169.254.')) continue;
      out.push(name + ' ' + net.address);
    }
  }
  const rank = (s) => (/Radmin/i.test(s) ? 0 : /以太网|Wi-?Fi|Ethernet/i.test(s) ? 1 : 2);
  return out.sort((a, b) => rank(a) - rank(b));
}

const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.zip': 'application/zip',
  '.exe': 'application/octet-stream',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

if (!existsSync(DIST)) {
  console.error('找不到 dist 目录：' + DIST);
  console.error('先双击「打包.bat」生成 dist，再启动更新服务。');
  process.exit(1);
}

const server = createServer(async (req, res) => {
  const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
  const file = join(DIST, urlPath === '/' ? 'update.json' : urlPath);
  const shown = relative(DIST, file);
  if (shown.startsWith('..')) {
    res.writeHead(403).end('forbidden');
    return;
  }
  try {
    const buf = await readFile(file);
    const ext = (file.match(/\.[a-z0-9]+$/i)?.[0] ?? '').toLowerCase();
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'content-length': String(buf.length),
      'access-control-allow-origin': '*',
      'cache-control': 'no-store',
    });
    res.end(buf);
    console.log('[update] ' + req.method + ' ' + shown + ' → ' + Math.round(buf.length / 1024) + ' KB');
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('not found: ' + shown);
    console.log('[update] ' + req.method + ' ' + shown + ' → 404');
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('========================================');
  console.log('  更新服务已启动');
  console.log('========================================');
  console.log('目录：' + DIST);
  console.log('端口：' + PORT);
  console.log('');
  console.log('把下面这个地址填到别人的「更新源地址」里：');
  for (const a of addresses()) {
    const ip = a.split(' ').pop();
    const name = a.split(' ').slice(0, -1).join(' ');
    console.log('  http://' + ip + ':' + PORT + '/update.json      （' + name + '）');
  }
  console.log('');
  console.log('· 同一局域网：填 192.168.x.x 那个');
  console.log('· 装了 Radmin VPN：填 26.x 那个（对方也要进同一个网）');
  console.log('· 公网映射 / 内网穿透：填映射后的公网地址');
  console.log('按 Ctrl+C 停止');
});
