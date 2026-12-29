/* Compare fixed model coefficients. The example length never enters a fish record. */
(() => {
  const dialog = document.createElement("dialog");
  dialog.id = "coefficientDialog";
  dialog.setAttribute("aria-labelledby", "coefficientTitle");
  dialog.innerHTML = `
    <header><h2 id="coefficientTitle">Compare species</h2><button type="button" class="miniBtn" data-dismiss>Close</button></header>
    <div class="coefMain">
      <div class="coefEquation">W = <span>a</span> × L<sup>b</sup></div>
      <p>Each species and source has its own scale <b>a</b> and exponent <b>b</b>.</p>
      <div class="coefChoices" role="group" aria-label="Coefficient source">
        <button type="button" class="miniBtn" data-study="both">FishVIS &amp; Cefas</button>
        <button type="button" class="miniBtn" data-study="library">Upload species</button>
      </div>
      <label class="coefLength" for="coefCm">Example length <output for="coefCm"></output></label>
      <input id="coefCm" type="range" min="16" max="68" step="0.1" value="30">
      <div class="coefHead"><span>Species</span><span>a</span><span>b</span><span>Weight</span></div>
      <div class="coefRows"></div>
      <div class="coefFoot"></div>
    </div>`;
  document.body.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const input = $("#coefCm");
  const rows = $(".coefRows");
  const buttons = [...dialog.querySelectorAll("[data-study]")];
  const number = new Intl.NumberFormat("en-US", {minimumFractionDigits:1, maximumFractionDigits:1});
  let models, book;
  function sync() {
    const cm = input.valueAsNumber;
    $("output").textContent = number.format(cm) + " cm";
    const weights = models.map(model => cm >= model.min && cm <= model.max ? model.a * cm ** model.b : null);
    const max = Math.max(1, ...weights);
    Array.from(rows.children).forEach((row, i) => {
      const bar = row.lastElementChild;
      const g = weights[i];
      bar.textContent = g == null ? "—" : number.format(g) + " g";
      bar.title = g == null ? "Outside the length range" : models[i].a + " × " + cm + " ^ " + models[i].b;
      bar.style.setProperty("--size", (g || 0) / max * 100 + "%");
    });
  }
  function setup(mode, init) {
    book = mode === "library";
    const config = window.__fishledger?.state.scenes.fishvis.config?.species;
    const study = window.ResearchLWR.curves;
    const common = Object.fromEntries(study.map(s => [s.species,s.name]));
    const library = window.FISHFISH_LWR || [];
    models = book ? library.filter(s => s.status === "已核" && s.lengthType === "TL" &&
        Number.isFinite(s.minCm) && Number.isFinite(s.maxCm))
        .map(s => ({...s, name:common[s.sci] || s.sci, min:s.minCm, max:s.maxCm}))
        .sort((a,b) => b.a - a.a) :
      study.flatMap(s => {
        const p = config?.[s.species];
        const [a,b] = p ? [p.a,p.b] : s.prior;
        return [
          {name:s.name, source:"FishVIS", a,b, min:(p?.minMm ?? s.old[0])/10, max:(p?.maxMm ?? s.old[1])/10},
          {name:s.name, source:"Cefas", a:s.a, b:s.b, min:s.range[0]/10, max:s.range[1]/10}
        ];
      });
    buttons.forEach(b => b.setAttribute("aria-pressed", b.dataset.study === mode));
    input.min = Math.min(...models.map(m=>m.min));
    input.max = Math.max(...models.map(m=>m.max));
    if (init) input.value = 30;
    rows.replaceChildren();
    const aMax = Math.max(...models.map(m=>m.a));
    const bLow = Math.floor(Math.min(...models.map(m=>m.b))*10) / 10;
    const bHigh = Math.ceil(Math.max(...models.map(m=>m.b))*10) / 10;
    for (const m of models) {
      const row = document.createElement("div");
      row.className = "coefRow";
      const label = document.createElement("div");
      label.textContent = m.name;
      label.title = m.src || m.source;
      const range = document.createElement("small");
      range.textContent = (m.source ? m.source + " · " : "") + m.min + "–" + m.max + " cm";
      label.append(range);
      row.append(label);
      for (const [kind, value, ratio] of [["a",m.a,m.a/aMax], ["b",m.b,(m.b-bLow)/(bHigh-bLow)], ["w","",0]]) {
        const bar = document.createElement("span");
        bar.className = "coefBar coef-" + kind;
        bar.textContent = value;
        bar.style.setProperty("--size", 100*ratio+"%");
        row.append(bar);
      }
      rows.append(row);
    }
    $(".coefFoot").textContent = "b axis " + bLow.toFixed(1) + "–" + bHigh.toFixed(1) +
      ". A dash means the length is outside the range. Examples stay out of the ledger.";
    sync();
  }
  input.oninput = sync;
  buttons.forEach(b => b.onclick = () => setup(b.dataset.study));
  $("[data-dismiss]").onclick = () => dialog.close();
  dialog.onclick = e => { if (e.target === dialog) {
    const {left,top,right,bottom} = dialog.getBoundingClientRect();
    if (e.clientX < left || e.clientX > right || e.clientY < top || e.clientY > bottom) dialog.close();
  }};
  document.addEventListener("click", e => {
    if (!e.target.closest("[data-coefficients]")) return;
    setup(document.querySelector("#uw-gate") ? "library" : "both", true);
    dialog.showModal();
    dialog.scrollTop = 0;
  });
})();
