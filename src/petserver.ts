/**
 * 桌宠服务：给 Electron 里的 pet 页面提供
 *   - 静态资源（/pet、/web/*）
 *   - /api/figures、/api/state（形象与皮肤）
 *   - /socket（WebSocket，发 init / say 指令）
 *
 * 用法：startPetServer() → 返回 { port, say, stop }
 */
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { log, warn } from './log.ts';

const ROOT = fileURLToPath(new URL('../pet/', import.meta.url));

/** OBS 里的页面没有 petHost，注入一个全 no-op 的假桥，它就会走「桌面模式」画出鱼鱼。 */
export const OBS_SHIM = `<script>(function(){
var noop=function(){};var asyncNull=async function(){return null;};
// 桌宠 OBS 标记：pet-app.js 靠它不在 OBS 输出里画锁定按钮
window.__COOP_OBS__=true;
window.petHost={clickThrough:noop,focus:noop,grabFocus:noop,releaseFocus:noop,hide:noop,
hideFromCapture:noop,hideWhenFullscreen:noop,lendClicks:noop,openDress:noop,overlayFrame:noop,
overTaskbar:noop,passWhenFullscreen:noop,setInteractive:noop,setInputRects:noop,setLanguage:noop,
fadeWhenFullscreen:noop,watchWindows:noop,onCursor:noop,onFloor:noop,onFullscreenFade:noop,
onFullscreenThrough:noop,onInputShape:noop,onOverlay:noop,onShown:noop,onWindows:noop,
cursorElsewhere:async function(){return false;},followCursor:asyncNull,portrait:asyncNull,sampleBackdrop:asyncNull};
document.addEventListener('DOMContentLoaded',function(){try{document.body.classList.add('desk');}catch(e){}});
})();</script>`;

/** 把 OBS 假桥插在模块脚本之前；抽成纯函数方便测试。 */
export function withObsShim(html: string, scriptTag: string): string {
  return html.replace(scriptTag, OBS_SHIM + '\n' + scriptTag);
}

const PORT = 7799;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webp': 'image/webp',
};

export interface PetServer {
  port: number;
  /** 让桌宠说一句（会排队，一句一句说）。 */
  say: (text: string) => void;
  stop: () => void;
}

