/* ============================================================
   main.js — Electron 主进程
   透明置顶歌词窗口 + 控制面板窗口
   ============================================================ */
'use strict';

const { app, BrowserWindow, ipcMain, dialog, globalShortcut, screen, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const os = require('os');
const LyricParser = require('./renderer/parser.js');

// 导出时窗口是透明不可见的，必须关掉「被遮挡就降帧」的策略，否则逐帧渲染会卡到 1fps
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

const RENDERER = path.join(__dirname, 'renderer');
const STATE_FILE = path.join(app.getPath('userData'), 'state.json');

/* ---------------- 默认状态 ---------------- */
const DEFAULT_STATE = {
  // 字体
  fontFamily: 'Microsoft YaHei UI',
  fontSize: 34,
  fontWeight: 700,
  letterSpacing: 0.04,
  lineHeight: 1.45,
  // 颜色
  colorMain: '#ffffff',
  colorHl: '#ffffff',
  colorTrans: '#d8dce6',
  transOpacity: 0.8,
  glow: 1,
  stroke: 0,
  strokeColor: '#000000',
  // 排版
  align: 'center',
  activeScale: 1.4,
  anchorY: 0.5,
  maxWidth: 66,
  dimOpacity: 0.34,
  dimFade: 0.06,
  contextLines: 2,
  showTranslation: true,
  scrollSpeed: 8,
  // 背景
  bgMode: 'transparent',
  bgColor: '#000000',
  bgOpacity: 0.55,
  // 底部频谱
  specOn: true,
  specHeight: 72,
  specMinHz: 20,
  specMaxHz: 0,
  specScale: 'log',
  specBands: 64,
  specGain: 1.6,
  specShape: 'center',
  specCurve: null,
  specColor: 'auto',
  specOpacity: 0.9,
  specShowScale: false,
  audioInfo: null,
  // 独立频谱页（只出柱子）：自己一套参数，跟滚动字幕的频谱完全分开
  spSolo: false,
  spHeight: 220,
  spBands: 64,
  spMinHz: 20,
  spMaxHz: 0,
  spScale: 'log',
  spShape: 'bottom',
  spGain: 1.6,
  spCurve: null,
  spColor: 'auto',
  spOpacity: 1,
  spShowScale: false,
  // 时间轴
  offset: 0,
  volume: 1,
  // 窗口
  lock: true,
  clickThrough: false,
  topmost: true,
  panelTop: false,
  win: null,
  // 内容
  lyrics: null,
  audio: null,
};

let state = Object.assign({}, DEFAULT_STATE);
let overlayWin = null;
let panelWin = null;
let saveTimer = null;
let quitting = false;
let spectrumCache = null;     // 滚动字幕用（spec* 参数聚合的表）
let spectrumCacheSp = null;   // 独立频谱页用（sp* 参数聚合的表）

/* ---------------- 读写状态 ---------------- */
function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, 'utf8');
    const s = JSON.parse(raw);
    state = Object.assign({}, DEFAULT_STATE, s);
  } catch (e) {
    state = Object.assign({}, DEFAULT_STATE);
  }
  if (state.lyrics && typeof state.lyrics.rev !== 'number') state.lyrics.rev = 1;
}

function writeState() {
  try {
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state), 'utf8');
  } catch (e) {
    console.error('保存状态失败', e);
  }
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(writeState, 400);
}

/* ---------------- 广播 ---------------- */
function broadcast() {
  const s = state;
  for (const w of [overlayWin, panelWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('state', s); } catch (e) {}
    }
  }
}

/* ---------------- 歌词 / 音频 ---------------- */
function readTextFile(p) {
  const buf = fs.readFileSync(p);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (e) {
    try { return new TextDecoder('gb18030').decode(buf); }
    catch (_) { return buf.toString('utf8'); }
  }
}

function setLyrics(obj) {
  if (!obj || !obj.text) return;
  state.lyrics = {
    name: obj.name || '未命名',
    text: obj.text,
    hint: obj.hint || 'auto',
    rev: Date.now(),
  };
  broadcast();
  persist();
}

function setAudio(p, name) {
  if (!p) return;
  try {
    state.audio = { path: p, name: name || path.basename(p), url: pathToFileURL(p).href };
    state.audioInfo = null;
    spectrumCache = null;
    spectrumCacheSp = null;
    broadcast();
    persist();
  } catch (e) {
    console.error('载入音频失败', e);
  }
}

