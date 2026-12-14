// 弹幕助手的桌面外壳：一个 Electron 进程管两个窗口
//   --panel    普通窗口，加载 http://127.0.0.1:7788（面板）
//   --pet      透明置顶窗口，加载 /pet（Coopanion 原版形象）
//
// 窗口开不开由服务端的 /api/petwindow 决定，进程每秒问一次：
//   { pet: true/false }  → 建/销桌宠窗口
//   服务连不上 5 次      → 自己退出（服务已关）
const { app, BrowserWindow, ipcMain, screen, Menu } = require('electron');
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
let misses = 0;
let timer = null;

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
}

/* ---------------- 跟服务同步 ---------------- */

function stopPolling() {
  if (timer) clearInterval(timer);
  timer = null;
}

async function sync() {
  try {
    const r = await fetch(`${BASE}/api/petwindow`, { signal: AbortSignal.timeout(2000) });
    const j = await r.json();
    misses = 0;
    if (j && j.pet) createPet();
    else destroyPet();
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
  if (WANT_PANEL) createPanel();
  if (WANT_PET) createPet();
  timer = setInterval(sync, 1000);
  void sync();
});

app.on('window-all-closed', () => {
  stopPolling();
  app.quit();
});
