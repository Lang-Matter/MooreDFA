(function () {
  try {
    var qs = new URLSearchParams(window.location.search);
    var embed = qs.get("embed");
    if (embed) {
      document.documentElement.setAttribute("data-embed", embed);
    } else if (qs.get("legacy") !== "1") {
      document.documentElement.setAttribute("data-shell", "hollow");
      var qPanels = qs.get("panels");
      document.documentElement.setAttribute("data-panels", qPanels === "1" ? "1" : "2");
    }
    var qTheme = qs.get("theme");
    var t = qTheme || localStorage.getItem("dbg-theme");
    if (t === "dark" || t === "darcula") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", "light");
    }
    window.addEventListener("message", function (ev) {
      if (!ev || !ev.data || ev.data.type !== "omf:theme") return;
      if (window.parent && ev.source !== window.parent) return;
      if (!ev.origin) return;
      var om = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i.exec(ev.origin);
      if (!om) return;
      if (om[2] !== undefined) {
        var p = Number(om[2]);
        if (p < 1 || p > 65535) return;
      }
      var incomingTheme = ev.data.theme;
      if (typeof incomingTheme !== "string") return;
      if (incomingTheme !== "dark" && incomingTheme !== "darcula" && incomingTheme !== "light") return;
      var appliedTheme = (incomingTheme === "dark" || incomingTheme === "darcula") ? "dark" : "light";
      if (appliedTheme === "dark") {
        document.documentElement.removeAttribute("data-theme");
        try { localStorage.setItem("dbg-theme", "dark"); } catch (e) {}
      } else {
        document.documentElement.setAttribute("data-theme", "light");
        try { localStorage.setItem("dbg-theme", "light"); } catch (e) {}
      }
      window.dispatchEvent(new CustomEvent("omf:theme-applied", { detail: { theme: appliedTheme } }));
    });
  } catch (e) {}
})();
