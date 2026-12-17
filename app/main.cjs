// 弹幕助手的桌面外壳：一个 Electron 进程管两个窗口
//   --panel    普通窗口，加载 http://127.0.0.1:7788（面板）
//   --pet      透明置顶窗口，加载 /pet（Coopanion 原版形象）
//
// 窗口开不开由服务端的 /api/petwindow 决定，进程每秒问一次：
//   { pet: true/false }  → 建/销桌宠窗口
//   服务连不上 5 次      → 自己退出（服务已关）
const { app, BrowserWindow, ipcMain, screen, Menu, Tray, globalShortcut } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const BASE = ((process.argv.find((a) => a.startsWith('--base=')) || '').slice('--base='.length)) || 'http://127.0.0.1:7788';
const PET_URL = ((process.argv.find((a) => a.startsWith('--peturl=')) || '').slice('--peturl='.length))
  || `${BASE.replace(/\/+$/, '')}/pet`;
const WANT_PET = process.argv.includes('--pet');
const WANT_PANEL = process.argv.includes('--panel') || !WANT_PET;

let panelWin = null;
let petWin = null;
let dyWin = null;
let dyKey = '';
let dyReveal = 0;
let dyMuteTimer = null;
let dyStreamSent = '';
let misses = 0;
let timer = null;

/** 把抖音直播流地址报给主服务（ffmpeg 做语音识别用）；同一地址只报一次。 */
function reportDouyinStream(url) {
  const u = String(url || '');
  if (!/\.(flv|m3u8)(\?|$)/i.test(u) || !/douyincdn\.com/i.test(u)) return;
  if (u === dyStreamSent) return;
  dyStreamSent = u;
  fetch(`${BASE}/api/douyin/stream`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url: u }),
  }).catch(() => {});
}

/* ---------------- 面板窗口 ---------------- */

function createPanel() {
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.show();
    panelWin.focus();
    return panelWin;
  }
  panelWin = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: '弹幕助手',
    backgroundColor: '#12121a',
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  panelWin.setMenuBarVisibility(false);
  panelWin.loadURL(BASE);
  panelWin.once('ready-to-show', () => panelWin.show());
  panelWin.on('closed', () => {
    panelWin = null;
    // 面板关了 = 用户要退出整个程序
    stopPolling();
    app.quit();
  });
  panelWin.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[panel] 加载失败', code, desc);
  });
  return panelWin;
}

/* ---------------- 桌宠窗口 ---------------- */

function petPosition() {
  const width = 440;
  const height = 820;
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'pet-pos.json'), 'utf8'));
    if (saved.reset) return null; // 面板点了「回主屏」
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) return { x: saved.x, y: saved.y };
  } catch {
    // 没存过
  }
  const work = screen.getPrimaryDisplay().workArea;
  return { x: work.x + work.width - width - 30, y: work.y + work.height - height - 10 };
}

function createPet() {
  if (petWin && !petWin.isDestroyed()) return petWin;
  const width = 440;
  const height = 820;
  const pos = petPosition() || (() => {
    const work = screen.getPrimaryDisplay().workArea;
    return { x: work.x + work.width - width - 30, y: work.y + work.height - height - 10 };
  })();
  const { x, y } = pos;

  petWin = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  petWin.setAlwaysOnTop(true, 'screen-saver');
  petWin.setVisibleOnAllWorkspaces(true);
  petWin.loadURL(PET_URL);
  petWin.showInactive();
  // 已锁定时新建的桌宠窗直接鼠标穿透（petLocked 由轮询同步）
  if (petLocked) {
    try { petWin.setIgnoreMouseEvents(true, { forward: true }); } catch { /* 忽略 */ }
  }

  // 每秒重抢置顶：全屏游戏会把窗口排进同一条置顶带，把桌宠压下去
  const top = setInterval(() => {
    try {
      if (!petWin || petWin.isDestroyed()) {
        clearInterval(top);
        return;
      }
      petWin.setAlwaysOnTop(false);
      petWin.setAlwaysOnTop(true, 'screen-saver');
      petWin.moveTop();
    } catch {
      clearInterval(top);
    }
  }, 1000);

  petWin.webContents.on('did-finish-load', () => {
    petWin.webContents
      .insertCSS('html,body{-webkit-app-region:drag;user-select:none;} .menu,.tools,.wheel{-webkit-app-region:no-drag;}')
      .catch(() => {});
  });

  let saveTimer = null;
  petWin.on('move', () => {
    positionPetLock();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const [px, py] = petWin.getPosition();
        fs.writeFileSync(path.join(ROOT, 'data', 'pet-pos.json'), JSON.stringify({ x: px, y: py }), 'utf8');
      } catch {}
    }, 400);
  });

  petWin.webContents.on('context-menu', () => {
    Menu.buildFromTemplate([
      { label: '显示面板', click: () => createPanel() },
      { label: '隐藏桌宠', click: () => petWin && petWin.hide() },
      { type: 'separator' },
      {
        label: '退出程序',
        click: () => {
          fetch(`${BASE}/api/quit`, { method: 'POST' }).catch(() => {});
          setTimeout(() => app.quit(), 400);
        },
      },
    ]).popup({ window: petWin });
  });

  petWin.on('closed', () => {
    petWin = null;
  });
  return petWin;
}

