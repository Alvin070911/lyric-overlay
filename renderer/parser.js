/* ============================================================
   parser.js — 歌词 / 字幕 解析与导出
   支持：LRC（网易云、含翻译、增强逐字）、QRC、YRC、SRT、ASS/SSA、纯文本
   ============================================================ */
(function (root) {
  'use strict';

  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const chars = (s) => Array.from(s || '');

  function toSec(m, s, f) {
    let frac = 0;
    if (f) frac = parseInt(f, 10) / Math.pow(10, f.length);
    return (+m) * 60 + (+s) + frac;
  }

  /* ---------------- 时间格式化 ---------------- */
  function fmtLRC(t) {
    t = Math.max(0, t);
    const m = Math.floor(t / 60);
    const s = t - m * 60;
    return '[' + String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0') + ']';
  }
  function fmtSRT(t) {
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
    const s = Math.floor(t % 60), ms = Math.round((t - Math.floor(t)) * 1000);
    return [String(h).padStart(2, '0'), String(m).padStart(2, '0'), String(s).padStart(2, '0')].join(':') +
      ',' + String(ms).padStart(3, '0');
  }
  function fmtASS(t) {
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60);
    const s = t % 60;
    return h + ':' + String(m).padStart(2, '0') + ':' + s.toFixed(2).padStart(5, '0');
  }

  /* ---------------- LRC ---------------- */
  const RE_LRC_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
  const RE_META = /^\[(ti|ar|al|by|offset|length|re|ve|kana|language):(.*)\]$/i;
  const RE_WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

  function parseLRC(text) {
    const meta = {};
    const raw = [];
    const rows = text.split('\n');

    for (const row of rows) {
      let s = row.trim();
      if (!s) continue;

      const mm = s.match(RE_META);
      if (mm) { meta[mm[1].toLowerCase()] = mm[2].trim(); continue; }

      const times = [];
      RE_LRC_TAG.lastIndex = 0;
      let m, lastEnd = 0;
      while ((m = RE_LRC_TAG.exec(s)) && m.index === lastEnd) {
        times.push(toSec(m[1], m[2], m[3]));
        lastEnd = RE_LRC_TAG.lastIndex;
      }
      if (!times.length) continue;

      let body = s.slice(lastEnd).trim();

      // 增强 LRC 的逐字时间 <mm:ss.xx>
      let words = null;
      if (RE_WORD_TAG.test(body)) {
        RE_WORD_TAG.lastIndex = 0;
        const ws = [];
        let last = 0, tm, out = '';
        while ((tm = RE_WORD_TAG.exec(body))) {
          const seg = body.slice(last, tm.index);
          if (seg) { out += seg; ws.push({ text: seg, t: toSec(tm[1], tm[2], tm[3]) }); }
          last = RE_WORD_TAG.lastIndex;
        }
        const tail = body.slice(last);
        if (tail) { out += tail; if (ws.length) ws[ws.length - 1].text += tail; }
        if (ws.length) { words = ws; body = out; }
      }

      for (const t of times) raw.push({ t, text: body, words });
    }

    raw.sort((a, b) => a.t - b.t);

    // 同时间戳的下一行视为翻译
    const lines = [];
    for (const it of raw) {
      const prev = lines[lines.length - 1];
      if (prev && Math.abs(prev.t - it.t) < 0.08 && !prev.trans && it.text) {
        prev.trans = it.text;
        continue;
      }
      lines.push({ t: it.t, text: it.text, trans: '', words: it.words });
    }

    const kept = lines.filter((l) => l.text !== '');
    return { meta, lines: kept, format: 'lrc' };
  }

  /* ---------------- QRC / YRC（逐字） ---------------- */
  function unescapeXml(s) {
    return s
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d))
      .replace(/&amp;/g, '&');
  }

  function parseTimedWords(text, isQrc) {
    if (isQrc) {
      const m = text.match(/LyricContent\s*=\s*"([\s\S]*?)"\s*\/?>/);
      if (m) text = unescapeXml(m[1]);
    }
    const meta = {};
    const lines = [];
    const rows = text.replace(/\r/g, '').split('\n');

    for (const row of rows) {
      const s = row.trim();
      if (!s) continue;
      const mm = s.match(RE_META);
      if (mm) { meta[mm[1].toLowerCase()] = mm[2].trim(); continue; }

      const lm = s.match(/^\[(\d+),(\d+)\]([\s\S]*)$/);
      if (!lm) continue;

      const t = (+lm[1]) / 1000;
      const dur = (+lm[2]) / 1000;
      let rest = lm[3];

      const words = [];
      let out = '';
      let lastEnd = 0;
      const re = /([^()]*)\((\d+),(\d+)(?:,(-?\d+))?\)/g;
      let m2;
      while ((m2 = re.exec(rest))) {
        lastEnd = re.lastIndex;
        const wtext = m2[1];
        if (!wtext) continue;
        const off = (+m2[2]) / 1000;
        const wd = (+m2[3]) / 1000;
        // 有的实现给的是绝对时间，做个兜底判断
        const wt = off <= dur + 0.08 ? t + off : off;
        words.push({ text: wtext, t: wt, d: wd });
        out += wtext;
      }
      // 末尾没有时间标签的文字，接到最后一个词上
      const tail = rest.slice(lastEnd).trim();
      if (tail) {
        if (words.length) words[words.length - 1].text += tail;
        out += tail;
      }

      if (!out) {
        // 没有逐字标签，退化成整行
        out = rest.replace(/\(\d+,\d+(?:,-?\d+)?\)/g, '').trim();
        if (!out) continue;
        lines.push({ t, text: out, trans: '', e: t + dur });
        continue;
      }

      lines.push({ t, text: out, trans: '', words, e: t + dur });
    }

    return { meta, lines, format: isQrc ? 'qrc' : 'yrc' };
  }

  /* ---------------- SRT ---------------- */
  const RE_SRT_T = /(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/;

  function parseSRT(text) {
    const meta = {};
    const lines = [];
    const blocks = text.replace(/\r/g, '').split(/\n{2,}/);

    for (const b of blocks) {
      const rows = b.split('\n').filter((r) => r.trim() !== '');
      if (!rows.length) continue;
      let i = /^\d+$/.test(rows[0].trim()) ? 1 : 0;
      const row = rows[i];
      if (!row) continue;
      const tm = row.match(RE_SRT_T);
      if (!tm) continue;

      const t = (+tm[1]) * 3600 + (+tm[2]) * 60 + (+tm[3]) + parseInt(tm[4], 10) / 1000;
      const e = (+tm[5]) * 3600 + (+tm[6]) * 60 + (+tm[7]) + parseInt(tm[8], 10) / 1000;

      const body = rows.slice(i + 1).join('\n').trim();
      if (!body) continue;
      const parts = body.split('\n').map((p) => p.trim()).filter(Boolean);
      lines.push({ t, e, text: parts[0] || '', trans: parts.slice(1).join(' ') });
    }
    return { meta, lines, format: 'srt' };
  }

  /* ---------------- ASS / SSA ---------------- */
  function assTime(s) {
    const m = String(s).trim().match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (!m) return 0;
    return (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]);
  }

  function parseASS(text) {
    const meta = {};
    const lines = [];
    const rows = text.replace(/\r/g, '').split('\n');
    let inEvents = false;

    for (const row of rows) {
      const s = row.trim();
      if (/^\[Events\]/i.test(s)) { inEvents = true; continue; }
      if (/^\[.*\]$/.test(s)) { inEvents = false; continue; }
      if (!inEvents) {
        const m = s.match(/^(Title|Artist|Album|PlayResX)\s*:\s*(.+)$/i);
        if (m) meta[m[1].toLowerCase()] = m[2];
        continue;
      }
      const m = s.match(/^Dialogue\s*:\s*([\s\S]*)$/i);
      if (!m) continue;
      const f = m[1].split(',');
      if (f.length < 10) continue;
      const t = assTime(f[1]), e = assTime(f[2]);
      const raw = f.slice(9).join(',');
      let txt = raw.replace(/\{[^}]*\}/g, '')
        .replace(/\\[Nn]/g, '\n')
        .replace(/\\h/g, ' ')
        .trim();
      if (!txt) continue;
      const parts = txt.split('\n').map((p) => p.trim()).filter(Boolean);
      lines.push({ t, e, text: parts[0] || '', trans: parts.slice(1).join(' ') });
    }
    lines.sort((a, b) => a.t - b.t);
    return { meta, lines, format: 'ass' };
  }

  /* ---------------- 纯文本（无时间轴） ---------------- */
  function parsePlain(text) {
    const lines = [];
    const rows = text.replace(/\r/g, '').split('\n');
    for (const r of rows) {
      const s = r.trim();
      if (!s) continue;
      // 兼容 "00:12.95 歌词" / "00:12 歌词" 这种简易写法
      const m = s.match(/^[([]?(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?[)\]]?\s+(.+)$/);
      if (m) lines.push({ t: toSec(m[1], m[2], m[3]), text: m[4].trim(), trans: '' });
      else lines.push({ t: -1, text: s, trans: '' });
    }
    let unsynced = false;
    if (lines.length && lines.every((l) => l.t < 0)) {
      unsynced = true;
      lines.forEach((l, i) => { l.t = i * 3.2; });
    }
    return { meta: {}, lines, format: 'txt', unsynced };
  }

  /* ---------------- 结束时间 / 逐字时间 ---------------- */
  function buildCharTimes(l) {
    const cs = chars(l.text);
    const n = cs.length;
    if (!n) return [];
    const ts = new Array(n).fill(0);

    if (l.words && l.words.length) {
      let ci = 0;
      for (const w of l.words) {
        const wc = chars(w.text).length;
        const wd = w.d || 0;
        for (let k = 0; k < wc && ci < n; k++, ci++) {
          ts[ci] = (w.t || l.t) + (wc > 1 ? (wd * k) / wc : 0);
        }
      }
      let last = ci > 0 ? ts[ci - 1] : l.t;
      for (let k = ci; k < n; k++) ts[k] = last + (k - ci) * 0.06;
      return ts;
    }

    const dur = Math.max(0.35, (l.e || l.t + 2) - l.t);
    for (let k = 0; k < n; k++) ts[k] = l.t + (dur * k) / n;
    return ts;
  }

  function finalize(lines) {
    const list = lines.slice().sort((a, b) => a.t - b.t);

    for (let i = 0; i < list.length; i++) {
      const l = list[i];
      const next = list[i + 1];

      // 逐字时间补齐 d
      if (l.words && l.words.length) {
        for (let k = 0; k < l.words.length; k++) {
          const w = l.words[k];
          if (!w.d) {
            const nx = l.words[k + 1];
            w.d = nx ? Math.max(0.08, nx.t - w.t) : Math.max(0.12, (l.e || w.t + 0.4) - w.t);
          }
        }
      }

      if (!l.e || l.e <= l.t + 0.1) {
        const n = chars(l.text).length;
        if (l.words && l.words.length) {
          const w = l.words[l.words.length - 1];
          l.e = w.t + (w.d || 0.4);
        } else {
          const est = clamp(n * 0.2 + 0.6, 1.3, 6.5);
          if (next) l.e = Math.min(next.t - 0.06, l.t + Math.max(est, 7));
          else l.e = l.t + est;
        }
      }
      if (next && l.e > next.t - 0.05) l.e = Math.max(l.t + 0.3, next.t - 0.05);
      if (l.e < l.t + 0.5) l.e = l.t + 0.5;

      l.ct = buildCharTimes(l);
      l.n = chars(l.text).length;
    }
    return list;
  }

  /* ---------------- 入口 ---------------- */
  function shiftLines(lines, off) {
    for (const l of lines) {
      l.t = Math.max(0, l.t + off);
      l.e = Math.max(l.t + 0.3, l.e + off);
      if (l.words) for (const w of l.words) w.t = Math.max(0, w.t + off);
      l.ct = buildCharTimes(l);
    }
  }

  function detect(text) {
    const head = text.slice(0, 4000);
    if (/LyricContent\s*=\s*"/.test(text) || /<QrcInfos/i.test(text)) return 'qrc';
    if (/\[Events\]/i.test(text) || /^\s*Dialogue\s*:/im.test(text) || /\[Script Info\]/i.test(text)) return 'ass';
    if (/-->/.test(text) && RE_SRT_T.test(text)) return 'srt';
    if (/\[\d{1,4},\d{1,5}\]/.test(text)) return 'yrc';
    if (/\[(\d{1,3}):(\d{1,2})(?:[.:]\d{1,3})?\]/.test(text)) return 'lrc';
    return 'txt';
  }

  function parse(text, hint) {
    const src = String(text || '').replace(/^\uFEFF/, '');
    const fmt = hint && hint !== 'auto' ? hint : detect(src);
    let res;
    if (fmt === 'qrc') res = parseTimedWords(src, true);
    else if (fmt === 'yrc') res = parseTimedWords(src, false);
    else if (fmt === 'srt') res = parseSRT(src);
    else if (fmt === 'ass') res = parseASS(src);
    else if (fmt === 'lrc') res = parseLRC(src);
    else res = parsePlain(src);

    if (!res.lines || !res.lines.length) {
      // 兜底再试一次 LRC 解析
      const alt = parseLRC(src);
      if (alt.lines.length) res = alt;
    }
    res.lines = finalize(res.lines);
    res.offset = parseFloat(res.meta.offset || 0) / 1000 || 0;
    // LRC 的 [offset:] 单位是毫秒，正值表示整体延后
    if (res.offset) shiftLines(res.lines, res.offset);
    return res;
  }

  /* ---------------- 导出 ---------------- */
  function toLRC(parsed) {
    const m = parsed.meta || {};
    const head = [];
    if (m.ti) head.push('[ti:' + m.ti + ']');
    if (m.ar) head.push('[ar:' + m.ar + ']');
    if (m.al) head.push('[al:' + m.al + ']');
    head.push('[by:LyricOverlay]');
    head.push('[offset:0]');
    const body = parsed.lines.map((l) => {
      let s = fmtLRC(l.t) + l.text;
      if (l.trans) s += '\n' + fmtLRC(l.t) + l.trans;
      return s;
    });
    return head.join('\n') + '\n' + body.join('\n') + '\n';
  }

  function toSRT(parsed) {
    return parsed.lines.map((l, i) => {
      const txt = l.text + (l.trans ? '\n' + l.trans : '');
      return (i + 1) + '\n' + fmtSRT(l.t) + ' --> ' + fmtSRT(Math.max(l.t + 0.6, l.e)) + '\n' + txt + '\n';
    }).join('\n');
  }

  function toASS(parsed) {
    const head = [
      '[Script Info]',
      'Title: LyricOverlay Export',
      'ScriptType: v4.00+',
      'PlayResX: 1920',
      'PlayResY: 1080',
      'WrapStyle: 0',
      'ScaledBorderAndShadow: yes',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Default,Microsoft YaHei,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,2,1,2,60,60,60,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ];
    const body = parsed.lines.map((l) => {
      const txt = (l.text + (l.trans ? '\\N' + l.trans : '')).replace(/\n/g, '\\N');
      return 'Dialogue: 0,' + fmtASS(l.t) + ',' + fmtASS(Math.max(l.t + 0.6, l.e)) + ',Default,,0,0,0,,' + txt;
    });
    return head.join('\n') + '\n' + body.join('\n') + '\n';
  }

  function toTXT(parsed) {
    return parsed.lines.map((l) => fmtLRC(l.t) + l.text + (l.trans ? '  /  ' + l.trans : '')).join('\n') + '\n';
  }

  const API = {
    parse, detect, finalize,
    toLRC, toSRT, toASS, toTXT,
    fmtLRC, fmtSRT, fmtASS,
  };

  root.LyricParser = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
