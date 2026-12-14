// 我们自己的桌宠主进程：透明、置顶、无边框窗口，加载 pet 页面。
// 比 Coopanion 那套简单，只保留我们能用到的东西。
const { app, BrowserWindow, ipcMain, screen, Menu, shell } = require('electron');

const url = (process.argv.find((a) => a.startsWith('--url=')) || '').slice('--url='.length)
  || process.env.PET_URL
  || 'http://127.0.0.1:7799/pet';

function createWindow() {
  const width = 440;
  const height = 820;
  // 有保存过的位置就用它（副屏也行），否则放主屏右下角
  let x;
  let y;
  try {
    const saved = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'data', 'pet-pos.json'), 'utf8'));
    if (Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
      x = saved.x;
      y = saved.y;
    }
  } catch {
    // 没存过
  }
  if (x === undefined || y === undefined) {
    const work = screen.getPrimaryDisplay().workArea;
    x = work.x + work.width - width - 30;
    y = work.y + work.height - height - 10;
  }

  const win = new BrowserWindow({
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
      preload: require('node:path').join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.loadURL(url);
  win.showInactive();

  // 每秒重抢置顶：全屏游戏会把窗口排进同一条置顶带，把桌宠压下去
  setInterval(() => {
    try {
      if (win.isDestroyed()) return;
      win.setAlwaysOnTop(false);
      win.setAlwaysOnTop(true, 'screen-saver');
      win.moveTop();
    } catch {}
  }, 1000);

  // 让整个窗口可以拖动（页面是纯展示，没有需要点击的控件）
  win.webContents.on('did-finish-load', () => {
    win.webContents.insertCSS('html,body{-webkit-app-region:drag;user-select:none;} .menu,.tools,.wheel{-webkit-app-region:no-drag;}').catch(() => {});
  });

  // 移动后记住位置（换屏/重启后还原）
  let saveTimer = null;
  win.on('move', () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const [px, py] = win.getPosition();
        require('node:fs').writeFileSync(require('node:path').join(__dirname, '..', 'data', 'pet-pos.json'), JSON.stringify({ x: px, y: py }), 'utf8');
      } catch {}
    }, 400);
  });

  // 右键菜单：隐藏 / 打开面板 / 退出程序
  win.webContents.on('context-menu', () => {
    Menu.buildFromTemplate([
      { label: '打开面板', click: () => shell.openExternal('http://127.0.0.1:7788') },
      { label: '隐藏桌宠', click: () => win.hide() },
      { type: 'separator' },
      { label: '退出程序', click: () => {
        fetch('http://127.0.0.1:7788/api/quit', { method: 'POST' }).catch(() => {});
        setTimeout(() => app.quit(), 400);
      } },
    ]).popup({ window: win });
  });

  win.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[pet] 页面加载失败', code, desc, url);
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2) console.error('[pet:page]', message);
  });
  return win;
}

// 不要禁用硬件加速：关掉后 WebGL 会退回软件渲染，CPU 直接飙到 500%+
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (_ev, level, message, line, source) => {
    console.log('[page]', level, message, (source || '') + ':' + line);
  });
  wc.on('did-fail-load', (_ev, code, desc, url) => {
    console.error('[page] fail', code, desc, url);
  });
  wc.on('preload-error', (_ev, path, err) => {
    console.error('[preload] error', path, err && err.message);
  });
});

app.whenReady().then(() => {
  // 让 IPC 全部有个兜底，页面不会因为没人回而卡住
  ipcMain.handle('pet:noop', async () => null);
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => app.quit());
