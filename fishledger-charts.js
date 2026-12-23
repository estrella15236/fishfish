/* Traceable plots for the cached FishLedger workspaces. */
(function () {
  "use strict";
  const W = 620, H = 228, L = 54, R = 600, T = 17, B = 185;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const number = (value, digits = 0) => Number(value).toFixed(digits);
  const spread = (min, max, i, count) => min + (max - min) * i / (count - 1);
  const scale = (min, max, start, end) => value => start + (end - start) * (value - min) / (max - min);
  const text = (x, y, text, extra = "") => `<text class="chartText" x="${x}" y="${y}" ${extra}>${esc(text)}</text>`;
  const line = (x1, y1, x2, y2, extra = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${extra}/>`;
  const title = value => `<title>${esc(value)}</title>`;
  // The rotated title needs room for the larger text used on phones.
  const svg = (id, label, inner) => `<svg id="${id}" viewBox="-12 0 ${W + 12} ${H + 4}" aria-label="${esc(label)}">${inner}</svg>`;
  function axes(x, y, xTicks, yTicks, xLabel, yLabel, right = R, bottom = B, height = H, horizontalTitle = false) {
    const yTitle = horizontalTitle ? text(L + 3, 28, yLabel) :
      text(13, (bottom + T) / 2, yLabel, `text-anchor="middle" transform="rotate(-90 13 ${(bottom + T) / 2})"`);
    return yTicks.map(v => line(L, y(v), right, y(v), 'class="chartGrid"') +
      text(L - (horizontalTitle ? 9 : 7), y(v) + 4, v, 'text-anchor="end"')).join("") +
      xTicks.map(v => text(x(v), bottom + (horizontalTitle ? 25 : 16), v, 'text-anchor="middle"')).join("") +
      line(L, bottom, right, bottom, 'class="chartGrid"') +
      text((L + right) / 2, height - (horizontalTitle ? 12 : 5), xLabel, 'text-anchor="middle"') + yTitle;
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
  function weightPairs(rows, selected) {
    if (!rows.length) return '<p class="chartEmpty">No matched fish to compare in this image with the current filters.</p>';
    const left = 56, right = 460, top = 21, bottom = 151;
    const max = Math.ceil(Math.max(50, ...rows.flatMap(row =>
      [row.actual, row.accepted ? row.estimate : 0, row.interval?.upper ?? 0])) / 50) * 50;
    const y = scale(0, max, bottom, top);
    const slot = (right - left) / rows.length;
    const bar = Math.min(26, slot * 0.25);
    const grid = weightTicks([0, max]).map(value => line(left, y(value), right, y(value), 'class="chartGrid"') +
      text(left - 6, y(value) + 4, value, 'text-anchor="end"')).join("");
    const comparison = rows.map((row, index) => {
      const cx = left + slot * (index + 0.5);
      const estimateX = cx + 3 + bar / 2;
      const actual = `${number(row.actual, 1)} g weighed`;
      const estimate = row.accepted ? `${number(row.estimate, 1)} g estimated` : "estimate rejected";
      const interval = row.interval;
      const label = `Fish #${row.fishId}, ${actual}, ${estimate}${interval ? `, interval ${number(interval.lower, 1)} to ${number(interval.upper, 1)} g` : ""}`;
      const column = (x, value, tone) =>
        `<rect class="${tone}" x="${x}" y="${y(value)}" width="${bar}" height="${bottom - y(value)}"/>`;
      const errorBar = interval ? [
        line(estimateX, y(interval.lower), estimateX, y(interval.upper)),
        line(estimateX - 4, y(interval.lower), estimateX + 4, y(interval.lower)),
        line(estimateX - 4, y(interval.upper), estimateX + 4, y(interval.upper))
      ].join("") : "";
      return `<g ${pointAttrs("weight", row.id, label)} aria-pressed="${row.id === selected}">
        ${title(label)}
        <rect class="pairHit" x="${cx - slot / 2 + 1}" y="9" width="${slot - 2}" height="164" rx="3"/>
        ${column(cx - bar - 3, row.actual, "chartMeasured")}
        ${row.accepted ? column(cx + 3, row.estimate, "chartEstimate") :
          text(estimateX, bottom - 5, "×", 'text-anchor="middle" data-rejected=""')}
        <g class="pairInterval">${errorBar}</g>
        ${text(cx, bottom + 16, "#" + row.fishId, 'text-anchor="middle"')}
      </g>`;
    }).join("");
    return `<svg id="fdwePairs" viewBox="0 0 478 175" aria-label="Scale readings and model estimates by fish">
      ${grid}${text(14, (top + bottom) / 2, "Weight (g)", `text-anchor="middle" transform="rotate(-90 14 ${(top + bottom) / 2})"`)}${comparison}</svg>`;
  }
  const scatterMarks = {
    covered: { label: "Covered", color: "measured", shape: '<circle r="4.5" fill="currentColor"/>' },
    outside: { label: "Outside interval", color: "warning", shape: '<circle r="4.5" fill="var(--card)" stroke="currentColor" stroke-width="2"/>' },
    rejected: { label: "Estimate withheld", color: "withheld", shape: '<path d="M-4,-4 L4,4 M-4,4 L4,-4" stroke="currentColor" stroke-width="2"/>' },
    unavailable: { label: "No prediction interval", color: "estimate", shape: '<rect x="-4" y="-4" width="8" height="8" fill="var(--card)" stroke="currentColor" stroke-width="2"/>' }
  };
  function weightScatterLegend() {
    return Object.values(scatterMarks).map(mark =>
      `<span><svg class="scatterLegendMark" viewBox="-8 -8 16 16" aria-hidden="true" style="color:var(--chart-${mark.color})">${mark.shape}</svg>${mark.label}</span>`).join("");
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
      const status = !r.accepted ? "rejected" : !r.interval ? "unavailable" : r.within ? "covered" : "outside";
      const mark = scatterMarks[status];
      const color = `var(--chart-${mark.color})`;
      const focused = r.id === selected;
      const faded = brushed && !brushed.has(r.id);
      const bar = r.accepted && r.interval ? line(px, y(r.interval.lower), px, y(r.interval.upper),
        `stroke="${color}" opacity=".43" stroke-width="${focused ? 3 : 1.5}" pointer-events="none"`) : "";
      if (r.estimate < view.y[0] || r.estimate > view.y[1]) return bar;
      points.push({ r, x: px, y: py });
      const label = `${r.label}, ${number(r.actual, 1)} g weighed, ${number(r.estimate, 1)} g estimated, ${mark.label}`;
      return `<g opacity="${faded ? 0.25 : 1}">
        ${bar}
        <g ${pointAttrs("weight", r.id, label)} data-interval-status="${status}" aria-pressed="${focused}" transform="translate(${px} ${py})" style="color:${color}">
          ${title(label)}
          <circle r="8" fill="transparent" stroke="none" />
          <g pointer-events="none">${mark.shape}</g>
      <circle class="scatterFocus" r="8" fill="none" stroke="var(--ink)" stroke-width="2" pointer-events="none" />
        </g>
      </g>`;
    }).join("");
    return { markup: raw + `<g clip-path="url(#fdwePlotClip)">${marks}</g>`, points };
  }

  function mountWeightScatter(container, rows, { selected, brushed, viewState, onPoint, onGroup, onClearGroup, onView }) {
    const full = Math.ceil(Math.max(100, ...rows.flatMap(row => [row.actual, row.estimate, row.interval?.upper ?? 0])) / 100) * 100;
    const home = { x: [0, full], y: [0, full] };
    container.innerHTML = svg("fdwePlot", "Measured and estimated fish weights",
      `<defs><clipPath id="fdwePlotClip"><rect x="${L}" y="${T}" width="${R - L}" height="${B - T}"/></clipPath></defs>
      <rect class="scatterHitArea" x="${L}" y="${T}" width="${R - L}" height="${B - T}" fill="transparent"/>
      <g class="scatterContent"></g><rect class="chartBrush" hidden x="0" y="0" width="0" height="0"/>`);
    const plot = container.querySelector("#fdwePlot");
    plot.setAttribute("aria-describedby", "weightPlotHint");
    plot.setAttribute("tabindex", "0");
    const content = plot.querySelector(".scatterContent");
    const brush = plot.querySelector(".chartBrush");
    let gesture = null, points = [], hovered = null;
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    const boundedRange = ([min, max]) => {
      const width = clamp(max - min, full / 32, full);
      const left = clamp((max + min - width) / 2, 0, full - width);
      return [left, left + width];
    };
    const viewport = () => viewState.viewport || home;
    function setMode(mode) {
      viewState.mode = mode === "group" ? "group" : "pan";
      plot.dataset.mode = viewState.mode;
      onView(!viewState.viewport);
    }
    function draw(view) {
      const next = { x: boundedRange(view.x), y: boundedRange(view.y) };
      viewState.viewport = next.x[1] - next.x[0] === full && next.y[1] - next.y[0] === full ? null : next;
      const frame = drawWeightScatter(rows, selected, brushed, viewport());
      points = frame.points;
      content.innerHTML = frame.markup;
      showHoveredPoint(null);
      setMode(viewState.mode);
    }
    function zoom(factor) {
      const resized = ([min, max]) => {
        const mid = (min + max) / 2, radius = (max - min) / 2 * factor;
        return [mid - radius, mid + radius];
      };
      const view = viewport();
      draw({ x: resized(view.x), y: resized(view.y) });
    }
    const mouse = e => new DOMPoint(e.clientX, e.clientY).matrixTransform(plot.getScreenCTM().inverse());
    const inPlot = p => p.x >= L && p.x <= R && p.y >= T && p.y <= B;
    function nearestPoint(event) {
      const p = mouse(event);
      if (!inPlot(p)) return null;
      const transform = plot.getScreenCTM();
      let nearest = null, bestDistance = event.pointerType === "touch" ? 22 : 14;
      for (const point of points) {
        const screen = new DOMPoint(point.x, point.y).matrixTransform(transform);
        const distance = Math.hypot(event.clientX - screen.x, event.clientY - screen.y);
        if (distance > bestDistance || (nearest && distance === bestDistance)) continue;
        nearest = point;
        bestDistance = distance;
      }
      return nearest;
    }
    function showHoveredPoint(point) {
      hovered?.removeAttribute("data-near");
      hovered = point ? content.querySelector(`[data-chart-id="${CSS.escape(point.r.id)}"]`) : null;
      hovered?.setAttribute("data-near", "");
      plot.toggleAttribute("data-over-point", Boolean(hovered));
    }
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
      gesture = { x: p.x, y: p.y, id: e.pointerId, mode: viewState.mode, view: viewport(), startedInPlot: inPlot(p), dragged: false };
    });
    plot.addEventListener("pointermove", e => {
      if (gesture?.id !== e.pointerId || !(e.buttons & 1)) {
        if (e.pointerType !== "touch") showHoveredPoint(nearestPoint(e));
        return;
      }
      const p = mouse(e), dx = p.x - gesture.x, dy = p.y - gesture.y;
      if (!gesture.dragged && Math.hypot(dx, dy) < 5) return;
      if (!gesture.startedInPlot) {
        finishGesture();
        return;
      }
      if (!gesture.dragged) {
        showHoveredPoint(null);
        plot.setPointerCapture(e.pointerId);
        gesture.dragged = true;
        plot.dataset.dragging = "";
      }
      if (gesture.mode === "pan") {
        if (viewState.viewport) translate(gesture.view, -dx, dy);
      } else {
        brush.removeAttribute("hidden");
        for (const [key, value] of Object.entries(boxTo(p))) brush.setAttribute(key, value);
      }
    });
    plot.addEventListener("pointerup", e => {
      if (gesture?.id !== e.pointerId) return;
      if (gesture.dragged) {
        if (gesture.mode === "group") {
          const { x, y, width, height } = boxTo(mouse(e));
          onGroup(points.filter(p => p.x >= x && p.x <= x + width && p.y >= y && p.y <= y + height).map(p => p.r.id));
        }
      } else {
        const point = nearestPoint(e);
        if (point) onPoint(point.r.id);
        else if (brushed) onClearGroup();
      }
      finishGesture();
    });
    plot.addEventListener("lostpointercapture", e => {
      // Touch starts with implicit capture on the hit element before the SVG takes over.
      if (e.target === plot && gesture?.id === e.pointerId) finishGesture();
    });
    plot.addEventListener("pointercancel", e => { if (gesture?.id === e.pointerId) finishGesture(); });
    plot.addEventListener("pointerleave", () => showHoveredPoint(null));
    plot.addEventListener("click", e => {
      // Pointer gestures have already been handled on pointerup. Keep keyboard clicks.
      if (e.detail !== 0) e.stopPropagation();
    }, true);
    const reset = () => {
      draw(home);
    };
    plot.addEventListener("keydown", e => {
      const deltas = { ArrowLeft: [-50, 0], ArrowRight: [50, 0], ArrowUp: [0, 35], ArrowDown: [0, -35] };
      if (e.key === "Escape" && brushed) {
        e.preventDefault();
        onClearGroup();
        container.querySelector("#fdwePlot").focus({ preventScroll: true });
        return;
      }
      if (e.key === "+" || e.key === "=") zoom(0.65);
      else if (e.key === "-") zoom(1 / 0.65);
      else if (e.key === "0") reset();
      else if (Object.hasOwn(deltas, e.key)) {
        if (viewState.mode === "pan" && viewState.viewport) translate(viewport(), ...deltas[e.key]);
      }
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
    const left = 54, right = 296, top = 32, bottom = 154;
    const weight = length => a * (length / 10) ** b;
    const min = Math.max(0, Math.floor(Math.min(active.baseline, active.length ?? maxMm, minMm) / 25) * 25 - 25);
    const max = Math.ceil(Math.max(active.baseline, active.length ?? 0, maxMm) / 25) * 25 + 25;
    const yMax = Math.ceil(weight(max) / 40) * 40;
    const x = scale(min, max, left, right), y = scale(0, yMax, bottom, top);
    const xTicks = [min, Math.round((min + max) / 2), max];
    const yTicks = [0, yMax / 2, yMax];
    const path = (from, to) => Array.from({ length: 40 }, (_, i) => {
      const v = spread(from, to, i, 40);
      return `${x(v)},${y(weight(v))}`;
    }).join(" ");
    const band = `<rect x="${x(minMm)}" y="${top}" width="${x(maxMm) - x(minMm)}" height="${bottom - top}" fill="var(--accent-light)"/>`;
    const raw = yTicks.map(v => line(left, y(v), right, y(v), 'class="chartGrid"') +
      text(left - 6, y(v) + 5, v, 'text-anchor="end"')).join("") +
      xTicks.map(v => text(x(v), bottom + 19, v, 'text-anchor="middle"')).join("") +
      text(left, 21, "Estimated weight (g)") + text(right, bottom + 41, "Total length (mm)", 'text-anchor="end"') +
      line(x(minMm), bottom, x(minMm), top, 'class="chartReference"') + line(x(maxMm), bottom, x(maxMm), top, 'class="chartReference"') +
      `<polyline points="${path(minMm, maxMm)}" fill="none" stroke="var(--accent)" stroke-width="2.5"/>`;
    const other = records.filter(r => r.length >= min && r.length <= max).map(r => {
      const label = `Fish #${r.id}, ${number(r.length, 1)} mm, ${number(r.weight, 1)} g`;
      return `<circle ${pointAttrs("fish", r.id, label)} cx="${x(r.length)}" cy="${y(r.weight)}" r="4" fill="var(--card)" stroke="var(--accent)" stroke-width="2">${title(label)}</circle>`;
    }).join("");
    const baseline = active.baselineWeight != null && active.length !== active.baseline
      ? `<circle cx="${x(active.baseline)}" cy="${y(active.baselineWeight)}" r="5" fill="var(--card)" stroke="var(--chart-neutral)" stroke-width="2"><title>Baseline estimate</title></circle>`
      : "";
    let mark = "";
    if (active.length != null) {
      const px = x(active.length), label = `Fish #${active.id}, ${number(active.length, 1)} mm`;
      mark = active.weight != null
        ? `<circle cx="${px}" cy="${y(active.weight)}" r="6" fill="var(--accent)" stroke="var(--card)" stroke-width="2">${title(label)}</circle>`
        : line(px, bottom, px, top, 'stroke="var(--chart-warning)" stroke-dasharray="5 4" stroke-width="2"');
    }
    return `<svg id="fishvisPlot" viewBox="0 0 320 200" aria-label="Length–weight curve with supported lengths shaded">${band + raw + baseline + other + mark}</svg>`;
  }
  function countWindowMarks(frames, duration, windows, x, y) {
    const width = duration / windows;
    const bins = Array.from({ length: windows }, () => []);
    for (const frame of frames) {
      const index = Math.min(windows - 1, Math.max(0, Math.floor(frame.demoTimeS / width)));
      bins[index].push(frame);
    }
    let path = "", previous = false;
    const marks = bins.map((bin, index) => {
      if (!bin.length) {
        previous = false;
        return "";
      }
      const values = bin.map(frame => frame.count);
      const low = Math.min(...values), high = Math.max(...values);
      const mean = values.reduce((sum, count) => sum + count, 0) / values.length;
      const first = bin[0].demoTimeS, last = bin.at(-1).demoTimeS;
      const cx = x((first + last) / 2), cy = y(mean);
      path += `${previous ? "L" : "M"}${cx},${cy} `;
      previous = true;
      const whisker = low === high ? "" : [
        line(cx, y(high), cx, y(low)),
        line(cx - 5, y(high), cx + 5, y(high)),
        line(cx - 5, y(low), cx + 5, y(low))
      ].join("");
      const rangeStart = +(index * width).toFixed(3);
      const rangeEnd = +((index + 1) * width).toFixed(3);
      const label = `${rangeStart} to ${rangeEnd} second window, ${values.length} sampled ${values.length === 1 ? "frame" : "frames"} included, mean ${+mean.toFixed(2)}, observed minimum ${low}, observed maximum ${high} detections`;
      return `<g data-count-bin="${index}" data-count-samples="${values.length}" data-count-mean="${mean}" data-count-min="${low}" data-count-max="${high}" role="img" aria-label="${esc(label)}">
        <g class="countRangeStem">${whisker}</g>
        <circle class="countMeanMark" cx="${cx}" cy="${cy}" r="6.7"/>
        ${title(label)}</g>`;
    }).join("");
    return `<path class="countMeanLine" d="${path}" aria-hidden="true"/>${marks}`;
  }
  function countScatterLegend(track) {
    return `<span><i class="chartEstimate" aria-hidden="true">●</i>Sampled frame</span>
      <span><i class="chartMeasured" aria-hidden="true">─</i>Window mean</span>
      <span><i class="chartMeasured" aria-hidden="true">↕</i>Window minimum and maximum</span>
      ${track == null ? "" : `<span><i class="chartWarning" aria-hidden="true">●</i>Track #${track} recorded</span><span>○ Track not recorded</span>`}`;
  }
  function uploadTimeTicks(duration) {
    const target = duration / 6;
    const magnitude = 10 ** Math.floor(Math.log10(target));
    const step = [1, 2, 5, 10].find(factor => factor >= target / magnitude) * magnitude;
    const last = Math.floor(duration / step + Number.EPSILON * 8);
    return Array.from({ length: last + 1 }, (_, i) => Number((i * step).toPrecision(10)));
  }
  function countScatter(frames, frame, start, end, track, { upload = false, duration, windows }) {
    const top = upload ? 38 : T, bottom = upload ? 175 : B, height = upload ? 248 : H;
    const largest = Math.max(...frames.map(f => f.count));
    const step = Math.max(1, Math.ceil(largest / (upload ? 20 : 25))) * 5;
    const max = Math.max(step, Math.ceil(largest / step) * step);
    const x = scale(upload ? 0 : -0.5, duration, L, R), y = scale(0, max, bottom, top);
    const yTicks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
    const xTicks = upload ? uploadTimeTicks(duration)
      : frames.filter((_, i) => i % 2 === 0).map(f => f.demoTimeS);
    const windowStart = x(frames[start].demoTimeS - .5), windowEnd = x(frames[end].demoTimeS + .5);
    const band = upload ? "" : `<rect data-count-window x="${windowStart}" y="${T}" width="${windowEnd - windowStart}" height="${bottom - T}" fill="var(--accent-light)"/>`;
    const raw = axes(x, y, xTicks, yTicks, "Time in clip (s)", "Detections", R, bottom, height, upload);
    const summaries = countWindowMarks(frames.slice(start, end + 1), duration, windows, x, y);
    const current = x(frames[frame].demoTimeS);
    const cursor = line(current, top, current, bottom, `class="chartReference"${upload ? ` data-count-playhead="${R}"` : ""}`);
    const trackPresence = track == null ? null : frames.map(f => f.trackIds.includes(track));
    const trackY = H + 9;
    const points = frames.map((f, i) => {
      const sampleTime = +f.demoTimeS.toFixed(3);
      const label = `${sampleTime} seconds, ${f.count} detections${trackPresence ? `, track ${track} ${trackPresence[i] ? "recorded" : "missing from this sample"}` : ""}`;
      const cx = x(f.demoTimeS), cy = y(f.count);
      const selected = i === frame;
      const color = selected ? "var(--accent)" : i >= start && i <= end ? "var(--chart-estimate)" : "var(--chart-neutral)";
      const strip = !trackPresence ? "" : `<circle data-track-present="${trackPresence[i]}" cx="${cx}" cy="${trackY}" r="${trackPresence[i] ? 4.5 : 3.5}" fill="${trackPresence[i] ? "var(--chart-warning)" : "var(--card)"}" stroke="${trackPresence[i] ? "var(--chart-warning)" : "var(--chart-neutral)"}"${selected ? ' stroke-width="2.5"' : ""}/>`;
      const leftHit = Math.max(cx - 18, i > 0 ? (cx + x(frames[i - 1].demoTimeS)) / 2 : cx - 18);
      const rightHit = Math.min(cx + 18, i < frames.length - 1 ? (cx + x(frames[i + 1].demoTimeS)) / 2 : cx + 18);
      const hit = `<rect class="countHit" x="${leftHit}" y="${cy - 15}" width="${rightHit - leftHit}" height="30" fill="transparent"/>`;
      return `<g ${pointAttrs("frame", i, label)} aria-pressed="${selected}">
        ${hit}
        <circle data-count-observation="${f.count}" cx="${cx}" cy="${cy}" r="${selected ? 6 : 3.5}" fill="${color}" stroke="var(--card)" stroke-width="1.2" pointer-events="none"/>
        ${trackPresence ? `<rect x="${cx - 14}" y="${trackY - 10}" width="28" height="20" fill="transparent"/>${strip}` : ""}
        ${title(label)}</g>`;
    }).join("");
    const stripLine = trackPresence ? line(L, trackY, R, trackY, 'class="chartGrid"') : "";
    const label = `Sampled detections by time, with window means and observed ranges.${trackPresence ? ` The lower row shows presence of track ${track}.` : ""}`;
    return `<svg id="countPlot" viewBox="0 0 ${upload ? W + 20 : W} ${trackPresence ? height + 21 : height}" aria-label="${esc(label)}"
      aria-describedby="${upload ? "uw-tl-help" : "countPlotHint"}"${upload ? ` data-count-duration="${duration}" data-count-nearest="${frame}" data-count-pressed="${frame}"` : ""}>${band + raw + cursor + summaries + stripLine + points}</svg>`;
  }

  function syncCountScatter(container, time, index, selected) {
    const svg = container.querySelector("[data-count-duration]");
    if (!svg) return;
    const {countDuration, countNearest, countPressed} = svg.dataset;
    const cursor = svg.querySelector("[data-count-playhead]");
    const position = L + (Number(cursor.dataset.countPlayhead) - L) * Math.max(0, Math.min(time / Number(countDuration), 1));
    cursor.setAttribute("x1", position);
    cursor.setAttribute("x2", position);
    if (String(index) !== countNearest) {
      const previous = svg.querySelector(`[data-chart-id="${countNearest}"] [data-count-observation]`);
      const current = svg.querySelector(`[data-chart-id="${index}"] [data-count-observation]`);
      previous.setAttribute("r", 3.5);
      previous.setAttribute("fill", "var(--chart-estimate)");
      current.setAttribute("r", 6);
      current.setAttribute("fill", "var(--accent)");
      svg.dataset.countNearest = index;
    }
    const pressed = selected ? String(index) : "";
    if (pressed !== countPressed) {
      if (countPressed !== "") svg.querySelector(`[data-chart-id="${countPressed}"]`).setAttribute("aria-pressed", "false");
      if (pressed !== "") svg.querySelector(`[data-chart-id="${pressed}"]`).setAttribute("aria-pressed", "true");
      svg.dataset.countPressed = pressed;
    }
  }
  function qualityTradeoff(rows, selected) {
    const x = scale(0, 1, 39, 226), y = scale(0, 1, 100, 28);
    const grid = [0, 0.5, 1].map(value =>
      line(x(0), y(value), x(1), y(value), 'class="chartGrid"') +
      text(x(0) - 3, y(value) + (value ? 3 : 0), Math.round(value * 100) + "%", 'text-anchor="end"') +
      text(x(value), 118, Math.round(value * 100) + "%", 'text-anchor="middle"')).join("");
    const dots = rows.filter(row => row.x != null && row.y != null).map(row => {
      const px = x(row.x), py = y(row.y);
      const label = `${row.label}. Recall ${number(100 * row.x, 1)}% of annotated fish. Precision ${number(100 * row.y, 1)}% of kept estimates. Both count correct matches.`;
      const id = row.action == null ? "" : pointAttrs("policy", row.action, label);
      return `<circle ${id} cx="${px}" cy="${py}" r="${row.id === selected ? 5 : 4}" fill="${row.id === selected ? "var(--accent)" : "var(--card)"}" stroke="var(--accent)" stroke-width="2">${title(label)}</circle>`;
    }).join("");
    return `<svg class="gatePlot" viewBox="0 0 246 143" aria-label="Precision versus end-to-end recall">
      ${grid}${text(x(0) + 4, 17, "Precision")}${text(x(0.5), 137, "Recall", 'text-anchor="middle"')}${dots}</svg>`;
  }
  window.FishLedgerCharts = { weightPairs, weightScatterLegend, mountWeightScatter, lengthWeight, countScatter, countScatterLegend, syncCountScatter, qualityTradeoff, uploadTimeTicks };
})();
