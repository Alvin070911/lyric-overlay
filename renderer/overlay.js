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
      } else {
        hasAudio = false;
        au.removeAttribute('src');
        au.load();
      }
    }

    if (prev && prev.activeScale !== s.activeScale) measure();
    if (prev && (prev.fontFamily !== s.fontFamily || prev.fontSize !== s.fontSize ||
        prev.lineHeight !== s.lineHeight || prev.letterSpacing !== s.letterSpacing ||
        prev.fontWeight !== s.fontWeight || prev.maxWidth !== s.maxWidth ||
        prev.showTranslation !== s.showTranslation || prev.uiScale !== s.uiScale)) {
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

  function frame() {
    const nw = nowSec();
    const dt = Math.min(0.06, Math.max(0.001, nw - lastFrame));
    lastFrame = nw;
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
