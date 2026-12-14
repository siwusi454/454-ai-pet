// 给 pet 页面提供 window.petHost：全部降级成 no-op，够它画出来、说话、拖动。
const { contextBridge, ipcRenderer } = require('electron');

const noop = () => {};
const asyncNull = async () => null;

contextBridge.exposeInMainWorld('petHost', {
  clickThrough: noop,
  focus: noop,
  grabFocus: noop,
  releaseFocus: noop,
  hide: noop,
  hideFromCapture: noop,
  hideWhenFullscreen: noop,
  lendClicks: noop,
  openDress: noop,
  overlayFrame: noop,
  overTaskbar: noop,
  passWhenFullscreen: noop,
  setInteractive: noop,
  setInputRects: noop,
  setLanguage: noop,
  fadeWhenFullscreen: noop,
  watchWindows: noop,
  onCursor: noop,
  onFloor: noop,
  onFullscreenFade: noop,
  onFullscreenThrough: noop,
  onInputShape: noop,
  onOverlay: noop,
  onShown: noop,
  onWindows: noop,
  cursorElsewhere: async () => false,
  followCursor: asyncNull,
  portrait: asyncNull,
  sampleBackdrop: asyncNull,
});