function destroyPet() {
  if (petWin && !petWin.isDestroyed()) petWin.destroy();
  petWin = null;
  destroyPetLock();
}

/* ---------------- 抖音采集窗口 ---------------- */
// 隐藏窗口加载直播间，只用来抓弹幕 WebSocket 帧。
// 必须用独立 partition：媒体拦截要是挂在默认 session 上，
// 会把面板和桌宠的图片一起拦掉；独立 partition 顺带把 cookie 持久化了。

let dySession = null;

function createDouyin(webRid) {
  const rid = String(webRid || '').trim();
  if (!rid) {
    destroyDouyin();
    return;
  }
  if (dyWin && !dyWin.isDestroyed()) {
    if (dyKey === rid) return; // 没变化
    destroyDouyin(); // 换房间了
  }
  dyWin = new BrowserWindow({
    show: false,
    width: 1,
    height: 1,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      partition: 'persist:douyin',
    },
  });
  // 拦视频/图片/广告：省几百 MB；弹幕走 WebSocket，不受影响
  dySession = dyWin.webContents.session;
  dySession.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
    // 按资源类型拦，不用 URL 正则 —— 正则容易误伤页面要的 JS/CSS
    const t = details.resourceType;
    if (t === 'media' || t === 'image' || t === 'font') {
      cb({ cancel: true });
      return;
    }
    // 直播流（MSE 的 flv 分片走 xhr/fetch，按 media 类型拦不到）直接掐掉：
    // 页面根本不拉画面，GPU/内存就下来了。地址先报给主服务，ffmpeg 照样能拉来做语音识别。
    const u = String(details.url || '');
    if (/\.(flv|m3u8)(\?|$)/i.test(u)) {
      reportDouyinStream(u);
      cb({ cancel: true });
      return;
    }
    cb({});
  });
  dyWin.loadURL('https://live.douyin.com/' + encodeURIComponent(rid)).catch(() => {});
  // 采集窗要"只听弹幕"：静音 + 停掉页面里的 video/audio 解码。
  // 抖音直播走 MSE（xhr/fetch 分片），webRequest 的 media 类型拦不住，必须从页面里停。
  try { dyWin.webContents.setAudioMuted(true); } catch { }
  const killMedia = `(() => { try {
    const list = document.querySelectorAll('video,audio');
    for (const el of list) { try { el.muted = true; el.pause(); } catch (e) {} }
    return list.length;
  } catch (e) { return -1; } })()`;
  const stopMedia = () => {
    try { dyWin && !dyWin.isDestroyed() && dyWin.webContents.executeJavaScript(killMedia, true).catch(() => {}); } catch { }
  };
  dyWin.webContents.on('did-finish-load', stopMedia);
  if (dyMuteTimer) clearInterval(dyMuteTimer);
  dyMuteTimer = setInterval(stopMedia, 1500);
  dyWin.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[douyin] 加载失败', code, desc);
  });
  attachCdp(dyWin);
  dyKey = rid;
}

function destroyDouyin() {
  if (dyWin && !dyWin.isDestroyed()) {
    try {
      if (dySession) dySession.webRequest.onBeforeRequest(null);
    } catch { /* 已解绑 */ }
    // 页面还在加载时 destroy 会被拖住十几秒，先停导航
    try { dyWin.webContents.stop(); } catch { /* 没在加载 */ }
    dyWin.destroy();
  }
  dyWin = null;
  dySession = null;
  dyKey = '';
  dyReveal = 0;
  dyStreamSent = '';
  if (dyMuteTimer) { clearInterval(dyMuteTimer); dyMuteTimer = null; }
}

/* ---------------- 抖音弹幕帧（CDP） ---------------- */
// 页面自己连弹幕 WebSocket，我们用 CDP 旁听帧，不碰签名、不碰协议。

