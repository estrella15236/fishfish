/* FishVIS saved frame evidence and manual review. Model outputs stay immutable. */
(function () {
  "use strict";
  const path = "assets/phase2/measure-review/";
  const endpoints = ["Snout", "Tail tip"];
  const messages = {
    possible_neighbor_merge: "The outline extends into a neighboring detection. Verify both endpoints on the same fish.",
    possible_crop_truncation: "The mask reaches the crop edge and grows in a wider crop. Verify the full tail in the source frame.",
    track_discontinuity: "The saved track has a break. Confirm the fish identity in the chosen frame before revising it.",
    species_disagreement: "The model's first choice changes between selected frames."
  };
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const score = value => (100 * value).toFixed(1) + "%";
  const number = value => Number(value).toFixed(1);
  const finitePoint = (point, width, height) => point?.length === 2 &&
    point.every(Number.isFinite) && point[0] >= 0 && point[0] < width && point[1] >= 0 && point[1] < height;
  const distance = points => Math.hypot(points[1][0] - points[0][0], points[1][1] - points[0][1]);
  const flags = track => track?.geometry?.flags || [];
  const headList = choices => choices?.length ? choices.map(([name, value]) =>
    `<li><span>${esc(name)}</span><strong>${score(value)}</strong></li>`).join("") : "<li>No saved classifier scores</li>";

  function contextFor(row, width, height) {
    const [x, y, right, bottom] = row.box;
    const pad = Math.max(right - x, bottom - y) * 0.4;
    const a = Math.max(0, Math.floor(x - pad)), b = Math.max(0, Math.floor(y - pad));
    return [a, b, Math.min(width, Math.ceil(right + pad)) - a, Math.min(height, Math.ceil(bottom + pad)) - b];
  }

  const rect = ([a, b, c, d], className) =>
    `<rect class="${className}" x="${a}" y="${b}" width="${c - a}" height="${d - b}"/>`;
  const line = (p, className) => p?.[0] && p?.[1] ?
    `<line class="${className}" x1="${p[0][0]}" y1="${p[0][1]}" x2="${p[1][0]}" y2="${p[1][1]}"/>` : "";

  function pointMarkup(points, data) {
    const visible = [points[0], points[1]].map(point => finitePoint(point, data.width, data.height) ? point : null);
    return line(visible, "corrected") + visible.map((point, i) => {
      if (!point) return "";
      const [x, y] = point;
      return `<circle class="corrected" r="9" cx="${x}" cy="${y}"/><text x="${x}" y="${y}" dy=".35em">${i + 1}</text>`;
    }).join("");
  }

  function nextEndpoint(draft, data) {
    return draft.marking ?? endpoints.findIndex((_, i) => !finitePoint(draft.points?.[i], data.width, data.height));
  }

  function markingHint(draft, frame, data) {
    if (!frame.eligible) return "Choose another frame to apply a correction.";
    const point = nextEndpoint(draft, data);
    if (point === 0) return "Click or tap the snout (front of the head).";
    if (point === 1) return "Click or tap the farthest tail tip.";
    if (!hasSpan(draft.points, data)) return "Move one mark so the two points span the fish.";
    return "Check both marks and confirm their visibility below.";
  }

  function markup({ track, revision, draft, data, options, original, effective }) {
    if (!data || !track?.frames.length) return '<p class="hint">Multi-frame review is unavailable for this record.</p>';
    const frame = track.frames.find(row => row.frame === draft.frame) || track.frames.find(row => row.priorMeasurement) || track.frames[0];
    const activeFlags = [...flags(track), ...track.flags.filter(flag => flag === "track_discontinuity" || flag === "species_disagreement")];
    const model = track.votes.original;
    const experiment = track.votes.multiframe;
    const selectedScores = frame.prediction;
    const points = draft.points || [];
    const view = draft.full ? [0, 0, data.width, data.height] : contextFor(frame, data.width, data.height);
    const [, , w, h] = view;
    const audit = revision?.events?.length || 0;
    const warning = track.sourceInspection?.status === "tail_endpoint_uncertain"
      ? "The fish overlap, so the farthest tail tip cannot be verified."
      : activeFlags.includes("possible_crop_truncation") ? "The saved crop may cut off the tail. Check a wider frame."
      : activeFlags.includes("possible_neighbor_merge") ? "Check that both points belong to the same fish." : "";
    return `<details class="fvReview" id="fvReview">
      <summary>Review frames &amp; measurements${audit ? ` · ${audit} revisions` : ""}</summary>
      ${warning ? `<p class="fvReviewWarning">${warning}</p>` : ""}
      <div class="fvReviewFrames" role="group" aria-label="Saved source frames">
        ${track.frames.map(row => `<button type="button" class="miniBtn" data-review-frame="${row.frame}"
          data-focus="review-frame-${row.frame}" aria-pressed="${row.frame === frame.frame}">
          ${row.frame}${row.priorMeasurement ? " · saved length" : row.wideCandidate ? " · wider crop" : ""}</button>`).join("")}
      </div>
      <div class="fvReviewMarking">
        <strong>Correct length on the image</strong>
        <p id="fvReviewProgress" role="status">${markingHint(draft, frame, data)}</p>
        <div class="fvReviewButtons" role="group" aria-label="Choose an endpoint to mark">
          ${endpoints.map((name, i) => `<button type="button" class="miniBtn fvReviewEndpoint" data-review-mark="${i}"
            data-focus="review-mark-${i}"><span class="fvReviewMarkNumber" aria-hidden="true">${i + 1}</span> <span>${name}</span></button>`).join("")}
          <button type="button" class="miniBtn" data-review-action="clear" data-focus="review-clear">Clear marks</button>
        </div>
      </div>
      <div class="fvReviewFrame">
        <svg id="fvReviewImage" viewBox="${view.join(" ")}" style="aspect-ratio:${w}/${h}" role="img" aria-label="Source video frame ${frame.frame}" aria-describedby="fvReviewProgress">
          <image href="${path}${frame.frame}.webp" width="${data.width}" height="${data.height}"/>
          ${draft.overlays !== false ? frame.neighborBoxes.map(box => rect(box, "neighbor")).join("") + rect(frame.box, "target") +
            (frame.base ? rect(frame.base.bounds, "crop") + line(frame.base.ends, "saved") : "") +
            (frame.wideCandidate ? line(frame.wide.ends, "wide") : "") : ""}
          <g id="fvReviewPoints">${pointMarkup(points, data)}</g>
        </svg>
      </div>
      <div class="fvReviewControl fvReviewApply" role="group" aria-label="Confirm measured endpoints">
        <label><input type="checkbox" id="fvReviewComplete" data-focus="review-complete" ${draft.complete ? "checked" : ""}> Both points are visible on this fish</label>
        <button type="button" class="miniBtn" data-review-action="endpoints" data-focus="review-apply">Apply endpoints</button>
      </div>
      <div class="fvReviewButtons">
        <button type="button" class="miniBtn" data-review-action="view" data-focus="review-view" aria-pressed="${Boolean(draft.full)}">Full frame</button>
        <button type="button" class="miniBtn" data-review-action="overlays" data-focus="review-overlays" aria-pressed="${draft.overlays !== false}">Overlays</button>
        <a class="miniBtn" href="${path}${frame.frame}.webp" target="_blank" rel="noopener">Open source image</a>
        ${frame.wideCandidate ? '<button type="button" class="miniBtn" data-review-action="suggest" data-focus="review-suggest">Preview wider endpoints</button>' : ""}
      </div>
      <details class="fvReviewAdvanced" id="fvReviewAdvanced">
        <summary>Enter pixel coordinates manually</summary>
        <p class="hint">From the full image’s top left, x counts pixels right and y counts pixels down.</p>
        ${endpoints.map((name, i) => `<div class="fvReviewCoords"><strong>${name}</strong>${[0, 1].map(axis => `
          <label>${axis ? "y" : "x"} <input type="number" min="0" max="${(axis ? data.height : data.width) - 1}" step="0.1"
          aria-label="${name} ${axis ? "y" : "x"}" data-review-point="${i}-${axis}" data-focus="review-point-${i}-${axis}" value="${points[i]?.[axis] ?? ""}"></label>`).join("")}</div>`).join("")}
      </details>
      <div class="fvReviewControl fvReviewSpecies">
        <label>Reviewer species <select id="fvReviewSpecies" data-focus="review-species-select">
          <option value="">Select a species</option>
          ${options.map(name => `<option value="${esc(name)}"${(draft.species ?? revision?.species) === name ? " selected" : ""}>${esc(name)}</option>`).join("")}
        </select></label>
        <button type="button" class="miniBtn" data-review-action="species" data-focus="review-confirm" ${(draft.species ?? revision?.species) ? "" : "disabled"}>Confirm species</button>
      </div>
      <p class="hint" id="fvReviewResult" role="status">${esc(draft.message || (revision?.endpoints ? `Reviewed ${number(revision.endpoints.px)} px · frame ${revision.endpoints.frame}` : ""))}</p>
      ${revision?.species || revision?.endpoints ? '<button type="button" class="miniBtn" data-review-action="restore" data-focus="review-restore">Restore saved model and length</button>' : ""}
      <details class="fvReviewScores" id="fvReviewScores">
        <summary>Model scores &amp; frame evidence</summary>
        ${activeFlags.map(flag => `<p class="fvReviewWarning">${esc(messages[flag])}</p>`).join("")}
        ${track.sourceInspection ? `<p class="hint">${esc(track.sourceInspection.finding)}</p>` : ""}
        <p class="hint">Teal marks the target box, orange the original span, dashed blue the crop and gray the neighboring boxes.
          ${frame.wideCandidate ? "Purple marks the wider span." : ""}</p>
        ${track.wideCandidatePx ? `<p class="hint">Wider crops suggest ${number(track.wideCandidatePx)} px across two or more frames.</p>` : ""}
        <dl class="fvReviewSummary">
          <div><dt>Saved model decision</dt><dd>${esc(original.name || "Unresolved")} · ${original.accepted ? "accepted" : "unconfirmed"}</dd></div>
          <div><dt>Current species</dt><dd>${esc(effective.name || "Unresolved")}${effective.manual ? " · human review" : ""}</dd></div>
          ${model?.frames?.length ? `<div><dt>Model frames</dt><dd>${model.frames.join(", ")}</dd></div>` : ""}
          ${experiment ? `<div><dt>Multi-frame comparison</dt><dd>${esc(experiment.name)} · ${experiment.frames.length} frames · ${score(experiment.top3[0][1])} top score</dd></div>` : ""}
        </dl>
        <div class="fvReviewScoreLists">
          <section aria-label="Saved model top three"><strong>Saved model</strong><ul>${headList(model?.top3 || experiment?.top3)}</ul></section>
          <section aria-label="Selected frame top three"><strong>Frame ${frame.frame}</strong><ul>${headList(selectedScores?.top3)}</ul></section>
        </div>
        <p class="hint">The scores come from the classifier. The saved decision also uses a cod–haddock recheck.</p>
      </details>
    </details>`;
  }

  function hasSpan(points, data) {
    return finitePoint(points?.[0], data.width, data.height) && finitePoint(points?.[1], data.width, data.height) && distance(points) > 10;
  }

  function canConfirm(draft, frame, data) {
    return frame.eligible && draft.marking == null && hasSpan(draft.points, data);
  }

  function bind(panel, { data, track, draft, rerender, save, allowed }) {
    const image = panel.querySelector("#fvReviewImage");
    if (!image || !track) return;
    const frame = track.frames.find(row => row.frame === draft.frame) || track.frames.find(row => row.priorMeasurement) || track.frames[0];
    const markerControls = [...panel.querySelectorAll("[data-review-mark]")];
    const coordInputs = [...panel.querySelectorAll("[data-review-point]")];
    const progress = panel.querySelector("#fvReviewProgress");
    const complete = panel.querySelector("#fvReviewComplete");
    const apply = panel.querySelector('[data-review-action="endpoints"]');
    const clear = panel.querySelector('[data-review-action="clear"]');
    const markerLayer = panel.querySelector("#fvReviewPoints");
    const reviewStatus = panel.querySelector("#fvReviewResult");
    const update = (syncInputs = false) => {
      const points = draft.points || [];
      const next = nextEndpoint(draft, data);
      markerLayer.innerHTML = pointMarkup(points, data);
      image.classList.toggle("is-marking", next >= 0);
      for (const [i, control] of markerControls.entries()) {
        const assigned = finitePoint(points[i], data.width, data.height);
        control.setAttribute("aria-pressed", String(i === next));
        control.lastElementChild.textContent = assigned ? `Move ${endpoints[i].toLowerCase()}` : endpoints[i];
      }
      if (syncInputs) coordInputs.forEach((input, index) => {
        input.value = points[Math.floor(index / 2)]?.[index % 2] ?? "";
      });
      const hint = markingHint(draft, frame, data);
      if (progress.textContent !== hint) progress.textContent = hint;
      const confirmationAllowed = canConfirm(draft, frame, data);
      complete.checked = confirmationAllowed && Boolean(draft.complete);
      complete.disabled = !confirmationAllowed;
      apply.disabled = !complete.checked;
      clear.disabled = !points.some(point => point?.some(Number.isFinite));
    };
    const edit = () => {
      draft.complete = false;
      draft.message = "";
      reviewStatus.textContent = "";
    };
    update();
    panel.querySelectorAll("[data-review-frame]").forEach(button => button.onclick = () => {
      const nextFrame = Number(button.dataset.reviewFrame);
      if (nextFrame === frame.frame) return;
      Object.assign(draft, { frame: nextFrame, points: [], complete: false, marking: null, message: "" });
      rerender();
    });
    image.onclick = event => {
      const index = nextEndpoint(draft, data);
      const matrix = image.getScreenCTM();
      if (index < 0 || !matrix) return;
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      const next = [point.x, point.y].map(value => Math.round(value * 10) / 10);
      if (!finitePoint(next, data.width, data.height)) return;
      draft.points ||= [];
      draft.points[index] = next;
      draft.marking = null;
      edit();
      update(true);
    };
    markerControls.forEach((button, index) => button.onclick = () => {
      draft.marking = index;
      edit();
      update();
    });
    coordInputs.forEach(input => input.oninput = () => {
      const [i, axis] = input.dataset.reviewPoint.split("-").map(Number);
      draft.points ||= [];
      draft.points[i] ||= [null, null];
      draft.points[i][axis] = input.value === "" ? null : Number(input.value);
      draft.marking = null;
      edit();
      update();
    });
    complete.onchange = event => {
      draft.complete = event.target.checked;
      update();
    };
    panel.querySelector("#fvReviewSpecies").onchange = event => {
      draft.species = event.target.value;
      panel.querySelector('[data-review-action="species"]').disabled = !allowed.includes(draft.species);
    };
    panel.querySelectorAll("[data-review-action]").forEach(button => button.onclick = () => {
      const { reviewAction: action } = button.dataset;
      if (action === "species" && allowed.includes(draft.species)) save(action, { species: draft.species, frame: frame.frame });
      if (action === "endpoints" && draft.complete && canConfirm(draft, frame, data)) {
        const points = draft.points.map(point => point.slice());
        save(action, { endpoints: { frame: frame.frame, points, px: distance(points), asset: path + frame.frame + ".webp" } });
      }
      if (action === "restore") {
        draft.marking = null;
        save(action, {});
      }
      if (action === "view") draft.full = !draft.full;
      if (action === "overlays") draft.overlays = draft.overlays === false;
      if (action === "clear") {
        draft.points = [];
        draft.marking = null;
        edit();
        update(true);
        markerControls[0].focus({ preventScroll: true });
        return;
      }
      if (action === "suggest" && frame.wideCandidate) {
        draft.points = frame.wide.ends.map(point => point.slice());
        draft.marking = null;
        edit();
        update(true);
        return;
      }
      rerender();
    });
  }

  window.FishLedgerMeasureReview = { path, markup, bind, flags, messages };
})();
