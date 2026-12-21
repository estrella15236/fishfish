/* Time plots for measurements made on sampled video frames. */
(function () {
  "use strict";

  const width = 620, height = 208, left = 72, right = 599, top = 29, bottom = 136, missingY = 160;
  const display = value => Number(value.toPrecision(4));
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const line = (x1, y1, x2, y2, attrs = "") => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${attrs}/>`;
  const text = (x, y, value, attrs = "") => `<text x="${x}" y="${y}" class="chartText" text-anchor="middle" ${attrs}>${value}</text>`;
  const position = (time, duration) => left + (right - left) * Math.max(0, Math.min(1, time / duration));

  function render(frames, duration, windows, mode, unit) {
    const quantity = mode === "length" ? "Length" : "Estimated weight";
    const highest = Math.max(...frames.flatMap(frame => frame.values));
    const order = 10 ** Math.floor(Math.log10(highest / 4));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * order).find(tick => tick >= highest / 4);
    const max = step * Math.ceil(highest / step);
    const x = time => position(time, duration);
    const y = value => bottom - (bottom - top) * value / max;
    const grid = Array.from({ length: Math.round(max / step) + 1 }, (_, index) => {
      const value = index * step, row = y(value);
      return line(left, row, right, row, 'class="chartGrid"') + text(left - 7, row + 5, display(value), 'style="text-anchor:end"');
    }).join("");
    const axes = grid + line(left, missingY, right, missingY, 'class="chartGrid"') +
      Array.from({ length: 5 }, (_, i) => text(x(duration * i / 4), 180, display(duration * i / 4))).join("") +
      text((left + right) / 2, height - 7, "Time in clip (s)") +
      text(left + 3, 23, `${quantity} (${unit})`, 'style="text-anchor:start"');

    const bins = Array.from({ length: windows }, () => []);
    const windowDuration = duration / windows;
    for (const frame of frames) {
      if (frame.values.length) bins[Math.min(windows - 1, Math.floor(frame.t / windowDuration))].push(frame);
    }
    let path = "", previous = false;
    const ranges = bins.map((bin, index) => {
      if (!bin.length) { previous = false; return ""; }
      const values = bin.flatMap(frame => frame.values);
      const low = Math.min(...values), high = Math.max(...values), average = mean(values);
      const cx = x((bin[0].t + bin.at(-1).t) / 2), cy = y(average);
      path += `${previous ? "L" : "M"}${cx},${cy} `;
      previous = true;
      const whiskers = low === high ? "" : line(cx, y(low), cx, y(high)) +
        line(cx - 5, y(low), cx + 5, y(low)) + line(cx - 5, y(high), cx + 5, y(high));
      const label = `${values.length} values, mean ${display(average)} ${unit}, observed range ${display(low)} to ${display(high)} ${unit}`;
      return `<g data-measurement-bin="${index}" data-mean="${average}" data-min="${low}" data-max="${high}" data-values="${values.length}" role="img" aria-label="${label}">
        <g class="timelineRanges">${whiskers}</g><circle cx="${cx}" cy="${cy}" r="6" fill="var(--chart-measured)"/><title>${label}</title></g>`;
    }).join("");
    const marks = frames.map(({t, values}, index) => {
      const real = values.length > 0, value = real ? mean(values) : null, cx = x(t), cy = real ? y(value) : missingY;
      const label = `${display(t)} seconds, ${real ? `${values.length} values, mean ${display(value)} ${unit}` : `no ${quantity.toLowerCase()} available`}`;
      const hitLeft = Math.max(cx - 15, index ? (cx + x(frames[index - 1].t)) / 2 : cx - 15);
      const hitRight = Math.min(cx + 15, index + 1 < frames.length ? (cx + x(frames[index + 1].t)) / 2 : cx + 15);
      return `<g class="chartPoint" data-chart-id="${index}" role="button" tabindex="0" aria-pressed="false" aria-label="${label}">
        <rect x="${hitLeft}" y="${cy - 13}" width="${hitRight - hitLeft}" height="26" fill="transparent"/>
        <circle data-measurement-observation="${value ?? ""}" data-missing="${!real}" cx="${cx}" cy="${cy}" r="3.5" fill="var(--chart-estimate)" ${real ? "" : 'class="timelineMissing"'} pointer-events="none"/>
        <title>${label}</title></g>`;
    }).join("");
    return `<svg viewBox="0 0 ${width} ${height}" aria-label="${quantity} by time" aria-describedby="uw-tl-help" data-measurement-duration="${duration}" data-nearest="" data-pressed="">
      ${axes}${line(left, top, left, missingY, 'class="chartReference" data-measurement-playhead=""')}
      <path class="timelineRanges" data-measurement-trend d="${path}" aria-hidden="true"/>${ranges}${marks}</svg>`;
  }

  function sync(container, time, index, selected) {
    const svg = container.querySelector("[data-measurement-duration]");
    if (!svg) return;
    const cursor = svg.querySelector("[data-measurement-playhead]");
    const x = position(time, Number(svg.dataset.measurementDuration));
    cursor.setAttribute("x1", x);
    cursor.setAttribute("x2", x);
    const mark = key => key === "" ? null : svg.querySelector(`[data-chart-id="${key}"]`);
    const nearest = String(index), pressed = selected ? nearest : "";
    if (nearest !== svg.dataset.nearest) {
      mark(svg.dataset.nearest)?.querySelector("circle").setAttribute("r", 3.5);
      mark(nearest)?.querySelector("circle").setAttribute("r", 6);
      svg.dataset.nearest = nearest;
    }
    if (pressed !== svg.dataset.pressed) {
      mark(svg.dataset.pressed)?.setAttribute("aria-pressed", "false");
      mark(pressed)?.setAttribute("aria-pressed", "true");
      svg.dataset.pressed = pressed;
    }
  }

  window.FishUploadTimelineCharts = { render, sync };
})();
