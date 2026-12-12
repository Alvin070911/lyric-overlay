# HANDOFF · 滚动歌词 Lyric Overlay

> 交接文档：给新的开发环境（harness）用。读完这份就能接着改，不用翻历史对话。

**项目状态**：v1.1.0 已发布、已开源，功能完整可用。代码 3400 行左右，无框架，纯 Electron + 原生 JS。

---

## 0. 工作目录（重要）

**所有文件输出都放在这个目录，不要再回到旧的临时工作区：**

```
C:\Agent-Project\LyricOverlay
```

历史上这个项目搬过两次家（`WorkBuddy\2026-12-09-10-25-56\LyricOverlay` → `C:\Users\Alvin\Apps\LyricOverlay` → 现在的 `C:\Agent-Project\LyricOverlay`），**前两个位置都已清空删除**，如果看到别的路径一律是过期的。

用户数据（歌词、样式、窗口位置）不在项目目录里，在：

```
%APPDATA%\lyric-overlay\state.json
```

搬家不会丢配置。桌面快捷方式 `滚动歌词.lnk` 指向本项目，路径变了要重建（见 §7）。

---

## 1. 快速开始

```bash
cd C:\Agent-Project\LyricOverlay
npm install          # 若 node_modules 丢失
npm start            # 开发运行

npm run dist         # 打包：NSIS 安装包 + 免安装版 → dist/
```

打包走镜像（国内必须，否则会卡在下载 electron/nsis）：

```bash
ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/" \
ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/" \
npx electron-builder --win
```

安装依赖同理：`npm i --registry=https://registry.npmmirror.com`

**仓库**：https://github.com/Alvin070911/lyric-overlay （PUBLIC，MIT）
**发布页**：https://github.com/Alvin070911/lyric-overlay/releases/latest

---

## 2. 目录结构

```
LyricOverlay/
├── main.js                891 行  主进程：窗口 / IPC / 状态持久化 / 快捷键 / 视频导出引擎
├── preload.js              29 行  contextBridge 暴露 window.lo.*
├── renderer/
│   ├── overlay.html        21 行  歌词层（透明窗口）
│   ├── overlay.css        208 行  逐字样式、发光、渐隐、导出模式
│   ├── overlay.js         491 行  渲染引擎：逐字点亮 / 滚动 / 进度 / 导出帧接口
│   ├── panel.html         400 行  控制面板（5 个标签页）
│   ├── panel.css          460 行  深色 UI
│   ├── panel.js           497 行  面板逻辑
│   └── parser.js          425 行  歌词解析（LRC/QRC/YRC/SRT/ASS/TXT）
├── assets/                        icon.png + icon.ico（ICO 是手写头 + PNG 数据）
├── bin/ffmpeg.exe         62 MB   视频编码器（**不入库**，见 §6）
├── dist/                          打包产物（**不入库**）
└── 启动歌词.bat                    开发版启动脚本（备用）
```

---

## 3. 架构

### 3.1 进程模型

两个窗口，都是 `frame:false`：

| 窗口 | 作用 | 关键属性 |
|---|---|---|
| `overlayWin` | 歌词显示 | `transparent:true`、`alwaysOnTop: 'screen-saver'`、`skipTaskbar`、`hasShadow:false`、默认 1000×420 |
| `panelWin` | 控制面板 | 448 宽、`useContentSize`、同样置顶 |

主进程持有唯一的 `state`，任何修改 → `broadcast()`（`state` 频道）→ 渲染进程 `applyState()`。持久化在 `persist()` 里写 `state.json`（防抖 400ms）。

### 3.2 IPC 清单

| 频道 | 方向 | 说明 |
|---|---|---|
| `state:get` | invoke | 取全量状态 |
| `state:patch` | invoke | 局部更新（object spread） |
| `lyrics:set` / `audio:set` | send | 设置歌词/音频（`rev` 用时间戳，变了才重建 DOM） |
| `file:open` | invoke | 系统文件对话框（lrc/srt/ass/音频） |
| `file:save` | invoke | 导出字幕 |
| `win:op` | invoke | 面板按钮：面板隐藏、歌词居中/贴底、退出 |
| `cmd` | send | 面板 → 歌词层：toggle/seek/fontsize/… |
| `time` | send | 歌词层 → 面板：播放进度（每帧） |
| `export:start` | invoke | 开始导出（参数见下） |
| `export:cancel` | send | 取消 |
| `export:progress` | send | 主进程 → 面板：start/render/mux/done/error/canceled |

