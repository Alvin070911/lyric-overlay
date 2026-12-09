# 滚动歌词 Lyric Overlay

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-lightgrey.svg)](../../releases)

Windows 上的**透明背景滚动歌词**工具。逐字点亮、当前行放大发光、平滑滚动，可以叠在任何画面上，也可以导出带 Alpha 通道的透明视频。

> 纯本地运行，不联网、不上传任何内容。

## 效果

- 逐字点亮：唱到哪个字哪个字变亮并发光
- 当前行放大（默认 1.4×），其余行按距离递减透明度并模糊
- 列表跟随平滑滚动，上下边缘渐隐
- 副歌自动识别（重复出现的句子发光更强）

## 导入格式

| 格式 | 说明 |
|---|---|
| LRC | 网易云 / QQ 音乐标准歌词，同时间戳的翻译行会自动合并成副标题；支持 `[offset:]`、增强型逐字 LRC |
| QRC / YRC | 逐字歌词，点亮精度最高 |
| SRT / ASS / SSA | 任意字幕文件 |
| TXT | 纯文本，自动按 3.2 秒一行分配时间轴 |

三种导入方式：面板按钮、把文件拖到歌词窗口、粘贴文本。编码自动识别 UTF-8 / GBK。

## 导出

支持导出 **带 Alpha 通道（透明背景）的视频**：

| 格式 | 特点 | 1080p60 体积 |
|---|---|---|
| QTRLE `.mov` | 无损带 Alpha，纯文字画面压缩率极高，默认 | 约 220 MB/分钟 |
| ProRes 4444 `.mov` | 剪辑软件通用标准 | 约 350 MB/分钟 |
| PNG 序列 | 每帧一张透明 PNG，兼容一切 | 每帧约 0.2 MB |

分辨率可选 720P / 1080P / 1440P / 4K，帧率 30 / 60，默认 **1920×1080 / 60 FPS**。
导出按 CPU 核心数自动分多路并行渲染（默认 4 路），i7-12650H 上约 **33–47 帧/秒**。

> 如果导入剪辑软件后文字边缘发灰，把素材的 **Alpha 解释改成「直通 / Straight」**。

## 快捷键

| 快捷键 | 功能 |
|---|---|
| `Ctrl+Alt+L` | 显示 / 隐藏控制面板 |
| `Ctrl+Alt+P` | 播放 / 暂停 |
| `Ctrl+Alt+C` | 鼠标穿透 |
| `Ctrl+Alt+O` | 导入歌词 |
| `Ctrl+Alt+H` | 显示 / 隐藏歌词窗口 |
| `Ctrl+Alt+↑ / ↓` | 字号 ±2 |

## 开发运行

```bash
npm install
npm start
```

导出功能依赖 `bin/ffmpeg.exe`（未入库，体积较大）。可以从 [Release 页](../../releases) 下载安装包，或自行下载 ffmpeg（含 `qtrle` / `prores_ks` 编码器即可）放到 `bin/ffmpeg.exe`。

## 打包

```bash
npm run dist
```

产物在 `dist/`：NSIS 安装包 + 免安装版。

## 技术栈

Electron 33 + 原生 JS，无框架。歌词渲染用 DOM + CSS（逐字 span + transform/opacity/blur），视频导出用隐藏窗口逐帧渲染 → `capturePage()` → 还原预乘 Alpha → 管道喂给 ffmpeg 编码。

## License

[MIT](LICENSE) © 2026 Alvin070911

可以自由使用、修改、分发，包括商业用途，保留版权声明即可。
