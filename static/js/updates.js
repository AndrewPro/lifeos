// Updates:
// - Web releases: the service worker installs them in the background; the page reloads itself only at a
//   safe moment (never mid-set in the lift logger, with a field focused or a sheet open).
// - Android builds: when launched from the APK (?apk=N), check the authenticated feed and offer the new
//   build with its notes. The APK is SHA-256 checked here; Android checks the signature and asks to install.
const FEED = "/android/latest.json";
const launch = new URLSearchParams(location.search).get("apk");
if (launch && /^[1-9]\d{0,8}$/.test(launch)) sessionStorage.setItem("apk", launch);
export const installed = Number(sessionStorage.getItem("apk")) || 0;
if (installed > 0) document.documentElement.classList.add("android-app");

async function get(path) {
  // redirect:"error": a signed-out session (Authentik redirect) fails quietly instead of showing a login page.
  const res = await fetch(path, { cache: "no-store", redirect: "error", credentials: "same-origin",
    signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error("Unavailable");
  return res;
}

export const validRelease = (r) => !!r && Number.isSafeInteger(r.code) && r.code > 0 && typeof r.notes === "string"
  && r.notes.length <= 180 && typeof r.sha256 === "string" && /^[a-f0-9]{64}$/.test(r.sha256);

const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

export function initUpdates({ store, busy }) {
  let reg = null, webReady = false;
  const pending = () => store.outbox.length + store.woutbox.length + store.soutbox.length;

  // ---- web releases ----
  function applyWebUpdate() {
    if (!webReady || busy()) return;
    const last = Number(sessionStorage.getItem("lifeos-reloaded") || 0);
    if (Date.now() - last < 15000) return; // never loop
    sessionStorage.setItem("lifeos-reloaded", String(Date.now()));
    location.reload();
  }
  if ("serviceWorker" in navigator) {
    let controlled = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("/sw.js").then((r) => { reg = r; }).catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      // The first claim on a never-controlled page is the initial install, not a release. Every later
      // controller change is a new release, even in a tab that started uncontrolled.
      if (!controlled) { controlled = true; return; }
      webReady = true;
      applyWebUpdate();
    });
  }
  for (const [target, type] of [[window, "hashchange"], [document, "focusout"], [document, "close"]]) {
    target.addEventListener(type, () => setTimeout(applyWebUpdate, 100), true);
  }

  // ---- Android builds ----
  let offer = null, status = "";
  const dismissed = () => sessionStorage.getItem("lifeos-apk-later");
  function renderBanner() {
    let el = document.getElementById("apk-update");
    if (!offer || dismissed() === offer.sha256) { el?.remove(); return; }
    if (!el) {
      el = document.createElement("aside");
      el.id = "apk-update";
      el.className = "apk-update";
      el.setAttribute("aria-live", "polite");
      document.body.append(el);
    }
    // textContent only: release notes are never parsed as HTML.
    const title = document.createElement("strong");
    title.textContent = `LifeOS update · build ${offer.code}`;
    const notes = document.createElement("div");
    notes.textContent = offer.notes;
    const parts = [title, notes];
    if (status) {
      const s = document.createElement("div");
      s.className = "apk-status";
      s.textContent = status;
      parts.push(s);
    }
    const later = document.createElement("button");
    later.textContent = "Later";
    later.onclick = () => { sessionStorage.setItem("lifeos-apk-later", offer.sha256); renderBanner(); };
    const dl = document.createElement("button");
    dl.textContent = "Download update";
    dl.className = "primary";
    dl.disabled = status === "Verifying…";
    dl.onclick = () => download(offer);
    const row = document.createElement("div");
    row.className = "apk-actions";
    row.append(later, dl);
    el.replaceChildren(...parts, row);
  }
  const setStatus = (s) => { status = s; renderBanner(); };

  async function download(release) {
    setStatus("Verifying…");
    try {
      await Promise.race([store.sync(), new Promise((r) => setTimeout(r, 5000))]); // flush pending changes first
      const name = `lifeos-${release.code}.apk`;
      const bytes = await (await get(`/android/${name}`)).arrayBuffer();
      if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== release.sha256) return setStatus("Verification failed. Nothing was saved.");
      const a = document.createElement("a");
      a.download = name;
      a.href = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.android.package-archive" }));
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      const left = pending();
      setStatus("Open the downloaded APK to install." + (left
        ? ` ${left} unsynced change${left === 1 ? " is" : "s are"} saved on this device and will sync after the update.` : ""));
    } catch {
      setStatus("Download failed. Try again.");
    }
  }

  function check() {
    if (document.hidden) return;
    reg?.update().catch(() => {});
    if (installed > 0) get(FEED).then((r) => r.json()).then((r) => {
      if (validRelease(r) && r.code > installed && r.sha256 !== offer?.sha256) { offer = r; status = ""; renderBanner(); }
    }).catch(() => {}); // offline or signed out: keep working, check again later
  }
  check();
  setInterval(check, 300000);
  document.addEventListener("visibilitychange", () => { check(); applyWebUpdate(); });
  window.addEventListener("online", check);
  return { check, applyWebUpdate };
}