function readBody(req: import('node:http').IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function startPetServer(): Promise<PetServer | null> {
  let figures: unknown = [];
  let state: Record<string, unknown> = {};
  let initMsgBase: Record<string, unknown> = { t: 'init' };
  try {
    initMsgBase = JSON.parse(await readFile(join(ROOT, 'init.json'), 'utf8'));
  } catch {
    warn('[pet] init.json 读不到，用最小 init');
  }
  try {
    figures = JSON.parse(await readFile(join(ROOT, 'figures.json'), 'utf8'));
  } catch {
    warn('[pet] figures.json 读不到');
  }
  try {
    state = JSON.parse(await readFile(join(ROOT, 'state.json'), 'utf8'));
  } catch {
    warn('[pet] state.json 读不到');
  }

  /** 当前皮肤（拖装页保存时更新） */
  let stateNow = state;

  const saveStateFile = () => {
    try {
      writeFileSync(join(ROOT, 'state.json'), JSON.stringify(stateNow, null, 1), 'utf8');
    } catch {
      // 忽略
    }
  };

  const server = createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-max-age': '600',
      });
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    const json = (code: number, body: unknown) => {
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'access-control-allow-origin': '*',
      });
      res.end(JSON.stringify(body));
    };

    if (url.pathname === '/api/figures') return json(200, figures);
    if (url.pathname === '/api/state') return json(200, stateNow);
    if (url.pathname === '/api/skin-options') {
      const list = Array.isArray(figures) ? figures as Array<Record<string, unknown>> : [];
      const cur = (stateNow as Record<string, unknown>).skin as Record<string, unknown> | undefined;
      const figure = String(cur?.figure ?? 'whale');
      const pack = list.find((p) => p.id === figure) ?? list[0];
      const axes = Array.isArray(pack?.axes) ? pack.axes as Array<Record<string, unknown>> : [];
      json(200, {
        figure,
        scheme: String(cur?.scheme ?? ''),
        figures: list.map((p) => ({ id: p.id, name: (p.name as Record<string, string>)?.zh ?? p.id })),
        axes: axes.map((a) => ({
          id: a.id,
          name: (a.name as Record<string, string>)?.zh ?? a.id,
          options: (Array.isArray(a.options) ? a.options as Array<Record<string, unknown>> : []).map((o) => ({
            id: o.id,
            name: (o.name as Record<string, string>)?.zh ?? o.id,
          })),
        })),
      });
      return;
    }

    if (url.pathname === '/api/skin' && req.method === 'POST') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}');
      if (parsed.skin) {
        stateNow = { ...stateNow, skin: parsed.skin };
        if (parsed.scale) stateNow = { ...stateNow, scale: parsed.scale };
        saveStateFile();
        log('[pet] 皮肤已保存，重开窗口后生效', { figure: parsed.skin.figure, scheme: parsed.skin.scheme });
      }
      json(200, { ok: true });
      return;
    }
    if (url.pathname === '/api/prefs' && req.method === 'POST') {
      const body = await readBody(req);
      const parsed = JSON.parse(body || '{}');
      stateNow = { ...stateNow, ...parsed };
      saveStateFile();
      json(200, { ok: true });
      return;
    }
    if (url.pathname === '/api/figures/status') {
      json(200, Array.isArray(figures) ? figures.map((f: { id: string }) => ({ id: f.id, ok: true })) : []);
      return;
    }
    if (url.pathname.startsWith('/api/figures/')) return json(403, { error: 'not allowed' });
    if (url.pathname === '/api/looks') return json(200, []);
    if (url.pathname.startsWith('/api/')) return json(404, {});

    let path = decodeURIComponent(url.pathname);
    if (path === '/' || path === '/pet') path = '/web/pet.html';
    // 换装页同样需要假桥，否则预览画不出来、配色选项也不渲染
    if (path === '/dress-obs') {
      try {
        const html = await readFile(join(ROOT, 'web', 'dress.html'), 'utf8');
        const injected = withObsShim(html, '<script type="module" src="/web/dress.js"></script>');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        });
        res.end(injected);
        return;
      } catch (error) {
        log('[pet] /dress-obs 生成失败', { err: String(error) });
        res.writeHead(500, { 'access-control-allow-origin': '*' }).end('dress-obs failed');
        return;
      }
    }

    // OBS 浏览器源入口：注入一个假 petHost，让页面按「桌面模式」画出鱼鱼
    if (path === '/pet-obs') {
      try {
        const html = await readFile(join(ROOT, 'web', 'pet.html'), 'utf8');
        const injected = withObsShim(html, '<script type="module" src="/web/pet-app.js"></script>');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'access-control-allow-origin': '*',
        });
        res.end(injected);
        return;
      } catch (error) {
        log('[pet] /pet-obs 生成失败', { err: String(error) });
        res.writeHead(500, { 'access-control-allow-origin': '*' }).end('pet-obs failed');
        return;
      }
    }

    // 页面在 iframe 里加载 /figure-frame?pack=xxx（图身沙箱），对应 web/figure-frame.html
    if (path === '/figure-frame') path = '/web/figure-frame.html';
    if (path === '/dress') path = '/web/dress.html';
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(normalize(ROOT))) {
      res.writeHead(403).end('forbidden');
      return;
    }
    try {
      const buf = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-cache',
        'access-control-allow-origin': '*',
      });
      res.end(buf);
    } catch {
      log('[pet] 404', { path });
      res.writeHead(404, { 'access-control-allow-origin': '*' }).end('not found: ' + path);
    }
  });

  const wss = new WebSocketServer({ server, path: '/socket' });
  const queued: string[] = [];
  let sayId = 1;

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    log('[pet] 页面已连上', { role: url.searchParams.get('role') ?? '', host: url.searchParams.get('host') ?? '' });
    // 页面要一个 init 才会开始画（用从 Coopanion 抓来的真报文）
    ws.send(JSON.stringify({ ...initMsgBase, ...stateNow, t: 'init' }));
    // 连上之前攒下的「说话」补发
    for (const pending of queued) ws.send(pending);
    queued.length = 0;
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.t === 'hello') log('[pet] 页面已就绪', { screen: msg.screen ?? null });
      } catch {
        // 忽略
      }
    });
    ws.on('close', () => log('[pet] 页面断开'));
  });

  await new Promise<void>((resolve) => server.listen(PORT, '127.0.0.1', resolve));
  log(`[pet] 服务已启动 http://127.0.0.1:${PORT}/pet`);

  return {
    port: PORT,
    say: (text: string) => {
      const line = String(text ?? '').trim();
      if (!line) return;
      const payload = JSON.stringify({ t: 'say', id: ++sayId, beats: [{ text: line }] });
      const alive = [...wss.clients].filter((c) => c.readyState === 1);
      if (!alive.length) {
        queued.push(payload);
        if (queued.length > 10) queued.shift();
        log('[pet] 页面还没连上，这句先存着');
        return;
      }
      for (const client of alive) client.send(payload);
    },
    stop: () => {
      try {
        wss.close();
      } catch {
        // 忽略
      }
      server.close();
    },
  };
}
