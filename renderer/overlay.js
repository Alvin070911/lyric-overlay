/* ============================================================
   overlay.js — 滚动歌词渲染引擎
   ============================================================ */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const root = document.documentElement;

  const listEl = $('#list');
  const lyrEl = $('#lyr');
  const hintEl = $('#hint');
  const bgEl = $('#bg');
  const au = $('#au');
  const specEl = $('#spec');
  const specCtx = specEl.getContext('2d');

  let state = null;
  let parsed = null;
  let lines = [];          // 行数据（含 sp、ct）
  let els = [];            // 行 DOM
  let viewH = 0;
  let sy = 0;
  let jumpScroll = true;
  let lastIdx = -2;
  let lastLit = -1;
  let rev = -1;
  let audioKey = '';
  let hasAudio = false;
  let anyTrans = false;

  // 频谱
  let specData = null;        // 滚动字幕用（spec* 参数聚合）
  let specDataSp = null;      // 独立频谱页用（sp* 参数聚合，与字幕完全分开）
  let specRaw = null;         // 完整幅度谱，改区间时直接复用
  let specRangeKey = '';
  let specRangeKeySp = '';
  let specSolo = false;       // true = 只显示柱子（独立频谱预览/导出）
  let specColor = '#ffffff';
  let specAlpha = 0.9;
  let specDecay = 1;          // 暂停时衰减到 0
  let specGain = 1;           // 总灵敏度（画的时候乘，改它不用重算数据）
  let specShape = 'bottom';   // bottom | center | lr | both
  let specCurveArr = null;    // 分频段灵敏度曲线
  let specShowScale = false;
  let specK = 1;
  let specKey = '';
  let specBusy = false;

  // 导出模式：不跑实时时钟，由主进程逐帧驱动
  const EXPORT_MODE = /[?&]export=1/.test(location.search);

  /* ---------------- 时钟 ---------------- */
  let playing = false;
  let base = 0;
  let t0 = 0;
  const nowSec = () => performance.now() / 1000;

  function curT() {
    if (hasAudio && au.readyState > 0) {
      const d = au.currentTime;
      if (isFinite(d)) return d;
    }
    return playing ? base + (nowSec() - t0) : base;
  }

  function duration() {
    if (hasAudio && isFinite(au.duration) && au.duration > 0.2) return au.duration;
    let e = 0;
    for (const l of lines) e = Math.max(e, l.e || 0);
    return e > 0 ? e + 1.2 : 0;
  }

  function play() {
    if (playing) return;
    if (hasAudio) au.play().catch(() => {});
    else t0 = nowSec();
    playing = true;
    sendTime();
  }

  function pause() {
    if (!playing) return;
    if (!hasAudio) base = curT();
    au.pause();
    playing = false;
    sendTime();
  }

  function seek(v) {
    const dur = duration();
    v = Math.max(0, Math.min(dur > 0 ? dur : v, v));
    if (hasAudio) { try { au.currentTime = v; } catch (e) {} }
    base = v;
    t0 = nowSec();
    jumpScroll = true;
    lastIdx = -2;
    lastLit = -1;
    sendTime();
  }

  let lastReport = 0;
  function sendTime() {
    const now = performance.now();
    if (now - lastReport < 60) return;
    lastReport = now;
    try {
      window.lo.reportTime({ t: curT(), dur: duration(), playing });
    } catch (e) {}
  }

  /* ---------------- 样式 ---------------- */
  function hexToRgb(hex) {
    let h = String(hex || '#ffffff').replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    const n = parseInt(h, 16);
    if (!isFinite(n)) return { r: 255, g: 255, b: 255 };
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
  }
  const rgba = (hex, a) => {
    const c = hexToRgb(hex);
    return `rgba(${c.r},${c.g},${c.b},${Math.max(0, Math.min(1, a))})`;
  };

  function applyStyle(s) {
    const fam = /[,"]/.test(s.fontFamily) ? s.fontFamily : '"' + s.fontFamily + '"';
    // 导出时整体等比放大，让 1080P 画面里的大小和预览窗口里的观感一致
    const k = EXPORT_MODE && s.uiScale ? s.uiScale : 1;
    root.style.setProperty('--font', fam);
    root.style.setProperty('--fs', (s.fontSize * k) + 'px');
    root.style.setProperty('--fw', String(s.fontWeight));
    root.style.setProperty('--ls', s.letterSpacing + 'em');
    root.style.setProperty('--lh', String(s.lineHeight));
    root.style.setProperty('--scale', String(s.activeScale));
    root.style.setProperty('--maxw', s.maxWidth + '%');
    root.style.setProperty('--align', s.align);
    root.style.setProperty('--c-main', s.colorMain);
    root.style.setProperty('--c-main-dim', rgba(s.colorMain, 0.42));
    root.style.setProperty('--c-hl', s.colorHl);
    root.style.setProperty('--c-trans', rgba(s.colorTrans, s.transOpacity));
    root.style.setProperty('--stroke', (s.stroke * k) + 'px');
    root.style.setProperty('--stroke-c', s.strokeColor);
    root.style.setProperty('--dim', String(s.dimOpacity));

    const g = Math.max(0, s.glow);
    root.style.setProperty('--glow-1', rgba(s.colorHl, 0.55 * Math.min(1.4, g)));
    root.style.setProperty('--glow-2', rgba(s.colorHl, 0.3 * Math.min(1.4, g)));
    root.style.setProperty('--glow-r1', (8 * g * k).toFixed(1) + 'px');
    root.style.setProperty('--glow-r2', (26 * g * k).toFixed(1) + 'px');

    // 频谱条带：占底部一条，歌词区相应上移（没音频时不占位）
    // soloSpec = 只显示柱子：独立频谱页预览（用 sp* 参数）或导出柱子时
    const soloSpec = (EXPORT_MODE && s.exportWhat === 'spectrum') || (!EXPORT_MODE && !!s.specSolo);
    specSolo = soloSpec;
    // 独立频谱页用自己的 sp* 参数，跟滚动字幕的 spec* 完全分开
    const useSp = !EXPORT_MODE && !!s.specSolo;
    const SP = useSp ? {
      on: true, height: s.spHeight, bands: s.spBands, minHz: s.spMinHz, maxHz: s.spMaxHz,
      scale: s.spScale, shape: s.spShape, gain: s.spGain, color: s.spColor,
      opacity: s.spOpacity, showScale: s.spShowScale, curve: s.spCurve,
    } : {
      on: !!s.specOn, height: s.specHeight, bands: s.specBands, minHz: s.specMinHz, maxHz: s.specMaxHz,
      scale: s.specScale, shape: s.specShape, gain: s.specGain, color: s.specColor,
      opacity: s.specOpacity, showScale: s.specShowScale, curve: s.specCurve,
    };
    const hasSpecData = !!(s.audio || s.spectrum);
    const showSpec = soloSpec ? hasSpecData : (SP.on && (SP.height || 0) > 0 && hasSpecData);
    root.style.setProperty('--spec-h', (showSpec ? Math.max(8, Math.round((SP.height || 0) * k)) : 0) + 'px');
    document.body.classList.toggle('spec-on', showSpec);
    document.body.classList.toggle('solo-spec', soloSpec);
    specColor = (SP.color && SP.color !== 'auto') ? SP.color : s.colorHl;
    specAlpha = typeof SP.opacity === 'number' ? SP.opacity : 0.9;
    specShowScale = !!SP.showScale;
    specShape = ['center', 'lr', 'lrin', 'both', 'bothin'].indexOf(SP.shape) >= 0
      ? SP.shape : 'bottom';
    specK = k;
    const gv = Number(SP.gain);
    specGain = gv > 0 ? Math.max(0.2, Math.min(3, gv)) : 1;
    const scv = SP.curve;
    specCurveArr = (Array.isArray(scv) && scv.length > 1)
      ? scv.map((v) => { const n = Number(v); return n > 0 ? Math.max(0.2, Math.min(3, n)) : 1; })
      : null;
    applySpecRanges(s);

    // 行内边距：预留放大的余量，避免大字压到相邻行（em 相对 .ln 的 16px，所以这里只乘缩放系数）
    const pad = 0.34 + (s.activeScale - 1) * (s.lineHeight * 0.5 + 0.34);
    root.style.setProperty('--ln-pad', (pad * k).toFixed(3) + 'em');
    document.body.classList.toggle('no-trans', !s.showTranslation || !anyTrans);

    // 背景
    let bgc = 'transparent';
    if (s.bgMode === 'black') bgc = `rgba(0,0,0,${s.bgOpacity})`;
    else if (s.bgMode === 'white') bgc = `rgba(255,255,255,${s.bgOpacity})`;
    else if (s.bgMode === 'green') bgc = `rgba(0,177,64,${s.bgOpacity})`;
    else if (s.bgMode === 'custom') {
      const c = hexToRgb(s.bgColor);
      bgc = `rgba(${c.r},${c.g},${c.b},${s.bgOpacity})`;
    }
    bgEl.style.background = bgc;

    document.body.classList.toggle('editing', !s.lock && !s.clickThrough);
  }

  /* ---------------- 构建 ---------------- */
  function build(pr) {
    parsed = pr;
    lines = pr.lines || [];
    els = [];
    listEl.textContent = '';
    anyTrans = lines.some((l) => !!l.trans);
    document.body.classList.toggle('no-trans', !(state && state.showTranslation) || !anyTrans);

    // 副歌检测：重复出现的句子高亮更亮
    const count = new Map();
    for (const l of lines) {
      const k = l.text.replace(/\s/g, '');
      if (k.length >= 4) count.set(k, (count.get(k) || 0) + 1);
    }

    for (const l of lines) {
      const k = l.text.replace(/\s/g, '');
      l.hot = (count.get(k) || 0) >= 2;

      const d = document.createElement('div');
      d.className = 'ln' + (l.hot ? ' hot' : '');

      const tx = document.createElement('div');
      tx.className = 'tx';
      l.txEl = tx;

      l.sp = [];
      for (const ch of Array.from(l.text)) {
        const sp = document.createElement('span');
        sp.textContent = ch === ' ' ? '\u00a0' : ch;
        tx.appendChild(sp);
        l.sp.push(sp);
      }
      d.appendChild(tx);

      // 每行都留出译文位置，保证行距一致、放大后也不会压到下一行
      const tr = document.createElement('div');
      tr.className = 'trans';
      tr.textContent = l.trans || '';
      tx.appendChild(tr);
      l.transEl = tr;
      l.hasTrans = !!l.trans;

      d.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!state || state.clickThrough) return;
        seek(l.t + 0.02);
        play();
      });

      listEl.appendChild(d);
      els.push(d);
      l._lit = -1;
    }

    measure();
    jumpScroll = true;
    lastIdx = -2;
    lastLit = -1;
    sy = NaN;

    lyrEl.style.opacity = lines.length ? '1' : '0';
    hintEl.classList.toggle('hide', lines.length > 0);
  }

  function measure() {
    viewH = lyrEl.clientHeight || window.innerHeight;
    for (const d of els) d._c = d.offsetTop + d.offsetHeight / 2;
  }

  /* ---------------- 状态 ---------------- */
  function applyState(s) {
    const prev = state;
    state = s;
    applyStyle(s);

    // 音量（音频元素本身会记住，切歌后也保持）
    const vol = typeof s.volume === 'number' ? s.volume : 1;
    const v = Math.max(0, Math.min(1, vol));
    if (au.volume !== v) au.volume = v;

    if (s.lyrics && s.lyrics.rev !== rev) {
      rev = s.lyrics.rev;
      try {
        const pr = window.LyricParser.parse(s.lyrics.text, s.lyrics.hint || 'auto');
        build(pr);
        jumpScroll = true;
        lastIdx = -2;
      } catch (e) {
        console.error('parse failed', e);
      }
    } else if (!s.lyrics && rev !== -1) {
      rev = -1;
      parsed = null;
      lines = [];
      els = [];
      listEl.textContent = '';
      lyrEl.style.opacity = '0';
      hintEl.classList.remove('hide');
    }

    // 音频
    const akey = s.audio ? s.audio.url : '';
    if (akey !== audioKey) {
      audioKey = akey;
      if (akey) {
        hasAudio = true;
        au.src = akey;
        au.load();
        const want = prev && prev.audio && prev.audio.url === akey;
        if (!want) { base = 0; playing = false; }
        ensureSpectrum(akey);
      } else {
        hasAudio = false;
        au.removeAttribute('src');
        au.load();
        if (!EXPORT_MODE) { specData = null; specDataSp = null; specRaw = null; specKey = ''; specRangeKey = ''; specRangeKeySp = ''; }
      }
    }

    // 导出窗口直接用主进程发来的频谱表，不重新解码（放在音频分支之后，避免被清掉）
    if (EXPORT_MODE) {
      if (s.spectrum) specData = s.spectrum;
      if (s.spectrumSp) specDataSp = s.spectrumSp;
    }

    if (prev && prev.activeScale !== s.activeScale) measure();
    if (prev && (prev.fontFamily !== s.fontFamily || prev.fontSize !== s.fontSize ||
        prev.lineHeight !== s.lineHeight || prev.letterSpacing !== s.letterSpacing ||
        prev.fontWeight !== s.fontWeight || prev.maxWidth !== s.maxWidth ||
        prev.showTranslation !== s.showTranslation || prev.uiScale !== s.uiScale ||
        prev.specOn !== s.specOn || prev.specHeight !== s.specHeight ||
        !!prev.audio !== !!s.audio)) {
      clearTimeout(applyState._mt);
      applyState._mt = setTimeout(() => { measure(); jumpScroll = true; }, 60);
    }
  }

  /* ---------------- 渲染 ---------------- */
  let lastFrame = nowSec();

  function draw(t, snap, dt) {
    const s = state;
    if (!s || !lines.length) return;

    // 当前行
    let idx = -1;
    let lo = 0, hi = lines.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }

    if (idx !== lastIdx) {
      const prev = lastIdx >= 0 && lastIdx < lines.length ? lines[lastIdx] : null;
      if (prev && prev.sp) {
        for (const sp of prev.sp) sp.classList.remove('on');
        if (prev.transEl) prev.transEl.classList.remove('show');
        if (prev.txEl) prev.txEl.style.transform = '';
      }
      lastIdx = idx;
      lastLit = -1;
      jumpScroll = idx < 0 ? true : jumpScroll;

      const ctx = Math.max(1, s.contextLines);
      for (let i = 0; i < els.length; i++) {
        const d = Math.abs(i - idx);
        const on = i === idx;
        els[i].classList.toggle('act', on);
        if (!EXPORT_MODE) {
          // 实时模式：交给 CSS 过渡去淡入淡出
          const op = idx < 0
            ? Math.max(0.14, 0.5 - Math.max(0, i - 1) * 0.1)
            : (on ? 1 : Math.max(0.04, s.dimOpacity - (d - 1) * (s.dimFade || 0.06)));
          els[i].style.opacity = String(op);
        }
        const blur = on || d <= ctx ? 0 : Math.min(4, (d - ctx) * 1.1);
        els[i].style.filter = blur > 0 ? `blur(${blur}px)` : 'none';
      }
      if (idx >= 0) {
        const l = lines[idx];
        if (l.hasTrans && s.showTranslation) l.transEl.classList.add('show');
      }
    }

    // 逐字点亮
    if (idx >= 0) {
      const l = lines[idx];
      const ct = l.ct || [];
      let n = 0;
      while (n < ct.length && ct[n] <= t) n++;
      if (n !== l._lit) {
        l._lit = n;
        const nSp = l.sp.length;
        for (let i = 0; i < nSp; i++) {
          if (i < n) l.sp[i].classList.add('on');
          else l.sp[i].classList.remove('on');
        }
      }
    }

    // 导出模式：把放大和淡入淡出烘焙成时间的函数，保证逐帧确定
    if (EXPORT_MODE) {
      const FADE = 0.34;
      const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
      for (let i = 0; i < els.length; i++) {
        const l = lines[i];
        const dist = Math.abs(i - idx);
        const base = i === idx
          ? s.dimOpacity
          : (idx < 0 ? Math.max(0.14, 0.5 - Math.max(0, i - 1) * 0.1)
            : Math.max(0.04, s.dimOpacity - (dist - 1) * (s.dimFade || 0.06)));
        const fin = l.t <= t ? Math.min(1, (t - l.t) / FADE) : 0;
        const nextT = i + 1 < lines.length ? lines[i + 1].t : Infinity;
        const fout = nextT + FADE > t ? Math.min(1, (nextT + FADE - t) / FADE) : 0;
        const f = ease(fin) * ease(fout);
        els[i].style.opacity = String(base + (1 - base) * f);
        if (l.txEl && dist === 0) {
          const k = ease(Math.min(1, (t - l.t) / 0.42));
          l.txEl.style.transform = `scale(${(1 + (s.activeScale - 1) * k).toFixed(4)})`;
        }
      }
    }

    // 滚动
    if (EXPORT_MODE) {
      // 多进程分段渲染时，每段都要能独立算出正确位置：
      // 用解析解模拟「指数趋近」，结果与连续播放逐帧一致，不会出现接缝跳变
      sy = scrollAt(t, s);
    } else {
      const ai = idx >= 0 ? idx : 0;
      const anchor = els[ai] ? els[ai]._c : 0;
      const target = viewH * s.anchorY - anchor;
      if (snap || !isFinite(sy) || jumpScroll) {
        sy = target;
        jumpScroll = false;
      } else {
        sy += (target - sy) * (1 - Math.exp(-(dt || 0.016) * (s.scrollSpeed || 8)));
      }
    }
    listEl.style.transform = `translate3d(0,${sy.toFixed(2)}px,0)`;
    drawSpec(t);
  }

  function scrollAt(t, s) {
    const k = s.scrollSpeed || 8;
    const T = (i) => viewH * s.anchorY - (els[i] ? els[i]._c : 0);
    let cur = T(0);
    let syv = cur;
    let prevT = 0;
    for (let i = 1; i < lines.length; i++) {
      const st = lines[i].t;
      if (st > t) break;
      syv = cur + (syv - cur) * Math.exp(-k * (st - prevT));
      prevT = st;
      cur = T(i);
    }
    return cur + (syv - cur) * Math.exp(-k * (t - prevT));
  }

  /* ---------------- 底部频谱 ---------------- */
  const SPEC_BANDS = 64;
  const SPEC_FPS = 60;
  const SPEC_N = 2048;
  const SPEC_BINS = SPEC_N / 2;

  // 固定长度 2048 的 radix-2 FFT + 汉宁窗
  const specFFT = (() => {
    const N = SPEC_N, half = N >> 1;
    const rev = new Uint16Array(N);
    for (let i = 0; i < N; i++) {
      let x = i, r = 0;
      for (let b = 0; b < 11; b++) { r = (r << 1) | (x & 1); x >>= 1; }
      rev[i] = r;
    }
    const tw = new Float32Array(half * 2);
    for (let i = 0; i < half; i++) {
      tw[i * 2] = Math.cos((-2 * Math.PI * i) / N);
      tw[i * 2 + 1] = Math.sin((-2 * Math.PI * i) / N);
    }
    const win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N - 1));
    const re = new Float32Array(N);
    const im = new Float32Array(N);
    return function (pcm, center) {
      const start = center - half;
      const len = pcm.length;
      for (let i = 0; i < N; i++) {
        const s = start + i;
        const v = s >= 0 && s < len ? pcm[s] * win[i] : 0;
        re[rev[i]] = v;
        im[rev[i]] = 0;
      }
      for (let size = 2; size <= N; size <<= 1) {
        const h = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = 0, k = 0; j < h; j++, k += step) {
            const c = tw[k * 2], sn = tw[k * 2 + 1];
            const l = i + j, r = l + h;
            const tr = re[r] * c - im[r] * sn;
            const ti = re[r] * sn + im[r] * c;
            re[r] = re[l] - tr;
            im[r] = im[l] - ti;
            re[l] += tr;
            im[l] += ti;
          }
        }
      }
      return { re, im };
    };
  })();

  function ensureSpectrum(url) {
    if (EXPORT_MODE || specBusy || !url) return;
    if (specRaw && specRaw.key === url) {
      applySpecRanges(state);
      return;
    }
    specKey = url;
    specBusy = true;
    analyzeSpectrum(url)
      .then((t) => {
        if (!t || specKey !== url) return;
        specRaw = t;
        specRangeKey = '';
        applySpecRanges(state);
      })
      .catch((e) => console.warn('频谱分析失败：', e && e.message))
      .finally(() => { specBusy = false; });
  }

  async function analyzeSpectrum(url) {
    const info = await window.lo.audioPcm();     // {sampleRate, channels, duration, pcm}
    if (!info || !info.pcm || !info.pcm.length) throw new Error('没有音频数据');

    const sr = info.sampleRate;
    const pcm = info.pcm;
    const frames = Math.max(1, Math.floor(info.duration * SPEC_FPS));
    const hop = sr / SPEC_FPS;
    const bins = SPEC_BINS;

    // 每次 FFT 留下整条幅度谱，具体怎么分频段留给 buildBands 决定（改区间不用重新分析）
    const raw = new Float32Array(frames * bins);
    for (let fi = 0; fi < frames; fi++) {
      if (specKey !== url) return null;
      const { re, im } = specFFT(pcm, Math.round(fi * hop));
      const off = fi * bins;
      for (let k = 1; k < bins; k++) {
        raw[off + k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      }
      if ((fi & 63) === 0) await new Promise((r) => setTimeout(r, 0));
    }

    // 归一化基准取 92% 分位，避免个别爆音把整体压暗
    const sample = [];
    for (let i = 0; i < raw.length; i += 37) sample.push(raw[i]);
    sample.sort((a, b) => a - b);
    let base = sample[Math.floor(sample.length * 0.995)] || 0;
    if (!(base > 1e-6)) base = Math.max(1e-6, sample[sample.length - 1] || 1e-6);

    // 峰值可能远高于基准，留出 1–8 倍的余量用 16 位存，不再一刀切成 255
    const norm = Math.min(8, Math.max(1, (sample[sample.length - 1] || 0) / base));
    const mag = new Uint16Array(frames * bins);
    for (let i = 0; i < raw.length; i++) {
      let v = raw[i] / base / norm;
      if (v > 1) v = 1;
      mag[i] = Math.round(65535 * Math.pow(v, 0.8));
    }

    return {
      key: url,
      sampleRate: sr,
      channels: info.channels,
      duration: info.duration,
      fps: SPEC_FPS,
      frames,
      bins,
      mag,
      norm,
    };
  }

  // 按用户设定的区间、刻度和柱数，把幅度谱聚成 N 根柱子
  function buildBands(raw, minHz, maxHz, scale, bandCount) {
    const bands = Math.max(8, Math.min(192, Math.round(Number(bandCount)) || SPEC_BANDS));
    const nyq = raw.sampleRate / 2;
    const bins = raw.bins;
    let lo = Math.max(0, Math.min(nyq - 5, Number(minHz) || 0));
    let hi = Number(maxHz) > 0 ? Math.min(nyq, Number(maxHz)) : nyq;
    if (hi < lo + 5) hi = Math.min(nyq, lo + 5);
    if (scale !== 'linear' && lo < 1) lo = 1;   // 对数刻度在 0 处不成立

    const fAt = (r) => (scale === 'linear' ? lo + (hi - lo) * r : lo * Math.pow(hi / lo, r));
    const posOf = (f) => Math.max(0, Math.min(bins - 1, (f / nyq) * bins));   // 浮点 bin 位置

    const frames = raw.frames;
    const mag = raw.mag;
    const data = new Uint16Array(frames * bands);
    const decay = Math.exp(-1 / (0.13 * raw.fps));
    const prevRow = new Float32Array(bands);

    for (let fi = 0; fi < frames; fi++) {
      const off = fi * bands;
      const moff = fi * bins;
      for (let b = 0; b < bands; b++) {
        const pl = posOf(fAt(b / bands));
        const ph = posOf(fAt((b + 1) / bands));
        let v;
        if (ph - pl < 1) {
          // 柱子比频点还窄：在中心位置对相邻两个 bin 线性插值，
          // 否则多根柱子会共用同一个 bin，出现一段段重复的台阶
          const p = (pl + ph) / 2;
          const i0 = Math.min(bins - 1, Math.max(0, Math.floor(p)));
          const i1 = Math.min(bins - 1, i0 + 1);
          const t = p - Math.floor(p);
          v = (mag[moff + i0] * (1 - t) + mag[moff + i1] * t) / 65535;
        } else {
          // 覆盖多个频点时取峰值，保证画面有起伏（取平均会整体发闷）
          let m = 0;
          const s0 = Math.floor(pl);
          const s1 = Math.max(s0 + 1, Math.ceil(ph));
          for (let k = s0; k < s1; k++) {
            const val = mag[moff + k];
            if (val > m) m = val;
          }
          v = m / 65535;
        }
        if (fi > 0 && prevRow[b] * decay > v) v = prevRow[b] * decay;
        prevRow[b] = v;
        data[off + b] = Math.round(65535 * v);
      }
    }

    return {
      key: raw.key,
      sampleRate: raw.sampleRate,
      channels: raw.channels,
      duration: raw.duration,
      bands,
      fps: raw.fps,
      frames,
      data,
      lo,
      hi,
      scale,
      norm: raw.norm || 1,
    };
  }

  function pushSpectrum(tag, d) {
    if (!d) return;
    window.lo.setSpectrum({
      tag: tag || 'spec',
      key: d.key,
      sampleRate: d.sampleRate,
      channels: d.channels,
      duration: d.duration,
      bands: d.bands,
      fps: d.fps,
      frames: d.frames,
      lo: d.lo,
      hi: d.hi,
      scale: d.scale,
      norm: d.norm,
      data: d.data,
    });
  }

  // 区间/刻度/柱数变了就重新聚合（不重新解码和 FFT）
  // 两套参数各聚合一份：spec* 给滚动字幕，sp* 给独立频谱页
  function applySpecRanges(s) {
    if (EXPORT_MODE || !specRaw) return;

    const norm = (minHz, maxHz, scale, bands) => ({
      minHz: Number(minHz) || 0,
      maxHz: Number(maxHz) || 0,
      scale: scale === 'linear' ? 'linear' : 'log',
      bands: Math.max(8, Math.min(192, Math.round(Number(bands)) || SPEC_BANDS)),
    });

    const a = norm(s.specMinHz, s.specMaxHz, s.specScale, s.specBands);
    const ka = a.minHz + '|' + a.maxHz + '|' + a.scale + '|' + a.bands;
    if (ka !== specRangeKey) {
      specRangeKey = ka;
      specData = buildBands(specRaw, a.minHz, a.maxHz, a.scale, a.bands);
      pushSpectrum('spec', specData);
    }

    const b = norm(s.spMinHz, s.spMaxHz, s.spScale, s.spBands);
    const kb = b.minHz + '|' + b.maxHz + '|' + b.scale + '|' + b.bands;
    if (kb !== specRangeKeySp) {
      specRangeKeySp = kb;
      specDataSp = buildBands(specRaw, b.minHz, b.maxHz, b.scale, b.bands);
      pushSpectrum('sp', specDataSp);
    }
  }

  window.__specInfo = () => (specData ? {
    bands: specData.bands,
    frames: specData.frames,
    fps: specData.fps,
    rate: specData.sampleRate,
    lo: specData.lo,
    hi: specData.hi,
    sc: specData.scale,
    curve: specCurveArr ? specCurveArr.length : 0,
    cv0: specCurveArr ? specCurveArr[0] : null,
    cvN: specCurveArr ? specCurveArr[specCurveArr.length-1] : null,
    scale: specShowScale,
    k: specK,
    type: specData.data && specData.data.constructor && specData.data.constructor.name,
    len: specData.data && specData.data.length,
  } : null);

  function specRoundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    if (c.roundRect) { c.roundRect(x, y, w, h, rr); return; }
    c.moveTo(x + rr, y);
    c.arcTo(x + w, y, x + w, y + h, rr);
    c.arcTo(x + w, y + h, x, y + h, rr);
    c.arcTo(x, y + h, x, y, rr);
    c.arcTo(x, y, x + w, y, rr);
    c.closePath();
  }

  function drawSpec(t) {
    const W = specEl.clientWidth;
    const H = specEl.clientHeight;
    if (!W || !H) return;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(W * dpr), bh = Math.round(H * dpr);
    if (specEl.width !== bw || specEl.height !== bh) {
      specEl.width = bw;
      specEl.height = bh;
    }
    specCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    specCtx.clearRect(0, 0, W, H);
    const d = (specSolo && specDataSp) ? specDataSp : specData;
    if (!d || !d.data) return;

    const bands = d.bands;
    const frames = d.frames;
    let fi = Math.round(t * d.fps);
    if (!(fi >= 0)) fi = 0;
    if (fi > frames - 1) fi = frames - 1;

    const baseY = H - 2;
    const mirV = specShape === 'center' || specShape === 'both' || specShape === 'bothin';   // 上下镜像
    const mirH = specShape === 'lr' || specShape === 'lrin' || specShape === 'both' || specShape === 'bothin';   // 左右镜像
    const lowMid = specShape === 'lrin' || specShape === 'bothin';   // 低频在中间
    const centerY = H / 2;
    const maxH = mirV ? (H - 6) / 2 : H - 5;
    const slot = W / bands;
    const gap = Math.max(1, slot * 0.34);
    const w = Math.max(1, slot - gap);
    const off = fi * bands;
    const halfBar = (bands - 1) / 2;

    specCtx.globalAlpha = specAlpha;
    specCtx.fillStyle = specColor;
    // 软削波：超过膝点后平滑趋近 1，不会一排柱子齐齐顶到天花板
    const KNEE = 0.72;
    const span = 1 - KNEE;
    for (let i = 0; i < bands; i++) {
      // 左右镜像：低频在两侧（默认）或低频收在中间
      let src = i;
      if (mirH) {
        const dist = Math.abs(i - halfBar) / halfBar;   // 0 = 中间，1 = 两端
        src = Math.round((lowMid ? dist : 1 - dist) * (bands - 1));
      }
      let v = (d.data[off + src] / 65535) * specDecay * specGain;
      if (specCurveArr) {
        const p = (src / (bands - 1)) * (specCurveArr.length - 1);
        const ia = Math.floor(p);
        const ib = Math.min(specCurveArr.length - 1, ia + 1);
        const it = p - ia;
        v *= specCurveArr[ia] * (1 - it) + specCurveArr[ib] * it;
      }
      if (v > KNEE) v = KNEE + span * Math.tanh((v - KNEE) / span);
      const h = Math.max(1.2, v * maxH);
      const x = i * slot + gap / 2;
      specCtx.beginPath();
      if (mirV) specRoundRect(specCtx, x, centerY - h, w, h * 2, 2.5);
      else specRoundRect(specCtx, x, baseY - h, w, h, 2.5);
      specCtx.fill();
    }
    specCtx.globalAlpha = 1;

    if (specShowScale && d.sampleRate) {
      const loF = Number(d.lo) >= 0 ? Number(d.lo) : 20;
      const hiF = Number(d.hi) > 0 ? Number(d.hi) : d.sampleRate / 2;
      const fmt = (f) => (f < 1000
        ? (f < 10 ? f.toFixed(1) : String(Math.round(f))) + ' Hz'
        : (f / 1000).toFixed(f < 10000 ? 1 : 0) + ' kHz');
      const fs = Math.max(11, Math.min(22, Math.round(H * 0.08 * specK)));
      specCtx.font = `${fs}px "Microsoft YaHei UI", sans-serif`;
      specCtx.lineWidth = Math.max(2, Math.round(2.5 * specK));
      specCtx.strokeStyle = 'rgba(0,0,0,0.72)';
      specCtx.fillStyle = '#ffffff';
      specCtx.globalAlpha = Math.min(0.9, specAlpha);
      specCtx.textBaseline = 'bottom';
      const pad = Math.max(5, Math.round(7 * specK));
      const y = H - pad * 0.5;
      // 镜像时两端与中间各标一个（低频在中间就反过来标）
      const edgeF = mirH && lowMid ? hiF : loF;
      const ctrF = mirH && lowMid ? loF : hiF;
      specCtx.textAlign = 'left';
      specCtx.strokeText(fmt(edgeF), pad, y);
      specCtx.fillText(fmt(edgeF), pad, y);
      specCtx.textAlign = mirH ? 'center' : 'right';
      const hiX = mirH ? W / 2 : W - pad;
      specCtx.strokeText(fmt(ctrF), hiX, y);
      specCtx.fillText(fmt(ctrF), hiX, y);
      specCtx.globalAlpha = 1;
    }
  }

  function frame() {
    const nw = nowSec();
    const dt = Math.min(0.06, Math.max(0.001, nw - lastFrame));
    lastFrame = nw;
    // 暂停后频谱在 0.8 秒内衰减到平线
    specDecay = playing ? 1 : Math.max(0, specDecay - dt / 0.8);
    if (state) {
      draw(curT() + (state.offset || 0), false, dt);
      sendTime();
    }
    requestAnimationFrame(frame);
  }

  /* ---------------- 拖放 ---------------- */
  function decodeBuffer(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) {
      try { return new TextDecoder('gbk').decode(buf); }
      catch (_) { return new TextDecoder('utf-8').decode(buf); }
    }
  }

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    document.body.classList.add('dropping');
  });
  window.addEventListener('dragover', (e) => { e.preventDefault(); });
  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove('dropping');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dropping');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f) return;

    if (/^(audio|video)\//.test(f.type) || /\.(mp3|m4a|flac|wav|ogg|aac|opus)$/i.test(f.name)) {
      const p = window.lo.getFilePath(f);
      if (p) window.lo.setAudio(p, f.name);
      return;
    }
    const rd = new FileReader();
    rd.onload = () => {
      const text = decodeBuffer(rd.result);
      window.lo.setLyrics({ name: f.name, text });
    };
    rd.readAsArrayBuffer(f);
  });

  /* ---------------- 键盘（窗口聚焦时） ---------------- */
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
    else if (e.code === 'ArrowRight') seek(curT() + 5);
    else if (e.code === 'ArrowLeft') seek(curT() - 5);
  });

  window.addEventListener('resize', () => { measure(); jumpScroll = true; });

  /* ---------------- 启动 ---------------- */
  window.lo.onState(applyState);
  window.lo.onCmd((c) => {
    if (!c) return;
    if (c.type === 'play') play();
    else if (c.type === 'pause') pause();
    else if (c.type === 'toggle') { playing ? pause() : play(); }
    else if (c.type === 'seek') { seek(c.t); if (c.play) play(); }
    else if (c.type === 'restart') { seek(0); play(); }
  });

  window.lo.getState().then((s) => { if (s) applyState(s); });
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => { measure(); jumpScroll = true; });
  }

  if (EXPORT_MODE) {
    document.body.classList.add('exporting');
    let firstFrame = true;
    window.__exportFrame = (t, dt) => new Promise((res) => {
      if (!state || !lines.length) { res(false); return; }
      draw(t + (state.offset || 0), firstFrame, dt || 1 / 60);
      firstFrame = false;
      requestAnimationFrame(() => requestAnimationFrame(() => res(true)));
    });
    window.__exportInfo = () => ({
      duration: duration(),
      width: innerWidth,
      height: innerHeight,
      lines: lines.length,
    });
  } else {
    window.__duration = () => duration();
    requestAnimationFrame(frame);
  }
})();
