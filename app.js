/* =========================================================================
 *  水印工具 —— 纯前端图片加水印
 *  所有图像处理都在浏览器本地完成，图片不会上传到任何服务器
 * ========================================================================= */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const rad = (deg) => (deg * Math.PI) / 180;

  const FONTS = {
    sans: '"PingFang SC","Microsoft YaHei","Helvetica Neue",Helvetica,Arial,sans-serif',
    hei: '"Heiti SC","SimHei","PingFang SC","Microsoft YaHei",sans-serif',
    serif: '"Songti SC","SimSun","STSong",Georgia,serif',
    kai: '"Kaiti SC","STKaiti","KaiTi",serif',
    mono: '"SF Mono","Menlo","Consolas","Courier New",monospace',
  };

  const PREVIEW_MAX = 1500;   // 预览最长边像素（导出仍为原始分辨率）
  const STORAGE_KEY = 'wm-site-settings-v1';

  const DEFAULTS = {
    type: 'text',
    text: '© 2026 版权所有',
    font: 'sans',
    fontSize: 5,
    color: '#ffffff',
    bold: false,
    italic: false,
    shadow: true,
    badge: false,
    logoScale: 15,
    opacity: 40,
    rotation: 0,
    margin: 3,
    posPreset: 'br',
    nx: null,
    ny: null,
    tile: false,
    spacingX: 40,
    spacingY: 40,
    resistLayers: 1,
    resistJitter: 35,
    seed: '',
    fingerprint: false,
    format: 'image/png',
    quality: 92,
    outWidth: '',
  };

  const state = {
    files: [],       // { id, file, url, img, name }
    activeId: null,
    logo: null,      // { img, url, name }
    settings: { ...DEFAULTS },
    zoom: 'fit',     // 'fit' | 0.25 | 0.5 | 1 | 2
    uid: 0,
  };

  /* ---------------------------------------------------------------- utils */

  let toastTimer = null;
  function toast(msg, isErr = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('err', !!isErr);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  function setStatus(text, busy = false) {
    const el = $('#statusText');
    el.textContent = text;
    el.classList.toggle('busy', busy);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = src;
    });
  }

  function formatBytes(n) {
    if (!n && n !== 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function extFor(mime) {
    return mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png';
  }

  /* ------------------------------------------------- 哈希与确定性随机数 */

  function fnv1a32(str) {
    let h = 0x811c9dc5;
    const bytes = new TextEncoder().encode(str);
    for (let i = 0; i < bytes.length; i++) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h >>> 0;
  }

  function fnv1a64(str) {
    const bytes = new TextEncoder().encode(str);
    let h = 0xcbf29ce484222325n;
    const prime = 0x100000001b3n;
    const mask = 0xffffffffffffffffn;
    for (let i = 0; i < bytes.length; i++) {
      h ^= BigInt(bytes[i]);
      h = (h * prime) & mask;
    }
    return h;
  }

  /** 确定性伪随机数：同样的种子必然得到同样的序列 */
  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function randomSeed() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const rand = mulberry32((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
    let s = 'WM-';
    for (let i = 0; i < 6; i++) s += abc[Math.floor(rand() * abc.length)];
    return s;
  }

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        Object.assign(state.settings, s);
        // 旧版本只有一个间距参数，迁移为横纵两个
        if (s.spacing != null && s.spacingX == null) {
          state.settings.spacingX = s.spacing;
          state.settings.spacingY = s.spacing;
        }
      }
    } catch (_) { /* 忽略存储异常 */ }
  }

  let saveTimer = null;
  function saveSettings() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
      } catch (_) { /* 忽略存储异常 */ }
    }, 250);
  }

  /* ------------------------------------------------------- 水印元素构建 */

  /**
   * 把水印（文字或 Logo）绘制到离屏 canvas，返回 { canvas, w, h }
   * 尺寸均以相对量表示，因此在任意分辨率下缩放比例一致。
   */
  function buildWatermark(W, H) {
    const s = state.settings;

    if (s.type === 'logo') {
      if (!state.logo) return null;
      const img = state.logo.img;
      const w = Math.max(1, Math.round((s.logoScale / 100) * W));
      const h = Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      return { canvas: cv, w, h };
    }

    const text = (s.text || '').trim();
    if (!text) return null;

    const fontPx = Math.max(6, (s.fontSize / 100) * W);
    const family = FONTS[s.font] || FONTS.sans;
    const weight = s.bold ? '700' : '400';

    const meas = document.createElement('canvas').getContext('2d');
    meas.font = `${s.italic ? 'italic ' : ''}${weight} ${fontPx}px ${family}`;
    const m = meas.measureText(text);
    const ascent = m.actualBoundingBoxAscent ?? fontPx * 0.8;
    const descent = m.actualBoundingBoxDescent ?? fontPx * 0.25;
    const textW = Math.max(1, Math.ceil(m.width));
    const textH = Math.max(1, Math.ceil(ascent + descent));

    const padX = s.badge ? fontPx * 0.42 : fontPx * 0.12;
    const padY = s.badge ? fontPx * 0.28 : fontPx * 0.12;
    const extraShadow = s.shadow ? fontPx * 0.25 : 0;

    const w = Math.ceil(textW + padX * 2 + extraShadow);
    const h = Math.ceil(textH + padY * 2 + extraShadow);

    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    ctx.font = `${s.italic ? 'italic ' : ''}${weight} ${fontPx}px ${family}`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';

    const tx = padX + extraShadow / 2;
    const ty = padY + extraShadow / 2 + ascent;

    if (s.badge) {
      const r = Math.min(w, h) * 0.16;
      ctx.fillStyle = 'rgba(0,0,0,.32)';
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') ctx.roundRect(0, 0, w, h, r);
      else ctx.rect(0, 0, w, h);
      ctx.fill();
    }

    if (s.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,.45)';
      ctx.shadowBlur = fontPx * 0.18;
      ctx.shadowOffsetY = fontPx * 0.06;
    }
    ctx.fillStyle = s.color;
    ctx.fillText(text, tx, ty);
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    return { canvas: cv, w, h };
  }

  /* ------------------------------------------------------------ 位置计算 */

  // 九宫格预设：键为 "列+行"，值为 [列, 行]，列 l/c/r，行 t/m/b
  const POS_MAP = {
    tl: ['l', 't'], tc: ['c', 't'], tr: ['r', 't'],
    ml: ['l', 'm'], mc: ['c', 'm'], mr: ['r', 'm'],
    bl: ['l', 'b'], bc: ['c', 'b'], br: ['r', 'b'],
  };

  function computePos(wmW, wmH, W, H) {
    const s = state.settings;

    if (s.posPreset && s.posPreset !== 'custom' && s.nx == null) {
      const [col, row] = POS_MAP[s.posPreset] || ['c', 'm'];
      const mx = (s.margin / 100) * W;
      const my = (s.margin / 100) * H;
      const xs = { l: mx, c: (W - wmW) / 2, r: W - wmW - mx };
      const ys = { t: my, m: (H - wmH) / 2, b: H - wmH - my };
      return { x: xs[col], y: ys[row] };
    }

    const nx = s.nx == null ? 0.5 : s.nx;
    const ny = s.ny == null ? 0.5 : s.ny;
    return { x: nx * W - wmW / 2, y: ny * H - wmH / 2 };
  }

  /* --------------------------------------------------- 抗移除：扰动与叠加 */

  /**
   * 同一水印的多层叠加，每层带确定性随机扰动（预览与导出完全一致）。
   * 扰动量相对「水印自身尺寸」计算，这样文字长短不同也能保持一致的观感。
   * 第 1 层保持原位全不透明，后续层是更淡、更偏的「回声」，擦除时必须连整片一起清。
   */
  function layerJitter(i, wmW, wmH) {
    const s = state.settings;
    const j = s.resistJitter / 100;
    // 第 1 层严格落在用户选定的位置上，保证「位置」控件始终有效
    if (i === 0) return { dx: 0, dy: 0, rot: 0, scale: 1, alpha: 1 };
    const rand = mulberry32(fnv1a32(s.seed + '|' + s.type + '|' + (s.type === 'logo' ? 'logo' : s.text) + '|' + i));
    return {
      dx: (rand() - 0.5) * 2 * j * 0.9 * wmW,   // 相对水印宽度的横向偏移
      dy: (rand() - 0.5) * 2 * j * 0.9 * wmH,   // 相对水印高度的纵向偏移
      rot: (rand() - 0.5) * 2 * j * 16,         // 角度扰动
      scale: 1 + (rand() - 0.5) * 2 * j * 0.16,  // 缩放扰动
      alpha: (1 - j * 0.45) * (0.6 + rand() * 0.3),
    };
  }

  /* -------------------------------------------------------------- 渲染 */

  function renderWatermark(ctx, img, W, H, bg) {
    const s = state.settings;
    ctx.clearRect(0, 0, W, H);
    if (bg) {
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.drawImage(img, 0, 0, W, H);

    const wm = buildWatermark(W, H);
    if (!wm) return;

    const layers = Math.max(1, Math.min(6, s.resistLayers | 0));
    for (let li = 0; li < layers; li++) {
      const j = layerJitter(li, wm.w, wm.h);
      ctx.save();
      ctx.globalAlpha = clamp((s.opacity / 100) * j.alpha, 0, 1);

      if (s.tile) {
        const gapX = wm.w * (s.spacingX / 100);
        const gapY = wm.h * (s.spacingY / 100);
        const stepX = Math.max(1, wm.w + gapX);
        const stepY = Math.max(1, wm.h + gapY);
        const R = Math.hypot(W, H) / 2 + Math.max(stepX, stepY);

        ctx.translate(W / 2, H / 2);
        ctx.rotate(rad(s.rotation + j.rot));
        for (let y = -R; y <= R; y += stepY) {
          for (let x = -R; x <= R; x += stepX) {
            ctx.drawImage(wm.canvas, x - wm.w / 2, y - wm.h / 2, wm.w, wm.h);
          }
        }
      } else {
        const { x, y } = computePos(wm.w, wm.h, W, H);
        const w2 = wm.w * j.scale;
        const h2 = wm.h * j.scale;
        ctx.translate(x + wm.w / 2 + j.dx, y + wm.h / 2 + j.dy);
        ctx.rotate(rad(s.rotation + j.rot));
        ctx.drawImage(wm.canvas, -w2 / 2, -h2 / 2, w2, h2);
      }
      ctx.restore();
    }
  }

  /* --------------------------------------------------- 隐形指纹（LSB） */

  const FP_REPEAT = 32;  // 每个 bit 最多重复写入的次数，用于容忍局部擦除
  const FP_BITS = 64;

  /** 根据图片大小自适应重复次数：图越大，副本越多 */
  function fpRepeat(total) {
    return clamp(Math.floor(total / FP_BITS), 8, FP_REPEAT);
  }

  /** 指纹身份 = 水印内容 + 种子 */
  function watermarkIdentity() {
    const s = state.settings;
    const basis = s.type === 'logo'
      ? (state.logo ? state.logo.name : 'logo')
      : (s.text || '');
    return basis + '|' + s.seed;
  }

  function fingerprintHex() {
    return fnv1a64(watermarkIdentity()).toString(16).padStart(16, '0');
  }

  function fingerprintBits() {
    const h = fnv1a64(watermarkIdentity());
    const bits = [];
    for (let i = FP_BITS - 1; i >= 0; i--) bits.push(Number((h >> BigInt(i)) & 1n));
    return bits;
  }

  /**
   * 指纹写入的像素位置：嵌入与检测必须用同一套规则。
   * 同一 bit 的各个副本被尽量拉开距离（k*64+b 交错），
   * 这样擦掉画面的一小块区域，最多破坏少数副本，多数表决仍能还原。
   */
  function fingerprintPositions(total) {
    const repeat = fpRepeat(total);
    const needed = FP_BITS * repeat;
    if (total < needed) return null;
    const stride = Math.floor(total / needed);
    const start = fnv1a32(state.settings.seed + '|fp') % total;
    const pos = new Int32Array(needed);
    for (let k = 0; k < repeat; k++) {
      for (let b = 0; b < FP_BITS; b++) {
        pos[k * FP_BITS + b] = (start + (k * FP_BITS + b) * stride) % total;
      }
    }
    return pos;
  }

  /**
   * 把指纹写进 PNG 的像素最低位。
   * 只写不透明像素：透明像素的 RGB 在解码时可能被预乘还原破坏。
   */
  function embedFingerprint(canvas) {
    const W = canvas.width, H = canvas.height;
    const pos = fingerprintPositions(W * H);
    if (!pos) return { ok: false, reason: '图片像素过少，无法承载指纹' };
    const ctx = canvas.getContext('2d');
    const img = ctx.getImageData(0, 0, W, H);
    const d = img.data;
    const bits = fingerprintBits();
    const repeat = fpRepeat(W * H);
    let written = 0;
    for (let b = 0; b < FP_BITS; b++) {
      for (let k = 0; k < repeat; k++) {
        const idx = pos[k * FP_BITS + b];
        const o = idx * 4;
        if (d[o + 3] < 250) continue;
        if (bits[b]) d[o] |= 1; else d[o] &= 0xfe;
        written++;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { ok: true, written };
  }

  /** 从图片里读回指纹，并与当前设置（文字/种子）比对 */
  function detectFingerprint(canvas) {
    const W = canvas.width, H = canvas.height;
    const pos = fingerprintPositions(W * H);
    if (!pos) return { ok: false, reason: '图片像素过少' };
    const d = canvas.getContext('2d').getImageData(0, 0, W, H).data;
    const expected = fingerprintBits();
    const repeat = fpRepeat(W * H);
    let value = 0n, compared = 0, agree = 0;
    for (let b = 0; b < FP_BITS; b++) {
      let ones = 0, n = 0;
      for (let k = 0; k < repeat; k++) {
        const idx = pos[k * FP_BITS + b];
        const o = idx * 4;
        if (d[o + 3] < 250) continue;
        n++;
        ones += d[o] & 1;
      }
      if (!n) continue;
      const bit = ones * 2 >= n ? 1 : 0;
      value = (value << 1n) | BigInt(bit);
      compared++;
      if (bit === expected[b]) agree++;
    }
    if (!compared) return { ok: false, reason: '没有读到可用的指纹位' };
    const hex = value.toString(16).padStart(16, '0');
    // 允许少量 bit 被局部擦除破坏（随机碰对的概率约 2^-56，可忽略）
    const match = compared >= 32 && agree >= compared - 4;
    return { ok: true, hex, compared, agree, match, expected: fingerprintHex() };
  }

  /** 计算导出尺寸 */
  function exportSize(img) {
    const w = state.settings.outWidth;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!w || Number(w) <= 0) return { w: iw, h: ih };
    const nw = Math.round(Number(w));
    return { w: nw, h: Math.round((nw * ih) / iw) };
  }

  /** 导出背景色：JPEG 不支持透明，需要铺一层白底 */
  function exportBg() {
    return state.settings.format === 'image/jpeg' ? '#ffffff' : null;
  }

  function renderToCanvas(img, W, H) {
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    renderWatermark(ctx, img, W, H, exportBg());
    return cv;
  }

  function canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('导出失败'))),
        mime,
        mime === 'image/png' ? undefined : quality
      );
    });
  }

  /* ----------------------------------------------------------- 预览刷新 */

  let renderToken = 0;
  function refreshPreview() {
    const file = activeFile();
    const cv = $('#preview');
    const empty = $('#emptyState');
    const hint = $('#logoHint');

    if (!file) {
      cv.hidden = true;
      empty.hidden = false;
      hint.hidden = true;
      $('#stageTitle').textContent = '未选择图片';
      $('#stageMeta').textContent = '';
      $('#downloadOne').disabled = true;
      $('#downloadAll').disabled = state.files.length === 0;
      return;
    }

    hint.hidden = !(state.settings.type === 'logo' && !state.logo);

    const img = file.img;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    const scale = Math.min(1, PREVIEW_MAX / Math.max(iw, ih));
    const pw = Math.max(1, Math.round(iw * scale));
    const ph = Math.max(1, Math.round(ih * scale));

    cv.width = pw; cv.height = ph;
    cv.hidden = false;
    empty.hidden = true;

    const token = ++renderToken;
    const ctx = cv.getContext('2d');
    renderWatermark(ctx, img, pw, ph, exportBg());
    if (token !== renderToken) return;

    const s = state.settings;
    $('#stageTitle').textContent = file.name;
    const bits = [`${iw} × ${ih}`];
    if (s.outWidth) {
      const e = exportSize(img);
      bits.push(`输出 ${e.w} × ${e.h}`);
    }
    bits.push(`${s.type === 'text' ? '文字水印' : '图片水印'}`);
    if (s.tile) bits.push('平铺');
    $('#stageMeta').textContent = bits.join(' · ');
    $('#downloadOne').disabled = false;
    $('#downloadAll').disabled = state.files.length === 0;
    $('#fpHex').textContent = fingerprintHex();
    fitCanvas();
  }

  /** 让画布按缩放模式适配可视区域 */
  function fitCanvas() {
    const cv = $('#preview');
    const file = activeFile();
    if (!file || cv.hidden) return;
    const wrap = $('#canvasWrap');
    const availW = Math.max(80, wrap.clientWidth - 44);
    const availH = Math.max(80, wrap.clientHeight - 44);
    const iw = file.img.naturalWidth;
    const ih = file.img.naturalHeight;

    let factor;
    if (state.zoom === 'fit') {
      factor = Math.min(availW / iw, availH / ih);
    } else {
      factor = Number(state.zoom) || 1;
    }
    factor = Math.max(0.02, factor);
    cv.style.width = Math.max(1, Math.round(iw * factor)) + 'px';
    cv.style.height = Math.max(1, Math.round(ih * factor)) + 'px';
  }

  function activeFile() {
    return state.files.find((f) => f.id === state.activeId) || null;
  }

  async function setLogo(file) {
    try {
      const url = URL.createObjectURL(file);
      const img = await loadImage(url);
      if (state.logo) URL.revokeObjectURL(state.logo.url);
      state.logo = { img, url, name: file.name };
      $('#logoLabel').textContent = file.name;
      toast('Logo 已载入');
      refreshPreview();
    } catch (_) {
      toast('Logo 读取失败', true);
    }
  }

  /* ----------------------------------------------------------- 文件管理 */

  async function addFiles(fileList) {
    const imgs = Array.from(fileList).filter((f) => f && f.type.startsWith('image/'));
    if (!imgs.length) {
      toast('未识别到图片文件', true);
      return;
    }
    let failed = 0;
    for (const file of imgs) {
      try {
        const url = URL.createObjectURL(file);
        const img = await loadImage(url);
        state.files.push({ id: ++state.uid, file, url, img, name: file.name });
      } catch (_) {
        failed++;
      }
    }
    if (!state.activeId && state.files.length) state.activeId = state.files[0].id;
    renderFileList();
    refreshPreview();
    if (failed) toast(`${failed} 个文件读取失败`, true);
    else toast(`已添加 ${imgs.length} 张图片`);
  }

  function removeFile(id) {
    const idx = state.files.findIndex((f) => f.id === id);
    if (idx === -1) return;
    URL.revokeObjectURL(state.files[idx].url);
    state.files.splice(idx, 1);
    if (state.activeId === id) {
      state.activeId = state.files.length ? state.files[Math.min(idx, state.files.length - 1)].id : null;
    }
    renderFileList();
    refreshPreview();
  }

  function renderFileList() {
    const wrap = $('#fileList');
    wrap.innerHTML = '';
    wrap.hidden = state.files.length === 0;
    state.files.forEach((f) => {
      const item = document.createElement('div');
      item.className = 'file-item' + (f.id === state.activeId ? ' is-active' : '');
      item.dataset.id = f.id;

      const thumb = document.createElement('img');
      thumb.className = 'file-thumb';
      thumb.src = f.url;
      thumb.alt = f.name;

      const meta = document.createElement('div');
      meta.className = 'file-meta';
      const nm = document.createElement('div');
      nm.className = 'file-name';
      nm.textContent = f.name;
      nm.title = f.name;
      const sz = document.createElement('div');
      sz.className = 'file-size';
      sz.textContent = `${f.img.naturalWidth} × ${f.img.naturalHeight} · ${formatBytes(f.file.size)}`;
      meta.append(nm, sz);

      const del = document.createElement('button');
      del.className = 'file-del';
      del.type = 'button';
      del.textContent = '×';
      del.title = '移除';
      del.addEventListener('click', (ev) => {
        ev.stopPropagation();
        removeFile(f.id);
      });

      item.append(thumb, meta, del);
      item.addEventListener('click', () => {
        state.activeId = f.id;
        renderFileList();
        refreshPreview();
      });
      wrap.appendChild(item);
    });
  }

  /* --------------------------------------------------------------- 导出 */

  /**
   * 保存导出的文件。
   * 桌面 App（WKWebView）里走原生保存桥，保证 blob 一定落盘；
   * 普通浏览器里用 <a download>。
   */
  async function downloadBlob(blob, filename) {
    const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.watermarkSave;
    if (bridge) {
      try {
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let bin = '';
        const CH = 0x8000;
        for (let i = 0; i < bytes.length; i += CH) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
        }
        bridge.postMessage({ name: filename, data: btoa(bin) });
        return;
      } catch (_) {
        // 桥失败则回退到 <a download>
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  /* ------------------------------------------------- 桌面版：拖动窗口 */

  /**
   * 桌面 App 的窗口是全屏 WebView，系统标题栏的拖动区被完全盖住，
   * 拖不动。这里让顶栏按下时通知原生，由原生接管并移动窗口。
   * 网页版没有这个桥，不做任何事。
   */
  function initWindowDrag() {
    const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.watermarkDrag;
    if (!bridge) return;
    const bar = $('.topbar');
    if (!bar) return;

    let dragging = false;

    bar.addEventListener('mousedown', (e) => {
      // 左键、且点在顶栏的空白处（不是按钮/链接）才启动拖动
      if (e.button !== 0) return;
      if (e.target.closest('button, a, input, select')) return;
      dragging = true;
      bridge.postMessage({ action: 'start' });
      // 阻止 WebView 自己的拖拽（会选中文字/拖动图片），也避免后续事件被页面吞掉
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      bridge.postMessage({ action: 'move' });
      e.preventDefault();
    });

    const finish = () => {
      if (!dragging) return;
      dragging = false;
      bridge.postMessage({ action: 'end' });
    };
    window.addEventListener('mouseup', finish);
    window.addEventListener('blur', finish);
  }

  /* ------------------------------------------------- 桌面版：跳转下载位置 */

  let lastSavedPath = '';

  /**
   * 原生保存成功后回调（由 desktop/main.swift 调用）。
   * 显示「在访达中显示」按钮，点击后让原生在访达中定位该文件。
   */
  function onNativeSaved(name, path) {
    lastSavedPath = path || '';
    const btn = $('#revealSaved');
    const label = $('#revealSavedLabel');
    label.textContent = '在访达中显示 ' + name;
    btn.hidden = false;
  }

  function revealInFinder() {
    if (!lastSavedPath) return;
    const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.watermarkReveal;
    if (!bridge) {
      toast('当前环境不支持跳转', true);
      return;
    }
    bridge.postMessage({ path: lastSavedPath });
  }

  function outputName(original, idx, total) {
    const base = original.replace(/\.[^.]+$/, '');
    const suffix = total > 1 ? `_${idx + 1}` : '';
    return `${base}_watermarked${suffix}.${extFor(state.settings.format)}`;
  }

  async function exportOne() {
    const f = activeFile();
    if (!f) return;
    setStatus('正在导出…', true);
    $('#downloadOne').disabled = true;
    try {
      const size = exportSize(f.img);
      const cv = renderToCanvas(f.img, size.w, size.h);
      const fp = applyFingerprint(cv);
      const blob = await canvasToBlob(cv, state.settings.format, state.settings.quality / 100);
      await downloadBlob(blob, outputName(f.name, state.files.indexOf(f), 1));
      toast(fp ? '已导出并开始下载 · ' + fp : '已导出并开始下载');
    } catch (e) {
      toast('导出失败：' + e.message, true);
    } finally {
      setStatus('就绪');
      $('#downloadOne').disabled = false;
    }
  }

  /** 导出时写入隐形指纹，返回提示文案（null 表示没写） */
  function applyFingerprint(canvas) {
    if (!state.settings.fingerprint) return null;
    if (state.settings.format !== 'image/png') {
      return '⚠️ ' + state.settings.format.replace('image/', '').toUpperCase() + ' 的压缩会破坏隐形指纹，请改用 PNG 导出';
    }
    const r = embedFingerprint(canvas);
    return r.ok ? '已嵌入隐形指纹 ' + fingerprintHex() : '⚠️ ' + r.reason;
  }

  async function exportAll() {
    if (!state.files.length) return;
    const btn = $('#downloadAll');
    btn.disabled = true;
    setStatus('正在批量处理…', true);
    try {
      const entries = [];
      let fp = null;
      for (let i = 0; i < state.files.length; i++) {
        const f = state.files[i];
        setStatus(`正在处理 ${i + 1}/${state.files.length}…`, true);
        const size = exportSize(f.img);
        const cv = renderToCanvas(f.img, size.w, size.h);
        fp = applyFingerprint(cv);
        const blob = await canvasToBlob(cv, state.settings.format, state.settings.quality / 100);
        entries.push({ name: outputName(f.name, i, state.files.length), data: new Uint8Array(await blob.arrayBuffer()) });
      }
      const zip = makeZip(entries);
      const stamp = new Date().toISOString().slice(0, 10);
      await downloadBlob(zip, `watermarked_${stamp}.zip`);
      toast(fp ? `已打包 ${entries.length} 张图片 · ${fp}` : `已打包 ${entries.length} 张图片`);
    } catch (e) {
      toast('批量导出失败：' + e.message, true);
    } finally {
      setStatus('就绪');
      btn.disabled = false;
    }
  }

  /* --------------------------------------------------- 极简 ZIP（store） */

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function makeZip(entries) {
    const enc = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    const dosTime = 0;
    const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 8;

    for (const e of entries) {
      const nameBytes = enc.encode(e.name);
      const crc = crc32(e.data);

      const lh = new Uint8Array(30);
      const lv = new DataView(lh.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);   // UTF-8 文件名
      lv.setUint16(8, 0, true);        // 存储方式
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, e.data.length, true);
      lv.setUint32(22, e.data.length, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      parts.push(lh, nameBytes, e.data);

      const cd = new Uint8Array(46);
      const cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, e.data.length, true);
      cv.setUint32(24, e.data.length, true);
      cv.setUint16(28, nameBytes.length, true);   // 文件名长度
      cv.setUint16(30, 0, true);                  // 扩展字段长度
      cv.setUint16(32, 0, true);                  // 注释长度
      cv.setUint16(34, 0, true);                  // 起始磁盘号
      cv.setUint16(36, 0, true);                  // 内部属性
      cv.setUint32(38, 0, true);                  // 外部属性
      cv.setUint32(42, offset, true);             // 本地头偏移
      central.push(cd, nameBytes);

      offset += lh.length + nameBytes.length + e.data.length;
    }

    let cdSize = 0;
    for (const c of central) cdSize += c.length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
  }

  /* ----------------------------------------------------------- 画布拖拽 */

  function setupCanvasDrag() {
    const cv = $('#preview');
    let dragging = false;

    const posFromEvent = (ev) => {
      const rect = cv.getBoundingClientRect();
      const sx = cv.width / rect.width;
      const sy = cv.height / rect.height;
      const px = (ev.clientX - rect.left) * sx;
      const py = (ev.clientY - rect.top) * sy;

      const wm = buildWatermark(cv.width, cv.height);
      if (!wm) return null;
      const s = state.settings;
      const mx = (s.margin / 100) * cv.width;
      const my = (s.margin / 100) * cv.height;
      const nx = clamp((px - wm.w / 2) / Math.max(1, cv.width - wm.w), 0, 1);
      const ny = clamp((py - wm.h / 2) / Math.max(1, cv.height - wm.h), 0, 1);
      return { nx, ny, wm };
    };

    cv.addEventListener('pointerdown', (ev) => {
      if (state.settings.tile) return;
      const p = posFromEvent(ev);
      if (!p) return;
      dragging = true;
      cv.setPointerCapture(ev.pointerId);
      cv.classList.add('is-dragging');
      state.settings.nx = p.nx;
      state.settings.ny = p.ny;
      state.settings.posPreset = 'custom';
      syncPosButtons();
      refreshPreview();
    });

    cv.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const p = posFromEvent(ev);
      if (!p) return;
      state.settings.nx = p.nx;
      state.settings.ny = p.ny;
      refreshPreview();
    });

    const end = (ev) => {
      if (!dragging) return;
      dragging = false;
      cv.classList.remove('is-dragging');
      try { cv.releasePointerCapture(ev.pointerId); } catch (_) { /* noop */ }
      saveSettings();
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  /* ----------------------------------------------------------- UI 同步 */

  function syncPosButtons() {
    $$('#posGrid button').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.pos === state.settings.posPreset);
    });
  }

  function syncTypePanes() {
    const isText = state.settings.type === 'text';
    $('#paneText').hidden = !isText;
    $('#paneLogo').hidden = isText;
    $$('.seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.type === state.settings.type));
  }

  function syncChips() {
    const s = state.settings;
    $('#optBold').classList.toggle('is-on', s.bold);
    $('#optItalic').classList.toggle('is-on', s.italic);
    $('#optShadow').classList.toggle('is-on', s.shadow);
    $('#optBadge').classList.toggle('is-on', s.badge);
    $('#optTile').checked = s.tile;
    $('#wmSpacingX').disabled = !s.tile;
    $('#wmSpacingY').disabled = !s.tile;
  }

  function syncQualityField() {
    const lossy = state.settings.format !== 'image/png';
    $('#qualityField').hidden = !lossy;
    if (lossy) {
      $('#outQualityVal').textContent = state.settings.quality;
      $('#wmQualityVal') && ($('#wmQualityVal').textContent = state.settings.quality);
    }
  }

  /** 指纹相关提示：格式不支持时给出明确警告 */
  function syncFingerprintNote() {
    const s = state.settings;
    const note = $('#fpNote');
    const fmt = s.format === 'image/jpeg' ? 'JPG' : s.format === 'image/webp' ? 'WebP' : 'PNG';
    if (s.fingerprint && s.format !== 'image/png') {
      note.innerHTML = '⚠️ 当前导出格式是 <b>' + fmt + '</b>，有损压缩会破坏隐形指纹——请把格式改成 <b>PNG</b> 才能真正写入。';
      note.classList.add('warn');
    } else {
      note.innerHTML = '指纹写入像素最低位，仅 <b>PNG 导出</b> 有效（JPEG / WebP 的有损压缩会抹掉最低位）。';
      note.classList.remove('warn');
    }
  }

  /** 把设置回填到控件 */
  function applySettingsToControls() {
    const s = state.settings;
    $('#wmText').value = s.text;
    $('#wmFont').value = s.font;
    $('#wmFontSize').value = s.fontSize;
    $('#wmFontSizeVal').textContent = Number(s.fontSize).toFixed(1);
    $('#wmColor').value = s.color;
    $('#wmColorHex').value = s.color;
    $('#wmLogoScale').value = s.logoScale;
    $('#wmLogoScaleVal').textContent = s.logoScale;
    $('#wmOpacity').value = s.opacity;
    $('#wmOpacityVal').textContent = s.opacity;
    $('#wmRotation').value = s.rotation;
    $('#wmRotationVal').textContent = s.rotation;
    $('#wmMargin').value = s.margin;
    $('#wmMarginVal').textContent = s.margin;
    $('#wmSpacingX').value = s.spacingX;
    $('#wmSpacingXVal').textContent = s.spacingX;
    $('#wmSpacingY').value = s.spacingY;
    $('#wmSpacingYVal').textContent = s.spacingY;
    $('#outFormat').value = s.format;
    $('#outQuality').value = s.quality;
    $('#outQualityVal').textContent = s.quality;
    $('#outWidth').value = s.outWidth;
    $('#resistLayers').value = s.resistLayers;
    $('#resistLayersVal').textContent = s.resistLayers;
    $('#resistJitter').value = s.resistJitter;
    $('#resistJitterVal').textContent = s.resistJitter;
    $('#resistSeed').value = s.seed;
    $('#optFingerprint').checked = s.fingerprint;

    syncTypePanes();
    syncChips();
    syncPosButtons();
    syncQualityField();
    syncFingerprintNote();
    syncSteppers();
  }

  /**
   * 同步加减按钮的禁用状态：
   * 到达最小/最大边界、或滑块本身被禁用时，对应按钮不可点。
   */
  function syncSteppers() {
    $$('.stepper').forEach((box) => {
      const range = $('input[type="range"]', box);
      if (!range) return;
      const min = parseFloat(range.min);
      const max = parseFloat(range.max);
      const v = parseFloat(range.value);
      const minus = $('.step-btn[data-dir="-1"]', box);
      const plus = $('.step-btn[data-dir="1"]', box);
      if (minus) minus.disabled = range.disabled || !(v > min);
      if (plus) plus.disabled = range.disabled || !(v < max);
    });
  }

  /**
   * 滑块加减按钮：步进沿用控件自身的 step（与键盘方向键一致），
   * 赋值后派发原生 input 事件，复用既有的数值标签 / 状态 / 预览联动。
   * 按住不放会连续步进，便于大跨度调整。
   */
  function initSteppers() {
    const stops = [];

    $$('.stepper').forEach((box) => {
      const range = $('input[type="range"]', box);
      if (!range) return;
      const step = parseFloat(range.step) || 1;
      const min = parseFloat(range.min);
      const max = parseFloat(range.max);
      const decimals = (String(step).split('.')[1] || '').length;

      const nudge = (dir) => {
        if (range.disabled) return;
        const cur = parseFloat(range.value);
        let v = cur + dir * step;
        v = Math.min(max, Math.max(min, v));
        v = Number(v.toFixed(decimals));
        if (v === cur) return;
        range.value = String(v);
        range.dispatchEvent(new Event('input', { bubbles: true }));
      };

      $$('.step-btn', box).forEach((btn) => {
        const dir = Number(btn.dataset.dir);
        let holdTimer = null;
        let repeatTimer = null;
        let didRepeat = false;

        const stop = () => {
          clearTimeout(holdTimer);
          clearInterval(repeatTimer);
          holdTimer = repeatTimer = null;
        };
        stops.push(stop);

        btn.addEventListener('click', () => {
          if (didRepeat) { didRepeat = false; return; }  // 长按已连续步进，避免松手时再多加一次
          nudge(dir);
        });
        btn.addEventListener('pointerdown', () => {
          didRepeat = false;
          stop();
          holdTimer = setTimeout(() => {
            repeatTimer = setInterval(() => { didRepeat = true; nudge(dir); }, 60);
          }, 400);
        });
        ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, stop));
      });
    });

    // 失焦时停掉所有长按连发，避免窗口切换后数值还在跳
    window.addEventListener('blur', () => stops.forEach((stop) => stop()));
  }

  function update(fn) {
    fn();
    syncSteppers();
    saveSettings();
    refreshPreview();
  }

  /* ------------------------------------------------------------ 事件绑定 */

  function bindEvents() {
    /* 上传 */
    const dz = $('#dropzone');
    const fi = $('#fileInput');
    dz.addEventListener('click', () => fi.click());
    dz.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); }
    });
    fi.addEventListener('change', () => {
      if (fi.files && fi.files.length) addFiles(fi.files);
      fi.value = '';
    });

    const logoDrop = $('#logoDrop');
    const logoInput = $('#logoInput');
    logoDrop.addEventListener('click', () => logoInput.click());
    logoDrop.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); logoInput.click(); }
    });
    logoInput.addEventListener('change', async () => {
      const f = logoInput.files && logoInput.files[0];
      logoInput.value = '';
      if (f) await setLogo(f);
    });

    /* Logo 支持直接拖拽进来 */
    logoDrop.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      logoDrop.classList.add('is-over');
    });
    logoDrop.addEventListener('dragleave', (e) => {
      e.stopPropagation();
      logoDrop.classList.remove('is-over');
    });
    logoDrop.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      logoDrop.classList.remove('is-over');
      const f = Array.from(e.dataTransfer?.files || []).find((x) => x.type.startsWith('image/'));
      if (f) await setLogo(f);
    });

    /* 通用拖放（整页） */
    ['dragenter', 'dragover'].forEach((ev) =>
      document.addEventListener(ev, (e) => {
        e.preventDefault();
        dz.classList.add('is-over');
      })
    );
    ['dragleave', 'drop'].forEach((ev) =>
      document.addEventListener(ev, (e) => {
        e.preventDefault();
        if (ev === 'dragleave' && e.relatedTarget) return;
        dz.classList.remove('is-over');
      })
    );
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) {
        const hasImage = Array.from(files).some((f) => f.type.startsWith('image/'));
        if (hasImage) addFiles(files);
      }
    });

    /* 类型切换 */
    $$('.seg-btn').forEach((btn) =>
      btn.addEventListener('click', () => {
        state.settings.type = btn.dataset.type;
        update(() => syncTypePanes());
      })
    );

    /* 文字相关 */
    $('#wmText').addEventListener('input', (e) => update(() => { state.settings.text = e.target.value; }));
    $('#wmFont').addEventListener('change', (e) => update(() => { state.settings.font = e.target.value; }));
    $('#wmFontSize').addEventListener('input', (e) => update(() => {
      state.settings.fontSize = Number(e.target.value);
      $('#wmFontSizeVal').textContent = state.settings.fontSize.toFixed(1);
    }));
    $('#wmColor').addEventListener('input', (e) => update(() => {
      state.settings.color = e.target.value;
      $('#wmColorHex').value = e.target.value;
    }));
    $('#wmColorHex').addEventListener('change', (e) => {
      let v = e.target.value.trim();
      if (!v.startsWith('#')) v = '#' + v;
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) { e.target.value = state.settings.color; return; }
      update(() => {
        state.settings.color = v.toLowerCase();
        $('#wmColor').value = v;
        e.target.value = v.toLowerCase();
      });
    });
    $('#wmLogoScale').addEventListener('input', (e) => update(() => {
      state.settings.logoScale = Number(e.target.value);
      $('#wmLogoScaleVal').textContent = state.settings.logoScale;
    }));

    /* 样式 chip */
    [['#optBold', 'bold'], ['#optItalic', 'italic'], ['#optShadow', 'shadow'], ['#optBadge', 'badge']]
      .forEach(([sel, key]) =>
        $(sel).addEventListener('click', () => update(() => {
          state.settings[key] = !state.settings[key];
          syncChips();
        }))
      );

    /* 通用 */
    $('#wmOpacity').addEventListener('input', (e) => update(() => {
      state.settings.opacity = Number(e.target.value);
      $('#wmOpacityVal').textContent = state.settings.opacity;
    }));
    $('#wmRotation').addEventListener('input', (e) => update(() => {
      state.settings.rotation = Number(e.target.value);
      $('#wmRotationVal').textContent = state.settings.rotation;
    }));
    $('#wmMargin').addEventListener('input', (e) => update(() => {
      state.settings.margin = Number(e.target.value);
      $('#wmMarginVal').textContent = state.settings.margin;
    }));
    $('#wmSpacingX').addEventListener('input', (e) => update(() => {
      state.settings.spacingX = Number(e.target.value);
      $('#wmSpacingXVal').textContent = state.settings.spacingX;
    }));
    $('#wmSpacingY').addEventListener('input', (e) => update(() => {
      state.settings.spacingY = Number(e.target.value);
      $('#wmSpacingYVal').textContent = state.settings.spacingY;
    }));

    /* 抗移除：叠加层数 / 扰动 / 种子 */
    $('#resistLayers').addEventListener('input', (e) => update(() => {
      state.settings.resistLayers = Number(e.target.value);
      $('#resistLayersVal').textContent = state.settings.resistLayers;
    }));
    $('#resistJitter').addEventListener('input', (e) => update(() => {
      state.settings.resistJitter = Number(e.target.value);
      $('#resistJitterVal').textContent = state.settings.resistJitter;
    }));
    $('#resistSeed').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      update(() => {
        state.settings.seed = v || randomSeed();
        e.target.value = state.settings.seed;
      });
    });
    $('#seedRandom').addEventListener('click', () => update(() => {
      state.settings.seed = randomSeed();
      $('#resistSeed').value = state.settings.seed;
    }));
    $('#optFingerprint').addEventListener('change', (e) => update(() => {
      state.settings.fingerprint = e.target.checked;
      syncFingerprintNote();
    }));

    /* 检测隐形指纹 */
    $('#btnDetect').addEventListener('click', () => $('#detectInput').click());
    $('#detectInput').addEventListener('change', async () => {
      const file = $('#detectInput').files && $('#detectInput').files[0];
      $('#detectInput').value = '';
      if (!file) return;
      const box = $('#fpResult');
      box.className = 'fp-result';
      box.textContent = '正在检测…';
      try {
        const url = URL.createObjectURL(file);
        const img = await loadImage(url);
        const cv = document.createElement('canvas');
        cv.width = img.naturalWidth;
        cv.height = img.naturalHeight;
        cv.getContext('2d').drawImage(img, 0, 0);
        const r = detectFingerprint(cv);
        if (!r.ok) {
          box.classList.add('bad');
          box.innerHTML = '未检测到本工具的隐形指纹：' + r.reason + '。<br>请确认使用的是与导出时相同的<b>种子</b>与<b>水印文字</b>。';
          return;
        }
        if (r.match) {
          box.classList.add('ok');
          box.innerHTML = '✅ <b>指纹匹配</b>：这张图带有本工具写入的所有权签名 <code>' + r.hex + '</code>（' + r.agree + '/' + r.compared + ' 位一致）。<br>即使可见水印已被涂抹/修复，这段签名依然可读。';
        } else {
          box.classList.add('bad');
          box.innerHTML = '❌ 指纹不匹配：读到的签名 <code>' + r.hex + '</code>，当前设置对应 <code>' + r.expected + '</code>（仅 ' + r.agree + '/' + r.compared + ' 位一致）。';
        }
      } catch (err) {
        box.classList.add('bad');
        box.textContent = '检测失败：' + err.message;
      }
    });

    /* 位置九宫格 */
    $$('#posGrid button').forEach((btn) =>
      btn.addEventListener('click', () => update(() => {
        state.settings.posPreset = btn.dataset.pos;
        state.settings.nx = null;
        state.settings.ny = null;
        syncPosButtons();
      }))
    );

    /* 平铺 */
    $('#optTile').addEventListener('change', (e) => update(() => {
      state.settings.tile = e.target.checked;
      syncChips();
    }));

    /* 导出 */
    $('#outFormat').addEventListener('change', (e) => update(() => {
      state.settings.format = e.target.value;
      syncQualityField();
      syncFingerprintNote();
    }));
    $('#outQuality').addEventListener('input', (e) => update(() => {
      state.settings.quality = Number(e.target.value);
      $('#outQualityVal').textContent = state.settings.quality;
    }));
    $('#outWidth').addEventListener('change', (e) => update(() => {
      const v = Number(e.target.value);
      state.settings.outWidth = v > 0 ? String(Math.round(v)) : '';
      e.target.value = state.settings.outWidth;
    }));

    $('#downloadOne').addEventListener('click', exportOne);
    $('#downloadAll').addEventListener('click', exportAll);
    $('#revealSaved').addEventListener('click', revealInFinder);

    /* 缩放 */
    $('#zoomSel').addEventListener('change', (e) => {
      state.zoom = e.target.value;
      fitCanvas();
    });

    /* 窗口尺寸变化时保持画布适配 */
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => fitCanvas()).observe($('#canvasWrap'));
    }
    window.addEventListener('resize', () => fitCanvas());

    /* 重置 */
    $('#resetAll').addEventListener('click', () => {
      state.settings = { ...DEFAULTS };
      applySettingsToControls();
      saveSettings();
      refreshPreview();
      toast('已恢复默认设置');
    });

    setupCanvasDrag();
  }

  /* ---------------------------------------------------------------- 启动 */

  // 桌面 App 可调用它显示原生提示（原生保存完成后回传）
  window.__wmToast = toast;
  // 桌面 App 保存成功后回传文件名与真实路径，用于「在访达中显示」
  window.__wmSaved = onNativeSaved;

  /* 手机端连续点击不要触发「双击缩放」。
     坑在 iOS Safari：WebKit 长期只认 touch-action: none 才拦得住双击缩放，
     touch-action: manipulation 拦不住（bugs.webkit.org/show_bug.cgi?id=319664，
     2026-07 才在 WebKit 修）。但 none 会把页面滚动一起禁掉，不能用在根节点。
     所以 iOS 走 JS：识别第二次点击后取消 touchend 的默认行为，
     页面就不会被放大；再补一次 click，按钮响应不丢。 */
  function preventDoubleTapZoom() {
    // WebKit 的双击窗口是 350ms（webkit.org/blog/5610），留一点余量
    const DOUBLE_TAP_MS = 400;   // 两次点击间隔上限（ms）
    const MOVE_TOLERANCE = 60;   // 两次点击位置偏差上限（px）
    const TAP_MOVE_LIMIT = 12;   // 手指移动超过这个距离算滚动，不算点击

    let lastTap = null;   // 上一次「点击」结束时的信息
    let gesture = null;   // 当前单指手势

    // iOS 上所有浏览器都是 WebKit 内核，touch-action: manipulation 挡不住双击缩放
    const isIOS = () => {
      const ua = navigator.userAgent || '';
      return /iPad|iPhone|iPod/.test(ua)
        || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
    };
    const cssHandlesIt = !!(window.CSS && CSS.supports && CSS.supports('touch-action', 'manipulation'));
    // Android / 新版 iOS 由 CSS 直接解决，就不插手，连点依旧每次都生效；
    // iOS（或不认 touch-action 的旧浏览器）才需要 JS 兜底。
    const needsFallback = () => isIOS() || !cssHandlesIt;

    document.addEventListener('touchstart', (e) => {
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      gesture = { id: t.identifier, x0: t.clientX, y0: t.clientY, moved: false };
    }, { passive: true });

    document.addEventListener('touchmove', (e) => {
      if (!gesture) return;
      const t = e.changedTouches && e.changedTouches[0];
      if (!t) return;
      if (Math.abs(t.clientX - gesture.x0) > TAP_MOVE_LIMIT
        || Math.abs(t.clientY - gesture.y0) > TAP_MOVE_LIMIT) {
        gesture.moved = true;
      }
    }, { passive: true });

    document.addEventListener('touchend', (e) => {
      const t = e.changedTouches && e.changedTouches[0];
      const g = gesture;
      gesture = null;
      if (!t || !g || g.moved) return;   // 滚动手势不算点击

      const now = Date.now();
      const prev = lastTap;
      const isDoubleTap = needsFallback() && prev
        && now - prev.t < DOUBLE_TAP_MS
        && Math.abs(t.clientX - prev.x) < MOVE_TOLERANCE
        && Math.abs(t.clientY - prev.y) < MOVE_TOLERANCE;

      if (isDoubleTap) {
        // 取消这一次 touchend 的默认行为 —— 浏览器正是靠它触发双击缩放的
        e.preventDefault();
        lastTap = null;   // 三连击时不再继续判定
        replayClick(e.target);
      } else {
        lastTap = { t: now, x: t.clientX, y: t.clientY };
      }
    }, { passive: false });
  }

  /* preventDefault 掉 touchend 会顺带吃掉这次点击合成的 click，
     手动补一次，让「每次点击都有效」的手感保持不变（页面不会被放大，
     但按钮该有的反应一点不少）。 */
  function replayClick(target) {
    if (!target) return;
    // 点在按钮/图标上时，click 的目标是外层可交互元素
    const el = (target.closest && target.closest('button, a, label, select, input, [role="button"]')) || target;
    // 滑块的值由 pointer/touchmove 决定，补 click 反而会把值跳到中间
    if (el.tagName === 'INPUT' && el.type === 'range') return;
    if (typeof el.click !== 'function') return;
    try { el.click(); } catch (_) { /* noop */ }
  }

  function init() {
    loadSettings();
    if (!state.settings.seed) {
      state.settings.seed = randomSeed();
      saveSettings();
    }
    applySettingsToControls();
    bindEvents();
    initSteppers();
    initWindowDrag();
    preventDoubleTapZoom();
    refreshPreview();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
