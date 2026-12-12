/* ============================================================
   panel.js — 控制面板逻辑
   ============================================================ */
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.from(document.querySelectorAll(s));

  let state = null;
  let parsed = null;
  let rev = -1;
  let curIdx = -1;
  let dur = 0;

  const FMT = {
    fontSize: (v) => v + ' px',
    letterSpacing: (v) => (Math.round(v * 1000) / 1000).toFixed(3) + ' em',
    lineHeight: (v) => Number(v).toFixed(2),
    glow: (v) => Number(v).toFixed(2),
    stroke: (v) => Number(v).toFixed(2) + ' px',
    activeScale: (v) => Number(v).toFixed(2) + '×',
    anchorY: (v) => Math.round(v * 100) + '%',
    maxWidth: (v) => v + '%',
    dimOpacity: (v) => Number(v).toFixed(2),
    scrollSpeed: (v) => Number(v).toFixed(1),
    bgOpacity: (v) => Math.round(v * 100) + '%',
    volume: (v) => Math.round(Number(v) * 100) + '%',
    specGain: (v) => Number(v).toFixed(2) + '×',
    spGain: (v) => Number(v).toFixed(2) + '×',
    spHeight: (v) => Math.round(v) + ' px',
    spOpacity: (v) => Math.round(v * 100) + '%',
    spGain: (v) => Number(v).toFixed(2) + '×',
    spHeight: (v) => Math.round(v) + ' px',
    spOpacity: (v) => Math.round(v * 100) + '%',
  };

  const RESET_STYLE = {
    fontFamily: 'Microsoft YaHei UI',
    fontSize: 34,
    fontWeight: 700,
    letterSpacing: 0.04,
    lineHeight: 1.45,
    colorMain: '#ffffff',
    colorHl: '#ffffff',
    colorTrans: '#d8dce6',
    transOpacity: 0.8,
    glow: 1,
    stroke: 0,
    strokeColor: '#000000',
    align: 'center',
    activeScale: 1.4,
    anchorY: 0.5,
    maxWidth: 66,
    dimOpacity: 0.34,
    scrollSpeed: 8,
    bgMode: 'transparent',
    bgOpacity: 0.55,
  };

  /* ---------------- 补丁（合并 + 帧节流） ---------------- */
  let pending = {};
  let raf = 0;

  function patch(obj) {
    Object.assign(state, obj);
    Object.assign(pending, obj);
    refreshOutputs();
    if (!raf) raf = requestAnimationFrame(flush);
  }
  function flush() {
    raf = 0;
    const p = Object.assign({}, pending);
    pending = {};
    if (Object.keys(p).length) window.lo.patch(p);
  }

  /* ---------------- UI 同步 ---------------- */
  function refreshOutputs() {
    $$('[data-v]').forEach((el) => {
      const k = el.dataset.v;
      if (state && state[k] !== undefined && FMT[k]) el.textContent = FMT[k](state[k]);
    });
  }

  function syncUI(s) {
    const ae = document.activeElement;
    $$('[data-k]').forEach((el) => {
      const k = el.dataset.k;
      if (s[k] === undefined) return;
      if (el === ae) return;
      if (el.type === 'checkbox') el.checked = !!s[k];
      else if (String(el.value) !== String(s[k])) el.value = s[k];
    });
    $$('[data-hex]').forEach((el) => {
      const k = el.dataset.hex;
      if (s[k] !== undefined && el !== ae) el.value = String(s[k]).toUpperCase();
    });
    $$('[data-win]').forEach((el) => {
      if (el === ae) return;
      const w = s.win || {};
      const v = w[el.dataset.win];
      if (typeof v === 'number') el.value = Math.round(v);
    });
    refreshOutputs();
    syncSpec(s);
    $('#btnPlay').textContent = (window.__playing ? '❚❚ 暂停' : '▶ 播放');
  }

  function syncSpec(s) {
    const auto = !s.specColor || s.specColor === 'auto';
    $('#specColorAuto').checked = auto;
    const pick = $('#specColorPick');
    pick.disabled = auto;
    if (!auto) pick.value = s.specColor;

    const maxEl = $('[data-k="specMaxHz"]');
    if (maxEl && maxEl !== document.activeElement) maxEl.value = s.specMaxHz ? s.specMaxHz : '';

    const ai = s.audio ? (s.audioInfo || null) : null;
    window.__audioInfo = ai;
    let info;
    if (!s.audio) info = '音源 未加载（导入音频后频谱才会动）';
    else if (!ai) info = '音源 分析中…';
    else {
      const khz = (ai.sampleRate / 1000).toFixed(1);
      const ch = ai.channels === 1 ? '单声道' : ai.channels === 2 ? '立体声' : ai.channels + ' 声道';
      const fmtHz = (f) => (f < 1000 ? (f < 10 ? f.toFixed(1) : String(Math.round(f))) + ' Hz'
        : (f / 1000).toFixed(f < 10000 ? 1 : 0) + ' kHz');
      const range = (ai.lo != null && ai.hi) ? ` · ${fmtHz(ai.lo)}–${fmtHz(ai.hi)} ${ai.scale === 'linear' ? '线性' : '对数'}` : '';
      info = `音源 ${khz} kHz · ${ch} · ${fmtTime(ai.duration)}${range}`;
    }
    const infoEl = $('#audioInfo');
    if (infoEl) infoEl.textContent = info;
    const spEl = $('#spInfo');
    if (spEl) spEl.textContent = info;
    const clr = $('#spClear');
    if (clr) clr.disabled = !s.audio;

    if (!curveDrag) {
      const next = curveFromState(s);
      let diff = false;
      for (let i = 0; i < CURVE_N; i++) {
        if (Math.abs(next[i] - curveVals[i]) > 1e-4) { diff = true; break; }
      }
      if (diff) { curveVals = next; drawCurve(); }
    }
    const cr = $('#curveRange');
    if (cr) {
      cr.textContent = (ai && ai.lo != null && ai.hi)
        ? `${fmtHz(ai.lo)} ← 拖动曲线 → ${fmtHz(ai.hi)}`
        : '低频 ← 拖动曲线 → 高频';
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindControls() {
    $$('[data-k]').forEach((el) => {
      const k = el.dataset.k;
      const ev = (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'number') ? 'change' : 'input';
      el.addEventListener(ev, () => {
        let v;
        if (el.type === 'checkbox') v = el.checked;
        else if (el.type === 'number') v = el.value.trim() === '' ? 0 : parseFloat(el.value);
        else if (el.type === 'range') v = parseFloat(el.value);
        else v = el.value;
        patch({ [k]: v });
      });
    });

    $$('[data-hex]').forEach((el) => {
      const k = el.dataset.hex;
      const apply = () => {
        let v = el.value.trim();
        if (!v) return;
        if (v[0] !== '#') v = '#' + v;
        if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return;
        patch({ [k]: v.toLowerCase() });
        const c = $(`input[type=color][data-k="${k}"]`);
        if (c) c.value = v.length === 4
          ? '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3]
          : v.toLowerCase();
      };
      el.addEventListener('change', apply);
      el.addEventListener('blur', apply);
    });

    $('#palette').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-c]');
      if (!b) return;
      const c = b.dataset.c;
      patch({ colorHl: c, colorMain: c });
      const h1 = $('input[type=color][data-k="colorHl"]');
      const h2 = $('input[type=color][data-k="colorMain"]');
      if (h1) h1.value = c;
      if (h2) h2.value = c;
      $$('[data-hex]').forEach((el) => {
        if (el.dataset.hex === 'colorHl' || el.dataset.hex === 'colorMain') el.value = c.toUpperCase();
      });
    });

    // 频谱颜色
    $('#specColorAuto').addEventListener('change', (e) => {
      if (e.target.checked) patch({ specColor: 'auto' });
      else patch({ specColor: $('#specColorPick').value || '#ffffff' });
    });
    $('#specColorPick').addEventListener('input', (e) => {
      if ($('#specColorAuto').checked) return;
      patch({ specColor: e.target.value });
    });

    // 标签页
    $$('.tabs button').forEach((b) => {
      b.addEventListener('click', () => {
        $$('.tabs button').forEach((x) => x.classList.remove('on'));
        b.classList.add('on');
        $$('section').forEach((s) => s.classList.toggle('on', s.dataset.tab === b.dataset.tab));
        if (b.dataset.tab === 'style') setTimeout(drawCurve, 30);
      });
    });

    // 头部
    $('#btnToggleOverlay').addEventListener('click', () => window.lo.win('toggle'));
    $('#btnHidePanel').addEventListener('click', () => window.lo.win('hidePanel'));

    // 歌词
    $('#btnOpenLyrics').addEventListener('click', () => window.lo.openLyrics());
    $('#btnAudio').addEventListener('click', () => window.lo.openAudio());
    $('#btnPlay').addEventListener('click', () => window.lo.cmd({ type: 'toggle' }));
    $('#btnRestart').addEventListener('click', () => window.lo.cmd({ type: 'restart' }));

    $('#bar').addEventListener('click', (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      if (dur > 0) window.lo.cmd({ type: 'seek', t: ratio * dur });
    });

    $$('[data-offset]').forEach((b) => {
      b.addEventListener('click', () => {
        const v = Math.round((state.offset + parseFloat(b.dataset.offset)) * 100) / 100;
        patch({ offset: Math.max(-10, Math.min(10, v)) });
      });
    });
    $('#btnOffsetReset').addEventListener('click', () => patch({ offset: 0 }));

    // 粘贴
    $('#btnPaste').addEventListener('click', () => {
      $('#modal').classList.add('on');
      setTimeout(() => $('#pasteArea').focus(), 30);
    });
    $('#btnPasteCancel').addEventListener('click', () => $('#modal').classList.remove('on'));
    $('#btnPasteOk').addEventListener('click', () => {
      const text = $('#pasteArea').value.trim();
      if (!text) return;
      window.lo.setLyrics({ name: '粘贴的歌词', text });
      $('#modal').classList.remove('on');
      $('#pasteArea').value = '';
    });
    $('#modal').addEventListener('click', (e) => {
      if (e.target.id === 'modal') $('#modal').classList.remove('on');
    });

    // 导出
    $$('[data-export]').forEach((b) => {
      b.addEventListener('click', () => doExport(b.dataset.export));
    });

    // 窗口
    $('#btnCenter').addEventListener('click', () => window.lo.win('center'));
    $('#btnBottom').addEventListener('click', () => window.lo.win('bottom'));
    $('#btnApplyBounds').addEventListener('click', () => {
      const g = (k) => parseFloat($(`[data-win="${k}"]`).value);
      window.lo.win('bounds', { x: g('x'), y: g('y'), w: g('w'), h: g('h') });
    });
    $('#btnShowOverlay').addEventListener('click', () => window.lo.win('show'));
    $('#btnHideOverlay').addEventListener('click', () => window.lo.win('hide'));
    $('#btnQuit').addEventListener('click', () => window.lo.win('quit'));

    $('#btnResetStyle').addEventListener('click', () => {
      patch(RESET_STYLE);
      syncUI(Object.assign({}, state, RESET_STYLE));
    });

    // 面板拖放
    let depth = 0;
    window.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', (e) => { e.preventDefault(); depth = Math.max(0, depth - 1); });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      if (/^(audio|video)\//.test(f.type)) {
        const p = window.lo.getFilePath(f);
        if (p) window.lo.setAudio(p, f.name);
        return;
      }
      const rd = new FileReader();
      rd.onload = () => {
        let text;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(rd.result); }
        catch (err) { try { text = new TextDecoder('gbk').decode(rd.result); } catch (_) { text = new TextDecoder().decode(rd.result); } }
        window.lo.setLyrics({ name: f.name, text });
      };
      rd.readAsArrayBuffer(f);
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') $('#modal').classList.remove('on');
      if (e.ctrlKey && e.key.toLowerCase() === 'o') { e.preventDefault(); window.lo.openLyrics(); }
    });
  }

  /* ---------------- 歌词预览 ---------------- */
  function fmtTime(t) {
    t = Math.max(0, t);
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return m + ':' + String(s).padStart(2, '0');
  }

  function renderLyrics() {
    const listEl = $('#lyList');
    if (!state.lyrics) {
      parsed = null;
      $('#lyTitle').textContent = '未载入歌词';
      $('#lyInfo').textContent = '';
      $('#lyCount').textContent = '';
      listEl.innerHTML = '<div class="empty">载入歌词后在此预览</div>';
      return;
    }
    try {
      parsed = window.LyricParser.parse(state.lyrics.text);
    } catch (e) {
      listEl.innerHTML = '<div class="empty">解析失败</div>';
      return;
    }
    const names = { lrc: 'LRC', qrc: 'QRC', yrc: 'YRC', srt: 'SRT', ass: 'ASS', txt: 'TXT' };
    $('#lyTitle').textContent = state.lyrics.name || '歌词';
    $('#lyInfo').textContent = (names[parsed.format] || parsed.format.toUpperCase()) + ' · ' + parsed.lines.length + ' 行' +
      (parsed.unsynced ? ' · 无时间轴' : '');
    $('#lyCount').textContent = parsed.lines.length + ' 行';

    const frag = document.createDocumentFragment();
    const max = Math.min(parsed.lines.length, 1200);
    for (let i = 0; i < max; i++) {
      const l = parsed.lines[i];
      const row = document.createElement('div');
      row.className = 'lrow';
      row.dataset.i = i;
      const u = document.createElement('u');
      u.textContent = window.LyricParser.fmtLRC(l.t).slice(1, -1);
      const sp = document.createElement('span');
      sp.textContent = l.text;
      if (l.trans) {
        const tr = document.createElement('i');
        tr.textContent = '  ·  ' + l.trans;
        sp.appendChild(tr);
      }
      row.appendChild(u);
      row.appendChild(sp);
      row.addEventListener('click', () => {
        window.lo.cmd({ type: 'seek', t: l.t, play: true });
      });
      frag.appendChild(row);
    }
    listEl.innerHTML = '';
    listEl.appendChild(frag);
    curIdx = -1;
  }

  function highlight(t) {
    if (!parsed) return;
    let idx = -1;
    const ls = parsed.lines;
    let lo = 0, hi = ls.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (ls[mid].t <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (idx === curIdx) return;
    curIdx = idx;
    const listEl = $('#lyList');
    const prev = listEl.querySelector('.lrow.on');
    if (prev) prev.classList.remove('on');
    if (idx >= 0) {
      const row = listEl.querySelector(`.lrow[data-i="${idx}"]`);
      if (row) {
        row.classList.add('on');
        const rt = row.offsetTop, rh = row.offsetHeight;
        const st = listEl.scrollTop, sh = listEl.clientHeight;
        if (rt < st || rt + rh > st + sh - 8) {
          listEl.scrollTo({ top: Math.max(0, rt - sh / 2 + rh / 2), behavior: 'smooth' });
        }
      }
    }
  }

  /* ---------------- 导出 ---------------- */
  async function doExport(kind) {
    if (!state.lyrics) return;
    let pr = parsed;
    try { pr = window.LyricParser.parse(state.lyrics.text); } catch (e) { return; }
    const content = kind === 'lrc' ? window.LyricParser.toLRC(pr)
      : kind === 'srt' ? window.LyricParser.toSRT(pr)
        : window.LyricParser.toASS(pr);
    const base = (state.lyrics.name || 'lyrics').replace(/\.[^.]+$/, '');
    await window.lo.saveFile({ content, defaultName: base + '.' + kind, ext: kind });
  }

  /* ---------------- 频段灵敏度曲线 ---------------- */
  const CURVE_N = 24;
  const CV_MIN = 0.2;
  const CV_MAX = 3;
  const cvLogMin = Math.log(CV_MIN);
  const cvSpan = Math.log(CV_MAX) - cvLogMin;
  let curveVals = new Array(CURVE_N).fill(1);
  let curveDrag = false;
  let curveLastIdx = null;
  let curveRaf = 0;

  function curveY(v, H, pad) {
    return pad + (1 - (Math.log(v) - cvLogMin) / cvSpan) * (H - pad * 2);
  }

  function curveV(y, H, pad) {
    const t = 1 - Math.max(0, Math.min(1, (y - pad) / (H - pad * 2)));
    return Math.exp(cvLogMin + t * cvSpan);
  }

  function curveFromState(s) {
    const c = s && Array.isArray(s.specCurve) ? s.specCurve : null;
    const out = new Array(CURVE_N).fill(1);
    if (!c || c.length < 2) return out;
    for (let i = 0; i < CURVE_N; i++) {
      const p = (i / (CURVE_N - 1)) * (c.length - 1);
      const a = Math.floor(p);
      const b = Math.min(c.length - 1, a + 1);
      const t = p - a;
      const v = (Number(c[a]) || 1) * (1 - t) + (Number(c[b]) || 1) * t;
      out[i] = Math.max(CV_MIN, Math.min(CV_MAX, v));
    }
    return out;
  }

  function drawCurve() {
    const el = $('#specCurve');
    if (!el || !el.clientWidth) return;
    const W = el.clientWidth;
    const H = el.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(W * dpr);
    const bh = Math.round(H * dpr);
    if (el.width !== bw || el.height !== bh) { el.width = bw; el.height = bh; }
    const c = el.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, W, H);
    const pad = 8;

    c.strokeStyle = 'rgba(255,255,255,0.055)';
    c.lineWidth = 1;
    for (let i = 0; i <= 2; i++) {
      const y = pad + (H - pad * 2) * (i / 2);
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(W, y);
      c.stroke();
    }

    c.strokeStyle = 'rgba(157,140,255,0.3)';
    c.setLineDash([3, 3]);
    const y1 = curveY(1, H, pad);
    c.beginPath();
    c.moveTo(0, y1);
    c.lineTo(W, y1);
    c.stroke();
    c.setLineDash([]);

    c.beginPath();
    for (let i = 0; i < CURVE_N; i++) {
      const x = (i / (CURVE_N - 1)) * W;
      const y = curveY(curveVals[i], H, pad);
      if (i) c.lineTo(x, y);
      else c.moveTo(x, y);
    }
    c.strokeStyle = '#9d8cff';
    c.lineWidth = 2;
    c.lineJoin = 'round';
    c.stroke();

    c.lineTo(W, H);
    c.lineTo(0, H);
    c.closePath();
    c.fillStyle = 'rgba(157,140,255,0.12)';
    c.fill();
  }

  function curvePatch() {
    if (curveRaf) return;
    curveRaf = requestAnimationFrame(() => {
      curveRaf = 0;
      patch({ specCurve: curveVals.slice() });
    });
  }

  function bindCurve() {
    const el = $('#specCurve');
    if (!el) return;

    const applyPick = (idx, v) => {
      if (curveLastIdx !== null && Math.abs(idx - curveLastIdx) > 1) {
        const step = Math.sign(idx - curveLastIdx);
        for (let i = curveLastIdx + step; i !== idx; i += step) {
          const t = (i - curveLastIdx) / (idx - curveLastIdx);
          curveVals[i] = curveVals[curveLastIdx] * (1 - t) + v * t;
        }
      }
      curveVals[idx] = v;
      curveLastIdx = idx;
      drawCurve();
      curvePatch();
    };

    const pick = (e) => {
      const r = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      return {
        idx: Math.round(x * (CURVE_N - 1)),
        v: curveV(e.clientY - r.top, r.height, 8),
      };
    };

    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      curveDrag = true;
      curveLastIdx = null;
      const p = pick(e);
      applyPick(p.idx, p.v);
    });
    el.addEventListener('pointermove', (e) => {
      if (!curveDrag) return;
      const p = pick(e);
      applyPick(p.idx, p.v);
    });
    const stop = () => { curveDrag = false; curveLastIdx = null; };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);

    $('#btnCurveReset').addEventListener('click', () => {
      curveVals = new Array(CURVE_N).fill(1);
      drawCurve();
      patch({ specCurve: null });
    });
  }

  /* ---------------- 导出 ---------------- */
  let songDur = 0;
  let exporting = false;

  function fmtBytes(n) {
    if (!n || n < 1) return '—';
    if (n > 1024 * 1024 * 1024) return (n / 1073741824).toFixed(2) + ' GB';
    if (n > 1024 * 1024) return (n / 1048576).toFixed(0) + ' MB';
    return (n / 1024).toFixed(0) + ' KB';
  }

  function expOpts() {
    return {
      width: parseInt($('[data-exp="width"]').value, 10),
      fps: parseInt($('[data-exp="fps"]').value, 10),
      format: $('[data-exp="format"]').value,
      what: $('[data-exp="what"]').value,
      lanes: parseInt($('[data-exp="lanes"]').value, 10) || 0,
      transparent: $('[data-exp="transparent"]').checked,
    };
  }

  function refreshEstimate() {
    const o = expOpts();
    const ai = window.__audioInfo;
    const dur = (o.what === 'spectrum' && ai && ai.duration) ? ai.duration : (songDur || 0);
    const frames = Math.ceil(dur * o.fps);
    const k = Math.pow(o.width / 1920, 2) * (o.fps / 60);
    let bytes;
    if (o.format === 'png') bytes = frames * 240 * 1024 * k;
    else if (o.format === 'prores') bytes = dur * 6.2e6 * k;
    else bytes = dur * 3.6e6 * k;

    $('#expDuration').textContent = '时长 ' + (dur ? fmtTime(dur) : '—');
    $('#expFrames').textContent = (frames || '—') + ' 帧';
    $('#expSize').textContent = '约 ' + fmtBytes(bytes);
  }

  function setExpStatus(t) { $('#expStatus').textContent = t; }

  function setExpBusy(b) {
    $('#btnExport').disabled = b;
    $('#btnExportCancel').disabled = !b;
    $('#btnExport').textContent = b ? '导出中…' : '开始导出';
  }

  function bindExport() {
    $$('[data-exp]').forEach((el) => el.addEventListener('change', refreshEstimate));

    $('#btnExport').addEventListener('click', async () => {
      if (exporting) return;
      if (!state || !state.lyrics) { setExpStatus('请先导入歌词'); return; }
      exporting = true;
      setExpBusy(true);
      setExpStatus('准备渲染…');
      $('#expFill').style.width = '0%';
      $('#expPct').textContent = '';

      const r = await window.lo.exportStart(expOpts());
      exporting = false;
      if (r && r.canceled) { setExpStatus('已取消'); $('#expFill').style.width = '0%'; setExpBusy(false); }
      else if (r && r.ok) { setExpStatus('已导出：' + r.path); $('#expFill').style.width = '100%'; setExpBusy(false); }
      else { setExpStatus('失败：' + ((r && r.error) || '未知错误')); setExpBusy(false); }
    });

    $('#btnExportCancel').addEventListener('click', () => {
      setExpStatus('正在取消…');
      window.lo.exportCancel();
    });

    window.lo.onExportProgress((d) => {
      if (!d) return;
      mirrorSpecProgress(d);
      if (d.phase === 'start') {
        $('#expFill').style.width = '0%';
        $('#expPct').textContent = '';
        setExpStatus(`渲染 ${d.width}×${d.height} @ ${d.fps}fps · ${d.lanes || 1} 路并行…`);
        setExpBusy(true);
      } else if (d.phase === 'render') {
        const pct = d.total ? d.done / d.total : 0;
        $('#expFill').style.width = (pct * 100).toFixed(1) + '%';
        $('#expPct').textContent = Math.round(pct * 100) + '%';
        const sp = d.speed ? ' · ' + Math.round(d.speed) + ' 帧/秒' : '';
        const eta = d.eta > 1 ? ' · 剩余 ' + fmtTime(d.eta) : '';
        setExpStatus(`渲染中 ${d.done} / ${d.total} 帧${sp}${eta}`);
      } else if (d.phase === 'mux') {
        setExpStatus('正在合并分段…');
      } else if (d.phase === 'done') {
        $('#expFill').style.width = '100%';
        $('#expPct').textContent = '100%';
        setExpStatus('完成：' + d.path);
        setExpBusy(false);
        exporting = false;
      } else if (d.phase === 'error') {
        setExpStatus('失败：' + d.error);
        setExpBusy(false);
        exporting = false;
      } else if (d.phase === 'canceled') {
        setExpStatus('已取消');
        $('#expFill').style.width = '0%';
        $('#expPct').textContent = '';
        setExpBusy(false);
        exporting = false;
      }
    });

    refreshEstimate();
  }

  /* ---------------- 独立频谱页 ---------------- */
  function setSpStatus(t) {
    const el = $('#spStatus');
    if (el) el.textContent = t;
  }

  function setSpBusy(on) {
    const b = $('#btnSpecExport'), c = $('#btnSpecCancel');
    if (b) b.disabled = !!on;
    if (c) c.disabled = !on;
  }

  function mirrorSpecProgress(d) {
    const fill = $('#spFill'), pct = $('#spPct');
    if (!fill) return;
    if (d.phase === 'start') {
      fill.style.width = '0%';
      if (pct) pct.textContent = '';
      setSpStatus(`渲染 ${d.width}×${d.height} @ ${d.fps}fps · ${d.lanes || 1} 路并行…`);
      setSpBusy(true);
    } else if (d.phase === 'render') {
      const p = d.total ? d.done / d.total : 0;
      fill.style.width = (p * 100).toFixed(1) + '%';
      if (pct) pct.textContent = Math.round(p * 100) + '%';
      const sp = d.speed ? ' · ' + Math.round(d.speed) + ' 帧/秒' : '';
      const eta = d.eta > 1 ? ' · 剩余 ' + fmtTime(d.eta) : '';
      setSpStatus(`渲染中 ${d.done} / ${d.total} 帧${sp}${eta}`);
    } else if (d.phase === 'mux') {
      setSpStatus('正在合并分段…');
    } else if (d.phase === 'done') {
      fill.style.width = '100%';
      if (pct) pct.textContent = '100%';
      setSpStatus('完成：' + d.path);
      setSpBusy(false);
    } else if (d.phase === 'error') {
      setSpStatus('失败：' + d.error);
      setSpBusy(false);
    } else if (d.phase === 'canceled') {
      setSpStatus('已取消');
      fill.style.width = '0%';
      if (pct) pct.textContent = '';
      setSpBusy(false);
    }
  }

  function bindSpecPage() {
    const pick = $('#spPick');
    if (!pick) return;

    pick.addEventListener('click', () => window.lo.openAudio());
    $('#spClear').addEventListener('click', () => window.lo.patch({ audio: null, spSolo: false }));

    const dz = $('#spDrop');
    dz.addEventListener('click', () => window.lo.openAudio());
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => {
      e.preventDefault(); dz.classList.add('hot');
    }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => {
      e.preventDefault(); dz.classList.remove('hot');
    }));
    dz.addEventListener('drop', (e) => {
      const f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (!f) return;
      const p = window.lo.getFilePath(f);
      if (p) window.lo.setAudio(p, f.name);
      else setSpStatus('读取文件路径失败，请用「选择音频」按钮');
    });

    $('#btnSpecExport').addEventListener('click', async () => {
      setSpBusy(true);
      setSpStatus('准备中…');
      const r = await window.lo.exportStart({
        width: parseInt($('[data-sp="width"]').value, 10),
        fps: parseInt($('[data-sp="fps"]').value, 10),
        format: $('[data-sp="format"]').value,
        what: 'spectrum',
        lanes: 0,
      });
      if (r && r.ok) { setSpStatus('完成：' + (r.path || '')); setSpBusy(false); }
      else if (r && r.canceled) { setSpStatus('已取消'); setSpBusy(false); }
      else { setSpStatus('失败：' + ((r && r.error) || '未知错误')); setSpBusy(false); }
    });
    $('#btnSpecCancel').addEventListener('click', () => window.lo.exportCancel());
  }

  /* ---------------- 状态接入 ---------------- */
  function onState(s) {
    if (!s) return;
    const first = !state;
    state = s;
    if (first) {
      // 字体不在列表里时补一个自定义项
      const sel = $('#selFont');
      const has = Array.from(sel.options).some((o) => o.value === s.fontFamily);
      if (!has) {
        const o = document.createElement('option');
        o.value = s.fontFamily;
        o.textContent = s.fontFamily + '（自定义）';
        sel.appendChild(o);
      }
    }
    syncUI(s);
    if (!s.lyrics) {
      if (rev !== -1) { rev = -1; renderLyrics(); }
    } else if (s.lyrics.rev !== rev) {
      rev = s.lyrics.rev;
      renderLyrics();
    }
    $('#btnAudio').textContent = s.audio ? '换音频' : '音频';
    $('#btnAudio').title = s.audio ? s.audio.name : '载入音频用于对齐';
  }

  window.lo.onState(onState);

  window.lo.onTime((d) => {
    if (!d) return;
    window.__playing = d.playing;
    dur = d.dur || 0;
    if (d.dur && Math.abs(d.dur - songDur) > 0.4) { songDur = d.dur; refreshEstimate(); }
    const t = Math.max(0, d.t || 0);
    $('#fill').style.width = (dur > 0 ? Math.min(100, (t / dur) * 100) : 0) + '%';
    $('#tCur').textContent = fmtTime(t);
    $('#tDur').textContent = fmtTime(dur);
    $('#btnPlay').textContent = d.playing ? '❚❚ 暂停' : '▶ 播放';
    highlight(t + (state ? state.offset : 0));
  });

  window.lo.getState().then(onState);

  bindControls();
  bindExport();
  bindCurve();
  bindSpecPage();
})();