async function openLyricsDialog() {
  const r = await dialog.showOpenDialog(panelWin && !panelWin.isDestroyed() ? panelWin : overlayWin, {
    title: '选择歌词或字幕文件',
    properties: ['openFile'],
    filters: [
      { name: '歌词 / 字幕', extensions: ['lrc', 'qrc', 'yrc', 'srt', 'ass', 'ssa', 'txt'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return;
  const p = r.filePaths[0];
  try {
    setLyrics({ name: path.basename(p), text: readTextFile(p) });
  } catch (e) {
    dialog.showErrorBox('读取失败', String(e && e.message ? e.message : e));
  }
}

async function openAudioDialog() {
  const r = await dialog.showOpenDialog(panelWin && !panelWin.isDestroyed() ? panelWin : overlayWin, {
    title: '选择音频文件（用于对齐歌词）',
    properties: ['openFile'],
    filters: [
      { name: '音频', extensions: ['mp3', 'm4a', 'flac', 'wav', 'ogg', 'aac', 'opus'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return;
  setAudio(r.filePaths[0]);
}

/* ---------------- 窗口 ---------------- */
function saveBounds() {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  const b = overlayWin.getBounds();
  state.win = { x: b.x, y: b.y, w: b.width, h: b.height };
  persist();
  clearTimeout(saveBounds._t);
  saveBounds._t = setTimeout(() => {
    if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('state', state);
  }, 300);
}

function applyClickThrough(on) {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  try { overlayWin.setIgnoreMouseEvents(!!on, { forward: true }); } catch (e) {}
}

function createOverlay() {
  const wa = screen.getPrimaryDisplay().workArea;
  const saved = state.win || {};
  const w = Math.max(240, Math.min(saved.w || 1000, wa.width));
  const h = Math.max(140, Math.min(saved.h || 420, wa.height));
  let x = typeof saved.x === 'number' ? saved.x : Math.round(wa.x + (wa.width - w) / 2);
  let y = typeof saved.y === 'number' ? saved.y : Math.round(wa.y + (wa.height - h) * 0.62);
  // 显示器变化后窗口可能落在屏幕外
  if (x + w < wa.x + 80 || x > wa.x + wa.width - 80 || y + h < wa.y + 40 || y > wa.y + wa.height - 40) {
    x = Math.round(wa.x + (wa.width - w) / 2);
    y = Math.round(wa.y + (wa.height - h) * 0.62);
  }

  overlayWin = new BrowserWindow({
    x, y, width: w, height: h,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: !!state.topmost,
    skipTaskbar: false,
    title: 'Lyric Overlay',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  overlayWin.setAlwaysOnTop(!!state.topmost, 'screen-saver');
  try { overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch (e) {}
  overlayWin.loadFile(path.join(RENDERER, 'overlay.html'));
  overlayWin.once('ready-to-show', () => {
    overlayWin.show();
    if (state.clickThrough) applyClickThrough(true);
    const b = overlayWin.getBounds();
    state.win = { x: b.x, y: b.y, w: b.width, h: b.height };
    broadcast();
    persist();
  });
  overlayWin.on('moved', saveBounds);
  overlayWin.on('resize', saveBounds);
  overlayWin.on('closed', () => {
    overlayWin = null;
    if (!quitting) app.quit();
  });
}

function createPanel() {
  const wa = screen.getPrimaryDisplay().workArea;
  const h = Math.min(806, wa.height - 80);
  panelWin = new BrowserWindow({
    width: 448,
    height: h,
    useContentSize: true,
    minWidth: 400,
    minHeight: 560,
    title: 'Lyric Overlay — 控制面板',
    backgroundColor: '#0e0f13',
    autoHideMenuBar: true,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  panelWin.setMenuBarVisibility(false);
  panelWin.loadFile(path.join(RENDERER, 'panel.html'));
  panelWin.once('ready-to-show', () => {
    // --quiet：启动时不抢焦点（自动化/后台启动用）
    if (process.argv.includes('--quiet')) panelWin.showInactive();
    else { panelWin.show(); panelWin.focus(); }
  });
  panelWin.on('closed', () => { panelWin = null; });
  panelWin.on('focus', () => { try { panelWin.moveTop(); } catch (e) {} });
}

function togglePanel() {
  if (!panelWin || panelWin.isDestroyed()) { createPanel(); return; }
  if (panelWin.isVisible()) panelWin.hide();
  else { panelWin.show(); panelWin.focus(); try { panelWin.moveTop(); } catch (e) {} }
}

function centerOverlay() {
  if (!overlayWin) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const b = overlayWin.getBounds();
  overlayWin.setBounds({ x: Math.round(wa.x + (wa.width - b.width) / 2), y: b.y, width: b.width, height: b.height });
  saveBounds();
}

function bottomOverlay() {
  if (!overlayWin) return;
  const wa = screen.getPrimaryDisplay().workArea;
  const b = overlayWin.getBounds();
  overlayWin.setBounds({
    x: Math.round(wa.x + (wa.width - b.width) / 2),
    y: Math.round(wa.y + wa.height - b.height - Math.round(wa.height * 0.06)),
    width: b.width, height: b.height,
  });
  saveBounds();
}

/* ---------------- 视频导出 ---------------- */
// 打包后 ffmpeg 放在 resources 目录，开发时放在 bin/
const FFMPEG = app.isPackaged
  ? path.join(process.resourcesPath, 'ffmpeg.exe')
  : path.join(__dirname, 'bin', 'ffmpeg.exe');
const ALPHA_LUT = (() => {
  const t = new Float32Array(256);
  for (let a = 0; a < 256; a++) t[a] = a ? 255 / a : 0;
  return t;
})();

let exportJob = null;

/* 导出渲染窗口池
   反复新建/销毁透明窗口会让 Chromium 的渲染进程崩溃（render-process-gone exitCode 5），
   表现为「第一次导出成功、第二次报无法创建渲染窗口」。所以同尺寸窗口用完不销毁，留着复用。 */
const lanePools = new Map();   // 'WxH' -> [win, ...]
const LANE_POOL_MAX = 4;

function takeLaneWindow(width, height) {
  const list = lanePools.get(width + 'x' + height);
  if (!list) return null;
  while (list.length) {
    const w = list.pop();
    if (!w || w.isDestroyed() || w.webContents.isDestroyed()) continue;
    // 复用的窗口可能已经被 GPU 回收，先探一下还活着没
    let alive = false;
    try { alive = typeof w.webContents.getURL() === 'string' && w.webContents.getURL().includes('export=1'); } catch (e) { alive = false; }
    if (alive) return w;
    try { w.destroy(); } catch (e) {}
  }
  return null;
}

function parkLaneWindow(win, width, height) {
  const key = width + 'x' + height;
  if (!lanePools.has(key)) lanePools.set(key, []);
  const list = lanePools.get(key);
  try {
    if (list.length >= LANE_POOL_MAX) { win.destroy(); return; }
    win.hide();
    win.setOpacity(0);
    list.push(win);
  } catch (e) {
    try { win.destroy(); } catch (e2) {}
  }
}

function clearLanePools() {
  for (const list of lanePools.values()) {
    for (const w of list) { try { if (!w.isDestroyed()) w.destroy(); } catch (e) {} }
  }
  lanePools.clear();
}

async function createLaneWindow(width, height, index) {
  const win = new BrowserWindow({
    width, height,
    x: 0, y: 0,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    show: false,
    skipTaskbar: true,
    focusable: false,
    resizable: false,
    movable: false,
    fullscreenable: false,
    title: 'Lyric Export',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      // 独立 session：让导出窗口用单独的渲染进程，避免和歌词窗口共用进程后崩溃
      partition: 'lo-export-' + (index || 0) + '-' + Date.now(),
    },
  });
  win.__lane = { crashed: false };
  win.setContentSize(width, height);
  win.setMenuBarVisibility(false);
  win.webContents.on('render-process-gone', (e, d) => {
    if (!win.__lane) return;
    win.__lane.crashed = true;
    console.error('[lane] 渲染进程崩溃', JSON.stringify(d));
  });

  let loaded = false;
  for (let attempt = 0; attempt < 3 && !loaded; attempt++) {
    try {
      await win.loadFile(path.join(RENDERER, 'overlay.html'), { query: { export: '1' } });
      loaded = true;
    } catch (e) {
      console.error('[export] loadFile 失败', attempt, e && e.message);
      if (attempt === 2) {
        try { win.destroy(); } catch (e2) {}
        throw new Error('无法创建渲染窗口，请重启程序后再试（' + (e && e.message) + '）');
      }
      await sleep(500);
    }
  }
  return win;
}

// 用 ffmpeg 读原始采样率并解成单声道 float32，供频谱分析（decodeAudioData 会重采样，拿不到真实采样率）
function readAudioPcm(file) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(FFMPEG)) { reject(new Error('缺少 bin/ffmpeg.exe')); return; }
    const probe = spawn(FFMPEG, ['-hide_banner', '-i', file], { stdio: ['ignore', 'ignore', 'pipe'] });
    let info = '';
    probe.stderr.on('data', (d) => { info += d.toString(); });
    probe.on('error', (e) => reject(e));
    probe.on('close', () => {
      const hm = info.match(/(\d{4,6})\s*Hz/);
      const sampleRate = hm ? parseInt(hm[1], 10) : 48000;
      const am = info.match(/Audio:[^\n]*?(\d{4,6})\s*Hz,\s*([^,\n]+)/);
      let channels = 2;
      if (am) channels = /mono/i.test(am[2]) ? 1 : /stereo/i.test(am[2]) ? 2 : 2;
      const dm = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
      const dur = dm ? +dm[1] * 3600 + +dm[2] * 60 + parseFloat(dm[3]) : 0;

      const dec = spawn(FFMPEG, [
        '-hide_banner', '-loglevel', 'error', '-i', file,
        '-ac', '1', '-f', 'f32le', '-',
      ], { stdio: ['ignore', 'pipe', 'pipe'] });
      const chunks = [];
      let err = '';
      dec.stdout.on('data', (d) => chunks.push(d));
      dec.stderr.on('data', (d) => { err += d.toString(); });
      dec.on('error', (e) => reject(e));
      dec.on('close', (code) => {
        if (code !== 0) { reject(new Error('解码失败：' + err.slice(-200))); return; }
        const buf = Buffer.concat(chunks);
        const n = Math.floor(buf.length / 4);
        const pcm = new Float32Array(n);
        new Uint8Array(pcm.buffer).set(buf.subarray(0, n * 4));
        resolve({
          sampleRate,
          channels,
          duration: dur || n / sampleRate,
          pcm,
        });
      });
    });
  });
}

async function waitSpectrum(key, ms, sp) {
  const cache = sp ? spectrumCacheSp : spectrumCache;
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (cache && cache.key === key) return true;
    await sleep(180);
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sendProgress(data) {
  if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('export:progress', data);
}

function unpremultiply(buf) {
  const lut = ALPHA_LUT;
  for (let i = 0; i < buf.length; i += 4) {
    const a = buf[i + 3];
    if (a !== 0 && a !== 255) {
      const m = lut[a];
      buf[i] = buf[i] * m;
      buf[i + 1] = buf[i + 1] * m;
      buf[i + 2] = buf[i + 2] * m;
    }
  }
  return buf;
}

function writeChunk(stream, buf) {
  return new Promise((resolve, reject) => {
    if (!stream || stream.destroyed || !stream.writable) {
      reject(new Error('编码器已退出'));
      return;
    }
    const onErr = (e) => { cleanup(); reject(e); };
    const onDrain = () => { cleanup(); resolve(); };
    const onClose = () => { cleanup(); reject(new Error('编码器已退出')); };
    const cleanup = () => {
      stream.removeListener('drain', onDrain);
      stream.removeListener('error', onErr);
      stream.removeListener('close', onClose);
    };
    try {
      if (stream.write(buf)) { cleanup(); resolve(); }
      else {
        stream.once('drain', onDrain);
        stream.once('error', onErr);
        stream.once('close', onClose);
      }
    } catch (e) { cleanup(); reject(e); }
  });
}

function buildFFArgs(opts, outTarget) {
  const { format, width, height, fps, startNumber } = opts;
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'bgra',
    '-s', `${width}x${height}`, '-r', String(fps),
    '-i', 'pipe:0',
  ];
  if (format === 'prores') {
    args.push('-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0');
  } else if (format === 'png') {
    args.push('-c:v', 'png', '-pix_fmt', 'rgba', '-f', 'image2');
    if (startNumber) args.push('-start_number', String(startNumber));
    args.push(path.join(outTarget, 'frame_%06d.png'));
    return args;
  } else {
    args.push('-c:v', 'qtrle', '-pix_fmt', 'bgra');
  }
  args.push('-an', outTarget);
  return args;
}

function autoLanes(width) {
  const cores = os.cpus().length || 4;
  // 并发不是越多越好：每路都是一个 1080P 透明窗口，太多会把 GPU 压垮
  let cap = 4;
  if (width >= 3000) cap = 2;
  else if (width >= 2500) cap = 3;
  else if (width >= 1900) cap = 4;
  return Math.max(1, Math.min(cap, Math.round(cores / 4)));
}

async function exportLyricsDuration() {
  let dur = 0;
  if (overlayWin && !overlayWin.isDestroyed()) {
    try {
      dur = await overlayWin.webContents.executeJavaScript('window.__duration ? window.__duration() : 0');
    } catch (e) {}
  }
  if (!(dur > 0.5) && state.lyrics) {
    try {
      const pr = LyricParser.parse(state.lyrics.text);
      dur = pr.lines.reduce((m, l) => Math.max(m, l.e || 0), 0) + 1.2;
    } catch (e) {}
  }
  return dur > 0.5 ? dur : 0;
}

async function startExport(opts) {
  if (exportJob) return { ok: false, error: '已有导出任务在进行中' };
  if (!fs.existsSync(FFMPEG)) {
    return { ok: false, error: '缺少 bin/ffmpeg.exe，无法导出视频（可改用 PNG 序列）' };
  }
  if (!state.lyrics && opts.what !== 'spectrum') return { ok: false, error: '还没有载入歌词' };

  const format = opts.format === 'prores' ? 'prores' : opts.format === 'png' ? 'png' : 'qtrle';
  const what = opts.what === 'lyrics' ? 'lyrics' : opts.what === 'spectrum' ? 'spectrum' : 'all';
  if (what === 'spectrum') {
    if (!state.audio) return { ok: false, error: '先在「频谱」页导入音频' };
    if (!spectrumCacheSp) return { ok: false, error: '频谱还在分析（或分析失败）：等状态显示采样率后再导出' };
  }
  const width = [1280, 1920, 2560, 3840].includes(opts.width) ? opts.width : 1920;
  const height = Math.round((width * 9) / 16);
  const fps = opts.fps === 30 ? 30 : 60;

  // 仅频谱时按音频时长导出（歌词可能比歌短）
  const audioDur = (what === 'spectrum' && state.audioInfo && state.audioInfo.duration) || 0;
  const dur = audioDur > 0 ? audioDur : await exportLyricsDuration();
  if (!dur) return { ok: false, error: '歌词时长为 0，无法导出' };
  const total = Math.max(1, Math.ceil(dur * fps));

  const srcName = (state.lyrics && state.lyrics.name) || (state.audio && state.audio.name) || 'spectrum';
  const suffix = what === 'spectrum' ? '_频谱' : '_歌词';
  const baseName = (srcName.replace(/\.[^.]+$/, '') || 'lyrics') + suffix;

  let outPath = typeof opts.outPath === 'string' ? opts.outPath : '';
  if (!outPath && format === 'png') {
    const r = await dialog.showOpenDialog(panelWin && !panelWin.isDestroyed() ? panelWin : overlayWin, {
      title: '选择 PNG 序列存放文件夹',
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '导出到这里',
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    outPath = path.join(r.filePaths[0], baseName + `_${width}x${height}_${fps}fps`);
    try { fs.mkdirSync(outPath, { recursive: true }); } catch (e) {
      return { ok: false, error: '无法创建输出文件夹：' + e.message };
    }
  } else if (!outPath) {
    const r = await dialog.showSaveDialog(panelWin && !panelWin.isDestroyed() ? panelWin : overlayWin, {
      title: '导出透明视频',
      defaultPath: path.join(app.getPath('videos'), `${baseName}_${width}x${height}_${fps}fps.mov`),
      filters: [{ name: 'QuickTime 视频', extensions: ['mov'] }],
    });
    if (r.canceled || !r.filePath) return { ok: false, canceled: true };
    outPath = r.filePath.endsWith('.mov') ? r.filePath : r.filePath + '.mov';
  }
  if (format === 'png') {
    try { fs.mkdirSync(outPath, { recursive: true }); } catch (e) {}
  }

  // ---- 多路并行：把时间轴切成 N 段，每段一个隐藏渲染窗口 + 一个编码器 ----
  const lanes = Math.max(1, Math.min(4, opts.lanes || autoLanes(width)));
  const job = {
    cancel: false, started: Date.now(), total, done: 0,
    lanes, format, outPath, lastEmit: 0, error: '',
    stamp: String(Date.now()).slice(-9),
  };
  exportJob = job;

  // 按预览窗口高度等比放大字号，保证导出画面和预览观感一致
  let srcH = 420;
  if (overlayWin && !overlayWin.isDestroyed()) {
    try { srcH = overlayWin.getContentSize()[1] || 420; } catch (e) {}
  }
  const uiScale = Math.max(0.4, Math.min(6, height / Math.max(200, srcH)));

  // 频谱：等分析结果，导出窗口复用同一份表，保证画面和预览一致
  if ((state.specOn || what === 'spectrum') && state.audio && state.audio.url) {
    await waitSpectrum(state.audio.url, what === 'spectrum' ? 3000 : 12000, what === 'spectrum');
  }

  const exportState = Object.assign({}, state, {
    bgMode: opts.transparent === false ? state.bgMode : 'transparent',
    audio: null,
    offset: state.offset || 0,
    uiScale,
    spectrum: (spectrumCache && state.audio && spectrumCache.key === state.audio.url) ? spectrumCache : null,
    spectrumSp: (spectrumCacheSp && state.audio && spectrumCacheSp.key === state.audio.url) ? spectrumCacheSp : null,
    exportWhat: what,
    specOn: what === 'lyrics' ? false : state.specOn,
  });

  // 独立频谱用的是自己一套参数（sp*），跟滚动字幕的频谱互不影响
  if (what === 'spectrum') {
    exportState.specOn = true;
    exportState.specHeight = state.spHeight;
    exportState.specBands = state.spBands;
    exportState.specMinHz = state.spMinHz;
    exportState.specMaxHz = state.spMaxHz;
    exportState.specScale = state.spScale;
    exportState.specShape = state.spShape;
    exportState.specGain = state.spGain;
    exportState.specColor = state.spColor;
    exportState.specOpacity = state.spOpacity;
    exportState.specShowScale = state.spShowScale;
    exportState.specCurve = state.spCurve;
  }

  const per = Math.ceil(total / lanes);
  const segPaths = [];
  let watchdog = null;

  try {
    sendProgress({ phase: 'start', total, done: 0, width, height, fps, format, path: outPath, lanes });

    // 看门狗：显卡/内存压力过大时渲染会卡死，超时就整体中止，避免一直挂着
    job._lastDone = 0;
    job._stallSince = Date.now();
    watchdog = setInterval(() => {
      if (job.cancel) { clearInterval(watchdog); return; }
      if (job.done !== job._lastDone) {
        job._lastDone = job.done;
        job._stallSince = Date.now();
        return;
      }
      if (Date.now() - job._stallSince > 12000) {
        job.error = '渲染停滞超过 12 秒（并发太高把显卡压垮了），已中止。请把「并发」调低后重试';
        job.cancel = true;
        for (const w of job.wins || []) { try { if (!w.isDestroyed()) w.destroy(); } catch (e) {} }
        for (const p of job.ffs || []) { try { p.kill('SIGKILL'); } catch (e) {} }
        if (job._abort) { try { job._abort(job.error); } catch (e) {} }
        clearInterval(watchdog);
      }
    }, 3000);

    const tasks = [];
    for (let i = 0; i < lanes; i++) {
      const from = i * per;
      const to = Math.min(total, from + per);
      if (from >= to) break;
      // 分段必须用纯 ASCII 名字：老版 ffmpeg 的 concat 读列表文件时按 ANSI 码页开文件，
      // 中文/日文名字会打不开，最后再 rename 成用户要的文件名
      const stamp = job.stamp;
      const segPath = format === 'png'
        ? outPath
        : path.join(path.dirname(outPath), `lyricoverlay_${stamp}_seg${i}.mov`);
      if (format !== 'png') segPaths.push(segPath);
      tasks.push(runLane({
        index: i, from, to, width, height, fps, format,
        segPath, exportState, job, outPath,
      }));
    }

    const aborted = new Promise((_, rej) => { job._abort = (m) => rej(new Error(m)); });
    await Promise.race([Promise.all(tasks), aborted]);

    if (job.cancel) {
      if (format !== 'png') {
        for (const p of segPaths) { try { fs.unlinkSync(p); } catch (e) {} }
      }
      sendProgress({ phase: 'canceled', done: job.done, total });
      return { ok: false, canceled: true };
    }

    if (format !== 'png') {
      sendProgress({ phase: 'mux', done: total, total, message: '合并分段…' });
      // 先合并到临时文件，成功后再改名，避免失败时把用户原有的同名视频毁掉
      const tmpOut = path.join(path.dirname(outPath), `lyricoverlay_${job.stamp}_out.mov`);
      await concatSegments(segPaths, tmpOut);
      try {
        fs.renameSync(tmpOut, outPath);
      } catch (e) {
        fs.copyFileSync(tmpOut, outPath);
        try { fs.unlinkSync(tmpOut); } catch (e2) {}
      }
      for (const p of segPaths) { try { fs.unlinkSync(p); } catch (e) {} }
    }

    shell.showItemInFolder(outPath);
    writeState();
    sendProgress({ phase: 'done', done: job.done, total, path: outPath });
    return { ok: true, path: outPath, frames: job.done };
  } catch (err) {
    job.cancel = true;
    const msg = job.error || String(err && err.message ? err.message : err);
    if (format !== 'png') {
      for (const p of segPaths) { try { fs.unlinkSync(p); } catch (e) {} }
      try { fs.unlinkSync(path.join(path.dirname(outPath), `lyricoverlay_${job.stamp}_out.mov`)); } catch (e) {}
      try { fs.unlinkSync(path.join(path.dirname(outPath), `.lo_concat_${job.stamp}.txt`)); } catch (e) {}
      // 注意：不动 outPath 本身，用户原文件要保住
    }
    sendProgress({ phase: 'error', error: msg });
    return { ok: false, error: msg };
  } finally {
    if (watchdog) clearInterval(watchdog);
    exportJob = null;
  }
}

function emitProgress(job) {
  const now = Date.now();
  if (now - job.lastEmit < 200 && job.done < job.total) return;
  job.lastEmit = now;
  const elapsed = (now - job.started) / 1000;
  const speed = job.done / Math.max(0.001, elapsed);
  sendProgress({
    phase: 'render',
    done: job.done,
    total: job.total,
    speed,
    lanes: job.lanes,
    elapsed,
    eta: speed > 0.2 ? (job.total - job.done) / speed : 0,
  });
}

async function runLane(cfg) {
  const { job } = cfg;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await runLaneOnce(cfg);
    } catch (e) {
      lastErr = e;
      job.done = Math.max(0, job.done - (e.written || 0));
      if (job.cancel || !e.crashed) throw e;
      // 渲染进程偶发崩溃：稍等后重来一次（窗口和编码器都是新建的）
      job.error = '';
      await sleep(1200);
    }
  }
  throw lastErr;
}

async function runLaneOnce(cfg) {
  const { index, from, to, width, height, fps, format, segPath, exportState, job, outPath } = cfg;
  let win = null;
  let ff = null;
  let stderrBuf = '';
  let done = 0;

  try {
    win = takeLaneWindow(width, height);
    if (win) {
      win.__lane = { crashed: false };
      try { win.setContentSize(width, height); } catch (e) {}
    } else {
      win = await createLaneWindow(width, height, index);
    }
    if (!job.wins) job.wins = [];
    job.wins.push(win);

    win.webContents.send('state', exportState);
    win.setOpacity(0);
    win.setIgnoreMouseEvents(true);
    win.showInactive();
    await sleep(300 + index * 220);

    if (job.cancel) return { done: 0 };

    const info = await win.webContents.executeJavaScript('window.__exportInfo ? window.__exportInfo() : null');
    if (!info || !info.lines) throw new Error('渲染窗口未就绪');

    const args = buildFFArgs(
      { format, width: info.width, height: info.height, fps, startNumber: from + 1 },
      segPath
    );
    ff = spawn(FFMPEG, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    ff.on('error', (e) => { job.error = '启动编码器失败：' + e.message; job.cancel = true; });
    if (!job.ffs) job.ffs = [];
    job.ffs.push(ff);
    ff.stderr.on('data', (d) => {
      stderrBuf += d.toString();
      if (stderrBuf.length > 4000) stderrBuf = stderrBuf.slice(-4000);
    });
    const closed = new Promise((res) => ff.on('close', (c) => res(c)));

    for (let i = from; i < to; i++) {
      if (job.cancel) break;
      const t = i / fps;
      try {
        await win.webContents.executeJavaScript(
          `window.__exportFrame(${t.toFixed(5)}, ${(1 / fps).toFixed(6)})`
        );
      } catch (e) { /* 窗口可能已被销毁 */ }
      if (job.cancel) break;

      const img = await win.webContents.capturePage();
      const buf = unpremultiply(img.toBitmap());
      try {
        await writeChunk(ff.stdin, buf);
      } catch (e) {
        throw new Error('写入编码器失败（可能是磁盘空间不足）: ' + e.message);
      }
      done++;
      job.done++;
      emitProgress(job);
    }

    try { ff.stdin.end(); } catch (e) {}
    const code = await closed;
    if (job.cancel) return { done };
    if (code !== 0) throw new Error('ffmpeg 退出码 ' + code + '：' + stderrBuf.slice(-400));
    return { done };
  } catch (e) {
    const crashed = !!(win && win.__lane && win.__lane.crashed);
    if (crashed) clearLanePools();
    if (!crashed) job.cancel = true;
    e.crashed = crashed;
    e.written = done;
    const detail = String(e && e.message ? e.message : e);
    job.error = job.error || (stderrBuf ? detail + '：' + stderrBuf.slice(-300) : detail);
    throw e;
  } finally {
    if (ff && ff.exitCode === null) { try { ff.kill('SIGKILL'); } catch (e) {} }
    if (win && !win.isDestroyed()) {
      // 崩溃过或本次取消：直接销毁；否则放回池子复用
      if (job.cancel || (win.__lane && win.__lane.crashed)) { try { win.destroy(); } catch (e) {} }
      else parkLaneWindow(win, width, height);
    }
  }
}

function concatSegments(segPaths, outPath) {
  return new Promise((resolve, reject) => {
    if (segPaths.length === 1) {
      try { fs.renameSync(segPaths[0], outPath); resolve(); } catch (e) { reject(e); }
      return;
    }
    // 老版本 ffmpeg 的 concat 只认「相对于列表文件」的路径，所以列表要放在同目录、只写文件名
    const dir = path.dirname(outPath);
    const listFile = path.join(dir, `.lo_concat_${Date.now()}.txt`);
    const body = segPaths
      .map((p) => `file '${path.basename(p).replace(/'/g, "'\\''")}'`)
      .join('\n');
    fs.writeFileSync(listFile, body + '\n', 'utf8');
    const ff = spawn(FFMPEG, [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-f', 'concat', '-safe', '0', '-i', listFile.replace(/\\/g, '/'),
      '-c', 'copy', outPath,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ff.stderr.on('data', (d) => { err += d.toString(); });
    ff.on('close', (code) => {
      try { fs.unlinkSync(listFile); } catch (e) {}
      if (code === 0) resolve();
      else reject(new Error('合并分段失败：' + err.slice(-300)));
    });
  });
}

function cancelExport() {
  if (exportJob) exportJob.cancel = true;
}

/* ---------------- 快捷键 ---------------- */
function registerShortcuts() {
  const ok = (acc, fn) => { try { globalShortcut.register(acc, fn); } catch (e) {} };

  ok('Control+Alt+L', () => togglePanel());
  ok('Control+Alt+P', () => overlayWin && overlayWin.webContents.send('cmd', { type: 'toggle' }));
  ok('Control+Alt+O', () => openLyricsDialog());
  ok('Control+Alt+H', () => {
    if (!overlayWin) return;
    overlayWin.isVisible() ? overlayWin.hide() : overlayWin.show();
  });
  ok('Control+Alt+C', () => {
    state.clickThrough = !state.clickThrough;
    applyClickThrough(state.clickThrough);
    broadcast();
    persist();
  });
  const bump = (d) => {
    state.fontSize = Math.max(12, Math.min(110, state.fontSize + d));
    broadcast();
    persist();
  };
  ok('Control+Alt+Up', () => bump(2));
  ok('Control+Alt+Down', () => bump(-2));
}

/* ---------------- IPC ---------------- */
function setupIPC() {
  ipcMain.handle('state:get', () => state);

  ipcMain.on('state:patch', (e, p) => {
    if (!p || typeof p !== 'object') return;
    Object.assign(state, p);
    if ('topmost' in p && overlayWin) overlayWin.setAlwaysOnTop(!!state.topmost, 'screen-saver');
    if ('panelTop' in p && panelWin && !panelWin.isDestroyed()) panelWin.setAlwaysOnTop(!!state.panelTop);
    if ('clickThrough' in p) applyClickThrough(state.clickThrough);
    if ('lock' in p) { /* overlay css 会响应 */ }
    broadcast();
    persist();
  });

  ipcMain.on('lyrics:set', (e, obj) => setLyrics(obj));
  ipcMain.on('audio:set', (e, obj) => setAudio(obj.path, obj.name));

  ipcMain.handle('lyrics:open', async () => { await openLyricsDialog(); return true; });
  ipcMain.handle('audio:open', async () => { await openAudioDialog(); return true; });

  ipcMain.handle('file:save', async (e, o) => {
    const ext = (o.ext || 'txt').replace('.', '');
    const r = await dialog.showSaveDialog(panelWin || overlayWin, {
      title: '导出字幕',
      defaultPath: path.join(app.getPath('documents'), o.defaultName || ('lyrics.' + ext)),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (r.canceled || !r.filePath) return { ok: false };
    try {
      fs.writeFileSync(r.filePath, o.content, 'utf8');
      shell.showItemInFolder(r.filePath);
      return { ok: true, path: r.filePath };
    } catch (err) {
      dialog.showErrorBox('保存失败', String(err && err.message ? err.message : err));
      return { ok: false };
    }
  });

  ipcMain.handle('win:op', (e, { action, data }) => {
    if (!overlayWin || overlayWin.isDestroyed()) {
      if (action === 'hidePanel' && panelWin) panelWin.hide();
      return false;
    }
    switch (action) {
      case 'bounds': {
        if (!data) break;
        const b = overlayWin.getBounds();
        const num = (v, d) => (typeof v === 'number' && isFinite(v) ? Math.round(v) : d);
        overlayWin.setBounds({
          x: num(data.x, b.x),
          y: num(data.y, b.y),
          width: Math.max(240, num(data.w, b.width)),
          height: Math.max(140, num(data.h, b.height)),
        });
        saveBounds();
        break;
      }
      case 'center': centerOverlay(); break;
      case 'bottom': bottomOverlay(); break;
      case 'show': overlayWin.show(); break;
      case 'hide': overlayWin.hide(); break;
      case 'toggle': overlayWin.isVisible() ? overlayWin.hide() : overlayWin.show(); break;
      case 'hidePanel': if (panelWin) panelWin.hide(); break;
      case 'panel': togglePanel(); break;
      case 'quit': quitting = true; app.quit(); break;
      default: break;
    }
    return true;
  });

  ipcMain.on('cmd', (e, c) => {
    if (overlayWin && !overlayWin.isDestroyed()) overlayWin.webContents.send('cmd', c);
  });

  ipcMain.on('time', (e, d) => {
    if (panelWin && !panelWin.isDestroyed()) panelWin.webContents.send('time', d);
  });

  ipcMain.handle('export:start', (e, opts) => startExport(opts || {}));
  ipcMain.on('export:cancel', () => cancelExport());

  ipcMain.handle('audio:pcm', async () => {
    if (!state.audio || !state.audio.path) return null;
    try {
      return await readAudioPcm(state.audio.path);
    } catch (e) {
      console.error('读取音频失败', e);
      return null;
    }
  });

  ipcMain.on('spectrum:set', (e, d) => {
    if (!d || !d.data || !d.key) return;
    if (d.tag === 'sp') {
      spectrumCacheSp = d;
    } else {
      spectrumCache = d;
      state.audioInfo = {
        sampleRate: d.sampleRate,
        channels: d.channels,
        duration: d.duration,
        lo: d.lo,
        hi: d.hi,
        scale: d.scale,
      };
    }
    broadcast();
  });
}

/* ---------------- 生命周期 ---------------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (panelWin) { panelWin.show(); panelWin.focus(); }
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    const firstRun = !fs.existsSync(STATE_FILE);
    loadState();

    // 首次运行载入示例歌词，方便立刻看到效果
    if (firstRun && !state.lyrics) {
      const sample = path.join(__dirname, '示例歌词.lrc');
      try {
        if (fs.existsSync(sample)) setLyrics({ name: '示例歌词.lrc', text: readTextFile(sample) });
      } catch (e) {}
    }

    setupIPC();
    createOverlay();
    if (!process.argv.includes('--no-panel')) createPanel();
    registerShortcuts();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) { createOverlay(); createPanel(); }
    });
  });

  app.on('before-quit', () => {
    quitting = true;
    cancelExport();
    if (exportJob && exportJob.ffs) {
      for (const p of exportJob.ffs) { try { p.kill('SIGKILL'); } catch (e) {} }
    }
    writeState();
  });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); clearLanePools(); });
  app.on('window-all-closed', () => app.quit());
}
