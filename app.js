/* Xerox Type Degrader — prototype.
 * Edits real vector contours (Paper.js) with seeded, per-glyph noise.
 * No rasters, no SVG filters: every artifact is geometry. */
(() => {
  'use strict';

  const FONT_URL = 'fonts/OldStandard-Bold.ttf';
  const FONT_SIZE = 160;           // px per em for typed titles
  const PRECISION = 2;             // decimals in exported coordinates

  const EFFECTS = [
    { id: 'rough', name: 'Edge roughness' },
    { id: 'erode', name: 'Toner erosion' },
    { id: 'accum', name: 'Toner accumulation' },
    { id: 'frag',  name: 'Fragmentation' },
    { id: 'speck', name: 'Speckle / dust' },
  ];

  paper.setup(document.getElementById('stage'));
  paper.settings.insertItems = false;
  const P = (x, y) => new paper.Point(x, y);

  // ---------------------------------------------------------------- randomness
  function hash(...nums) {
    let h = 0x811c9dc5;
    for (const n of nums) {
      let x = n >>> 0;
      for (let k = 0; k < 4; k++) { h = Math.imul(h ^ (x & 0xff), 0x01000193); x >>>= 8; }
    }
    h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); h ^= h >>> 15;
    return h >>> 0;
  }
  function makeRng(seed) {
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      next,
      range: (lo, hi) => lo + (hi - lo) * next(),
      int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
      gauss: () => {
        let u = 0; while (!u) u = next();
        return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
      },
    };
  }
  // 2D simplex noise (after S. Gustavson), seeded permutation, output ~[-1, 1]
  function makeNoise(rng) {
    const p = new Uint8Array(256), perm = new Uint8Array(512);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) { const j = Math.floor(rng.next() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
    for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
    const G = [[1, 1], [-1, 1], [1, -1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
    const F2 = 0.5 * (Math.sqrt(3) - 1), G2 = (3 - Math.sqrt(3)) / 6;
    const corner = (gi, x, y) => {
      let t = 0.5 - x * x - y * y;
      if (t <= 0) return 0;
      const g = G[gi & 7]; t *= t;
      return t * t * (g[0] * x + g[1] * y);
    };
    return (xin, yin) => {
      const s = (xin + yin) * F2, i = Math.floor(xin + s), j = Math.floor(yin + s);
      const t = (i + j) * G2, x0 = xin - (i - t), y0 = yin - (j - t);
      const i1 = x0 > y0 ? 1 : 0, j1 = 1 - i1;
      const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2, x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
      const ii = i & 255, jj = j & 255;
      return 70 * (corner(perm[ii + perm[jj]], x0, y0)
        + corner(perm[ii + i1 + perm[jj + j1]], x1, y1)
        + corner(perm[ii + 1 + perm[jj + 1]], x2, y2));
    };
  }
  const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // ------------------------------------------------------------------ geometry
  const contoursOf = item => !item ? [] : (item instanceof paper.CompoundPath ? item.children.slice() : [item]);
  const isUsable = item => item && !item.isEmpty() && isFinite(item.area) && Math.abs(item.area) > 1e-3;

  /** Irregular closed blob: noisy radius, optionally smoothed into curves. */
  function blob(rng, center, r, verts, smooth) {
    const phase = rng.range(0, Math.PI * 2), pts = [];
    for (let i = 0; i < verts; i++) {
      const a = phase + (i + rng.range(-0.3, 0.3)) / verts * Math.PI * 2;
      const rr = r * rng.range(0.5, 1.25);
      pts.push(center.add(P(Math.cos(a) * rr, Math.sin(a) * rr)));
    }
    const path = new paper.Path({ segments: pts, closed: true });
    if (smooth) path.smooth({ type: 'catmull-rom', factor: 0.5 });
    path.clockwise = true;
    return path;
  }

  /** A point on the outline (picked by arc length) with its outward normal. */
  function edgePoint(shape, u01) {
    const cs = contoursOf(shape);
    const total = cs.reduce((s, c) => s + c.length, 0);
    let r = u01 * total;
    for (const c of cs) {
      if (r <= c.length) {
        const off = Math.min(Math.max(r, 0), c.length - 1e-3);
        const p = c.getPointAt(off); let n = c.getNormalAt(off);
        if (!p || !n) return null;
        if (shape.contains(p.add(n.multiply(0.6)))) n = n.multiply(-1);
        return { p, n };
      }
      r -= c.length;
    }
    return null;
  }

  function boolOp(shape, op, other, stats, guard) {
    try {
      const res = shape[op](other, { insert: false });
      if (!isUsable(res) || (guard && !guard(res))) { stats.skipped++; return shape; }
      return res;
    } catch (e) {
      stats.fallbacks++;
      return shape;
    }
  }

  // ------------------------------------------------------------------- effects
  // Every effect draws a FIXED number of random values, whatever the slider says,
  // so moving one slider grows/shrinks artifacts in place instead of reshuffling them.

  /** Clustered blobs anchored on the ORIGINAL outline (erosion / accumulation). */
  function clusteredBlobs(rng, base, amount, u, o) {
    const out = [];
    for (let c = 0; c < o.clusters; c++) {
      const gate = rng.next();
      const anchor = edgePoint(base, rng.next());
      const spread = u * rng.range(o.spread[0], o.spread[1]);
      const sizeMul = rng.range(0.55, 1.5);
      const blobs = [];
      const n = rng.int(o.blobs[0], o.blobs[1]);
      for (let b = 0; b < n; b++) {
        blobs.push({ gate: rng.next(), dx: rng.gauss(), dy: rng.gauss(), r: rng.next(),
          shift: rng.range(o.shift[0], o.shift[1]), verts: rng.int(8, 14), seed: rng.int(0, 2e9) });
      }
      if (!anchor || gate > amount * o.density) continue;
      const group = [];
      out.push(group);
      for (const b of blobs) {
        if (b.gate > 0.3 + 0.7 * amount) continue;
        const r = u * (o.radius[0] + (o.radius[1] - o.radius[0]) * b.r * b.r) * sizeMul * (0.5 + 0.7 * amount);
        const center = anchor.p.add(anchor.n.multiply(b.shift * r)).add(P(b.dx * spread, b.dy * spread));
        group.push(blob(makeRng(b.seed), center, r, b.verts, true));
      }
    }
    return out.filter(g => g.length);
  }

  /** Merge a cluster's small blobs first (cheap), so the glyph sees one boolean per cluster. */
  function mergeCluster(group, stats) {
    let acc = group[0];
    for (let i = 1; i < group.length; i++) acc = boolOp(acc, 'unite', group[i], stats);
    return acc;
  }

  function accumulate(shape, base, rng, amount, u, stats) {
    const blobs = clusteredBlobs(rng, base, amount, u, {
      clusters: 5, density: 1.1, blobs: [2, 6], radius: [0.3, 1.6], spread: [0.6, 2.6], shift: [-0.2, 0.55],
    });
    for (const g of blobs) shape = boolOp(shape, 'unite', mergeCluster(g, stats), stats);
    return shape;
  }

  function erode(shape, base, rng, amount, u, stats) {
    const baseArea = Math.abs(base.area);
    const keep = res => Math.abs(res.area) > baseArea * 0.6;      // stay legible
    const blobs = clusteredBlobs(rng, base, amount, u, {
      clusters: 6, density: 1.0, blobs: [2, 7], radius: [0.4, 2.6], spread: [0.8, 3.5], shift: [-0.9, 0.3],
    });
    // pinholes: toner drop-outs inside the solid areas
    const b = base.bounds, pins = [];
    for (let i = 0; i < 10; i++) {
      const gate = rng.next(), x = rng.next(), y = rng.next(), r = rng.next(), s = rng.int(0, 2e9);
      if (gate > amount * 0.55) continue;
      const c = P(b.x + x * b.width, b.y + y * b.height);
      if (!base.contains(c)) continue;
      pins.push(blob(makeRng(s), c, u * (0.25 + 0.7 * r * r), 7, true));
    }
    if (pins.length) blobs.push(pins);
    for (const g of blobs) shape = boolOp(shape, 'subtract', mergeCluster(g, stats), stats, keep);
    return shape;
  }

  /** Cuts across thin strokes (hairlines, serifs): full breaks or nicks. */
  function fragment(shape, base, rng, amount, u, stats) {
    const thin = u * rng.range(2.8, 4.6);
    const maxCuts = Math.round(amount * rng.range(0.6, 4.2));
    const baseArea = Math.abs(base.area);
    const cands = [];
    for (let i = 0; i < 28; i++) {
      cands.push({ gate: rng.next(), at: rng.next(), w: rng.range(0.35, 1.5), depth: rng.range(0.5, 1.35), seed: rng.int(0, 2e9) });
    }
    let cuts = 0;
    for (const c of cands) {
      if (cuts >= maxCuts) break;
      if (c.gate > 0.25 + amount * 0.75) continue;
      const e = edgePoint(base, c.at);
      if (!e) continue;
      const inward = e.n.multiply(-1);
      const step = Math.max(0.3, u * 0.22);
      let t = step;
      while (t < thin * 1.3 && shape.contains(e.p.add(inward.multiply(t)))) t += step;
      if (t <= step || t >= thin * 1.3) continue;                  // not a thin part here
      const jr = makeRng(c.seed);
      const len = t * c.depth + u * 0.5;
      const w = u * c.w * (0.6 + 0.6 * amount);
      const tan = P(-inward.y, inward.x);
      const p0 = e.p.subtract(inward.multiply(u * 0.8)), p1 = e.p.add(inward.multiply(len));
      const pts = [], k = 4;
      for (let i = 0; i <= k; i++) pts.push(p0.add(p1.subtract(p0).multiply(i / k)).add(tan.multiply(w / 2 * (1 + jr.range(-0.5, 0.5)))));
      for (let i = k; i >= 0; i--) pts.push(p0.add(p1.subtract(p0).multiply(i / k)).subtract(tan.multiply(w / 2 * (1 + jr.range(-0.5, 0.5)))));
      const before = shape;
      shape = boolOp(shape, 'subtract', new paper.Path({ segments: pts, closed: true }), stats,
        res => Math.abs(res.area) > baseArea * 0.6);
      if (shape !== before) cuts++;
    }
    return shape;
  }

  /** Displace the outline along its normals. A slow "envelope" noise switches
   *  roughness on and off along the contour: smooth stretches, rough clusters. */
  function roughen(shape, rng, amount, u) {
    const noise = makeNoise(rng);
    const kFine = rng.range(0.16, 0.42), kFine2 = kFine * rng.range(2.1, 3.3);
    const kEnv = rng.range(0.018, 0.05), threshold = rng.range(-0.2, 0.35);
    const kSpike = rng.range(0.05, 0.13);
    const amp = amount * u * 1.5 * rng.range(0.6, 1.5);
    const out = [];
    contoursOf(shape).forEach((c, ci) => {
      const L = c.length;
      if (!(L > 0)) return;
      if (L < u * 3 || amp < 1e-3) { out.push(c.clone({ insert: false })); return; }
      const step = Math.max(0.6, u * 0.95);
      const row = ci * 17.31 + 3.7, pts = [];
      let s0 = 0;
      for (const curve of c.curves) {
        const cl = curve.length;
        const k = Math.max(1, Math.ceil(cl / step));
        for (let j = 0; j < k; j++) {
        const tt = j / k, t = (s0 + tt * cl) / u;
        const p = curve.getPointAtTime(tt), nm = curve.getNormalAtTime(tt);
        if (!p || !nm || isNaN(nm.x)) continue;
        const env = smoothstep(threshold - 0.2, threshold + 0.35, noise(t * kEnv + 50, row));
        let d = noise(t * kFine, row + 3.1) + 0.5 * noise(t * kFine2, row + 7.7);
        const spike = noise(t * kSpike + 90, row);
        if (spike > 0.5) d += (spike - 0.5) * 2.5 * Math.sign(d || 1);
        pts.push(p.add(nm.multiply(amp * (0.1 + 0.9 * env) * d)));
        }
        s0 += cl;
      }
      if (pts.length < 3) { out.push(c.clone({ insert: false })); return; }
      const np = new paper.Path({ segments: pts, closed: true });
      np.simplify(Math.max(0.1, u * 0.1));
      out.push(np);
    });
    return new paper.CompoundPath({ children: out, fillRule: 'nonzero' });
  }

  /** Tiny irregular specks, clustered near the letter (some stray further out). */
  function specks(base, rng, amount, u) {
    const out = [], b = base.bounds;
    for (let c = 0; c < 5; c++) {
      const gate = rng.next(), near = rng.next() < 0.75;
      const e = edgePoint(base, rng.next());
      const far = P(b.x + rng.range(-0.3, 1.3) * b.width, b.y + rng.range(-0.25, 1.25) * b.height);
      const dist = u * rng.range(1.5, 12), sigma = u * rng.range(1.2, 6);
      const items = [];
      const cnt = rng.int(4, 22);
      for (let i = 0; i < cnt; i++) {
        items.push({ g: rng.next(), dx: rng.gauss(), dy: rng.gauss(), r: rng.next(), v: rng.int(5, 9), s: rng.int(0, 2e9), sm: rng.next() < 0.5 });
      }
      if (gate > amount * 1.1) continue;
      const center = near && e ? e.p.add(e.n.multiply(dist)) : far;
      for (const it of items) {
        if (it.g > 0.2 + 0.8 * amount) continue;
        const pc = center.add(P(it.dx * sigma, it.dy * sigma));
        if (base.contains(pc)) continue;
        out.push(blob(makeRng(it.s), pc, u * (0.18 + 1.1 * Math.pow(it.r, 3)), it.v, it.sm));
      }
    }
    return out.length ? new paper.CompoundPath({ children: out, fillRule: 'nonzero' }) : null;
  }

  function dropCrumbs(shape, u) {
    const min = (0.3 * u) ** 2;
    if (!(shape instanceof paper.CompoundPath)) return shape;
    for (const c of shape.children.slice()) if (Math.abs(c.area) < min) c.remove();
    return shape;
  }

  // ----------------------------------------------------------------- pipeline
  function degradeGlyph(d, glyphSeed, fx, u, stats) {
    const base = new paper.CompoundPath(d);
    base.fillRule = 'nonzero';
    try { base.reorient(true, true); } catch (e) { /* keep as is */ }
    const R = id => makeRng(hash(glyphSeed, id));
    let shape = base.clone({ insert: false });
    const on = id => fx[id].on && fx[id].value > 0;
    const amt = id => fx[id].value / 100;

    if (on('accum')) shape = accumulate(shape, base, R(2), amt('accum'), u, stats);
    if (on('erode')) shape = erode(shape, base, R(3), amt('erode'), u, stats);
    if (on('frag'))  shape = fragment(shape, base, R(4), amt('frag'), u, stats);
    if (on('rough')) {
      try { shape = roughen(shape, R(1), amt('rough'), u); } catch (e) { stats.fallbacks++; }
    }
    shape = dropCrumbs(shape, u);
    try { shape.reorient(true, true); } catch (e) { /* ok */ }
    let dust = null;
    if (on('speck')) { try { dust = specks(base, R(5), amt('speck'), u); } catch (e) { stats.fallbacks++; } }
    return { shape, dust };
  }

  function process(source, seed, fx) {
    const t0 = performance.now();
    const stats = { fallbacks: 0, skipped: 0 };
    const glyphs = source.glyphs.map((g, i) => {
      try {
        return { label: g.label, ...degradeGlyph(g.d, hash(seed, i + 1, 7919), fx, source.u, stats) };
      } catch (e) {
        stats.fallbacks++;
        return { label: g.label, shape: new paper.CompoundPath(g.d), dust: null };
      }
    });
    return { glyphs, stats, ms: performance.now() - t0 };
  }

  // ------------------------------------------------------------------- sources
  let font = null;
  function textSource(text) {
    const paths = font.getPaths(text, 0, 0, FONT_SIZE, { kerning: true });
    const chars = Array.from(text);
    const glyphs = [];
    paths.forEach((p, i) => {
      const d = p.toPathData(3);
      if (d && d.length > 3) glyphs.push({ d, label: chars[i] || 'g' });
    });
    return { name: text, glyphs, u: FONT_SIZE / 100 };
  }

  function svgSource(svgText, name) {
    const root = paper.project.importSVG(svgText, { expandShapes: true, insert: false });
    const leaves = [];
    const walk = it => {
      if (it instanceof paper.CompoundPath || it instanceof paper.Path) { leaves.push(it); return; }
      if (it.children) it.children.forEach(walk);
    };
    walk(root);
    const glyphs = [];
    let open = 0;
    leaves.forEach((it, i) => {
      const closedAll = contoursOf(it).every(c => c.closed);
      if (!closedAll) { open++; return; }
      const cp = new paper.CompoundPath(it.pathData);
      try { if (it.fillRule === 'evenodd') cp.reorient(true, true); } catch (e) { /* ok */ }
      glyphs.push({ d: cp.pathData, label: 'p' + (i + 1) });
    });
    if (!glyphs.length) throw new Error('No closed, filled paths found. Outline the text in Illustrator first (Type → Create Outlines).');
    const heights = glyphs.map(g => new paper.CompoundPath(g.d).bounds.height).sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)];
    return { name, glyphs, u: Math.max(0.05, median / 0.7 / 100), open };
  }

  // -------------------------------------------------------------------- export
  const xmlId = s => s.replace(/[^A-Za-z0-9_-]/g, ch => 'u' + ch.codePointAt(0).toString(16));
  const xmlText = s => s.replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[ch]));

  function buildSvg(result, name) {
    const els = [];
    let bounds = null, pathEls = 0, subpaths = 0, points = 0;
    result.glyphs.forEach((g, i) => {
      for (const [item, suffix] of [[g.shape, ''], [g.dust, '-dust']]) {
        if (!item || item.isEmpty()) continue;
        const d = item.getPathData(null, PRECISION);
        if (!d) continue;
        els.push(`  <path id="${xmlId(`g${i + 1}-${g.label}${suffix}`)}" fill="#000000" d="${d}"/>`);
        pathEls++;
        const cs = contoursOf(item);
        subpaths += cs.length;
        points += cs.reduce((s, c) => s + c.segments.length, 0);
        bounds = bounds ? bounds.unite(item.bounds) : item.bounds;
      }
    });
    const pad = 12;
    const b = bounds ? bounds.expand(pad * 2) : new paper.Rectangle(0, 0, 10, 10);
    const r = v => +v.toFixed(PRECISION);
    const svg = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${r(b.width)}" height="${r(b.height)}" viewBox="${r(b.x)} ${r(b.y)} ${r(b.width)} ${r(b.height)}">`,
      `  <title>${xmlText(name)}</title>`,
      `  <g id="${xmlId(name.slice(0, 40) || 'title')}">`,
      ...els.map(e => '  ' + e),
      '  </g>',
      '</svg>', '',
    ].join('\n');
    return { svg, pathEls, subpaths, points, bytes: new Blob([svg]).size, vectorOnly: vectorOnly(svg) };
  }

  /** Quality gate: the export must be plain geometry. */
  function vectorOnly(svg) {
    return !/<\s*(filter|image|pattern|fe[A-Z]\w*|mask|use|foreignObject)\b/i.test(svg) && !/\bfilter\s*=|url\(/i.test(svg);
  }

  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const safeName = s => (s.trim().replace(/[^\w\- ]+/g, '').replace(/\s+/g, '_').slice(0, 60) || 'title');

  // ------------------------------------------------------------------------ UI
  const $ = id => document.getElementById(id);
  const INK = '#161513', SHEET = '#fbfaf6', ACCENT = '#b8321f';
  const PRESETS = {
    light: { rough: 28, erode: 18, accum: 14, frag: 14, speck: 16 },
    third: { rough: 46, erode: 34, accum: 28, frag: 30, speck: 30 },
    worn:  { rough: 74, erode: 62, accum: 52, frag: 60, speck: 56 },
  };
  const fx = {};
  for (const e of EFFECTS) fx[e.id] = { on: true, value: PRESETS.third[e.id] };

  const rows = {};
  for (const e of EFFECTS) {
    const el = document.createElement('div');
    el.className = 'effect';
    el.innerHTML = `
      <label class="switch" title="On / off"><input type="checkbox" checked><span></span></label>
      <span class="name">${e.name}</span>
      <output>${fx[e.id].value}</output>
      <input type="range" min="0" max="100" value="${fx[e.id].value}" aria-label="${e.name}">`;
    $('effects').appendChild(el);
    const box = el.querySelector('input[type=checkbox]'), range = el.querySelector('input[type=range]');
    const out = el.querySelector('output');
    rows[e.id] = { el, range, out, box };
    range.style.setProperty('--p', fx[e.id].value + '%');
    box.addEventListener('change', () => { fx[e.id].on = box.checked; el.classList.toggle('off', !box.checked); markPreset(null); schedule(); });
    range.addEventListener('input', () => {
      fx[e.id].value = +range.value; out.textContent = range.value;
      range.style.setProperty('--p', range.value + '%'); markPreset(null); schedule();
    });
  }
  function markPreset(name) {
    document.querySelectorAll('.presets button').forEach(b => b.classList.toggle('on', b.dataset.preset === name));
  }
  document.querySelectorAll('.presets button').forEach(b => b.addEventListener('click', () => {
    const v = PRESETS[b.dataset.preset];
    for (const id in v) {
      const r = rows[id];
      fx[id] = { on: true, value: v[id] };
      r.box.checked = true; r.el.classList.remove('off');
      r.range.value = v[id]; r.out.textContent = v[id]; r.range.style.setProperty('--p', v[id] + '%');
    }
    markPreset(b.dataset.preset);
    schedule(0);
  }));

  let source = null, result = null, exportInfo = null;
  let mode = 'wipe', wipe = 0.5, loupeOn = true;
  const getSeed = () => (Math.abs(parseInt($('seed').value, 10)) || 0) >>> 0;

  let timer = 0;
  function schedule(delay = 140) {
    clearTimeout(timer);
    $('busy').hidden = false;
    timer = setTimeout(run, delay);
  }
  function run(refit) {
    if (!source) return;
    result = process(source, getSeed(), fx);
    exportInfo = buildSvg(result, source.name);
    render(refit === true);
    showStats();
    $('busy').hidden = true;
  }

  // --- stage: a sheet of paper on the desk, original vs degraded
  const display = new paper.Layer();
  paper.project.addLayer(display);
  let scene = null;   // { sheet, clipDeg, clipOrig, loupe: [...] }

  function inked(d) { const cp = new paper.CompoundPath(d); cp.fillColor = INK; return cp; }

  function render(refit) {
    display.removeChildren();
    const orig = source.glyphs.map(g => inked(g.d));
    const deg = [];
    result.glyphs.forEach(g => [g.shape, g.dust].forEach(it => {
      if (it && !it.isEmpty()) { const c = it.clone({ insert: false }); c.fillColor = INK; deg.push(c); }
    }));
    const ob = orig.reduce((b, it) => b ? b.unite(it.bounds) : it.bounds, null);
    let offset = P(0, 0);
    if (mode === 'stack') offset = P(0, ob.height * 1.75);
    if (mode === 'side') offset = P(ob.width + ob.height * 1.1, 0);
    deg.forEach(it => it.translate(offset));
    const content = ob.unite(new paper.Rectangle(ob.point.add(offset), ob.size));
    const mx = Math.max(ob.height * 0.75, content.width * 0.06), my = ob.height * (mode === 'wipe' ? 0.95 : 0.7);
    const sheetRect = content.expand(mx * 2, my * 2);
    const sheet = new paper.Path.Rectangle(sheetRect);
    sheet.fillColor = SHEET;
    sheet.shadowColor = new paper.Color(0, 0, 0, 0.16);
    sheet.shadowBlur = 28;
    sheet.shadowOffset = P(0, 8);
    display.addChild(sheet);

    scene = { sheet: sheetRect, loupe: [] };
    const addLoupe = (items, side) => items.forEach(it => {
      const pts = [];
      contoursOf(it).forEach(c => c.segments.forEach(s => pts.push(s.point.x, s.point.y)));
      scene.loupe.push({ p2d: new Path2D(it.pathData), pts, side });
    });
    if (mode === 'wipe') {
      scene.clipDeg = new paper.Path.Rectangle(sheetRect);
      scene.clipOrig = new paper.Path.Rectangle(sheetRect);
      const gd = new paper.Group([scene.clipDeg, ...deg]); gd.clipped = true;
      const go = new paper.Group([scene.clipOrig, ...orig]); go.clipped = true;
      display.addChildren([gd, go]);
      updateWipe();
    } else {
      display.addChildren([...orig, ...deg]);
      const fs = Math.max(6, source.u * 5.5);
      const label = (txt, at) => new paper.PointText({ point: at, content: txt, fontSize: fs, fillColor: '#9a958a', fontFamily: 'IBM Plex Mono, monospace' });
      display.addChildren([
        label('ORIGINAL', P(ob.x, ob.y - fs * 1.8)),
        label(`DEGRADED · SEED ${getSeed()}`, P(ob.x + offset.x, ob.y + offset.y - fs * 1.8)),
      ]);
    }
    addLoupe(orig, 'orig');
    addLoupe(deg, 'deg');
    $('wipe').hidden = mode !== 'wipe';
    if (refit || !render.fitted) { fit(); render.fitted = true; }
    placeOverlays();
  }

  function wipeX() { return scene.sheet.x + wipe * scene.sheet.width; }
  function updateWipe() {
    if (!scene || !scene.clipDeg) return;
    const s = scene.sheet, x = wipeX();
    scene.clipDeg.bounds = new paper.Rectangle(s.x, s.y, Math.max(0.01, x - s.x), s.height);
    scene.clipOrig.bounds = new paper.Rectangle(x, s.y, Math.max(0.01, s.right - x), s.height);
    placeOverlays();
  }
  function placeOverlays() {
    if (!scene) return;
    const v = paper.view;
    if (mode === 'wipe') {
      const top = v.projectToView(P(wipeX(), scene.sheet.y)), bottom = v.projectToView(P(wipeX(), scene.sheet.bottom));
      const h = $('wipe');
      h.style.left = top.x + 'px';
      h.style.top = Math.max(0, top.y) + 'px';
      h.style.height = Math.max(0, Math.min(stageWrap.clientHeight, bottom.y) - Math.max(0, top.y)) + 'px';
    }
    $('zoomLbl').textContent = Math.round(v.zoom * 100) + '%';
  }

  function fit() {
    if (!scene) return;
    const b = scene.sheet, v = paper.view;
    const top = 64;   // room for the toolbar
    v.zoom = Math.min(v.viewSize.width / (b.width * 1.1), (v.viewSize.height - top) / (b.height * 1.1));
    v.center = b.center.subtract(P(0, top / 2 / v.zoom));
    placeOverlays();
  }

  function showStats() {
    const s = exportInfo, st = result.stats;
    const kb = s.bytes < 1024 ? s.bytes + ' B' : (s.bytes / 1024).toFixed(1) + ' KB';
    $('stats').innerHTML = `
      <div><b>${s.pathEls}</b><span>paths</span></div>
      <div><b>${s.points.toLocaleString()}</b><span>anchor points</span></div>
      <div><b>${kb}</b><span>file size</span></div>
      <div><b>${Math.round(result.ms)} ms</b><span>${result.glyphs.length} glyphs</span></div>`;
    const ok = s.vectorOnly;
    $('vectorCheck').className = 'check ' + (ok ? 'ok' : 'bad');
    $('vectorCheck').textContent = ok
      ? '✓ Vector only — no filter, image or pattern' + (st.fallbacks ? ` · ${st.fallbacks} op(s) fell back` : '')
      : '✗ Non-vector content found — export blocked';
  }

  // --- input
  let textTimer = 0;
  $('text').addEventListener('input', () => {
    clearTimeout(textTimer);
    textTimer = setTimeout(() => {
      if (!font) return;
      source = textSource($('text').value || ' ');
      $('sourceNote').textContent = '';
      run(true);
    }, 250);
  });
  $('file').addEventListener('change', async ev => {
    const f = ev.target.files[0];
    if (!f) return;
    try {
      source = svgSource(await f.text(), f.name.replace(/\.svg$/i, ''));
      $('sourceNote').textContent = `Using ${f.name} · ${source.glyphs.length} shape(s)` +
        (source.open ? ` · ${source.open} open path(s) ignored` : '') + '. Type a title to switch back.';
      run(true);
    } catch (e) {
      $('sourceNote').textContent = 'Could not use that SVG: ' + e.message;
    }
    ev.target.value = '';
  });
  $('seed').addEventListener('input', () => schedule());
  $('randomize').addEventListener('click', () => { $('seed').value = Math.floor(Math.random() * 1e6); schedule(0); });
  document.querySelectorAll('#modes button').forEach(b => b.addEventListener('click', () => {
    mode = b.dataset.mode;
    document.querySelectorAll('#modes button').forEach(x => x.classList.toggle('on', x === b));
    render(true);
  }));
  $('fit').addEventListener('click', fit);
  $('loupeBtn').addEventListener('click', () => {
    loupeOn = !loupeOn; $('loupeBtn').classList.toggle('on', loupeOn); if (!loupeOn) loupe.hidden = true;
  });

  // --- export
  $('export').addEventListener('click', () => {
    if (!exportInfo) return;
    if (!vectorOnly(exportInfo.svg)) return;
    download(new Blob([exportInfo.svg], { type: 'image/svg+xml' }), `${safeName(source.name)}_seed${getSeed()}.svg`);
  });
  $('exportAll').addEventListener('click', async () => {
    const lines = $('batch').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!lines.length || !font) return;
    const btn = $('exportAll'), status = $('batchStatus');
    btn.disabled = true;
    const zip = new JSZip(), used = new Map(), seed = getSeed(), t0 = performance.now();
    let bad = 0;
    for (let i = 0; i < lines.length; i++) {
      const out = buildSvg(process(textSource(lines[i]), hash(seed, i + 1, 104729), fx), lines[i]);
      if (!out.vectorOnly) { bad++; continue; }
      let name = safeName(lines[i]);
      const k = (used.get(name) || 0) + 1; used.set(name, k);
      if (k > 1) name += '_' + k;
      zip.file(name + '.svg', out.svg);
      status.textContent = `Processing ${i + 1} / ${lines.length}…`;
      await new Promise(r => setTimeout(r, 0));
    }
    const secs = (performance.now() - t0) / 1000, per = secs / lines.length;
    download(await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' }), `xerox_batch_seed${seed}.zip`);
    status.textContent = `${lines.length - bad} SVGs in ${secs.toFixed(1)} s (${(per * 1000).toFixed(0)} ms each) → 5,000 titles ≈ ${Math.round(per * 5000 / 60)} min in the browser.`;
    btn.disabled = false;
  });

  // --- zoom, pan, wipe handle, loupe
  const canvas = $('stage'), stageWrap = $('stageWrap');
  const loupe = $('loupe'), lctx = loupe.getContext('2d');
  const LOUPE = 190;
  loupe.width = loupe.height = LOUPE * devicePixelRatio;
  loupe.style.width = loupe.style.height = LOUPE + 'px';

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const v = paper.view, rect = canvas.getBoundingClientRect();
    const mouse = v.viewToProject(P(e.clientX - rect.left, e.clientY - rect.top));
    const z = Math.min(200, Math.max(0.02, v.zoom * Math.exp(-e.deltaY * 0.0015)));
    const ratio = v.zoom / z;
    v.zoom = z;
    v.center = mouse.add(v.center.subtract(mouse).multiply(ratio));
    placeOverlays();
    drawLoupe(e.clientX, e.clientY);
  }, { passive: false });

  let drag = null;
  canvas.addEventListener('pointerdown', e => {
    drag = { x: e.clientX, y: e.clientY }; stageWrap.classList.add('dragging');
    canvas.setPointerCapture(e.pointerId); loupe.hidden = true;
  });
  canvas.addEventListener('pointermove', e => {
    if (!drag) { drawLoupe(e.clientX, e.clientY); return; }
    const v = paper.view;
    v.center = v.center.subtract(P(e.clientX - drag.x, e.clientY - drag.y).divide(v.zoom));
    drag = { x: e.clientX, y: e.clientY };
    placeOverlays();
  });
  const endDrag = () => { drag = null; stageWrap.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { loupe.hidden = true; });

  const knob = $('wipe');
  let wiping = false;
  knob.addEventListener('pointerdown', e => { wiping = true; knob.setPointerCapture(e.pointerId); e.preventDefault(); });
  knob.addEventListener('pointermove', e => {
    if (!wiping || !scene) return;
    const rect = canvas.getBoundingClientRect();
    const p = paper.view.viewToProject(P(e.clientX - rect.left, 0));
    wipe = Math.min(1, Math.max(0, (p.x - scene.sheet.x) / scene.sheet.width));
    updateWipe();
  });
  knob.addEventListener('pointerup', () => { wiping = false; });

  /** Magnifier: redraws the real vector paths at 3x, with anchor points, so edges stay sharp. */
  function drawLoupe(cx, cy) {
    if (!loupeOn || !scene) { loupe.hidden = true; return; }
    const rect = canvas.getBoundingClientRect();
    const vx = cx - rect.left, vy = cy - rect.top;
    const v = paper.view, pp = v.viewToProject(P(vx, vy));
    if (!scene.sheet.contains(pp)) { loupe.hidden = true; return; }
    const dpr = devicePixelRatio, z = v.zoom * 3, half = LOUPE / 2;
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lctx.fillStyle = SHEET; lctx.fillRect(0, 0, LOUPE, LOUPE);
    lctx.setTransform(dpr * z, 0, 0, dpr * z, dpr * (half - pp.x * z), dpr * (half - pp.y * z));
    const r = half / z, x = mode === 'wipe' ? wipeX() : null;
    const visible = side => mode !== 'wipe' || (side === 'deg' ? pp.x <= x : pp.x > x);
    for (const l of scene.loupe) {
      if (!visible(l.side)) continue;
      lctx.fillStyle = INK; lctx.fill(l.p2d, 'nonzero');
      lctx.strokeStyle = ACCENT; lctx.lineWidth = 1 / z; lctx.stroke(l.p2d);
      lctx.fillStyle = ACCENT;
      const d = 2 / z;
      for (let i = 0; i < l.pts.length; i += 2) {
        const px = l.pts[i], py = l.pts[i + 1];
        if (Math.abs(px - pp.x) < r && Math.abs(py - pp.y) < r) lctx.fillRect(px - d, py - d, 2 * d, 2 * d);
      }
    }
    loupe.hidden = false;
    const left = vx + 24 + LOUPE > stageWrap.clientWidth ? vx - 24 - LOUPE : vx + 24;
    const top = vy + 24 + LOUPE > stageWrap.clientHeight ? vy - 24 - LOUPE : vy + 24;
    loupe.style.left = left + 'px'; loupe.style.top = top + 'px';
  }

  new ResizeObserver(() => {
    paper.view.viewSize = new paper.Size(stageWrap.clientWidth, stageWrap.clientHeight);
    placeOverlays();
  }).observe(stageWrap);

  // test hook for automated checks
  window.XTD = {
    process: (text, seed, settings) => {
      const f = JSON.parse(JSON.stringify(fx));
      if (settings) Object.assign(f, settings);
      const res = process(textSource(text), seed, f);
      return { ms: res.ms, stats: res.stats, ...buildSvg(res, text), result: res };
    },
    vectorOnly, hash,
  };

  opentype.load(FONT_URL, (err, f) => {
    if (err) { $('sourceNote').textContent = 'Font failed to load: ' + err; return; }
    font = f;
    source = textSource($('text').value);
    run(true);
  });
})();