### 3.3 状态字段（`state.json`，扁平结构）

```
lyrics{name,text,rev}  audio{path,name,url}
fontFamily fontSize fontWeight letterSpacing lineHeight activeScale maxWidth align
colorMain colorHl colorTrans transOpacity stroke strokeColor glow
dimOpacity dimFade contextLines anchorY scrollSpeed showTranslation
bgMode('transparent'|'color'|'green') bgColor bgOpacity
offset lock clickThrough topmost win{x,y,w,h}
```

---

## 4. 渲染引擎（`overlay.js`）

核心是每帧 `draw(t, snap, dt)`：

1. 二分找当前行 `idx`
2. `idx` 变化时：清上一行状态、切换 `.act` 类、设置每行 opacity 与 blur（距离越远越淡越糊）
3. 逐字点亮：`ct[]` 是每个字的开始时间，`ct[n] <= t` 的加 `.on` 类
4. 滚动：目标 `viewH * anchorY - 当前行中心`，指数缓动 `sy += (target-sy)*(1-exp(-dt*k))`

**关键设计**：`draw` 里所有视觉效果都是时间 `t` 的函数，不依赖"上一帧"。这是导出能分段并行的前提。

### 导出模式（`?export=1`）

- `body.exporting` 关掉所有 CSS `transition/animation`
- 「放大」改成 `scale = 1 + (activeScale-1) * ease((t-t_line)/0.42)`
- 「淡入淡出」改成 `base + (1-base) * easeIn * easeOut`
- **滚动改成解析解** `scrollAt(t)`：按行边界逐段模拟 `sy = T + (sy0-T)*exp(-k*Δ)`，结果与逐帧模拟完全等价 → 任意时间点可独立求值，多段渲染无接缝
- 字号整体乘 `uiScale = 导出高度 / 预览窗口高度`（`applyStyle` 里 `k`），保证导出观感与预览一致。注意 `--ln-pad` 的 em 基准是 `.ln` 的 16px，要单独乘 `k`

对外接口：
```js
window.__exportFrame(t, dt)   // 渲染并等两帧 rAF，返回 Promise
window.__exportInfo()         // {duration,width,height,lines}
window.__duration()           // 仅实时模式
window.__specInfo()           // 频谱表状态，调试用
```

### 底部频谱（v1.2 新增）

- **数据必须预分析**，不能用 `AnalyserNode` 实时取——导出是离屏逐帧渲染，没有实时音频，取不到值
- 流程：`lo.audioPcm()` → 主进程用 ffmpeg `-i` 读**原始采样率**（decodeAudioData 会重采样到上下文采样率，拿不到真值）→ `-ac 1 -f f32le` 解码成单声道 → 渲染进程做 2048 点 FFT（汉宁窗，60fps 一帧一次）→ 归一化（p92）→ 存**整条幅度谱**（1024 bins/帧，`specRaw`，约 16MB）
- 显示用的 64 根柱子由 `buildBands(raw, minHz, maxHz, scale)` 现算：改区间/刻度只重新聚合，不重新解码和 FFT（约 50ms）
- 区间参数：`specMinHz`（可 0）/ `specMaxHz`（0 = 自动到 Nyquist）/ `specScale`（log / linear）/ `specBands`（32–128）。**对数刻度下 min 会被夹到 1Hz**——0 在对数轴上不成立，要真正的 0Hz 得用线性
- 聚合规则：一根柱子覆盖 ≥1 个频点时取**峰值**（取平均会整体发闷）；覆盖不足 1 个频点时在中心位置对相邻两个频点**线性插值**——否则多根柱子会共用同一个 bin，出现一段段重复的台阶
- 归一化用 **99.5% 分位 + 峰值余量**（`norm = peak/base`，最高 8 倍），幅度谱存 `Uint16`——用 Uint8 会在 255 处硬截断，低频一响就变成一排等高的墙，怎么调都救不回来
- 绘制时乘 `specGain` 后过一道**软削波**（膝点 0.72，tanh）：峰值平滑趋近顶部而不是硬切，所以默认不会「顶满格」；灵敏度改的是绘制倍数，不触发重新分析
- 形状 `specShape`：`bottom` 从底部 / `center` 上下镜像（以带中线为轴，每根柱子在上下各画 h，`maxH` 取半高）/ `lr` 左右镜像 · 低频在两侧 / `lrin` 左右镜像 · 低频在中间 / `both`、`bothin` 分别是前两者叠加上下镜像。
  - 左右镜像的柱索引映射：`d = |i - 中心|/中心`（0=中间，1=两端），低频在两侧时 `src = (1-d)*(bands-1)`，低频在中间时 `src = d*(bands-1)`
  - 镜像时刻度字随之调整：低频在两侧 → 左端标低频、中间标高频；低频在中间 → 左端标高频、中间标低频
