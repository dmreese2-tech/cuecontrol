/* Shared by upstage.systems and apps.upstage.systems: keep both copies identical.
   On narrow screens the top bar's links fold into a Menu button (styles in chrome.css). */
(function () {
  var header = document.querySelector(".uc-header");
  if (!header) return;
  var wrap = header.querySelector(".uc-wrap"), nav = header.querySelector(".uc-nav");
  if (!wrap || !nav || header.querySelector(".uc-menu")) return;
  if (!nav.id) nav.id = "uc-nav";
  var btn = document.createElement("button");
  btn.type = "button"; btn.className = "uc-menu";
  btn.setAttribute("aria-expanded", "false"); btn.setAttribute("aria-controls", nav.id);
  var OPEN = "M4 7h16M4 12h16M4 17h16", CLOSE = "M6 6l12 12M18 6L6 18";
  btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" aria-hidden="true"><path d="' + OPEN + '"/></svg><span>Menu</span>';
  var path = btn.querySelector("path");
  function set(open) {
    header.classList.toggle("uc-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    path.setAttribute("d", open ? CLOSE : OPEN);
  }
  btn.addEventListener("click", function () { set(!header.classList.contains("uc-open")); });
  document.addEventListener("pointerdown", function (e) { if (!header.contains(e.target)) set(false); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && header.classList.contains("uc-open")) { set(false); btn.focus(); } });
  nav.addEventListener("click", function (e) { if (e.target.closest("a")) set(false); });
  window.addEventListener("resize", function () { if (window.innerWidth >= 680) set(false); });
  wrap.appendChild(btn);
  // Only fold the links when this page has the matching chrome.css. With an older
  // copy (cached, or never updated) the bar stays as it was instead of half changed.
  if (getComputedStyle(btn).minHeight !== "44px") { btn.remove(); return; }
  header.classList.add("uc-has-menu");
})();
