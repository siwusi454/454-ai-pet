/**
 * 本地网页面板：http://127.0.0.1:7788
 * 只用 Node 自带 http，不装任何依赖。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isAutostartEnabled, setAutostart } from './autostart.ts';
import { CONFIG_FILE, ROOT, type AppConfig } from './config.ts';
import { log, recentLogs } from './log.ts';
import { state } from './state.ts';
import { fileURLToPath } from 'node:url';
import { listModels } from './llm.ts';
import { probeVision } from './vision.ts';
import { applyUpdate, checkUpdate, localVersion } from './updater.ts';
import { pollQrLogin, startQrLogin, writeCookies } from './login.ts';
import { cookieFile } from './paths.ts';
import { loadBiliCookies, fetchBiliFace } from './danmaku.ts';
import { getFace } from './avatar-cache.ts';
import { overlayHistory, subscribeOverlay } from './overlay-feed.ts';

/** OBS 浏览器源地址（桌宠服务固定 7799） */
const OBS_URL = 'http://127.0.0.1:7799/pet-obs';

const PANEL_FILE = fileURLToPath(new URL('./panel.html', import.meta.url));
const OVERLAY_FILE = fileURLToPath(new URL('./overlay.html', import.meta.url));
const OVERLAY_LOCK_FILE = fileURLToPath(new URL('./overlay-lock.html', import.meta.url));
const PET_LOCK_FILE = fileURLToPath(new URL('./pet-lock.html', import.meta.url));
const SPEECH_FILE = fileURLToPath(new URL('./speech.html', import.meta.url));
const PORT = 7788;

