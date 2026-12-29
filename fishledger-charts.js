/* Traceable plots for the cached FishLedger workspaces. */
(function () {
  "use strict";
  const W = 620, H = 228, L = 54, R = 600, T = 17, B = 185;
  const scatterHeight = 275, scatterBottom = 232;
  const esc = value => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const number = (value, digits = 0) => Number(value).toFixed(digits);
  const spread = (min, max, i, count) => min + (max - min) * i / (count - 1);
  const scale = (min, max, start, end) => value => start + (end - start) * (value - min) / (max - min);
  const text = (x, y, text, extra = "") => `<text class="chartText" x="${x}" y="${y}" ${extra}>${esc(text)}</text>`;
  const line = (x1, y1, x2, y2, extra = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${extra}/>`;
  const title = value => `<title>${esc(value)}</title>`;
  // The rotated title needs room for the larger text used on phones.
  const svg = (id, label, inner) => `<svg id="${id}" aria-label="${esc(label)}">${inner}</svg>`;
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
  function weightDifference(estimate, actual) {
    const difference = Number(number(estimate - actual, 1));
    return `${difference < 0 ? "−" : difference > 0 ? "+" : ""}${number(Math.abs(difference), 1)} g`;
  }
  function weightPairs(rows, selected, intervals = false, intervalExtent = 0) {
    if (!rows.length) return '<p class="chartEmpty">No matched pairs in this view.</p>';
    // Keep the axis keyed to the photo's evidence across policy changes.
    const max = Math.ceil(Math.max(50, ...rows.flatMap(row =>
      [row.actual, row.estimate]), intervalExtent) / 50) * 50;
    const position = value => (100 * value / max).toFixed(3) + "%";
    const ticks = weightTicks([0, max]);
    const axis = ticks.map((value, index) => `<span style="left:${position(value)}">${value}${index === ticks.length - 1 ? "&nbsp;g" : ""}</span>`).join("");
    const pairs = [...rows].sort((a, b) => Number(a.fishId) - Number(b.fishId)).map(row => {
      const interval = intervals && row.interval;
      const measured = `${number(row.actual, 1)} g`;
      const estimate = row.accepted ? `${number(row.estimate, 1)} g` : null;
      const difference = estimate ? weightDifference(row.estimate, row.actual) : null;
      const intervalLabel = interval ? ` · ${number(interval.lower, 1)}–${number(interval.upper, 1)} g` : "";
      const label = `Fish #${row.fishId}, scale reading ${measured}, ${estimate ? `estimate ${estimate}, difference ${difference}` : "estimate withheld. " + row.reason}${intervalLabel}`;
      return `<button type="button" class="fdwePair" data-chart-action="weight" data-chart-id="${esc(row.id)}"
        aria-label="${esc(label)}" aria-pressed="${row.id === selected}">
        <strong class="fdwePairId">#${esc(row.fishId)}</strong>
        <span class="fdwePairActual">${measured}</span>
        <span class="fdwePairPrediction">${estimate || `<span class="fdwePairReason withheld">Withheld · ${esc(row.reason)}</span>`}</span>
        <span class="fdwePairDifference">${difference || "—"}</span>
        <span class="fdwePairTrack" aria-hidden="true">
          ${interval ? `<i class="fdwePairInterval" style="left:${position(interval.lower)};right:${position(max - interval.upper)}"></i>` : ""}
          ${estimate ? `<i class="fdwePairGap" style="left:${position(Math.min(row.actual, row.estimate))};right:${position(max - Math.max(row.actual, row.estimate))}"></i>` : ""}
          <i class="fdwePairMark fdwePairMeasured" style="left:${position(row.actual)}"></i>
          ${estimate ? `<i class="fdwePairMark fdwePairEstimate" style="left:${position(row.estimate)}"></i>` : ""}
        </span>
        ${intervals ? `<span class="fdwePairRange">${interval ? "Interval" + intervalLabel : ""}</span>` : ""}
      </button>`;
    }).join("");
    return `<div id="fdwePairs" role="group" aria-label="Weighed and estimated fish weights">
      <div class="fdwePairHead" aria-hidden="true"><span>Fish</span><span>Scale reading</span><span>Estimate</span><span>Difference</span></div>
      ${pairs}
      <div class="fdwePairAxis" aria-hidden="true"><div>${axis}</div></div>
    </div>`;
  }
  const scatterMarks = {
    estimated: { label: "Estimated", color: "estimate", shape: '<circle r="4.5" fill="var(--card)" stroke="currentColor" stroke-width="2"/>' },
    covered: { label: "Covered", color: "measured", shape: '<circle r="4.5" fill="currentColor"/>' },
    outside: { label: "Outside interval", color: "warning", shape: '<circle r="4.5" fill="var(--card)" stroke="currentColor" stroke-width="2"/>' },
    rejected: { label: "Withheld along the bottom", color: "withheld", shape: '<path d="M-4,-4 L4,4 M-4,4 L4,-4" stroke="currentColor" stroke-width="2"/>' },
    unavailable: { label: "No prediction interval", color: "estimate", shape: '<rect x="-4" y="-4" width="8" height="8" fill="var(--card)" stroke="currentColor" stroke-width="2"/>' }
  };
  function weightScatterLegend(intervals) {
    const keys = intervals ? ["covered", "outside", "unavailable", "rejected"] : ["estimated", "rejected"];
    const marks = keys.map(key => scatterMarks[key]).map(mark =>
      `<span><svg class="scatterLegendMark" viewBox="-8 -8 16 16" aria-hidden="true" style="color:var(--chart-${mark.color})">${mark.shape}</svg>${mark.label}</span>`).join("");
    return marks + `<span><svg class="scatterLegendMark" viewBox="-8 -8 16 16" aria-hidden="true">
      ${line(-6, 4, 6, -4, 'class="chartReference"')}</svg>Equal weights</span>`;
  }
  function drawWeightScatter(rows, selected, brushed, view, intervals, right) {
    const x = scale(...view.x, L, right), y = scale(...view.y, scatterBottom, T);
    const low = Math.max(view.x[0], view.y[0]), high = Math.min(view.x[1], view.y[1]);
    const reference = high > low ? line(x(low), y(low), x(high), y(high), 'class="chartReference"') : "";
    const raw = axes(x, y, weightTicks(view.x), weightTicks(view.y), "Weighed (g)", "Estimated (g)",
      right, scatterBottom, scatterHeight) + reference;
    const points = [];
    const marks = rows.map(r => {
      if (r.actual < view.x[0] || r.actual > view.x[1]) return "";
      const px = x(r.actual), py = r.accepted ? y(r.estimate) : scatterBottom - 9;
      const status = !r.accepted ? "rejected" : !intervals ? "estimated" : !r.interval ? "unavailable" : r.within ? "covered" : "outside";
      const mark = scatterMarks[status];
      const color = `var(--chart-${mark.color})`;
      const focused = r.id === selected;
      const faded = brushed && !brushed.has(r.id);
      const bar = intervals && r.accepted && r.interval ? line(px, y(r.interval.lower), px, y(r.interval.upper),
        `stroke="${color}" opacity=".43" stroke-width="${focused ? 3 : 1.5}" pointer-events="none"`) : "";
      if (r.accepted && (r.estimate < view.y[0] || r.estimate > view.y[1])) return bar;
      points.push({ r, x: px, y: py });
      const label = `${r.label}, Fish #${r.fishId}, ${number(r.actual, 1)} g weighed, ${r.accepted ? `${number(r.estimate, 1)} g estimated` : "estimate withheld. " + r.reason}`;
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

  function mountWeightScatter(container, rows, { selected, brushed, viewState, intervals, onPoint, onGroup, onClearGroup, onView }) {
    const weighedMax = Math.max(0, ...rows.map(row => row.actual));
    const estimatedMax = Math.max(0, ...rows.filter(row => row.accepted).map(row =>
      Math.max(row.estimate, intervals ? row.interval?.upper ?? 0 : 0)));
    // Leave space for the focus ring at the upper edges, including the narrowest plot.
    const markerFraction = 1 - 10 / Math.min(280 - (W + 12 - R) - L, scatterBottom - T);
    const upperBound = (maximum, step) => Math.max(50, Math.ceil(maximum / markerFraction / step) * step);
    const xMax = upperBound(weighedMax, 50), yMax = upperBound(estimatedMax, 25);
    const home = { x: [0, xMax], y: [0, yMax] };
    container.innerHTML = svg("fdwePlot", "Measured and estimated fish weights",
      `<defs><clipPath id="fdwePlotClip"><rect x="${L}" y="${T}" height="${scatterBottom - T}"/></clipPath></defs>
      <rect class="scatterHitArea" x="${L}" y="${T}" height="${scatterBottom - T}" fill="transparent"/>
      <g class="scatterContent"></g><rect class="chartBrush" hidden x="0" y="0" width="0" height="0"/>`);
    const plot = container.querySelector("#fdwePlot");
    plot.setAttribute("aria-describedby", "weightPlotHint");
    plot.setAttribute("tabindex", "0");
    const content = plot.querySelector(".scatterContent");
    const brush = plot.querySelector(".chartBrush");
    const plotRects = plot.querySelectorAll("#fdwePlotClip rect, .scatterHitArea");
    let right;
    let gesture = null, points = [], hovered = null;
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
    const boundedRange = ([min, max], full) => {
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
      const next = { x: boundedRange(view.x, xMax), y: boundedRange(view.y, yMax) };
      viewState.viewport = next.x[1] - next.x[0] === xMax && next.y[1] - next.y[0] === yMax ? null : next;
      const frame = drawWeightScatter(rows, selected, brushed, viewport(), intervals, right);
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
    const inPlot = p => p.x >= L && p.x <= right && p.y >= T && p.y <= scatterBottom;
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
      const x = clamp(p.x, L, right), y = clamp(p.y, T, scatterBottom);
      return { x: Math.min(gesture.x, x), y: Math.min(gesture.y, y),
        width: Math.abs(x - gesture.x), height: Math.abs(y - gesture.y) };
    }
    function translate(view, dx, dy) {
      const shiftX = dx * (view.x[1] - view.x[0]) / (right - L);
      const shiftY = dy * (view.y[1] - view.y[0]) / (scatterBottom - T);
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
    function resize() {
      // A narrower viewBox keeps labels and hit targets readable without stretching the plot.
      const width = clamp(Math.round(container.clientWidth * 1.15), 280, W + 12);
      const nextRight = width - (W + 12 - R);
      if (right === nextRight) return;
      right = nextRight;
      plot.setAttribute("viewBox", `-12 0 ${width} ${scatterHeight + 4}`);
      plotRects.forEach(rect => rect.setAttribute("width", right - L));
      draw(viewport());
    }
    resize();
    return { setMode, zoom, reset, resize };
  }
  function lengthWeight(project, study, active, records, focusLengths, full) {
    const left = 52, right = 337, top = 27, bottom = 210;
    const weight = (curve, length) => curve.a * (length / 10) ** curve.b;
    const axisStep = (span, intervals) => {
      const target = Math.max(span, 1) / intervals;
      const magnitude = 10 ** Math.floor(Math.log10(target));
      return [1, 2, 2.5, 5, 10].find(factor => factor * magnitude >= target) * magnitude;
    };
    const lengthWindow = full ? [project.minMm, project.maxMm, study?.minMm, study?.maxMm] : focusLengths;
    const lengths = [...lengthWindow, ...active.scaleBounds, active.length, ...records.map(record => record.length)].filter(Number.isFinite);
    const low = Math.min(...lengths), high = Math.max(...lengths);
    const xStep = axisStep(high - low, 4);
    const min = Math.max(0, Math.floor((low - xStep * .08) / xStep) * xStep);
    const max = Math.ceil((high + xStep * .08) / xStep) * xStep;
    const visible = curve => [Math.max(min, curve.minMm), Math.min(max, curve.maxMm)];
    const curveWeights = [project, study].filter(Boolean).flatMap(curve => {
      const [from, to] = visible(curve);
      return from <= to ? [weight(curve, from), weight(curve, to)] : [];
    });
    const weights = [...curveWeights, active.weight, active.studyWeight, active.baselineWeight,
      ...records.map(record => record.weight)].filter(Number.isFinite);
    const weightLow = !full && weights.length ? Math.min(...weights) : 0;
    const weightHigh = weights.length ? Math.max(...weights) : 1;
    const yStep = axisStep(weightHigh - weightLow, 5);
    const yMin = Math.max(0, Math.floor((weightLow - yStep * .12) / yStep) * yStep);
    const yMax = Math.ceil((weightHigh + yStep * .12) / yStep) * yStep;
    const x = scale(min, max, left, right), y = scale(yMin, yMax, bottom, top);
    const ticks = (start, end, step) => Array.from({ length: Math.round((end - start) / step) + 1 }, (_, i) => start + step * i);
    const tickText = new Intl.NumberFormat("en-US").format;
    const grid = ticks(yMin, yMax, yStep).map(value => line(left, y(value), right, y(value), 'class="chartGrid"') +
      text(left - 10, y(value), tickText(value), 'text-anchor="end" dominant-baseline="middle"')).join("") +
      ticks(min, max, xStep).map(value => text(x(value), bottom + 21, tickText(value), 'text-anchor="middle"')).join("") +
      text(left, 12, "Estimated weight (g)") +
      text(right, bottom + 41, "Total length (mm)", 'text-anchor="end"');
    const [projectStart, projectEnd] = visible(project);
    const band = projectStart >= projectEnd ? "" : `<rect data-reporting-range class="fvProjectBand" x="${x(projectStart)}" y="${top}"
      width="${x(projectEnd) - x(projectStart)}" height="${bottom - top}"/>`;
    const curveLine = (curve, type, label) => {
      const [from, to] = visible(curve);
      if (from >= to) return "";
      const points = Array.from({ length: 60 }, (_, i) => {
        const length = spread(from, to, i, 60);
        return `${x(length).toFixed(2)},${y(weight(curve, length)).toFixed(2)}`;
      }).join(" ");
      return `<polyline data-${type}-curve class="fv${type === "study" ? "Study" : "Project"}Curve" points="${points}">${title(label)}</polyline>`;
    };
    const projectLabel = `FishVIS reporting window, ${project.minMm}–${project.maxMm} mm`;
    const studyLabel = study && `Cefas study curve, ${study.minMm}–${study.maxMm} mm`;
    const curves = (study ? curveLine(study, "study", studyLabel) : "") + curveLine(project, "project", projectLabel);
    const other = records.map(record => {
      const label = `${record.label}, ${number(record.length, 1)} mm, FishVIS estimate ${number(record.weight, 1)} g`;
      return `<circle ${pointAttrs("fish", record.id, label)} cx="${x(record.length)}" cy="${y(record.weight)}" r="3.2"
        fill="var(--card)" stroke="var(--chart-neutral)" stroke-width="1.4">${title(label)}</circle>`;
    }).join("");
    const baseline = active.baselineWeight == null ? "" :
      `<circle data-baseline-point cx="${x(active.baseline)}" cy="${y(active.baselineWeight)}" r="4.5"
        fill="var(--card)" stroke="var(--chart-neutral)" stroke-width="1.6">${title(`FishVIS estimate at saved scale, ${number(active.baselineWeight, 1)} g`)}</circle>`;
    const lenLabel = active.length == null ? "Physical length unavailable" : `${number(active.length, 1)} mm${active.simulated ? " at simulated scale" : ""}`;
    const estimateLabel = active.weight == null ? "FishVIS estimate withheld" :
      `${active.simulated ? "Simulated estimate" : "FishVIS estimate"} ${number(active.weight, 1)} g`;
    const comparisonLabel = active.studyWeight == null ? "Study comparison unavailable" : `Study comparison ${number(active.studyWeight, 1)} g`;
    const label = `${active.label}, ${lenLabel}, ${estimateLabel}`;
    const px = x(active.length);
    const mark = active.length == null ? "" : active.weight == null
      ? `<g data-withheld-length>${title(label)}${line(px, bottom, px, top, 'class="fvWithheldLine"')}
        <path d="M ${px - 4} ${bottom - 1} L ${px} ${bottom - 7} L ${px + 4} ${bottom - 1} Z" fill="var(--overlay-withheld)"/></g>`
      : `<circle ${pointAttrs("fish", active.id, label)} data-current-point aria-pressed="true" cx="${px}" cy="${y(active.weight)}" r="4.5"
        fill="var(--overlay-available)" stroke="var(--card)" stroke-width="1.5">${title(label)}</circle>`;
    const py = y(active.studyWeight), diamondRadius = 8;
    const comparison = active.studyWeight == null || active.length == null ? "" :
      `<path data-study-point class="fvStudyPoint" d="M ${px} ${py - diamondRadius} L ${px + diamondRadius} ${py}
        L ${px} ${py + diamondRadius} L ${px - diamondRadius} ${py} Z">${title(comparisonLabel)}</path>`;
    const description = [full ? "Full curve view" : "Zoomed to fish records", studyLabel, projectLabel, label, study && comparisonLabel].filter(Boolean).join(". ");
    return `<svg id="fishvisPlot" viewBox="0 0 360 258" role="group" data-view="${full ? "full" : "records"}"
      data-domain="${[min, max, yMin, yMax].join(',')}" aria-label="${esc(description)}">${band + grid + curves + other + baseline + mark + comparison}</svg>`;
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
  function countReplayLayout(width, frames, duration) {
    width = Math.max(240, width || 620);
    const compact = width < 600;
    const left = compact ? 30 : 42, right = width - (compact ? 20 : 36);
    const x = scale(-0.5, duration, left, right);
    return { width, left, right, start: x(frames[0].demoTimeS), end: x(frames.at(-1).demoTimeS) };
  }
  function replayCountScatter(frames, frame, start, end, track, { duration, windows, analysis, inventory, replay }) {
    const { width, left, right } = replay;
    const compact = width < 600;
    const top = 18, bottom = top + (compact ? 109 : Math.round(Math.min(148, Math.max(100, innerHeight * 0.14))));
    const trackY = bottom + 31;
    const height = track == null ? bottom + 23 : trackY + 10;
    const largest = Math.max(inventory ?? 0, ...frames.map(f => f.count));
    const step = Math.max(1, Math.ceil(largest / 25)) * 5;
    const max = Math.max(step, Math.ceil(largest / step) * step);
    const x = scale(-0.5, duration, left, right), y = scale(0, max, bottom, top);
    const grid = Array.from({ length: max / step + 1 }, (_, i) => {
      const value = i * step;
      return line(left, y(value), right, y(value), 'class="chartGrid"') +
        text(left - 8, y(value) + 4, value, 'text-anchor="end"');
    }).join("");
    const timeTicks = frames.filter((_, i) => i % 2 === 0 || i === frames.length - 1)
      .map(f => text(x(f.demoTimeS), bottom + 16, f.demoTimeS + " s", 'text-anchor="middle"')).join("");
    const rangeStart = x(Math.max(-0.5, frames[start].demoTimeS - 0.5));
    const rangeEnd = x(Math.min(duration, frames[end].demoTimeS + 0.5));
    const band = `<rect data-count-window x="${rangeStart}" y="${top}" width="${rangeEnd - rangeStart}" height="${bottom - top}"/>`;
    const reference = inventory == null ? "" : line(left, y(inventory), right, y(inventory), 'class="countInventoryLine"') +
      text(right - 3, y(inventory) - 6, "Inventory reference", 'text-anchor="end" data-count-reference');
    const summaries = analysis ? countWindowMarks(frames.slice(start, end + 1), duration, windows, x, y) : "";
    const current = x(frames[frame].demoTimeS);
    const cursor = line(current, top, current, track == null ? bottom : trackY + 9, 'class="countSampleCursor"');
    const trackPresence = track == null ? null : frames.map(f => f.trackIds.includes(track));
    const points = frames.map((f, i) => {
      const present = trackPresence?.[i];
      const selected = i === frame;
      const cx = x(f.demoTimeS), cy = y(f.count);
      const detections = `${f.count} ${f.count === 1 ? "detection" : "detections"}`;
      const label = `${f.demoTimeS} s, ${detections}${trackPresence ? `, track #${track} ${present ? "recorded" : "not recorded"}` : ""}`;
      const hitSize = compact ? 11 : 17;
      const leftHit = Math.max(cx - hitSize, i > 0 ? (cx + x(frames[i - 1].demoTimeS)) / 2 : cx - hitSize);
      const rightHit = Math.min(cx + hitSize, i + 1 < frames.length ? (cx + x(frames[i + 1].demoTimeS)) / 2 : cx + hitSize);
      const kind = selected ? "selected" : i >= start && i <= end ? "included" : "outside";
      const status = inventory != null && f.count > inventory ? "above" : "";
      const point = `<g ${pointAttrs("frame", i, label)} aria-pressed="${selected}">
        <rect class="countHit" x="${leftHit}" y="${cy - 14}" width="${rightHit - leftHit}" height="28" rx="5" fill="transparent"/>
        <circle data-count-observation="${f.count}" class="countPoint ${kind} ${status}" cx="${cx}" cy="${cy}" r="${selected ? 6.5 : 4}"/>
        ${title(label)}</g>`;
      if (!trackPresence) return point;
      const marker = `<circle data-track-present="${present}" class="countTrackDot ${selected ? "current" : ""}" cx="${cx}" cy="${trackY}" r="${present ? 4.5 : 3.5}"/>`;
      const trackSample = present ? `<g ${pointAttrs("count-track-frame", i, `Track #${track} recorded at ${f.demoTimeS} s`)} aria-pressed="${selected}">
        <rect class="countHit" x="${leftHit}" y="${trackY - 10}" width="${rightHit - leftHit}" height="20" rx="4" fill="transparent"/>
        ${marker}</g>` : marker;
      return point + trackSample;
    }).join("");
    const trackRow = track == null ? "" : line(left, trackY, right, trackY, 'class="chartGrid"') +
      text(left - 6, trackY + 4, "T" + track, 'data-count-track-label text-anchor="end"');
    const sample = frames[frame];
    const sampleLabel = `${sample.count} at ${sample.demoTimeS} s`;
    const labelX = Math.max(34, Math.min(width - 36, current));
    const closeToReference = compact && inventory != null && current > right - 105
      && Math.abs(y(sample.count) - y(inventory)) < 12;
    const labelY = closeToReference ? y(sample.count) + 17 : Math.max(12, y(sample.count) - 12);
    const annotation = text(labelX, labelY, sampleLabel, 'text-anchor="middle" data-count-annotation');
    const markerLegend = track == null ? "" : `<div class="countTrackLegend"><span><i aria-hidden="true">●</i> Recorded</span><span><i aria-hidden="true">○</i> Missing</span></div>`;
    return `<svg id="countPlot" viewBox="0 0 ${width} ${height}" aria-label="Sampled detections by time" aria-describedby="countPlotHint" data-count-analysis="${analysis}">${band + grid + timeTicks + reference + cursor + summaries + trackRow + points + annotation}</svg>${markerLegend}`;
  }
  function countScatter(frames, frame, start, end, track, { upload = false, duration, windows, analysis = true, inventory = null, replay = null }) {
    if (replay) return replayCountScatter(frames, frame, start, end, track, { duration, windows, analysis, inventory, replay });
    const top = upload ? 38 : T, bottom = upload ? 175 : analysis ? B : 102, height = upload ? 248 : analysis ? H : 145;
    const largest = Math.max(...frames.map(f => f.count));
    const step = Math.max(1, Math.ceil(largest / (upload ? 20 : 25))) * 5;
    const max = Math.max(step, Math.ceil(largest / step) * step);
    const x = scale(upload ? 0 : -0.5, duration, L, R), y = scale(0, max, bottom, top);
    const yTicks = Array.from({ length: max / step + 1 }, (_, i) => i * step);
    const xTicks = upload ? uploadTimeTicks(duration)
      : frames.filter((_, i) => i % 2 === 0).map(f => f.demoTimeS);
    const windowStart = x(frames[start].demoTimeS - .5), windowEnd = x(frames[end].demoTimeS + .5);
    const band = upload || !analysis ? "" : `<rect data-count-window x="${windowStart}" y="${T}" width="${windowEnd - windowStart}" height="${bottom - T}" fill="var(--accent-light)"/>`;
    const raw = axes(x, y, xTicks, yTicks, "Time in clip (s)", "Detections", R, bottom, height, upload);
    const summaries = analysis ? countWindowMarks(frames.slice(start, end + 1), duration, windows, x, y) : "";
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
    const label = `Sampled detections by time.${analysis ? " Window means and observed ranges are shown." : ""}${trackPresence ? ` The lower row shows presence of track ${track}.` : ""}`;
    return `<svg id="countPlot" viewBox="0 0 ${upload ? W + 20 : W} ${trackPresence ? height + 21 : height}" aria-label="${esc(label)}" data-count-analysis="${analysis}"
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
  window.FishLedgerCharts = { weightDifference, weightPairs, weightScatterLegend, mountWeightScatter, lengthWeight, countScatter, countScatterLegend, countReplayLayout, syncCountScatter, qualityTradeoff, uploadTimeTicks };
})();
