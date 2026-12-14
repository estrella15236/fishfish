/* Traceable plots for the cached FishLedger workspaces. */
(function () {
  "use strict";
  const W = 620, H = 228, L = 54, R = 600, T = 17, B = 185;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const number = (value, digits = 0) => Number(value).toFixed(digits);
  const spread = (min, max, i, count) => min + (max - min) * i / (count - 1);
  const divisions = Array.from({ length: 5 }, (_, i) => i);
  const scale = (min, max, start, end) => value => start + (end - start) * (value - min) / (max - min);
  const text = (x, y, text, extra = "") => `<text class="chartText" x="${x}" y="${y}" ${extra}>${esc(text)}</text>`;
  const line = (x1, y1, x2, y2, extra = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${extra}/>`;
  const title = value => `<title>${esc(value)}</title>`;
  const svg = (id, label, inner) => `<svg id="${id}" viewBox="0 0 ${W} ${H}" aria-label="${esc(label)}">${inner}</svg>`;
  function axes(x, y, xTicks, yTicks, xLabel, yLabel) {
    return yTicks.map(v => line(L, y(v), R, y(v), 'class="chartGrid"') +
      text(L - 7, y(v) + 4, v, 'text-anchor="end"')).join("") +
      xTicks.map(v => text(x(v), B + 16, v, 'text-anchor="middle"')).join("") +
      line(L, B, R, B, 'class="chartGrid"') +
      text((L + R) / 2, H - 5, xLabel, 'text-anchor="middle"') +
      text(13, (B + T) / 2, yLabel, `text-anchor="middle" transform="rotate(-90 13 ${(B + T) / 2})"`);
  }
  function pointAttrs(action, id, label) {
    return `class="chartPoint" data-chart-action="${action}" data-chart-id="${esc(id)}" role="button" tabindex="0" aria-label="${esc(label)}"`;
  }
  function weightTicks([min, max]) {
    const target = (max - min) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(target));
    const step = [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= target) * magnitude;
    const first = Math.ceil(min / step);
    const last = Math.floor(max / step);
    return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) =>
      Number(((first + i) * step).toFixed(3)));
  }
  function drawWeightScatter(rows, selected, brushed, view) {
    const x = scale(...view.x, L, R), y = scale(...view.y, B, T);
    const low = Math.max(view.x[0], view.y[0]), high = Math.min(view.x[1], view.y[1]);
    const reference = high > low ? line(x(low), y(low), x(high), y(high), 'class="chartReference"') : "";
    const raw = axes(x, y, weightTicks(view.x), weightTicks(view.y), "Scale reading (g)", "Model estimate (g)") + reference;
    const points = [];
    const marks = rows.map(r => {
      if (r.actual < view.x[0] || r.actual > view.x[1]) return "";
      const px = x(r.actual), py = y(r.estimate);
      const color = !r.accepted ? "#798e99" : !r.interval ? "#468696" : r.within ? "#126c78" : "#9b4826";
      const focused = r.id === selected;
      const faded = brushed && !brushed.has(r.id);
      const bar = r.accepted && r.interval ? line(px, y(r.interval.lower), px, y(r.interval.upper),
        `stroke="${color}" opacity=".43" stroke-width="${focused ? 3 : 1.5}" pointer-events="none"`) : "";
      if (r.estimate < view.y[0] || r.estimate > view.y[1]) return bar;
      points.push({ r, x: px, y: py });
      const label = `${r.label}, ${number(r.actual, 1)} g weighed, ${number(r.estimate, 1)} g ${r.accepted ? "estimated" : "candidate rejected"}`;
      return `<g opacity="${faded ? 0.25 : 1}">
        ${bar}
        ${focused ? `<circle cx="${px}" cy="${py}" r="8" fill="none" stroke="#142d39" stroke-width="2" pointer-events="none" />` : ""}
        <circle ${pointAttrs("weight", r.id, label)} cx="${px}" cy="${py}" r="4.5" stroke="${color}" stroke-width="2" fill="${r.accepted && r.within ? color : "#fff"}">${title(label)}</circle>
      </g>`;
    }).join("");
    return { markup: raw + `<g clip-path="url(#fdwePlotClip)">${marks}</g>`, points };
  }

  function mountWeightScatter(container, rows, { selected, brushed, viewState, onGroup, onView }) {
    const full = Math.ceil(Math.max(100, ...rows.flatMap(row => [row.actual, row.estimate, row.interval?.upper ?? 0])) / 100) * 100;
    const home = { x: [0, full], y: [0, full] };
    container.innerHTML = svg("fdwePlot", "Measured and estimated fish weights",
      `<defs><clipPath id="fdwePlotClip"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath></defs>
      <rect class="scatterHitArea" x="${L}" y="${T}" width="${R - L}" height="${B - T}" fill="transparent"/>
      <g class="scatterContent"></g><rect class="chartBrush" hidden x="0" y="0" width="0" height="0"/>`);
    const plot = container.querySelector("#fdwePlot");
    plot.setAttribute("tabindex", "0");
    plot.setAttribute("aria-describedby", "weightPlotHint");
    const content = plot.querySelector(".scatterContent");
    const brush = plot.querySelector(".chartBrush");
    let gesture = null, suppressClick = false, points = [];
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    const boundedRange = ([min, max]) => {
      const width = clamp(max - min, full / 32, full);
      const left = clamp((max + min - width) / 2, 0, full - width);
      return [left, left + width];
    };
    const viewport = () => viewState.viewport || home;
    function setMode(mode) {
      viewState.mode = mode === "pan" && !viewState.viewport ? "zoom" : mode;
      plot.dataset.mode = viewState.mode;
      onView(!viewState.viewport);
    }
    function draw(view) {
      const next = { x: boundedRange(view.x), y: boundedRange(view.y) };
      viewState.viewport = next.x[1] - next.x[0] === full && next.y[1] - next.y[0] === full ? null : next;
      const frame = drawWeightScatter(rows, selected, brushed, viewport());
      points = frame.points;
      content.innerHTML = frame.markup;
      setMode(viewState.mode);
    }
    function zoom(factor) {
      const resized = ([min, max]) => {
        const mid = (min + max) / 2, radius = (max - min) / 2 * factor;
        return [mid - radius, mid + radius];
      };
      const view = viewport();
      if (factor < 1) viewState.mode = "pan";
      draw({ x: resized(view.x), y: resized(view.y) });
    }
    const mouse = e => new DOMPoint(e.clientX, e.clientY).matrixTransform(plot.getScreenCTM().inverse());
    function boxTo(p) {
      const x = clamp(p.x, L, R), y = clamp(p.y, T, B);
      return { x: Math.min(gesture.x, x), y: Math.min(gesture.y, y),
        width: Math.abs(x - gesture.x), height: Math.abs(y - gesture.y) };
    }
    function translate(view, dx, dy) {
      const shiftX = dx * (view.x[1] - view.x[0]) / (R - L);
      const shiftY = dy * (view.y[1] - view.y[0]) / (B - T);
      draw({ x: view.x.map(v => v + shiftX), y: view.y.map(v => v + shiftY) });
    }
    function finishGesture() {
      gesture = null;
      brush.setAttribute("hidden", "");
      delete plot.dataset.dragging;
    }
    plot.addEventListener("pointerdown", e => {
      if (e.button !== 0 || !e.isPrimary) return;
      const p = mouse(e);
      if (p.x < L || p.x > R || p.y < T || p.y > B) return;
      gesture = { x: p.x, y: p.y, id: e.pointerId, mode: viewState.mode, view: viewport(), dragged: false };
    });
    plot.addEventListener("pointermove", e => {
      if (gesture?.id !== e.pointerId || !(e.buttons & 1)) return;
      const p = mouse(e), dx = p.x - gesture.x, dy = p.y - gesture.y;
      if (!gesture.dragged && Math.hypot(dx, dy) < 5) return;
      if (!gesture.dragged) {
        plot.setPointerCapture(e.pointerId);
        gesture.dragged = true;
        plot.dataset.dragging = "";
      }
      if (gesture.mode === "pan") {
        translate(gesture.view, -dx, dy);
      } else {
        brush.removeAttribute("hidden");
        for (const [key, value] of Object.entries(boxTo(p))) brush.setAttribute(key, value);
      }
    });
    plot.addEventListener("pointerup", e => {
      if (gesture?.id !== e.pointerId) return;
      if (gesture.dragged) {
        const { x, y, width, height } = boxTo(mouse(e));
        suppressClick = true;
        setTimeout(() => { suppressClick = false; }, 0);
        if (gesture.mode === "zoom" && width >= 8 && height >= 8) {
          const toX = scale(L, R, ...gesture.view.x), toY = scale(B, T, ...gesture.view.y);
          viewState.mode = "pan";
          draw({ x: [toX(x), toX(x + width)], y: [toY(y + height), toY(y)] });
        } else if (gesture.mode === "group") {
          onGroup(points.filter(p => p.x >= x && p.x <= x + width && p.y >= y && p.y <= y + height).map(p => p.r.id));
        }
      }
      finishGesture();
    });
    plot.addEventListener("lostpointercapture", e => {
      // Touch starts with implicit capture on the hit element before the SVG takes over.
      if (e.target === plot && gesture?.id === e.pointerId) finishGesture();
    });
    plot.addEventListener("pointercancel", e => { if (gesture?.id === e.pointerId) finishGesture(); });
    plot.addEventListener("click", e => { if (suppressClick) e.stopPropagation(); }, true);
    const reset = () => {
      if (viewState.mode === "pan") viewState.mode = "zoom";
      draw(home);
    };
    plot.addEventListener("keydown", e => {
      const deltas = { ArrowLeft: [-50, 0], ArrowRight: [50, 0], ArrowUp: [0, 35], ArrowDown: [0, -35] };
      if (e.key === "+" || e.key === "=") zoom(0.65);
      else if (e.key === "-") zoom(1 / 0.65);
      else if (e.key === "0") reset();
      else if (viewState.viewport && Object.hasOwn(deltas, e.key)) translate(viewport(), ...deltas[e.key]);
      else return;
      e.preventDefault();
      // Zoom and pan redraw the points. Keep keyboard focus on the plot.
      plot.focus({ preventScroll: true });
    });
    draw(viewport());
    return { setMode, zoom, reset };
  }
  function lengthWeight(species, active, records) {
    const { minMm, maxMm, a, b } = species;
    const weight = length => a * (length / 10) ** b;
    const min = Math.max(0, Math.floor(Math.min(active.baseline, active.length ?? maxMm, minMm) / 25) * 25 - 25);
    const max = Math.ceil(Math.max(active.baseline, active.length ?? 0, maxMm) / 25) * 25 + 25;
    const yMax = Math.ceil(weight(max) / 40) * 40;
    const x = scale(min, max, L, R), y = scale(0, yMax, B, T);
    const xTicks = divisions.map(i => Math.round(spread(min, max, i, 5)));
    const yTicks = divisions.map(i => spread(0, yMax, i, 5));
    const path = (from, to) => Array.from({ length: 40 }, (_, i) => {
      const v = spread(from, to, i, 40);
      return `${x(v)},${y(weight(v))}`;
    }).join(" ");
    const band = `<rect x="${x(minMm)}" y="${T}" width="${x(maxMm) - x(minMm)}" height="${B - T}" fill="#e7f3f4"/>`;
    const raw = axes(x, y, xTicks, yTicks, "Total length (mm)", "Estimated weight (g)") +
      line(x(minMm), B, x(minMm), T, 'class="chartReference"') + line(x(maxMm), B, x(maxMm), T, 'class="chartReference"') +
      `<polyline points="${path(minMm, maxMm)}" fill="none" stroke="#126c78" stroke-width="2.5"/>`;
    const other = records.filter(r => r.length >= min && r.length <= max).map(r => {
      const label = `Fish #${r.id}, ${number(r.length, 1)} mm, ${number(r.weight, 1)} g`;
      return `<circle ${pointAttrs("fish", r.id, label)} cx="${x(r.length)}" cy="${y(r.weight)}" r="4" fill="#fff" stroke="#126c78" stroke-width="2">${title(label)}</circle>`;
    }).join("");
    const baseline = active.baselineWeight != null && active.length !== active.baseline
      ? `<circle cx="${x(active.baseline)}" cy="${y(active.baselineWeight)}" r="5" fill="#fff" stroke="#677e8b" stroke-width="2"><title>Baseline estimate</title></circle>`
      : "";
    let mark = "";
    if (active.length != null) {
      const px = x(active.length), label = `Fish #${active.id}, ${number(active.length, 1)} mm`;
      mark = active.weight != null
        ? `<circle cx="${px}" cy="${y(active.weight)}" r="6" fill="#126c78" stroke="#fff" stroke-width="2">${title(label)}</circle>`
        : line(px, B, px, T, 'stroke="#9b4826" stroke-dasharray="5 4" stroke-width="2"') +
          `<circle cx="${px}" cy="${B}" r="4.5" fill="#9b4826">${title(label + ", weight unavailable")}</circle>`;
    }
    return svg("fishvisPlot", "Length–weight curve with supported lengths shaded", band + raw + baseline + other + mark);
  }
  function countTimeline(frames, frame, start, end, track) {
    const max = 20, x = scale(-0.65, frames.length - 0.35, L, R), y = scale(0, max, B, T);
    const yTicks = divisions.map(i => i * 5);
    const xTicks = frames.map((_, i) => i).filter(i => i % 2 === 0 || i === frame);
    const window = `<rect x="${x(start - .5)}" y="${T}" width="${x(end + .5) - x(start - .5)}" height="${B - T}" fill="#e7f3f4"/>`;
    const raw = axes(x, y, xTicks, yTicks, "Seconds in demo clip", "Detections");
    const bars = frames.map((f, i) => {
      const label = `${f.demoTimeS} seconds, ${f.count} detections`;
      return `<rect class="chartBar" data-chart-action="frame" data-chart-id="${i}" role="button" tabindex="0" aria-label="${label}" x="${x(i) - 9}" y="${y(f.count)}" width="18" height="${B - y(f.count)}" rx="3" fill="${i === frame ? "#126c78" : i >= start && i <= end ? "#71a5ad" : "#bbcbd1"}">${title(label)}</rect>` +
        (track != null && f.trackIds.includes(track) ? `<circle cx="${x(i)}" cy="${y(f.count) - 6}" r="4" fill="#9a512b" pointer-events="none" />` : "");
    }).join("");
    return svg("countPlot", "Detection counts at 15 audited seconds. Select any bar to seek the video.", window + raw + bars);
  }
  function qualityTradeoff(rows, selected) {
    const x = scale(0, 1, 32, 230), y = scale(0, 1, 100, 12);
    const grid = [0, 0.5, 1].map(value =>
      line(32, y(value), 230, y(value), 'class="chartGrid"') +
      text(29, y(value) + 3, Math.round(value * 100) + "%", 'text-anchor="end"') +
      text(x(value), 112, Math.round(value * 100) + "%", 'text-anchor="middle"')).join("");
    const dots = rows.filter(row => row.x != null && row.y != null).map(row => {
      const px = x(row.x), py = y(row.y);
      const label = `${row.label}: K/N ${number(100 * row.x, 1)}%, K/A ${number(100 * row.y, 1)}%`;
      const id = row.action == null ? "" : pointAttrs("policy", row.action, label);
      return `<circle ${id} cx="${px}" cy="${py}" r="${row.id === selected ? 5 : 4}" fill="${row.id === selected ? "#126c78" : "#fff"}" stroke="#126c78" stroke-width="2">${title(label)}</circle>`;
    }).join("");
    return `<svg class="gatePlot" viewBox="0 0 246 133" aria-label="Quality versus coverage plot">
      ${grid}${text(36, 10, "K/A")}${text(130, 128, "K/N", 'text-anchor="middle"')}${dots}</svg>`;
  }
  window.FishLedgerCharts = { mountWeightScatter, lengthWeight, countTimeline, qualityTradeoff };
})();