function attachCdp(win) {
  const wc = win.webContents;
  const wsUrls = new Map();
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.1');
  } catch (e) {
    console.error('[douyin] CDP attach 失败', e);
    return;
  }
  wc.debugger.on('detach', () => {
    setTimeout(() => {
      try {
        if (win && !win.isDestroyed()) attachCdp(win);
      } catch { /* 窗口已关 */ }
    }, 3000);
  });
  wc.debugger.on('message', (_e, method, params) => {
    // 帧事件里的 response 没有 url，得先从 webSocketCreated 按 requestId 记下来
    if (method === 'Network.webSocketCreated') {
      wsUrls.set(params.requestId, String(params.url || ''));
      return;
    }
    if (method === 'Network.requestWillBeSent') {
      const u = String(params.request?.url || '');
      // 直播流地址（flv）交给主服务起 ffmpeg 做语音识别（webRequest 拦住时也会报）
      reportDouyinStream(u);
      return;
    }
    if (method !== 'Network.webSocketFrameReceived') return;
    const res = params && params.response;
    if (!res || !res.payloadData) return;
    const url = wsUrls.get(params.requestId) || '';
    // 只要弹幕通道；埋点、心跳、推荐等其它 WS 直接丢
    if (!/webcast/i.test(url)) return;
    fetch(`${BASE}/api/douyin/frame`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ b64: res.payloadData, url }),
    }).catch(() => {});
  });
  wc.debugger.sendCommand('Network.enable').catch(() => {});
}

/* ---------------- 弹幕悬浮层窗口 ---------------- */
// 竖长条、透明置顶。锁定时鼠标穿透；解锁后可拖动 / 滚轮翻历史 / 右键锁定。

let overlayWin = null;
let overlayLocked = false;

const OVERLAY_WIDTH = 360;
const OVERLAY_HEIGHT = 624;

function overlayPosition() {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'overlay-pos.json'), 'utf8'));
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) return { x: saved.x, y: saved.y };
  } catch { /* 没存过 */ }
  const work = screen.getPrimaryDisplay().workArea;
  return { x: work.x + work.width - OVERLAY_WIDTH - 24, y: work.y + 64 };
}

function createOverlay(locked) {
  if (overlayWin && !overlayWin.isDestroyed()) return overlayWin;
  const { x, y } = overlayPosition();
  overlayWin = new BrowserWindow({
    width: OVERLAY_WIDTH,
    height: OVERLAY_HEIGHT,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true);
  overlayLocked = locked === true;
  overlayWin.setIgnoreMouseEvents(overlayLocked, { forward: true });
  overlayWin.loadURL(`${BASE}/danmaku`);
  overlayWin.showInactive();

  let saveTimer = null;
  overlayWin.on('move', () => {
    positionOverlayLock();
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        if (!overlayWin || overlayWin.isDestroyed()) return;
        const [px, py] = overlayWin.getPosition();
        fs.writeFileSync(path.join(ROOT, 'data', 'overlay-pos.json'), JSON.stringify({ x: px, y: py }), 'utf8');
      } catch { /* 忽略 */ }
    }, 400);
  });
  overlayWin.on('closed', () => { overlayWin = null; });
  if (overlayLocked) createOverlayLock();
  updateTrayMenu();
  return overlayWin;
}

function destroyOverlay() {
  destroyOverlayLock();
  if (overlayWin && !overlayWin.isDestroyed()) overlayWin.destroy();
  overlayWin = null;
  updateTrayMenu();
}

/* ---------------- 悬浮层右上角锁定/解锁小开关 ---------------- */
// 独立的置顶小窗：主悬浮层锁定时是鼠标穿透的，这个小窗仍然能点到。

let overlayLockWin = null;
const OVERLAY_LOCK_SIZE = 30;

function overlayLockPosition() {
  if (!overlayWin || overlayWin.isDestroyed()) return null;
  const [x, y] = overlayWin.getPosition();
  const [w] = overlayWin.getSize();
  return { x: x + w - OVERLAY_LOCK_SIZE - 8, y: y + 8 };
}

function positionOverlayLock() {
  try {
    if (!overlayLockWin || overlayLockWin.isDestroyed()) return;
    const pos = overlayLockPosition();
    if (pos) overlayLockWin.setBounds({ x: pos.x, y: pos.y, width: OVERLAY_LOCK_SIZE, height: OVERLAY_LOCK_SIZE });
  } catch { /* 忽略 */ }
}