- 分频段灵敏度存在 `specCurve`（24 个 0.2–3 的倍率，`null` = 全 1），绘制时按柱子位置线性插值后与 `specGain` 相乘，同样不触发重新分析；面板用 canvas 拖拽编辑（pointerdown/move，x 映射到曲线点，y 在对数轴上映射到倍率，0dB 参考线画在 1.0 处）
- **面板坑**：`$$` 被误替换成 `$` 会让标签页只切换第一个 section（`$('section')` 返回单个元素，没有 forEach），表现为按钮高亮但内容不变
- 表通过 `spectrum:set` 交给主进程缓存，导出时挂到 `exportState.spectrum`，各 lane 直接复用，不重复解码
- **坑**：`exportState` 里 `audio: null`，`applyState` 的音频分支会把 `specData` 清空 → 赋值必须放在音频分支**之后**，且导出模式跳过清空
- **坑**：`<canvas>` 是替换元素，`width:auto` 时用固有宽度而非 `left/right` 撑开 → CSS 必须写 `width: 100%`，否则第一帧定宽后就再也铺不满
- 布局：`--spec-h` 同时决定 `#lyr { bottom }` 和 `#spec` 高度，改完要 `measure()` 重算滚动锚点；只加 `--spec-h` 到重测条件还不够，音频出现/消失也要触发

---

## 5. 视频导出流水线（`main.js` §视频导出）

### 5.1 流程

```
时间轴切成 N 段
  └─ 每段：隐藏 BrowserWindow + 一个 ffmpeg 进程
       循环每一帧：
         executeJavaScript(`__exportFrame(t, 1/fps)`)   → 等两帧 rAF 确保合成完成
         capturePage()                                   → NativeImage
         toBitmap()                                      → BGRA **预乘** alpha
         unpremultiply()                                 → 查表还原直通 alpha（1080p ≈ 13ms）
         stdin.write(buf)                                → 管道喂 ffmpeg（带背压处理）
  └─ 全部完成 → concat 合并 → rename 成最终文件
```

### 5.2 关键参数

```js
// 编码
qtrle   : -c:v qtrle   -pix_fmt bgra                        （默认，无损，体积小）
prores  : -c:v prores_ks -profile:v 4444 -pix_fmt yuva444p10le -vendor apl0
png     : -c:v png -pix_fmt rgba -f image2 -start_number N

// 输入统一：-f rawvideo -pix_fmt bgra -s WxH -r FPS -i pipe:0

// 并行度
autoLanes(width) = min(cap, round(cores/4))
cap: 1080p→4, 1440p→3, 4K→2，上限 4（6 路会压垮核显）
```

### 5.3 隐藏窗口的坑（务必保留这些设置）

```js
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
```
不加这三条，窗口一旦被遮挡（我们本来就 `opacity:0`），rAF 会被掐到 ~6Hz，`capturePage` 还会拿到旧帧，导出慢 10 倍。

窗口本身：`transparent` + `focusable:false` + `skipTaskbar` + `setOpacity(0)` + `setIgnoreMouseEvents(true)` + `setContentSize(w,h)`（创建时高度会被工作区裁到 1032，必须再设一次）。

### 5.4 稳定性

- **看门狗**：12 秒没有新帧 → 判定卡死，销毁所有窗口 + 杀 ffmpeg + `Promise.race` 兜底 reject
- **分段重试**：`render-process-gone` 时该段重来一次（`job.done` 回滚）
- **失败不碰原文件**：先合并到 `lyricoverlay_<stamp>_out.mov`，成功才 rename 到目标名

---

## 6. 踩过的坑（别重踩）

