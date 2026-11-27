(function () {
  try {
    var root = document.documentElement;
    var rawTheme = localStorage.getItem("bloop:dark-mode");
    var prefersDark =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    var isDark = rawTheme === "dark" ? true : rawTheme === "light" ? false : prefersDark;
    root.classList.toggle("dark", isDark);

    var rawZoom = Number(localStorage.getItem("bloop:app-zoom-level"));
    var zoom = Number.isFinite(rawZoom)
      ? Math.round(Math.min(150, Math.max(80, rawZoom)))
      : 100;
    root.style.fontSize = zoom + "%";
  } catch (_err) {
    // Keep default root classes if storage is inaccessible.
  }
})();