function createOverlayLock() {
  if (overlayLockWin && !overlayLockWin.isDestroyed()) return overlayLockWin;
  const pos = overlayLockPosition() || { x: 0, y: 0 };
  overlayLockWin = new BrowserWindow({
    width: OVERLAY_LOCK_SIZE,
    height: OVERLAY_LOCK_SIZE,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    fullscreenable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  overlayLockWin.setAlwaysOnTop(true, 'screen-saver');
  overlayLockWin.setVisibleOnAllWorkspaces(true);
  overlayLockWin.loadURL(`${BASE}/overlay-lock`);
  overlayLockWin.showInactive();
  overlayLockWin.on('closed', () => { overlayLockWin = null; });
  return overlayLockWin;
}

function destroyOverlayLock() {
  if (overlayLockWin && !overlayLockWin.isDestroyed()) overlayLockWin.destroy();
  overlayLockWin = null;
}

function setOverlayLocked(locked) {
  const next = locked === true;
  if (next === overlayLocked) return;
  overlayLocked = next;
  try {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.setIgnoreMouseEvents(next, { forward: true });
  } catch { /* 忽略 */ }
  // 锁定时才用独立小窗（主悬浮层此时鼠标穿透）；未锁定时开关在悬浮页自己的右上角
  if (next) createOverlayLock();
  else destroyOverlayLock();
  updateTrayMenu();
}

/* ---------------- 桌宠锁定小开关 ---------------- */
// 桌宠锁定后主窗鼠标穿透，用独立置顶小窗当解锁入口（和悬浮层锁定开关同一套路）

let petLocked = false;
let petLockWin = null;

const PET_LOCK_SIZE = 30;

function petLockPosition() {
  if (!petWin || petWin.isDestroyed()) return null;
  const [x, y] = petWin.getPosition();
  const [w] = petWin.getSize();
  return { x: x + w - PET_LOCK_SIZE - 8, y: y + 8 };
}

function positionPetLock() {
  try {
    if (!petLockWin || petLockWin.isDestroyed()) return;
    const pos = petLockPosition();
    if (pos) petLockWin.setBounds({ x: pos.x, y: pos.y, width: PET_LOCK_SIZE, height: PET_LOCK_SIZE });
  } catch { /* 忽略 */ }
}

function createPetLock() {
  if (petLockWin && !petLockWin.isDestroyed()) return petLockWin;
  const pos = petLockPosition() || { x: 0, y: 0 };
  petLockWin = new BrowserWindow({
    width: PET_LOCK_SIZE,
    height: PET_LOCK_SIZE,
    x: pos.x,
    y: pos.y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    fullscreenable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  petLockWin.setAlwaysOnTop(true, 'screen-saver');
  petLockWin.setVisibleOnAllWorkspaces(true);
  petLockWin.loadURL(`${BASE}/pet-lock`);
  petLockWin.showInactive();
  petLockWin.on('closed', () => { petLockWin = null; });
  return petLockWin;
}

function destroyPetLock() {
  if (petLockWin && !petLockWin.isDestroyed()) petLockWin.destroy();
  petLockWin = null;
}

function setPetLocked(locked) {
  const next = locked === true;
  if (next === petLocked) return;
  petLocked = next;
  try {
    if (petWin && !petWin.isDestroyed()) petWin.setIgnoreMouseEvents(next, { forward: true });
  } catch { /* 忽略 */ }
  // 锁定时才用独立小窗（桌宠页自己的按钮此时隐藏）；未锁定时按钮在桌宠页右上角
  if (next) createPetLock();
  else destroyPetLock();
  updateTrayMenu();
}

/* ---------------- 系统托盘（悬浮层锁定/解锁等） ---------------- */

let tray = null;

function updateTrayMenu() {
  if (!tray) return;
  try {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示面板', click: () => createPanel() },
      { type: 'separator' },
      {
        label: overlayLocked ? '解除锁定弹幕悬浮层（可拖动/滚轮）' : '锁定弹幕悬浮层（不能拖动/滚轮）',
        click: () => { void toggleOverlayLock(); },
      },
      {
        label: petLocked ? '解除锁定桌宠（可拖动/右键）' : '锁定桌宠（不能拖动/点击）',
        click: () => { void togglePetLock(); },
      },
      { type: 'separator' },
      { label: '退出', click: () => { stopPolling(); app.quit(); } },
    ]));
  } catch { /* 忽略 */ }
}

function createTray() {
  if (tray) return;
  try {
    tray = new Tray(path.join(__dirname, 'tray.png'));
    tray.setToolTip('弹幕助手');
    tray.on('click', () => createPanel());
    updateTrayMenu();
  } catch { /* 托盘起不来不影响主程序 */ }
}

/** 切换悬浮层锁定（托盘菜单 / 快捷键调用，通过服务端 API 落盘） */
async function toggleOverlayLock() {
  const next = !overlayLocked;
  try {
    await fetch(`${BASE}/api/overlay/lock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: next }),
    });
  } catch { /* 服务断着就算了 */ }
  updateTrayMenu();
}

/** 切换桌宠锁定（托盘菜单/小开关调用，通过服务端 API 落盘） */
async function togglePetLock() {
  const next = !petLocked;
  try {
    await fetch(`${BASE}/api/pet/lock`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ locked: next }),
    });
  } catch { /* 服务断着就算了 */ }
  updateTrayMenu();
}

/* ---------------- 语音播报窗口 ---------------- */
// 隐藏窗加载 /speech，用 Web Speech API（Windows 系统语音）念弹幕。

let speechWin = null;

function createSpeech() {
  if (speechWin && !speechWin.isDestroyed()) return speechWin;
  speechWin = new BrowserWindow({
    show: false,
    width: 1,
    height: 1,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  speechWin.loadURL(`${BASE}/speech`);
  speechWin.on('closed', () => { speechWin = null; });
  return speechWin;
}

function destroySpeech() {
  if (speechWin && !speechWin.isDestroyed()) speechWin.destroy();
  speechWin = null;
}

/* ---------------- 跟服务同步 ---------------- */

function stopPolling() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function sync() {
  try {
    const [pr, dr, or, sr] = await Promise.all([
      fetch(`${BASE}/api/petwindow`, { signal: AbortSignal.timeout(2000) }),
      fetch(`${BASE}/api/douyinwindow`, { signal: AbortSignal.timeout(2000) }),
      fetch(`${BASE}/api/overlaywindow`, { signal: AbortSignal.timeout(2000) }),
      fetch(`${BASE}/api/speechwindow`, { signal: AbortSignal.timeout(2000) }),
    ]);
    const pj = await pr.json();
    const dj = await dr.json();
    const oj = await or.json();
    const sj = await sr.json();
    misses = 0;
    if (pj && pj.pet) {
      createPet();
      setPetLocked(pj.locked);
      // 主窗刚重建时小开关窗可能跟着没了，这里补上
      if (petLocked) {
        createPetLock();
        positionPetLock();
      }
    } else {
      destroyPet();
    }
    if (dj && dj.open && dj.webRid) {
      createDouyin(dj.webRid);
      // 面板点了「显示采集窗口」：把隐藏窗调出来（过验证页用）
      if (dj.reveal && dj.reveal !== dyReveal && dyWin && !dyWin.isDestroyed()) {
        dyReveal = dj.reveal;
        // 采集窗平时是 1×1 隐藏的，调出来时要放大到能操作
        const wa = screen.getPrimaryDisplay().workArea;
        const w = Math.min(1200, wa.width - 80);
        const h = Math.min(800, wa.height - 80);
        dyWin.setBounds({
          x: Math.round(wa.x + (wa.width - w) / 2),
          y: Math.round(wa.y + (wa.height - h) / 2),
          width: w,
          height: h,
        });
        dyWin.show();
        dyWin.setAlwaysOnTop(true);
        dyWin.focus();
      }
    } else destroyDouyin();
    if (oj && oj.open) {
      if (!overlayWin || overlayWin.isDestroyed()) createOverlay(oj.locked);
      else setOverlayLocked(oj.locked);
    } else destroyOverlay();
    if (sj && sj.open) createSpeech();
    else destroySpeech();
  } catch {
    misses += 1;
    // 服务没了：关窗退出
    if (misses >= 5) {
      stopPolling();
      app.quit();
    }
  }
}

/* ---------------- 启动 ---------------- */

app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (_ev, level, message) => {
    if (level >= 2) console.log('[page]', message);
  });
});

app.whenReady().then(() => {
  ipcMain.handle('pet:noop', async () => null);
  // 悬浮层解锁后拖动：页面把鼠标位移发过来，这里挪窗口
  ipcMain.on('overlay:drag', (_e, dx, dy) => {
    try {
      if (!overlayWin || overlayWin.isDestroyed()) return;
      const [x, y] = overlayWin.getPosition();
      overlayWin.setPosition(Math.round(x + (Number(dx) || 0)), Math.round(y + (Number(dy) || 0)));
    } catch { /* 忽略 */ }
  });
  if (WANT_PANEL) createPanel();
  if (WANT_PET) createPet();
  createTray();
  try {
    globalShortcut.register('CommandOrControl+Alt+L', () => { void toggleOverlayLock(); });
  } catch { /* 快捷键冲突就跳过 */ }
  timer = setInterval(sync, 1000);
  void sync();
});

app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch { /* 忽略 */ }
});

app.on('window-all-closed', () => {
  stopPolling();
  app.quit();
});