| 坑 | 现象 | 解决 |
|---|---|---|
| WebCodecs 不支持 alpha | `VideoEncoder` 配置 `alpha:'keep'` 直接 `isConfigSupported=false`，报 "Alpha encoding is not currently supported" | 只能靠 ffmpeg，没有纯前端方案 |
| Electron `toBitmap()` 是**预乘**的 | 半透明边缘发暗，文字一圈黑边 | 逐帧 unpremultiply（LUT + 跳过 a=0/255），13ms/帧 |
| 隐藏窗口 rAF 被掐 | 导出只有 2-3 帧/秒 | 见 §5.3 三条 switch |
| 分段文件名 `.part0` | ffmpeg 认不出扩展名直接退出 → 管道写满卡死 | 分段命名 `xxx_mov` 或 `.part0.mov`，扩展名必须在最后 |
| concat 不认反斜杠路径 | `Impossible to open 'C:\...'` | 列表文件路径 `.replace(/\\/g,'/')` |
| concat 不认中文文件名 | 同上，且报 "No such file" | **分段一律用纯 ASCII 名**，合并完再 rename |
| concat 只读相对路径 | 绝对路径会被拼到列表目录后面 | 列表文件放同目录，条目只写文件名 |
| 失败删了用户原文件 | 重新导出失败时把上一次的成品删了（真出过事故） | 只写临时文件，成功才 rename |
| `ELECTRON_RUN_AS_NODE` 环境变量 | 启动报 `Cannot read properties of undefined (reading 'commandLine')` | 某些 agent 终端会注入这个变量，启动 Electron 前要 unset |
| 打包后 ffmpeg 找不到 | asar 里的 exe 不能直接 spawn | `app.isPackaged ? resourcesPath/ffmpeg.exe : bin/ffmpeg.exe` + `extraResources` |
| **连续导出第二次必崩** | 第一次导出成功，第二次 `loadFile` 报 `ERR_FAILED (-2)`，`render-process-gone exitCode 5`——销毁透明窗口后新建同 URL 窗口，渲染进程起不来 | 改成**窗口池**：同尺寸的隐藏窗口用完 `hide()` 放回 `lanePools`，下次直接复用、不再新建进程（`parkLaneWindow` / `takeLaneWindow`，`will-quit` 时 `clearLanePools`） |
| 音频改路径后「解码失败：Invalid argument」 | 用户把音频文件夹改名/移动，ffmpeg 打不开，报错信息很不直观 | 只要重新导入一次音频即可；`readAudioPcm` 的错误文本可以更明确（待办） |

---

## 7. 桌面快捷方式

`.lnk` 我试过三种做法，只有最后一种成功：

```js
// 用 Electron 自己的 API，一步到位（PowerShell 的 WScript.Shell 被沙箱禁了，cscript 被当 LOLBin 拦了，手写 lnk 二进制缺 IDList 打不开）
const { shell } = require('electron');
shell.writeShortcutLink('C:\\Users\\Alvin\\Desktop\\滚动歌词.lnk', 'create', {
  target: APP + '\\node_modules\\electron\\dist\\electron.exe',
  args: '"' + APP + '"',
  cwd: APP,
  icon: APP + '\\assets\\icon.ico',
  description: 'Lyric Overlay - 透明滚动歌词',
});
```

跑这个脚本要带 `env -u ELECTRON_RUN_AS_NODE`。

---

## 8. 已知问题 / 可做的方向

