/* Per-fish measurements and intervals from sampled video frames. */
(function () {
  "use strict";

  const display = number => Number(number.toPrecision(4));
  const line = (x1, y1, x2, y2, attrs = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${attrs}/>`;
  const text = (x, y, value, anchor = "middle") => `<text x="${x}" y="${y}" class="chartText" text-anchor="${anchor}">${value}</text>`;
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const niceStep = target => {
    const power = 10 ** Math.floor(Math.log10(target));
    return [1, 2, 2.5, 5, 10].map(factor => factor * power).find(step => step >= target);
  };
  const escape = value => String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[character]));

  function timeDomain(frames, duration, fullTimeline) {
    const measured = frames.filter(frame => frame.values.length);
    if (fullTimeline || !measured.length) return [0, duration];
    const first = measured[0].t, last = measured.at(-1).t;
    const padding = first === last ? Math.min(.5, duration / 4) : Math.min(.35, (last - first) * .05);
    return [Math.max(0, first - padding), Math.min(duration, last + padding)];
  }

  function valueDomain(frames) {
    const values = frames.flatMap(frame => frame.values.flatMap(({value, low, high}) =>
      Number.isFinite(low) && Number.isFinite(high) ? [value, low, high] : [value]));
    if (!values.length) return {min: 0, max: 1, step: .25};
    const first = Math.min(...values), last = Math.max(...values);
    const padding = first === last ? last * .1 : (last - first) * .09;
    const step = niceStep((last - first + 2 * padding) / 4);
    const min = Math.max(0, step * Math.floor((first - padding) / step));
    const max = step * Math.ceil((last + padding) / step);
    return {min, max, step};
  }

  function strip(frames, duration, from, to) {
    const percentage = time => `${100 * clamp(time / duration, 0, 1)}%`;
    const first = frames[0]?.t ?? 0, last = frames.at(-1)?.t ?? duration;
    // Limit each button to its share of the timeline, including when a stopped run leaves the rest empty.
    const nominalGap = frames.length > 1 ? (last - first) / (frames.length - 1) : duration;
    const buttons = frames.map(({t, values}, index) => {
      const halfGap = nominalGap / 2;
      const left = Math.max(t - halfGap, index ? (frames[index - 1].t + t) / 2 : 0);
      const right = Math.min(t + halfGap, index + 1 < frames.length ? (frames[index + 1].t + t) / 2 : duration);
      const label = `${t.toFixed(2)} seconds, ${values.length ? `${values.length} ${values.length === 1 ? "fish with a value" : "fish with values"}` : "no value"}`;
      return `<button type="button" data-timeline-frame="${index}" data-sample-time="${t}" data-has-value="${!!values.length}" aria-pressed="false"
        aria-label="${label}" title="${label}" style="left:${percentage(left)};width:${percentage(right - left)};
        --tick-position:${100 * (t - left) / (right - left)}%"></button>`;
    }).join("");
    return `<section class="measurementFullClip" aria-label="Full clip">
      <div class="measurementStripHeading">
        <strong>Full clip</strong>
        <div class="chartLegend"><span><i class="chartEstimate" aria-hidden="true">▌</i>With value</span>
        <span><i aria-hidden="true">ı</i>No value</span></div>
      </div>
      <div class="measurementStripScroll">
        <div class="measurementStripRail" style="min-width:${frames.length * 12}px">
          <div class="measurementStrip" role="group" aria-label="Select a sampled video frame">
            <div class="measurementExtent" style="left:${percentage(from)};right:${percentage(duration - to)}" aria-hidden="true"></div>
            ${buttons}
          </div>
          <div class="measurementScale" aria-hidden="true"><span>0 s</span><span>${display(duration)} s</span></div>
        </div>
      </div>
    </section>`;
  }

  function separatePoints(values, y) {
    const ordered = values.slice().sort((a, b) => a.value - b.value || a.trackIndex - b.trackIndex);
    const groups = [];
    for (const point of ordered) {
      const group = groups.at(-1);
      if (group && Math.abs(y(group.at(-1).value) - y(point.value)) < 13) group.push(point);
      else groups.push([point]);
    }
    return groups.flatMap(group => {
      const gap = group.length < 2 ? 0 : Math.min(16, 32 / (group.length - 1));
      return group.map((point, index) => ({...point, offset: (index - (group.length - 1) / 2) * gap}));
    });
  }

  function readings(points, left, right, top, bottom) {
    if (points.length > 12) return "";
    const occupied = points.map(({x, y, low, high}) => ({
      left: x - 9, right: x + 9, top: Math.min(y - 7, high ?? y), bottom: Math.max(y + 7, low ?? y)
    }));
    return points.map(({x, y, value}) => {
      const label = value.toFixed(1), width = label.length * 7;
      // Try beside the dot first, then slightly higher or lower in the gaps between intervals.
      const labelLeft = x + 11, labelRight = x - 11 - width;
      for (const baseline of [y + 4, y - 10, y + 18]) {
        for (const start of [labelLeft, labelRight]) {
          const box = {left: start, right: start + width, top: baseline - 12, bottom: baseline + 3};
          if (box.left < left || box.right > right || box.top < top || box.bottom > bottom ||
              occupied.some(mark => box.left < mark.right && box.right > mark.left && box.top < mark.bottom && box.bottom > mark.top)) continue;
          occupied.push(box);
          return `<text class="measurementReading" x="${start}" y="${baseline}" aria-hidden="true">${label}</text>`;
        }
      }
      return "";
    }).join("");
  }

  function render(frames, duration, mode, unit, view = {}) {
    const width = Math.max(240, view.width || 640);
    const height = width < 425 ? 230 : 264;
    const left = width < 425 ? 49 : 60, right = width - 12, top = 52, bottom = height - 49;
    const plotLeft = left + 24, plotRight = right - 24;
    const quantity = mode === "length" ? "Length" : "Estimated weight";
    const rangeName = mode === "length" ? "Observed range" : "Nominal 90% prediction interval";
    const [from, to] = timeDomain(frames, duration, view.fullTimeline);
    const {min, max, step} = valueDomain(frames);
    const x = time => plotLeft + (plotRight - plotLeft) * (time - from) / (to - from);
    const y = value => bottom - (bottom - top) * (value - min) / (max - min);
    const rows = Array.from({length: Math.round((max - min) / step) + 1}, (_, index) => {
      const value = min + step * index, row = y(value);
      return line(left, row, right, row, 'class="chartGrid"') + text(left - 7, row + 4, display(value), "end");
    }).join("");
    const timeStep = niceStep((to - from) / (width < 370 ? 5 : 6));
    const tickStart = Math.ceil(from / timeStep);
    const tickCount = Math.floor(to / timeStep + 1e-9) - tickStart + 1;
    let previousLabel = -Infinity;
    const columns = Array.from({length: tickCount}, (_, index) => {
      const value = (index + tickStart) * timeStep, column = x(value);
      const label = display(value), halfWidth = String(label).length * 3.5;
      if (column - halfWidth < previousLabel + 4) return "";
      previousLabel = column + halfWidth;
      return line(column, bottom, column, bottom + 5, 'class="chartGrid"') + text(column, bottom + 20, label);
    }).join("");
    const axes = rows + columns + text((left + right) / 2, height - 10, "Time in clip (s)") +
      text(left, 16, `${quantity} (${unit})`, "start");

    const intervals = [], marks = [], readingPositions = [];
    const cap = mode === "length" ? 7.5 : 4;
    frames.forEach(({t, values}, index) => {
      for (const point of separatePoints(values, y)) {
        const {id, trackIndex, value, low, high, excluded, supportingFrames, offset} = point;
        const cx = x(t) + offset, cy = y(value);
        const key = `${index}:${trackIndex}`;
        const hasInterval = Number.isFinite(low) && Number.isFinite(high);
        const label = `Fish ${escape(id)}, ${t.toFixed(2)} seconds, ${value.toFixed(1)} ${unit}. ` +
          (hasInterval ? `${rangeName} ${low.toFixed(1)} to ${high.toFixed(1)} ${unit}` +
            (mode === "length" && supportingFrames ? ` across ${supportingFrames} frames` : "") + "." : `No ${rangeName.toLowerCase()} available.`) +
          (excluded ? " This cropped reading was left out of the range." : "");
        if (hasInterval) {
          const lo = y(low), hi = y(high);
          intervals.push(`<g class="measurementInterval" data-interval-for="${key}" aria-hidden="true">${
            line(cx, lo, cx, hi) + line(cx - cap, lo, cx + cap, lo) + line(cx - cap, hi, cx + cap, hi)}</g>`);
        }
        if (mode === "weight") readingPositions.push({x: cx, y: cy, value, low: hasInterval ? y(low) : null, high: hasInterval ? y(high) : null});
        marks.push(`<g class="chartPoint" data-measurement-id="${key}" data-chart-id="${index}" data-track-index="${trackIndex}"
          data-value="${value}" data-low="${hasInterval ? low : ""}" data-high="${hasInterval ? high : ""}"
          role="button" tabindex="0" aria-pressed="false" aria-label="${label}">
          <circle cx="${cx}" cy="${cy}" r="5"/><title>${label}</title></g>`);
      }
    });
    const plot = `<svg class="measurementPlot" viewBox="0 0 ${width} ${height}" role="group" aria-label="${quantity} by time"
      aria-describedby="uw-tl-help" data-measurement-from="${from}" data-measurement-to="${to}"
      data-measurement-kind="${mode}" data-plot-left="${plotLeft}" data-plot-right="${plotRight}" data-pressed="">
      ${axes}${line(plotLeft, top, plotLeft, bottom, 'class="chartReference" data-measurement-playhead="" aria-hidden="true"')}
      <g data-measurement-stamp="" class="measurementStamp" visibility="hidden" aria-hidden="true">
        <rect x="-29" y="25" width="58" height="20" rx="4"/><text x="0" y="39" text-anchor="middle"></text>
      </g>${intervals.join("")}${readings(readingPositions, left + 2, width - 4, top, bottom)}${marks.join("")}</svg>`;
    return plot + strip(frames, duration, from, to);
  }

  function sync(container, time, index, selected, trackIndex) {
    const svg = container.querySelector(".measurementPlot");
    if (!svg) return;
    const {measurementFrom, measurementTo, plotLeft, plotRight} = svg.dataset;
    const from = Number(measurementFrom), to = Number(measurementTo);
    const x = Number(plotLeft) + (Number(plotRight) - Number(plotLeft)) * (time - from) / (to - from);
    const cursor = svg.querySelector("[data-measurement-playhead]");
    const outside = time < from || time > to;
    svg.toggleAttribute("data-out-of-view", outside);
    cursor.setAttribute("visibility", outside ? "hidden" : "visible");
    cursor.setAttribute("x1", x);
    cursor.setAttribute("x2", x);

    const pressed = selected && trackIndex != null ? `${index}:${trackIndex}` : "";
    if (pressed !== svg.dataset.pressed) {
      const update = (key, active) => {
        if (!key) return;
        svg.querySelector(`[data-measurement-id="${key}"]`)?.setAttribute("aria-pressed", active);
        svg.querySelector(`[data-interval-for="${key}"]`)?.toggleAttribute("data-selected", active);
      };
      update(svg.dataset.pressed, false);
      update(pressed, true);
      svg.dataset.pressed = pressed;
    }
    const previous = container.querySelector('[data-timeline-frame][aria-pressed="true"]');
    const frame = selected ? container.querySelector(`[data-timeline-frame="${index}"]`) : null;
    const stamp = svg.querySelector("[data-measurement-stamp]");
    stamp.setAttribute("visibility", !outside && selected ? "visible" : "hidden");
    if (!outside && selected) {
      const position = clamp(x, 30, svg.viewBox.baseVal.width - 30);
      stamp.setAttribute("transform", `translate(${position} 0)`);
      stamp.querySelector("text").textContent = `${Number(frame?.dataset.sampleTime ?? time).toFixed(2)} s`;
    }
    if (previous !== frame) {
      previous?.setAttribute("aria-pressed", "false");
      frame?.setAttribute("aria-pressed", "true");
    }
  }

  window.FishUploadTimelineCharts = { render, sync };
})();
