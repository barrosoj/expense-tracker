// Clickjacking guard. GitHub Pages cannot send X-Frame-Options or CSP frame-ancestors (and
// frame-ancestors is ignored in a <meta> CSP), so the page protects itself: inside another
// page's frame it hides everything and tries to take over the whole window. Loaded first, in <head>.
(function(){
  "use strict";
  var framed;
  try { framed = window.top !== window.self; } catch(e){ framed = true; }
  if (!framed) return;
  document.documentElement.style.setProperty("display", "none", "important");
  try { window.top.location.replace(window.location.href); } catch(e){ /* sandboxed or blocked: stay hidden */ }
})();