function json(res: ServerResponse, code: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 面板展示的状态快照。 */
function statusPayload() {
  return {
    ...state,
    version: localVersion(),
    uptimeSec: Math.round((Date.now() - state.startedAt) / 1000),
    now: Date.now(),
    muteLeftMin: state.muteUntil > Date.now() ? Math.ceil((state.muteUntil - Date.now()) / 60_000) : 0,
  };
}

export interface PanelHooks {
  /** 重新载入配置并重建服务（面板 ↻ 用） */
  reload: () => Promise<{ ok: boolean; detail: string }>;

  /** 模拟一条弹幕走一遍识别+模型（不发出去） */
  testMention: (text: string) => Promise<{ named: boolean; reply: string; error?: string }>;

  /** 最近收到的弹幕（诊断用） */
  recentDanmaku: () => Array<{ who: string; text: string; at: number; atName: string }>;

  /** 外壳轮询用：桌宠窗口该不该开 */
  petWindow: () => boolean;

  /** 抖音采集窗抓到的 webcast WebSocket 帧（base64），解码在主服务侧 */
  onDouyinFrame: (b64: string) => void;

  /** 抖音直播流地址（flv），主服务拿它起 ffmpeg 做语音识别 */
  onDouyinStream: (url: string) => void;

  /** 退出整个程序（停桌宠 + 退进程） */
  quit: () => void;

  /** 桌宠：开关 / 说话 / 状态 */
  pet: {
    running: () => boolean;
    start: () => boolean;
    stop: () => void;
    say: (text: string) => void;
  };
  /** 切换直播间（由 app 提供，避免循环依赖）。 */
  switchRoom: (roomId: number) => Promise<{ ok: boolean; detail: string }>;
}

export function startPanel(cfg: AppConfig, hooks: PanelHooks): void {
  /** 扫码登录的轮询 key（同一时间只允许一个登录流程） */
  let loginKey = '';
  /** 面板点「显示采集窗口」的时间戳；外壳轮询到变化就把隐藏窗 show 出来 */
  let douyinRevealAt = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    // 桌宠页（7799）跨源调主服务（7788）的锁定接口，浏览器会先发预检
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
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const html = readFileSync(PANEL_FILE, 'utf8');
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        res.end(html);
        return;
      }
      // 弹幕悬浮层页面（桌面悬浮窗和 OBS 浏览器源都加载这个地址；和桌宠的 /pet-obs 分开）
      if (url.pathname === '/danmaku' || url.pathname === '/danmaku.html') {
        try {
          const html = readFileSync(OVERLAY_FILE, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
        } catch {
          res.writeHead(404).end('no overlay');
        }
        return;
      }
      // 悬浮层右上角的锁定/解锁小开关（独立置顶小窗，锁定时也点得到）
      if (url.pathname === '/overlay-lock' || url.pathname === '/overlay-lock.html') {
        try {
          const html = readFileSync(OVERLAY_LOCK_FILE, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
        } catch {
          res.writeHead(404).end('no overlay lock');
        }
        return;
      }
      // 桌宠锁定/解锁小开关（独立置顶小窗，锁定时也点得到）
      if (url.pathname === '/pet-lock' || url.pathname === '/pet-lock.html') {
        try {
          const html = readFileSync(PET_LOCK_FILE, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
        } catch {
          res.writeHead(404).end('no pet lock');
        }
        return;
      }
      if (url.pathname === '/api/danmaku/history') {
        json(res, 200, { items: overlayHistory() });
        return;
      }
      // 观众头像：同源代理 B站 card 接口（带服务端缓存），悬浮层只认这一个地址
      if (url.pathname === '/api/avatar') {
        const uid = url.searchParams.get('uid') ?? '';
        json(res, 200, { face: await getFace(uid, fetchBiliFace) });
        return;
      }
      // 语音播报页（Electron 隐藏窗口加载；用系统语音念弹幕）
      if (url.pathname === '/speech' || url.pathname === '/speech.html') {
        try {
          const html = readFileSync(SPEECH_FILE, 'utf8');
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(html);
        } catch {
          res.writeHead(404).end('no speech page');
        }
        return;
      }
      if (url.pathname === '/api/speechwindow') {
        json(res, 200, { open: cfg.speech?.enabled === true });
        return;
      }
      // 页面（语音播报等）往主日志里报一行，方便排查
      if (url.pathname === '/api/clientlog' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        log('[client] ' + String(body.msg ?? '').slice(0, 200));
        json(res, 200, { ok: true });
        return;
      }
      // 弹幕实时推送（SSE）：连上先补最近 50 条，之后来一条推一条
      if (url.pathname === '/api/danmaku/stream') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'access-control-allow-origin': '*',
        });
        res.write('retry: 2000\n\n');
        res.write(`event: history\ndata: ${JSON.stringify(overlayHistory())}\n\n`);
        const unsubscribe = subscribeOverlay((item) => {
          try {
            res.write(`event: danmaku\ndata: ${JSON.stringify(item)}\n\n`);
          } catch {
            // 连接已断，close 事件会清掉
          }
        });
        const ping = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            // 忽略
          }
        }, 15_000);
        req.on('close', () => {
          clearInterval(ping);
          unsubscribe();
        });
        return;
      }
      if (url.pathname === '/api/overlaywindow') {
        json(res, 200, {
          open: cfg.overlay?.enabled === true,
          locked: cfg.overlay?.locked === true,
        });
        return;
      }
      if (url.pathname === '/api/overlay/lock' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const locked = body.locked === true;
        if (cfg.overlay) cfg.overlay.locked = locked;
        try {
          const file = JSON.parse(readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, ''));
          file.overlay = { ...(file.overlay ?? {}), locked };
          writeFileSync(CONFIG_FILE, JSON.stringify(file, null, 2) + '\n', 'utf8');
        } catch {
          // 写不进去不影响当前运行
        }
        log('[overlay] 锁定状态已切换', { locked });
        json(res, 200, { ok: true, locked });
        return;
      }
      // 桌宠锁定开关：小开关窗口和桌宠页上的锁定按钮共用（锁定时鼠标点击穿透）
      if (url.pathname === '/api/pet/lock' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        const locked = body.locked === true;
        cfg.pet.locked = locked;
        try {
          const file = JSON.parse(readFileSync(CONFIG_FILE, 'utf8').replace(/^﻿/, ''));
          file.pet = { ...(file.pet ?? {}), locked };
          writeFileSync(CONFIG_FILE, JSON.stringify(file, null, 2) + '\n', 'utf8');
        } catch {
          // 写不进去不影响当前运行
        }
        log('[pet] 锁定状态已切换', { locked });
        res.setHeader('access-control-allow-origin', '*');
        json(res, 200, { ok: true, locked });
        return;
      }
      if (url.pathname === '/api/room' && req.method === 'POST') {
        const body = await readBody(req);
        const want = Number(JSON.parse(body || '{}').roomId);
        const result = await hooks.switchRoom(want);
        json(res, result.ok ? 200 : 400, { ...result, roomId: cfg.roomId, rooms: cfg.roomHistory ?? [] });
        return;
      }
      if (url.pathname === '/api/rooms' && req.method === 'GET') {
        json(res, 200, { current: cfg.roomId, rooms: cfg.roomHistory ?? [] });
        return;
      }
      if (url.pathname === '/api/pet/reset-pos' && req.method === 'POST') {
        try {
          const file = join(ROOT, 'data', 'pet-pos.json');
          writeFileSync(file, JSON.stringify({ reset: true }), 'utf8');
          json(res, 200, { ok: true });
        } catch (error) {
          json(res, 200, { ok: false, error: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/pet' && req.method === 'GET') {
        // 双重判断：进程句柄 + 桌宠服务是否真的在响应
        let running = hooks.pet.running();
        if (!running) {
          try {
            const probe = await fetch('http://127.0.0.1:7799/api/state', { signal: AbortSignal.timeout(500) });
            running = probe.ok;
          } catch {
            // 服务没起
          }
        }
        json(res, 200, { running, obsUrl: running ? OBS_URL : '' });
        return;
      }
      if (url.pathname === '/api/pet' && req.method === 'POST') {
        const body = await readBody(req);
        const action = String(JSON.parse(body || '{}').action ?? '');
        if (action === 'start') hooks.pet.start();
        else if (action === 'stop') hooks.pet.stop();
        else if (action === 'say') hooks.pet.say(String(JSON.parse(body || '{}').text ?? ''));
        json(res, 200, { running: hooks.pet.running() });
        return;
      }
      if (url.pathname === '/api/petwindow') {
        // locked 给桌面外壳同步点击穿透用；CORS 给桌宠页（7799）轮询用
        res.setHeader('access-control-allow-origin', '*');
        json(res, 200, { pet: hooks.petWindow(), locked: cfg.pet.locked === true });
        return;
      }
      // 桌面外壳轮询：要不要开抖音采集窗、采哪个房间
      if (url.pathname === '/api/douyinwindow') {
        json(res, 200, { open: cfg.douyin.enabled, webRid: cfg.douyin.webRid, reveal: douyinRevealAt });
        return;
      }
      if (url.pathname === '/api/douyin/show' && req.method === 'POST') {
        douyinRevealAt = Date.now();
        json(res, 200, { ok: true });
        return;
      }
      // 壳抓到的抖音弹幕帧（base64）：先收下，解码下个任务接
      if (url.pathname === '/api/douyin/frame' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        hooks.onDouyinFrame(String(body.b64 ?? ''));
        json(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/api/douyin/stream' && req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        hooks.onDouyinStream(String(body.url ?? ''));
        json(res, 200, { ok: true });
        return;
      }
      if (url.pathname === '/api/reload' && req.method === 'POST') {
        try {
          const out = await hooks.reload();
          json(res, 200, out);
        } catch (error) {
          json(res, 200, { ok: false, detail: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/quit' && req.method === 'POST') {
        json(res, 200, { ok: true });
        setTimeout(() => {
          try { hooks.quit(); } catch { }
        }, 200);
        return;
      }
      if (url.pathname === '/api/test-mention' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const out = await hooks.testMention(String(body.text ?? '@鱼鱼 在吗'));
          json(res, 200, out);
        } catch (error) {
          json(res, 200, { named: false, reply: '', error: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/vision' && req.method === 'GET') {
        const force = url.searchParams.get('force') === '1';
        const result = await probeVision(cfg, force);
        json(res, 200, result);
        return;
      }
      if (url.pathname === '/api/update/check' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const target = String(body.url ?? cfg.updateUrl ?? '');
          const out = await checkUpdate(target, cfg.updateMirror !== false);
          json(res, 200, out);
        } catch (error) {
          json(res, 200, { ok: false, error: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/update/apply' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const out = await applyUpdate(String(body.url ?? ''), String(body.sha256 ?? ''), cfg.updateMirror !== false);
          json(res, 200, out);
          if (out.ok) {
            // 给响应留点时间写出去，然后退出让更新脚本接管
            setTimeout(() => {
              try { hooks.quit(); } catch { }
            }, 1200);
          }
        } catch (error) {
          json(res, 200, { ok: false, detail: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/models' && req.method === 'POST') {
        try {
          const body = JSON.parse((await readBody(req)) || '{}');
          const ids = await listModels(String(body.baseUrl ?? ''), String(body.apiKey ?? ''));
          json(res, 200, { ok: true, models: ids });
        } catch (error) {
          json(res, 200, { ok: false, error: String(error instanceof Error ? error.message : error) });
        }
        return;
      }
      if (url.pathname === '/api/login/start' && req.method === 'POST') {
        try {
          const start = await startQrLogin();
          loginKey = start.key;
          json(res, 200, { ok: true, url: start.url });
        } catch (error) {
          json(res, 200, { ok: false, error: String(error) });
        }
        return;
      }
      if (url.pathname === '/api/login/poll') {
        if (!loginKey) {
          json(res, 200, { phase: 'idle' });
          return;
        }
        try {
          const result = await pollQrLogin(loginKey);
          if (result.phase === 'done' && result.cookies) {
            await writeCookies(cookieFile(), result.cookies);
            loginKey = '';
            json(res, 200, { phase: 'done', cookieFile: cookieFile() });
            return;
          }
          if (result.phase === 'expired' || result.phase === 'failed') loginKey = '';
          json(res, 200, result);
        } catch (error) {
          json(res, 200, { phase: 'failed', error: String(error) });
        }
        return;
      }
      /** 面板加载时查一下：本机 cookie 文件里账号是否已经生效（有 SESSDATA 就算生效） */
      if (url.pathname === '/api/login/status' && req.method === 'GET') {
        let valid = false;
        try {
          const cookies = await loadBiliCookies(cookieFile());
          valid = !!cookies.sessdata;
        } catch { }
        json(res, 200, { valid });
        return;
      }
      if (url.pathname === '/vendor/qrcode.js') {
        try {
          const js = await readFile(join(dirname(fileURLToPath(import.meta.url)), 'vendor', 'qrcode.js'), 'utf8');
          res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
          res.end(js);
        } catch {
          res.writeHead(404).end('no qrcode');
        }
        return;
      }
      if (url.pathname === '/api/status') {
        try { (state as unknown as Record<string, unknown>).recentDanmakuProbe = hooks.recentDanmaku(); } catch { }
        json(res, 200, statusPayload());
        return;
      }
      if (url.pathname === '/api/logs') {
        const since = Number(url.searchParams.get('since') ?? '0');
        json(res, 200, recentLogs(since, 300));
        return;
      }
      if (url.pathname === '/api/autostart' && req.method === 'GET') {
        json(res, 200, { enabled: await isAutostartEnabled() });
        return;
      }
      if (url.pathname === '/api/autostart' && req.method === 'POST') {
        const body = await readBody(req);
        const want = JSON.parse(body || '{}').enabled === true;
        const result = await setAutostart(want);
        log(`[autostart] ${result.detail}`, { ok: result.ok });
        json(res, result.ok ? 200 : 500, { ok: result.ok, detail: result.detail, enabled: await isAutostartEnabled() });
        return;
      }
      if (url.pathname === '/api/config' && req.method === 'GET') {
        json(res, 200, JSON.parse(readFileSync(CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '')));
        return;
      }
      if (url.pathname === '/api/config' && req.method === 'POST') {
        const body = await readBody(req);
        const parsed = JSON.parse(body) as Partial<AppConfig>;
        // 面板保存时可能不带 roomHistory，这里合并，避免历史房间被冲掉
        const prevHistory = Array.isArray(cfg.roomHistory) ? cfg.roomHistory : [];
        const sentHistory = Array.isArray(parsed.roomHistory) ? parsed.roomHistory : null;
        const ids: number[] = [];
        const addRoom = (id: number) => {
          if (!Number.isFinite(id) || id <= 0) return;
          if (!ids.includes(id)) ids.push(id);
        };
        // 第一个永远是当前房间，其余按原来的顺序
        addRoom(Number(parsed.roomId ?? cfg.roomId));
        for (const x of (sentHistory ?? prevHistory)) addRoom(Number(x.id));
        parsed.roomHistory = ids.slice(0, 12).map((id) => ({ id }));
        writeFileSync(CONFIG_FILE, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
        // 同步进内存：模型地址 / Key / 预设这类改动立刻生效，不用重启
        try {
          Object.assign(cfg as unknown as Record<string, unknown>, parsed);
          // 面板状态卡片跟着变
          if (parsed.model) {
            state.modelName = parsed.model.model;
            state.modelBaseUrl = parsed.model.baseUrl;
          }
          if (typeof parsed.dryRun === 'boolean') state.dryRun = parsed.dryRun;
          // 桌宠窗口显隐立刻生效；只关窗口不关服务，OBS 的 /pet-obs 照常可用
          if (parsed.pet && typeof parsed.pet.enabled === 'boolean') {
            if (parsed.pet.enabled) hooks.pet.start();
            else hooks.pet.stop();
          }
        } catch {
          // 忽略
        }
        log('[panel] 配置已保存');
        json(res, 200, { ok: true });
        return;
      }
      json(res, 404, { error: 'not found' });
    } catch (err) {
      json(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  });

  server.listen(PORT, '127.0.0.1', () => {
    log(`[panel] 面板已启动：http://127.0.0.1:${PORT}`);
    log(`[panel] 配置目录：${ROOT}`);
  });
  server.unref?.();
}
