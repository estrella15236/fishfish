// Only a fresh visit to the front door gets the introduction. Direct links
// to evidence, Back and returning to the workspace stay immediate.
(() => {
  const opening = document.getElementById("opening");
  if (location.hash || typeof opening.showModal !== "function") return;
  try {
    if (sessionStorage.getItem("fishledger.opened") && !new URLSearchParams(location.search).has("intro")) return;
  } catch { /* A storage restriction must not prevent use of the workspace. */ }

  const title = opening.querySelector(".wordmark");
  title.replaceChildren(...Array.from(title.textContent, (letter, index) => {
    const span = document.createElement("span");
    span.textContent = letter;
    span.style.animationDelay = (80 + 95 * index) + "ms";
    return span;
  }));
  // Only a visitor action starts the exit. Letter and photo animations can
  // finish at their own pace without closing the dialog.
  const enter = () => {
    if (opening.hasAttribute("data-entering")) return;
    opening.setAttribute("data-entering", "");
    try { sessionStorage.setItem("fishledger.opened", "1"); } catch { /* Optional. */ }
    const finish = () => opening.close();
    const fade = opening.getAnimations?.().find(a => a.animationName === "enterWorkspace");
    if (fade) fade.finished.then(finish, finish);
    else finish();
  };
  opening.onclick = enter;
  opening.oncancel = event => { event.preventDefault(); enter(); };
  opening.onclose = () => window.removeEventListener("hashchange", enter);
  window.addEventListener("hashchange", enter);
  opening.showModal();
})();
