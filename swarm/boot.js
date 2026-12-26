// Runs in <head> before the page paints. Decides whether the swarm build plays on this
// page load and, if so, keeps the page blank until swarm/init.js takes over.
// It plays once per page per browser session. Add ?swarm=1 to the URL to replay it.
(function () {
  try {
    var replay = /[?&]swarm=1\b/.test(location.search);
    var seen = sessionStorage.getItem("swarm:" + location.pathname);
    var reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!replay && (seen || reduced)) return;
    document.documentElement.classList.add("swarm", "swarm-pending");
  } catch (e) {
    /* storage blocked: show the page normally */
  }
})();