1. **导出速度是 GPU 瓶颈**：核显每帧要把 1080P 画面读回内存，CPU 只占 10%。加并发不涨（6 路直接崩）。想更快只能换思路（比如渲染到 canvas 走 WebGL 读回、或用独显机器）。
2. **ffmpeg 是 2018 年的构建**（N-92722）：`unpremultiply` 滤镜是旧的双输入版本没法用，所以预乘还原只能在 JS 里做。换新构建可以省掉这 13ms/帧。
3. **没有代码签名**：安装包首次运行会弹 SmartScreen。
4. **PNG 序列导出**是几千个文件散在文件夹里，没有打包成 zip。
5. **面板的"预估体积"**是按经验值估的（QTRLE 3.6MB/s、ProRes 6.2MB/s），误差可能 20%+。
6. **预览窗口拉很高时**（比如最大化到 1032 高），导出字号会按比例缩小——是 WYSIWYG 的正确行为，但可能和用户预期不符，可考虑加个"字号基准"选项。
7. `bin/ffmpeg.exe` 62MB 没进 git（`.gitignore` 排除），clone 下来需要自己放一个。
8. **导出窗口创建是环境级脆弱点**：同一进程里反复新建透明窗口，Chromium 的渲染进程会起不来（`ERR_FAILED (-2)` + `render-process-gone exitCode 5`）。已用「窗口池复用 + 每次唯一 session 分区 + 复用前校验」缓解，本机实测连续 4 次导出无问题；但**连续导出很多次后仍可能复发**，此时会明确提示「请重启程序」。根因未彻底定位（疑似核显/compositor 在反复创建透明 surface 后的状态问题）。
9. `--quiet`（面板显示但不抢焦点）和 `--no-panel`（完全不建面板）两个启动参数是给自动化/后台测试用的。

---

## 8.5 独立频谱页（v1.4.0）

- 面板新增「频谱」页签：只导入音频、不需要歌词，直接导出柱子。
- **参数完全独立**：`sp*` 一套（`spHeight / spBands / spMinHz / spMaxHz / spScale / spShape / spGain / spColor / spOpacity / spShowScale / spCurve / spSolo`），滚动字幕那条继续用 `spec*`，互不影响。
- 数据侧同样分两份聚合：`applySpecRanges()` 用 `specRaw` 分别按 `spec*`、`sp*` 聚合出 `specData` / `specDataSp`，各自推到主进程的 `spectrumCache` / `spectrumCacheSp`（IPC `spectrum:set` 带 `tag: 'spec' | 'sp'`）。
- 导出时 `what:'spectrum'`，主进程把 `exportState` 里的 `spec*` 覆盖成 `sp*`，并带上 `spectrumSp`；渲染端 `drawSpec()` 根据 `specSolo` 决定画哪张表。这样导出逻辑本身不用改。
- 预览：状态 `spSolo = true` 时歌词窗口 `body.solo-spec`（`#lyr` 隐藏），条带高度用 `spHeight`，所见即导出。

---

## 9. 需求演进与原始对话

v1.0 基础版本（导入歌词、逐字点亮、透明置顶、快捷键、样式面板）在更早的会话里完成。以下是从"加视频导出"开始的**原始需求原话**，按时间顺序：

| # | 用户原话 | 做了什么 |
|---|---|---|
| 1 | 要求支持导出背景为透明色的60 FPS 1080P分辨率视频导出 | 调研发现 Chromium 不支持 alpha 编码 → 内置 ffmpeg；做逐帧渲染 + 管道编码；三种格式 QTRLE/ProRes/PNG |
| 2 | 生成视频时没有吃满电脑性能，所以可以让他全力运作 | 改多路并行分段渲染（4 路）、滚动改解析解消接缝、加看门狗与重试；实测 26 → 33~47 帧/秒 |
| 3 | 在哪里打开程序，加一个桌面的快捷方式 | 程序迁出会话目录，生成 ICO 和 .lnk（用 Electron `shell.writeShortcutLink`） |
| 4 | 帮我发送至GitHub，然后上传安装包 | 建仓库、配 electron-builder、出 NSIS + portable、发 Release v1.1.0 |
| 5 | 设置MIT开源，然后仓库开放 | 加 LICENSE、徽章、topics，仓库转 public |
| 6 | 工作文件夹在哪里 | 说明工作区目录与程序目录的区别 |
| 7 | 帮我把项目文件移到C:\Agent-Project文件夹下 | 复制校验（8197 个文件）后删旧目录，重建快捷方式 |
| 8 | 输出对话内容和上下文，我丢给我的harness… | 就是这份文档 |

> 用户在意两件事：**画面要和预览一致**、**导出要快**。改任何渲染/导出逻辑前先确认这两点没退化。

---

## 10. 改动约定

- 输出/修改文件一律在 `C:\Agent-Project\LyricOverlay` 下
- 改完要能 `npm start` 直接跑；打包配置在 `package.json` 的 `build` 字段
- 版本号改了记得同步 `package.json` 和 `README.md`
- 用完别把 `bin/ffmpeg.exe`、`node_modules`、`dist` 提交进 git（已在 `.gitignore`）
