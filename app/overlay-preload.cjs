// 弹幕悬浮层的 preload：只暴露一个拖窗口的小接口（锁定时用不到，但留着无妨）。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayHost', {
  drag: (dx, dy) => ipcRenderer.send('overlay:drag', dx, dy),
});
