(function () {
  "use strict";

  const baseCanvas = window.MooreCanvas;
  if (!baseCanvas || typeof baseCanvas.render !== "function") return;
  const baseRender = baseCanvas.render.bind(baseCanvas);
  const getMooreMeta = baseCanvas.getMooreMeta.bind(baseCanvas);
  const resetLayout = baseCanvas.resetLayout.bind(baseCanvas);

  const NS = "http://www.w3.org/2000/svg";
  const NODE_R = 32;
  const HALO_R = 39; // NODE_R + 7px active halo
  const VIEWBOX_MARGIN = 12;
  const CIRCLED = ["①", "②", "③", "④", "⑤", "⑥", "⑦", "⑧", "⑨", "⑩", "⑪", "⑫"];

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null) node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function storageKey(aut) {
    return "moore-pos-hollow-v1:" + (aut.automatonId || aut.name || "default");
  }

  function loadPositions(aut) {
    try {
      const raw = localStorage.getItem(storageKey(aut));
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }

  function savePositions(aut, posMap) {
    try {
      const obj = {};
      for (const [id, p] of posMap.entries()) {
        obj[id] = { x: Math.round(p.x), y: Math.round(p.y) };
      }
      localStorage.setItem(storageKey(aut), JSON.stringify(obj));
    } catch {}
  }

  const SHORT_LABEL_MIN = 14;
  const SHORT_LABEL_MAX = 20;

  function shortLabel(full, chordPx) {
    const clean = String(full || "").trim();
    let budget = SHORT_LABEL_MIN;
    if (Number.isFinite(chordPx)) {
      if (chordPx >= 260) budget = 20;
      else if (chordPx >= 190) budget = 18;
      else if (chordPx >= 110) budget = 16;
      else budget = 14;
    }
    budget = Math.max(SHORT_LABEL_MIN, Math.min(SHORT_LABEL_MAX, budget));
    if (clean.length <= budget) return clean;
    return clean.slice(0, budget - 1) + "…";
  }

  function snapHalf(v) {
    return Math.round(v * 2) / 2;
  }

  function analyzeColumns(aut) {
    const states = aut.states || [];
    const adj = new Map();
    for (const t of aut.transitions || []) {
      const arr = adj.get(t.from) || [];
      arr.push(t.to);
      adj.set(t.from, arr);
    }
    const depth = new Map();
    const start = aut.initialState || (states[0] && states[0].id);
    if (start) {
      depth.set(start, 0);
      const q = [start];
      while (q.length > 0) {
        const cur = q.shift();
        const d = depth.get(cur);
        for (const nxt of adj.get(cur) || []) {
          if (!depth.has(nxt)) {
            depth.set(nxt, d + 1);
            q.push(nxt);
          }
        }
      }
    }
    let maxD = 0;
    for (const s of states) {
      if (!depth.has(s.id)) depth.set(s.id, maxD + 1);
      maxD = Math.max(maxD, depth.get(s.id));
    }
    const cols = new Map();
    for (const s of states) {
      const d = depth.get(s.id);
      const list = cols.get(d) || [];
      list.push(s.id);
      cols.set(d, list);
    }
    const colKeys = [...cols.keys()].sort((a, b) => a - b);
    let maxRows = 1;
    for (const ids of cols.values()) {
      if (ids.length > maxRows) maxRows = ids.length;
    }
    return { colKeys, cols, colCount: Math.max(1, colKeys.length), maxRows };
  }

  function computeLayout(aut) {
    const states = aut.states || [];
    const n = states.length;
    const { colKeys, cols, colCount, maxRows } = analyzeColumns(aut);
    const vw = Math.max(880, colCount * 168 + 140);
    const vh = Math.max(430, maxRows * 136 + 150);
    const pos = new Map();
    if (n === 0) return { vw, vh, pos };

    // Classic 4-state Moore Machine B diamond centered in dynamic viewBox
    if (n === 4) {
      const cx = vw / 2;
      const cy = vh / 2;
      const coords = [
        { x: cx - 250, y: cy },
        { x: cx, y: cy - 118 },
        { x: cx, y: cy + 118 },
        { x: cx + 250, y: cy },
      ];
      states.forEach((s, i) => pos.set(s.id, { ...coords[i] }));
      return { vw, vh, pos };
    }

    // Generous 6-state arched layout with zero pill collisions
    if (n === 6) {
      const sx = vw / 880;
      const sy = vh / 430;
      const coords = [
        { x: 132 * sx, y: 294 * sy },
        { x: 170 * sx, y: 112 * sy },
        { x: 382 * sx, y: 102 * sy },
        { x: 566 * sx, y: 332 * sy },
        { x: 608 * sx, y: 118 * sy },
        { x: 778 * sx, y: 184 * sy },
      ];
      states.forEach((s, i) => pos.set(s.id, { x: coords[i].x, y: coords[i].y }));
      return { vw, vh, pos };
    }

    // Balanced 7-state layout
    if (n === 7) {
      const sx = vw / 880;
      const sy = vh / 430;
      const coords = [
        { x: 126 * sx, y: 238 * sy },
        { x: 266 * sx, y: 108 * sy },
        { x: 294 * sx, y: 336 * sy },
        { x: 462 * sx, y: 186 * sy },
        { x: 616 * sx, y: 336 * sy },
        { x: 642 * sx, y: 108 * sy },
        { x: 782 * sx, y: 226 * sy },
      ];
      states.forEach((s, i) => pos.set(s.id, { x: coords[i].x, y: coords[i].y }));
      return { vw, vh, pos };
    }

    const leftPad = 138;
    const rightPad = 96;
    const usableW = vw - leftPad - rightPad;
    const stepX = colKeys.length > 1 ? usableW / (colKeys.length - 1) : 0;

    colKeys.forEach((ck, ci) => {
      const ids = cols.get(ck);
      const x = colKeys.length === 1 ? vw / 2 : leftPad + ci * stepX;
      if (ids.length === 1) {
        const stagger = colKeys.length >= 4 ? (ci % 2 === 0 ? -38 : 38) : 0;
        pos.set(ids[0], { x, y: vh / 2 + stagger });
      } else {
        const span = Math.min(vh - 170, (ids.length - 1) * 138);
        const topY = vh / 2 - span / 2;
        ids.forEach((id, ri) => {
          pos.set(id, { x, y: topY + (span * ri) / (ids.length - 1) });
        });
      }
    });
    return { vw, vh, pos };
  }

  function buildDefs(svg, vw, vh) {
    const defs = svgEl("defs");

    const dots = svgEl("pattern", { id: "moore-dots", width: 22, height: 22, patternUnits: "userSpaceOnUse" });
    dots.appendChild(svgEl("circle", { cx: 11, cy: 11, r: 0.85, fill: "var(--svg-dot-grid)" }));
    defs.appendChild(dots);

    // Dynamic full-viewBox filter bounds prevent clipping on wide graphs!
    const flt = svgEl("filter", {
      id: "pencil-stroke",
      filterUnits: "userSpaceOnUse",
      x: -80,
      y: -80,
      width: vw + 160,
      height: vh + 160,
    });
    flt.appendChild(svgEl("feTurbulence", { type: "fractalNoise", baseFrequency: "0.038", numOctaves: 2, result: "n" }));
    flt.appendChild(svgEl("feDisplacementMap", { in: "SourceGraphic", in2: "n", scale: "0.85", xChannelSelector: "R", yChannelSelector: "G" }));
    defs.appendChild(flt);

    const roles = [
      ["initial", "var(--state-initial-fill)"],
      ["normal", "var(--state-normal-fill)"],
      ["gate", "var(--state-gate-fill)"],
      ["accept", "var(--state-accept-fill)"],
    ];
    for (const [role, fillVar] of roles) {
      const pat = svgEl("pattern", {
        id: "hatch-" + role,
        width: 7,
        height: 7,
        patternUnits: "userSpaceOnUse",
        patternTransform: "rotate(42)",
      });
      pat.appendChild(svgEl("rect", { width: 7, height: 7, fill: fillVar }));
      pat.appendChild(svgEl("line", { x1: 0, y1: 0, x2: 0, y2: 7, stroke: "var(--hatch-stroke)", "stroke-width": 1.35 }));
      defs.appendChild(pat);
    }

    const markers = [
      ["arrow-default", "var(--svg-edge)"],
      ["arrow-active", "var(--svg-edge-active)"],
      ["arrow-bp", "var(--svg-edge-bp)"],
    ];
    for (const [id, color] of markers) {
      const mk = svgEl("marker", {
        id,
        viewBox: "0 0 10 8",
        refX: 9,
        refY: 4,
        markerWidth: 8.5,
        markerHeight: 7,
        orient: "auto",
      });
      mk.appendChild(svgEl("path", { d: "M 0.5 0.8 L 9.2 4 L 0.5 7.2 L 2.2 4 Z", fill: color }));
      defs.appendChild(mk);
    }

    svg.appendChild(defs);
  }

  function groupEdges(transitions) {
    const map = new Map();
    for (const t of transitions || []) {
      const key = t.from + "->" + t.to;
      let g = map.get(key);
      if (!g) {
        g = {
          key,
          from: t.from,
          to: t.to,
          events: [],
          guards: [],
          transitionIds: [],
          breakpoint: false,
          primaryTransition: t,
        };
        map.set(key, g);
      }
      if (!g.events.includes(t.event)) g.events.push(t.event);
      if (t.guard && !g.guards.includes(t.guard)) g.guards.push(t.guard);
      g.transitionIds.push(t.id);
      if (t.breakpoint) g.breakpoint = true;
    }
    return [...map.values()];
  }

  function computeEdgeGeometry(g, posMap, hasReverse, centroid, colIndex) {
    const p1 = posMap.get(g.from);
    const p2 = posMap.get(g.to);
    if (!p1 || !p2) return null;

    if (g.from === g.to) {
      const vx = p1.x - centroid.x;
      const vy = p1.y - centroid.y;
      const len = Math.hypot(vx, vy) || 1;
      const ux = len < 10 ? 1 : vx / len;
      const uy = len < 10 ? 0 : vy / len;
      const a1 = Math.atan2(uy, ux) - 0.52;
      const a2 = Math.atan2(uy, ux) + 0.52;
      const sx = p1.x + Math.cos(a1) * (NODE_R + 2);
      const sy = p1.y + Math.sin(a1) * (NODE_R + 2);
      const ex = p1.x + Math.cos(a2) * (NODE_R + 3);
      const ey = p1.y + Math.sin(a2) * (NODE_R + 3);
      const c1x = p1.x + Math.cos(a1 - 0.25) * (NODE_R + 62);
      const c1y = p1.y + Math.sin(a1 - 0.25) * (NODE_R + 62);
      const c2x = p1.x + Math.cos(a2 + 0.25) * (NODE_R + 62);
      const c2y = p1.y + Math.sin(a2 + 0.25) * (NODE_R + 62);
      const lx = p1.x + ux * (NODE_R + 60);
      const ly = p1.y + uy * (NODE_R + 60);
      const bx = p1.x + Math.cos(a1 - 0.1) * (NODE_R + 26);
      const by = p1.y + Math.sin(a1 - 0.1) * (NODE_R + 26);
      return { d: `M ${sx} ${sy} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${ex} ${ey}`, lx, ly, bx, by };
    }

    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const nx = -uy;
    const ny = ux;

    // Parallel bidirectional arrows with staggered pill anchors (t = 0.37 vs t = 0.63)
    if (hasReverse) {
      const sep = 13;
      const rPad = NODE_R + 4;
      const sx = snapHalf(p1.x + ux * rPad + nx * sep);
      const sy = snapHalf(p1.y + uy * rPad + ny * sep);
      const ex = snapHalf(p2.x - ux * (rPad + 2) + nx * sep);
      const ey = snapHalf(p2.y - uy * (rPad + 2) + ny * sep);
      const t = g.from < g.to ? 0.37 : 0.63;
      const lx = sx + (ex - sx) * t + nx * 16;
      const ly = sy + (ey - sy) * t + ny * 16;
      const bt = g.from < g.to ? 0.18 : 0.82;
      const bx = sx + (ex - sx) * bt + nx * 12;
      const by = sy + (ey - sy) * bt + ny * 12;
      return { d: `M ${sx} ${sy} L ${ex} ${ey}`, lx, ly, bx, by };
    }

    const isBackward = dx < -45;
    const cFrom = colIndex ? colIndex.get(g.from) : undefined;
    const cTo = colIndex ? colIndex.get(g.to) : undefined;
    // Intermediate-node chord bypass: skip/back edges spanning >= 2 layout columns arc clear of nodes.
    const isSkipEdge = Number.isFinite(cFrom) && Number.isFinite(cTo) && Math.abs(cTo - cFrom) >= 2;
    const curve = isBackward ? 78 : isSkipEdge ? 64 : dist > 280 ? 36 : 0;
    const rPad = NODE_R + 4;
    if (curve === 0) {
      const sx = snapHalf(p1.x + ux * rPad);
      const sy = snapHalf(p1.y + uy * rPad);
      const ex = snapHalf(p2.x - ux * (rPad + 2));
      const ey = snapHalf(p2.y - uy * (rPad + 2));
      const lx = (sx + ex) / 2 + nx * 14;
      const ly = (sy + ey) / 2 + ny * 14;
      const bx = sx + (ex - sx) * 0.22 - nx * 14;
      const by = sy + (ey - sy) * 0.22 - ny * 14;
      return { d: `M ${sx} ${sy} L ${ex} ${ey}`, lx, ly, bx, by };
    }

    const mx = (p1.x + p2.x) / 2 + nx * curve;
    const my = (p1.y + p2.y) / 2 + ny * curve;
    const sa = Math.atan2(my - p1.y, mx - p1.x);
    const ea = Math.atan2(my - p2.y, mx - p2.x);
    const sx = p1.x + Math.cos(sa) * rPad;
    const sy = p1.y + Math.sin(sa) * rPad;
    const ex = p2.x + Math.cos(ea) * (rPad + 2);
    const ey = p2.y + Math.sin(ea) * (rPad + 2);
    const lx = 0.25 * sx + 0.5 * mx + 0.25 * ex;
    const ly = 0.25 * sy + 0.5 * my + 0.25 * ey;
    const bx = 0.774 * sx + 0.211 * mx + 0.014 * ex - nx * 6;
    const by = 0.774 * sy + 0.211 * my + 0.014 * ey - ny * 6;
    return { d: `M ${sx} ${sy} Q ${mx} ${my} ${ex} ${ey}`, lx, ly, bx, by };
  }

  function clampBox(item, vw, vh, margin) {
    const minX = item.w / 2 + margin;
    const maxX = vw - item.w / 2 - margin;
    const minY = item.h / 2 + margin;
    const maxY = vh - item.h / 2 - margin;
    item.x = Math.max(minX, Math.min(maxX, item.x));
    item.y = Math.max(minY, Math.min(maxY, item.y));
  }

  function pushOutOfRect(box, obs, pad) {
    const dx = box.x - obs.cx;
    const dy = box.y - obs.cy;
    const halfW = box.w / 2 + obs.hw + pad;
    const halfH = box.h / 2 + obs.hh + pad;
    const ovX = halfW - Math.abs(dx);
    const ovY = halfH - Math.abs(dy);
    if (ovX > 0 && ovY > 0) {
      if (ovX < ovY) {
        box.x += (dx >= 0 ? 1 : -1) * (ovX + 0.5);
      } else {
        box.y += (dy >= 0 ? 1 : -1) * (ovY + 0.5);
      }
      return true;
    }
    return false;
  }

  function pushOutOfCircle(box, cx, cy, r, pad) {
    // Closest point on rectangle to circle center
    const rx = Math.max(box.x - box.w / 2, Math.min(cx, box.x + box.w / 2));
    const ry = Math.max(box.y - box.h / 2, Math.min(cy, box.y + box.h / 2));
    const dx = rx - cx;
    const dy = ry - cy;
    const dist = Math.hypot(dx, dy);
    const limit = r + pad;
    if (dist < limit) {
      const push = limit - dist + 0.6;
      const nx = dist > 0.01 ? dx / dist : (box.x >= cx ? 1 : -1);
      const ny = dist > 0.01 ? dy / dist : (box.y >= cy ? 1 : -1);
      box.x += nx * push;
      box.y += ny * push;
      return true;
    }
    return false;
  }

  /**
   * Analytical zero-DOM-read 2D collision solver avoiding ALL 5 obstacle classes:
   *  1) State nodes + active halo (r = 39)
   *  2) .svg-node-sub text rect
   *  3) .svg-bp-chip rect
   *  4) .svg-step-badge circle
   *  5) Entry dot/label + 12px viewBox margin
   */
  function resolvePillOverlaps(items, states, posMap, mooreMeta, vw, vh, entryPt) {
    const circleObs = [];
    const rectObs = [];

    // Obstacle 1, 2, 3: Nodes + halo (r=39), subtitle rect, BP chip rect
    for (const s of states) {
      const p = posMap.get(s.id);
      if (!p) continue;
      const meta = mooreMeta.get(s.id);
      circleObs.push({ cx: p.x, cy: p.y, r: HALO_R });
      if (meta && !meta.isClassicQ) {
        const subW = Math.max(40, s.id.length * 6.4 + 8);
        rectObs.push({ cx: p.x, cy: p.y + NODE_R + 15, hw: subW / 2, hh: 11 });
      }
      if (meta && meta.hasBp) {
        const bpW = Math.max(52, ("BP: " + s.breakpointTools[0]).length * 6.5 + 14);
        rectObs.push({ cx: p.x, cy: p.y - (NODE_R + 16), hw: bpW / 2, hh: 11 });
      }
    }

    // Obstacle 5: Entry dot + "Entry" label
    if (entryPt) {
      rectObs.push({ cx: entryPt.x + 12, cy: entryPt.y - 6, hw: 28, hh: 18 });
    }

    // First relax step-badges (Obstacle 4) clear of nodes + halo + subtitles + BP chips
    const badges = items.map((it) => ({ x: it.bx, y: it.by, w: 18, h: 18, ref: it }));
    for (let iter = 0; iter < 16; iter++) {
      let moved = false;
      for (const b of badges) {
        for (const c of circleObs) {
          if (pushOutOfCircle(b, c.cx, c.cy, c.r, 3)) moved = true;
        }
        for (const r of rectObs) {
          if (pushOutOfRect(b, r, 3)) moved = true;
        }
        clampBox(b, vw, vh, VIEWBOX_MARGIN);
      }
      for (let i = 0; i < badges.length; i++) {
        for (let j = i + 1; j < badges.length; j++) {
          if (pushOutOfRect(badges[j], { cx: badges[i].x, cy: badges[i].y, hw: 9, hh: 9 }, 3)) moved = true;
        }
      }
      if (!moved) break;
    }
    // Now relax edge pills clear of Obstacles 1, 2, 3, 4 (badges), 5 (Entry), and each other
    const badgeObs = badges.map((b) => ({ cx: b.x, cy: b.y, r: 9.5 }));
    const pillPad = 6;
    for (let iter = 0; iter < 48; iter++) {
      let moved = false;
      for (const it of items) {
        for (const c of circleObs) {
          if (pushOutOfCircle(it, c.cx, c.cy, c.r, 4)) moved = true;
        }
        for (const r of rectObs) {
          if (pushOutOfRect(it, r, 5)) moved = true;
        }
        for (const b of badgeObs) {
          if (pushOutOfCircle(it, b.cx, b.cy, b.r, 3)) moved = true;
        }
        clampBox(it, vw, vh, VIEWBOX_MARGIN);
      }

      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const minX = (a.w + b.w) / 2 + pillPad;
          const minY = (a.h + b.h) / 2 + pillPad;
          const ovX = minX - Math.abs(dx);
          const ovY = minY - Math.abs(dy);
          if (ovX > 0 && ovY > 0) {
            moved = true;
            if (ovY <= ovX) {
              const dir = dy === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dy);
              const shift = ovY / 2 + 0.5;
              a.y -= dir * shift;
              b.y += dir * shift;
            } else {
              const dir = dx === 0 ? (i % 2 === 0 ? 1 : -1) : Math.sign(dx);
              const shift = ovX / 2 + 0.5;
              a.x -= dir * shift;
              b.x += dir * shift;
            }
            clampBox(a, vw, vh, VIEWBOX_MARGIN);
            clampBox(b, vw, vh, VIEWBOX_MARGIN);
          }
        }
      }

      // Co-relax step badges against settled pill boxes so longer chord-aware labels stay collision-free.
      for (const b of badges) {
        for (const c of circleObs) {
          if (pushOutOfCircle(b, c.cx, c.cy, c.r, 3)) moved = true;
        }
        for (const r of rectObs) {
          if (pushOutOfRect(b, r, 3)) moved = true;
        }
        for (const it of items) {
          if (pushOutOfRect(b, { cx: it.x, cy: it.y, hw: it.w / 2, hh: it.h / 2 }, 4)) moved = true;
        }
        clampBox(b, vw, vh, VIEWBOX_MARGIN);
      }
      for (let i = 0; i < badges.length; i++) {
        for (let j = i + 1; j < badges.length; j++) {
          if (pushOutOfRect(badges[j], { cx: badges[i].x, cy: badges[i].y, hw: 9, hh: 9 }, 3)) moved = true;
        }
      }
      for (let i = 0; i < badges.length; i++) {
        badges[i].ref.bx = badges[i].x;
        badges[i].ref.by = badges[i].y;
        badgeObs[i].cx = badges[i].x;
        badgeObs[i].cy = badges[i].y;
      }
      if (!moved) break;
    }
    const collides = (it, x, y) => {
      if (
        x - it.w / 2 < VIEWBOX_MARGIN ||
        x + it.w / 2 > vw - VIEWBOX_MARGIN ||
        y - it.h / 2 < VIEWBOX_MARGIN ||
        y + it.h / 2 > vh - VIEWBOX_MARGIN
      ) {
        return true;
      }
      const probe = { x, y, w: it.w, h: it.h };
      for (const c of circleObs) {
        if (pushOutOfCircle({ ...probe }, c.cx, c.cy, c.r, 4)) return true;
      }
      for (const r of rectObs) {
        if (pushOutOfRect({ ...probe }, r, 5)) return true;
      }
      for (const b of badges) {
        if (pushOutOfCircle({ ...probe }, b.x, b.y, 9.5, 3)) return true;
      }
      for (const other of items) {
        if (other === it) continue;
        if (
          Math.abs(other.x - x) < (other.w + it.w) / 2 + pillPad &&
          Math.abs(other.y - y) < (other.h + it.h) / 2 + pillPad
        ) {
          return true;
        }
      }
      return false;
    };
    for (const it of items) {
      if (!collides(it, it.x, it.y)) continue;
      const startX = it.x;
      const startY = it.y;
      let placed = false;
      for (let radius = 24; radius <= 200 && !placed; radius += 14) {
        for (let k = 0; k < 16; k++) {
          const angle = (k / 16) * Math.PI * 2;
          const nx = startX + Math.cos(angle) * radius;
          const ny = startY + Math.sin(angle) * radius;
          if (!collides(it, nx, ny)) {
            it.x = nx;
            it.y = ny;
            placed = true;
            break;
          }
        }
      }
    }
    for (const b of badges) {
      b.ref.bx = b.x;
      b.ref.by = b.y;
    }
  }

  function renderHollow(container, opts, callbacks) {
    const aut = opts.automaton;
    const connectMode = Boolean(opts.connectMode);
    const hatched = opts.canvasStyle !== "ink";
    const selectedState = opts.selectedState || (aut ? aut.currentState : null);
    const c4OwnerLabel = typeof opts.c4OwnerLabel === "string" ? opts.c4OwnerLabel.trim() : "";

    while (container.firstChild) container.removeChild(container.firstChild);
    if (!aut || !aut.states || aut.states.length === 0) return;

    const mooreMeta = getMooreMeta(aut);
    const layout = computeLayout(aut);
    const vw = layout.vw;
    const vh = layout.vh;
    const posMap = layout.pos;
    const saved = loadPositions(aut);
    if (saved) {
      for (const s of aut.states) {
        if (saved[s.id] && Number.isFinite(saved[s.id].x) && Number.isFinite(saved[s.id].y)) {
          posMap.set(s.id, {
            x: Math.max(48, Math.min(vw - 48, saved[s.id].x)),
            y: Math.max(48, Math.min(vh - 48, saved[s.id].y)),
          });
        }
      }
    }

    const colInfo = analyzeColumns(aut);
    const colIndex = new Map();
    colInfo.colKeys.forEach((ck, ci) => {
      for (const id of colInfo.cols.get(ck) || []) colIndex.set(id, ci);
    });

    const svg = svgEl("svg", {
      class: "automaton-svg",
      viewBox: `0 0 ${vw} ${vh}`,
      "data-vw": String(vw),
      "data-vh": String(vh),
      role: "img",
      "aria-label": `${aut.name} state transition diagram`,
    });
    buildDefs(svg, vw, vh);
    svg.appendChild(svgEl("rect", { width: vw, height: vh, fill: "url(#moore-dots)" }));

    // 4 explicit SVG layers (+ optional subtle C4 frame & rubberLine):
    // layer-entry -> layer-edges (paths only) -> layer-nodes -> layer-labels (topmost: badgeG + pillG + bpChipG)
    const frameLayer = svgEl("g", { class: "layer-c4-frame" });
    const entryLayer = svgEl("g", { class: "layer-entry" });
    const edgeLayer = svgEl("g", { class: "layer-edges" });
    const nodeLayer = svgEl("g", { class: "layer-nodes" });
    const labelLayer = svgEl("g", { class: "layer-labels" });
    const rubberLine = svgEl("line", { class: "svg-rubber-line", visibility: "hidden" });
    svg.appendChild(frameLayer);
    svg.appendChild(entryLayer);
    svg.appendChild(edgeLayer);
    svg.appendChild(nodeLayer);
    svg.appendChild(labelLayer);
    svg.appendChild(rubberLine);

    if (c4OwnerLabel) {
      const tagText = `Owner: ${c4OwnerLabel}`;
      const tagW = Math.max(78, tagText.length * 6.3 + 16);
      frameLayer.appendChild(svgEl("rect", {
        class: "svg-c4-owner-frame",
        x: VIEWBOX_MARGIN,
        y: VIEWBOX_MARGIN,
        width: vw - VIEWBOX_MARGIN * 2,
        height: vh - VIEWBOX_MARGIN * 2,
        rx: 10,
        fill: "none",
        stroke: "var(--border-strong, #B8AF9E)",
        "stroke-width": 1,
        "stroke-dasharray": "5 4",
        opacity: 0.78,
      }));
      const tagG = svgEl("g", { class: "svg-c4-owner-tag", transform: `translate(${VIEWBOX_MARGIN + 12}, ${VIEWBOX_MARGIN})` });
      tagG.appendChild(svgEl("rect", {
        x: 0,
        y: -9,
        width: tagW,
        height: 18,
        rx: 4,
        fill: "var(--svg-stage-bg, #F8F5EC)",
        stroke: "var(--divider-hairline, #DFD9CC)",
        "stroke-width": 1,
      }));
      tagG.appendChild(svgEl("text", {
        x: 8,
        y: 3.5,
        fill: "var(--text-muted, #5C564E)",
        "font-size": 10.5,
        "font-family": "var(--font-mono, ui-monospace, monospace)",
      }, tagText));
      frameLayer.appendChild(tagG);
    }

    const grouped = groupEdges(aut.transitions);
    const pairKeys = new Set(grouped.map((g) => g.key));
    const edgeRefs = [];
    const bpChips = [];

    function calcCentroid() {
      let cx = 0;
      let cy = 0;
      for (const p of posMap.values()) {
        cx += p.x;
        cy += p.y;
      }
      return { x: cx / posMap.size, y: cy / posMap.size };
    }

    const entryDot = svgEl("circle", { r: 4.5, fill: "var(--svg-entry-dot)" });
    const entryText = svgEl("text", { class: "svg-entry-label" }, "Entry");
    const entryPath = svgEl("path", {
      class: "svg-edge-path",
      "marker-end": "url(#arrow-default)",
      filter: "url(#pencil-stroke)",
    });
    entryLayer.appendChild(entryPath);
    entryLayer.appendChild(entryDot);
    entryLayer.appendChild(entryText);

    function updateEntry() {
      const p0 = posMap.get(aut.initialState);
      if (!p0) return null;
      const ex = Math.max(VIEWBOX_MARGIN + 18, p0.x - 86);
      const ey = p0.y;
      entryDot.setAttribute("cx", ex);
      entryDot.setAttribute("cy", ey);
      entryText.setAttribute("x", ex);
      entryText.setAttribute("y", ey - 11);
      entryPath.setAttribute("d", `M ${ex + 6} ${ey} L ${p0.x - NODE_R - 5} ${ey}`);
      return { x: ex, y: ey };
    }

    // Build edges: paths go into layer-edges; badgeG + pillG go into topmost layer-labels
    grouped.forEach((g, idx) => {
      const isOutgoing = g.from === aut.currentState;
      const marker = g.breakpoint
        ? "url(#arrow-bp)"
        : isOutgoing
        ? "url(#arrow-active)"
        : "url(#arrow-default)";
      const pathCls = "svg-edge-path" + (isOutgoing ? " is-active" : "") + (g.breakpoint ? " is-bp" : "");
      const path = svgEl("path", { class: pathCls, "marker-end": marker, filter: "url(#pencil-stroke)" });

      const badgeG = svgEl("g", { class: "svg-step-badge" });
      badgeG.appendChild(svgEl("circle", { r: 8.5 }));
      badgeG.appendChild(svgEl("text", {}, CIRCLED[idx] || String(idx + 1)));

      const pFrom = posMap.get(g.from);
      const pTo = posMap.get(g.to);
      const chord = pFrom && pTo ? Math.hypot(pTo.x - pFrom.x, pTo.y - pFrom.y) : 0;
      const fullEventText = g.events.join(", ");
      const guardSuffix = g.guards.length > 0 ? ` [${g.guards.join(", ")}]` : "";
      const fullLabel = `${fullEventText}${guardSuffix}`;
      const displayLabel = shortLabel(fullEventText, chord);
      const pillW = Math.max(44, displayLabel.length * 7.1 + (g.breakpoint ? 26 : 16));
      const pillH = 26;
      const tether = svgEl("line", { class: "svg-pill-tether", visibility: "hidden" });

      const pillG = svgEl("g", {
        class: "svg-edge-pill" + (g.breakpoint ? " is-bp" : isOutgoing ? " is-active" : ""),
        role: "button",
        tabindex: "0",
        "data-testid": "edge-pill-" + g.primaryTransition.id,
        "data-full-label": fullLabel,
        "aria-label": `Transition ${g.from} to ${g.to} on ${fullLabel}. Press Enter to toggle breakpoint.`,
      });
      pillG.appendChild(svgEl("title", null, `Transition ${g.from} → ${g.to} on ${fullLabel} (Click: toggle BP · Shift+Click: step)`));
      pillG.appendChild(svgEl("rect", { x: -pillW / 2, y: -pillH / 2, width: pillW, height: pillH, rx: 13 }));
      if (g.breakpoint) {
        pillG.appendChild(svgEl("circle", { cx: -pillW / 2 + 10, cy: 0, r: 3.5, fill: "var(--danger-solid)" }));
      }
      pillG.appendChild(svgEl("text", { class: "svg-edge-text", x: g.breakpoint ? 5 : 0, y: 0 }, displayLabel));

      const onActivateEdge = (ev) => {
        ev.stopPropagation();
        if (ev.shiftKey && callbacks.onStepEvent) {
          callbacks.onStepEvent(g.events[0], g.to);
        } else if (callbacks.onToggleBreakpoint) {
          callbacks.onToggleBreakpoint(g.primaryTransition.id);
        }
      };
      pillG.addEventListener("click", onActivateEdge);
      pillG.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onActivateEdge(ev);
        }
      });

      edgeLayer.appendChild(path);
      labelLayer.appendChild(tether);
      labelLayer.appendChild(badgeG);
      labelLayer.appendChild(pillG);
      edgeRefs.push({
        g,
        path,
        badgeG,
        pillG,
        tether,
        pillW,
        pillH,
        hasReverse: g.from !== g.to && pairKeys.has(g.to + "->" + g.from),
      });
    });

    function updateBpChips() {
      for (const chip of bpChips) {
        const p = posMap.get(chip.stateId);
        if (!p) continue;
        chip.el.setAttribute("transform", `translate(${p.x.toFixed(1)}, ${(p.y - (NODE_R + 16)).toFixed(1)})`);
      }
    }

    function updateAllEdges() {
      const centroid = calcCentroid();
      const entryPt = updateEntry();
      const layoutItems = [];
      for (const ref of edgeRefs) {
        const geom = computeEdgeGeometry(ref.g, posMap, ref.hasReverse, centroid, colIndex);
        if (!geom) continue;
        ref.path.setAttribute("d", geom.d);
        layoutItems.push({
          ref,
          x: geom.lx,
          y: geom.ly,
          ax: geom.lx,
          ay: geom.ly,
          w: ref.pillW,
          h: ref.pillH,
          bx: geom.bx,
          by: geom.by,
        });
      }
      resolvePillOverlaps(layoutItems, aut.states, posMap, mooreMeta, vw, vh, entryPt);
      for (const item of layoutItems) {
        item.ref.pillG.setAttribute("transform", `translate(${item.x.toFixed(1)}, ${item.y.toFixed(1)})`);
        item.ref.badgeG.setAttribute("transform", `translate(${item.bx.toFixed(1)}, ${item.by.toFixed(1)})`);
        const dx = item.x - item.ax;
        const dy = item.y - item.ay;
        const displacement = Math.hypot(dx, dy);
        if (displacement > 18) {
          const uxT = dx / displacement;
          const uyT = dy / displacement;
          const endX = item.x - uxT * Math.min(item.w / 2, displacement * 0.5);
          const endY = item.y - uyT * Math.min(item.h / 2, displacement * 0.5);
          item.ref.tether.setAttribute("x1", item.ax.toFixed(1));
          item.ref.tether.setAttribute("y1", item.ay.toFixed(1));
          item.ref.tether.setAttribute("x2", endX.toFixed(1));
          item.ref.tether.setAttribute("y2", endY.toFixed(1));
          item.ref.tether.removeAttribute("visibility");
        } else {
          item.ref.tether.setAttribute("visibility", "hidden");
        }
      }
      updateBpChips();
    }

    function clientToSvg(clientX, clientY) {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      return ctm ? pt.matrixTransform(ctm.inverse()) : { x: 0, y: 0 };
    }

    for (const s of aut.states) {
      const p = posMap.get(s.id);
      const meta = mooreMeta.get(s.id);
      const isCurrent = s.id === aut.currentState;
      const isSelected = s.id === selectedState;
      const role = meta.isAccept ? "accept" : s.kind === "initial" ? "initial" : s.kind === "gate" || meta.hasBp ? "gate" : "normal";

      const g = svgEl("g", {
        class: "svg-node",
        transform: `translate(${p.x}, ${p.y})`,
        role: "button",
        tabindex: "0",
        "data-state-id": s.id,
        "data-testid": "state-node-" + s.id,
        "aria-label": `State ${meta.qLabel} (${s.id}), output ${meta.fullOut}${isCurrent ? ", active" : ""}`,
      });

      if (isCurrent) {
        g.appendChild(svgEl("circle", { class: "svg-node-halo", r: HALO_R }));
      }

      const circleFill = hatched ? `url(#hatch-${role})` : "var(--svg-node-ink-bg)";
      const circleStroke = isSelected || isCurrent
        ? "var(--accent)"
        : hatched
        ? `var(--state-${role}-stroke)`
        : "var(--svg-node-ink-stroke)";

      g.appendChild(svgEl("circle", {
        class: "svg-node-circle",
        r: NODE_R,
        fill: circleFill,
        stroke: circleStroke,
        filter: "url(#pencil-stroke)",
      }));

      if (meta.isAccept) {
        g.appendChild(svgEl("circle", {
          class: "svg-node-inner",
          r: NODE_R - 5.5,
          stroke: circleStroke,
          filter: "url(#pencil-stroke)",
        }));
      }

      g.appendChild(svgEl("text", { class: "svg-node-moore", y: 0 }, `${meta.qLabel} ; ${meta.shortOut}`));

      if (!meta.isClassicQ) {
        const subW = Math.max(40, s.id.length * 6.4 + 10);
        g.appendChild(svgEl("rect", {
          class: "svg-node-sub-bg",
          x: -subW / 2,
          y: NODE_R + 6,
          width: subW,
          height: 15,
          rx: 4,
          fill: "var(--svg-stage-bg, #F8F5EC)",
          opacity: 0.94,
        }));
        g.appendChild(svgEl("text", { class: "svg-node-sub", y: NODE_R + 17 }, s.id));
      }

      // bpChipG goes into topmost labelLayer so no node/edge can slice it
      if (meta.hasBp) {
        const bpTxt = "BP: " + s.breakpointTools[0];
        const bpW = Math.max(52, bpTxt.length * 6.5 + 12);
        const bpG = svgEl("g", { class: "svg-bp-chip", transform: `translate(${p.x}, ${p.y - (NODE_R + 16)})` });
        bpG.appendChild(svgEl("rect", { x: -bpW / 2, y: -9, width: bpW, height: 18, rx: 9 }));
        bpG.appendChild(svgEl("text", {}, bpTxt));
        labelLayer.appendChild(bpG);
        bpChips.push({ stateId: s.id, el: bpG });
      }

      g.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        g.setPointerCapture(ev.pointerId);
        const startSvg = clientToSvg(ev.clientX, ev.clientY);
        const orig = { ...posMap.get(s.id) };
        const wiring = connectMode || ev.shiftKey;
        let moved = false;
        let rafPending = false;
        let lastPt = startSvg;

        const edgePaths = () => Array.from(svg.querySelectorAll(".svg-edge-path"));
        let suppressedFilterPaths = [];
        const suppressPencilFilter = () => {
          suppressedFilterPaths = edgePaths().filter((el) => el.hasAttribute("filter"));
          for (const p of suppressedFilterPaths) p.removeAttribute("filter");
        };
        const restorePencilFilter = () => {
          for (const p of suppressedFilterPaths) p.setAttribute("filter", "url(#pencil-stroke)");
          suppressedFilterPaths = [];
        };

        if (wiring) {
          rubberLine.setAttribute("x1", orig.x);
          rubberLine.setAttribute("y1", orig.y);
          rubberLine.setAttribute("x2", orig.x);
          rubberLine.setAttribute("y2", orig.y);
          rubberLine.setAttribute("visibility", "visible");
        } else {
          g.classList.add("is-dragging");
          suppressPencilFilter();
        }

        const applyFrame = () => {
          rafPending = false;
          if (wiring) {
            rubberLine.setAttribute("x2", lastPt.x);
            rubberLine.setAttribute("y2", lastPt.y);
          } else {
            const nx = snapHalf(Math.max(48, Math.min(vw - 48, orig.x + (lastPt.x - startSvg.x))));
            const ny = snapHalf(Math.max(48, Math.min(vh - 48, orig.y + (lastPt.y - startSvg.y))));
            posMap.set(s.id, { x: nx, y: ny });
            g.setAttribute("transform", `translate(${nx.toFixed(1)}, ${ny.toFixed(1)})`);
            updateAllEdges();
          }
        };

        const onMove = (mv) => {
          lastPt = clientToSvg(mv.clientX, mv.clientY);
          if (Math.hypot(lastPt.x - startSvg.x, lastPt.y - startSvg.y) > 4) moved = true;
          if (!rafPending) {
            rafPending = true;
            requestAnimationFrame(applyFrame);
          }
        };

        const onUp = (up) => {
          g.removeEventListener("pointermove", onMove);
          g.removeEventListener("pointerup", onUp);
          g.removeEventListener("pointercancel", onUp);
          g.classList.remove("is-dragging");
          restorePencilFilter();
          rubberLine.setAttribute("visibility", "hidden");

          if (wiring) {
            const endPt = clientToSvg(up.clientX, up.clientY);
            let targetId = null;
            for (const [id, pt] of posMap.entries()) {
              if (Math.hypot(pt.x - endPt.x, pt.y - endPt.y) <= NODE_R + 14) {
                targetId = id;
                break;
              }
            }
            if (targetId && callbacks.onConnectEdge) {
              callbacks.onConnectEdge(s.id, targetId);
            }
          } else if (moved) {
            savePositions(aut, posMap);
          } else if (callbacks.onSelectState) {
            callbacks.onSelectState(s.id);
          }
        };

        g.addEventListener("pointermove", onMove);
        g.addEventListener("pointerup", onUp);
        g.addEventListener("pointercancel", onUp);
      });

      g.addEventListener("keydown", (ev) => {
        if ((ev.key === "Enter" || ev.key === " ") && callbacks.onSelectState) {
          ev.preventDefault();
          callbacks.onSelectState(s.id);
        }
      });

      nodeLayer.appendChild(g);
    }

    updateAllEdges();
    container.appendChild(svg);
  }

  window.MooreCanvas = {
    render(container, opts, callbacks) {
      if (document.documentElement.getAttribute("data-shell") === "hollow") {
        return renderHollow(container, opts, callbacks);
      }
      return baseRender(container, opts, callbacks);
    },
    resetLayout(automatonId) {
      try {
        localStorage.removeItem("moore-pos-hollow-v1:" + automatonId);
      } catch {}
      return resetLayout(automatonId);
    },
    getMooreMeta,
    resolvePillOverlaps,
    shortLabel,
  };
})();
