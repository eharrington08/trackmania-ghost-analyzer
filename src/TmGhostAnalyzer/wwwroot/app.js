// UI for picking a map (your replays or any campaign), Player A and Player B, then showing the comparison report.
// Talks to the C# host (MainForm.cs) through chrome.webview messages.
"use strict";
const { analyse, stripFmt, fmtTime } = window.TmAnalysis;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtGap = ms => (ms > 0 ? "+" : ms < 0 ? "−" : "±") + fmtTime(Math.abs(ms));
const PAGE = 25;

// ------------------------------------------------------------------ bridge
const pending = new Map();
let nextId = 1;
const host = window.chrome?.webview;
host?.addEventListener("message", e => {
  const m = e.data, p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  m.ok ? p.resolve(m.result) : p.reject(new Error(m.error || "Unknown error"));
});
function api(cmd, args = {}, files) {
  if (!host) return Promise.reject(new Error("Run this page inside the Trackmania Ghost Analyzer app."));
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    const msg = { id, cmd, args };
    if (files?.length) host.postMessageWithAdditionalObjects(msg, files);
    else host.postMessage(msg);
  });
}

// ------------------------------------------------------------------ state
const state = {
  runs: [],               // every known run: local replays + opened files
  mapNames: {},           // uid -> name fetched from trackmania.io for ghosts without one
  mapKey: null,           // selected map
  a: { kind: null },      // Player A: { kind: "run", key } or { kind: "lb", uid, entry }
  tabs: { map: "mine", a: "runs", b: "lb" },
  lbOffset: { a: 0, b: 0 },
  camp: { type: "seasonal", search: "", list: [], page: 0, pageCount: 1, key: null, loading: false, error: null, open: null },
  last: null,             // { mine, ref, meLabel, refLabel } of the open report
};
let uploadSeq = 0;
const runKey = r => r.path ?? `upload:${r.uploadId}`;
const mapKeyOf = r => r.mapUid || `nomap:${runKey(r)}`;

function toast(text, isError = false, ms = 6000) {
  const t = $("toast");
  t.textContent = text; t.className = isError ? "err" : ""; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}

// ------------------------------------------------------------------ data loading
async function loadLibrary() {
  try {
    const info = await api("info");
    $("tm-dir").textContent = info.tmDir || "(not found: choose your Trackmania folder)";
    const list = await api("listReplays");
    const uploads = state.runs.filter(r => r.uploadId);
    state.runs = [...list.map(e => ({
      path: e.path, fileName: e.fileName, mapUid: e.mapUid, mapName: e.mapName, timeMs: e.timeMs,
      modified: Date.parse(e.modified), local: true,
    })), ...uploads];
    if (!info.tmDir) $("settings").hidden = false;
  } catch (err) {
    toast(err.message, true);
  }
  renderAll();
}

function addTelemetry(tel) {
  // the same file opened twice replaces the old entry
  state.runs = state.runs.filter(r => !(r.uploadId && r.path && r.path === tel.path));
  const run = {
    uploadId: ++uploadSeq, path: tel.path, fileName: tel.source, mapUid: tel.mapUid, mapName: tel.mapName,
    timeMs: tel.raceTimeMs, nickname: stripFmt(tel.nickname), modified: Date.now(), telemetry: tel,
  };
  // a local replay that was opened as a file: keep the parsed telemetry on the existing entry instead
  const existing = state.runs.find(r => r.local && r.path === tel.path);
  if (existing) { existing.telemetry = tel; existing.nickname = run.nickname; return existing; }
  state.runs.push(run);
  if (run.mapUid && !run.mapName && !(run.mapUid in state.mapNames)) {
    state.mapNames[run.mapUid] = null;
    api("mapInfo", { uid: run.mapUid })
      .then(m => { state.mapNames[run.mapUid] = m?.name || null; renderAll(); })
      .catch(() => {});
  }
  return run;
}

function handleParsed(results) {
  const added = [], failed = [];
  for (const r of results) r.ok ? added.push(addTelemetry(r.telemetry)) : failed.push(`${r.file}: ${r.error}`);
  if (failed.length) toast(`Could not read ${failed.length} file(s):\n${failed.join("\n")}`, true, 10000);
  if (!added.length) { renderAll(); return; }
  const first = added[0];
  const target = mapKeyOf(first);
  const keepA = state.mapKey === target && playerA();
  if (state.mapKey !== target) { state.mapKey = null; setMap(target); }
  if (!keepA) {
    // your own replays stay Player A; opened files go to Player B. With only opened files, the slowest is A.
    const localOnMap = runsOn(target).filter(r => r.local && !added.includes(r));
    const sameMap = added.filter(r => mapKeyOf(r) === target);
    const pick = localOnMap[0] ?? [...sameMap].sort((x, y) => (y.timeMs ?? 0) - (x.timeMs ?? 0))[0];
    state.a = { kind: "run", key: runKey(pick) };
  }
  state.tabs.map = "mine"; state.tabs.a = "runs";
  if (runsOn(target).length > 1) state.tabs.b = "runs";
  toast(`Added ${added.length} file(s).`);
  renderAll();
}

async function openFiles() {
  try { handleParsed(await api("pickFiles")); } catch (err) { toast(err.message, true); }
}

async function telemetryOf(run) {
  if (!run.telemetry) run.telemetry = await api("parse", { path: run.path });
  return run.telemetry;
}

// ------------------------------------------------------------------ derived lists
function maps() {
  const by = new Map();
  for (const r of state.runs) {
    const k = mapKeyOf(r);
    let m = by.get(k);
    if (!m) by.set(k, m = { key: k, uid: r.mapUid, name: "", runs: [], best: null, latest: 0 });
    m.runs.push(r);
    if (!m.name) m.name = stripFmt(r.mapName || state.mapNames[r.mapUid] || "");
    if (r.timeMs && (m.best == null || r.timeMs < m.best)) m.best = r.timeMs;
    m.latest = Math.max(m.latest, r.modified || 0);
  }
  for (const m of by.values()) if (!m.name) m.name = m.uid ? `Map ${m.uid.slice(0, 8)}…` : (m.runs[0].fileName || "Unknown map");
  return [...by.values()].sort((a, b) => b.latest - a.latest);
}
const runsOn = key => state.runs.filter(r => mapKeyOf(r) === key).sort((a, b) => (a.timeMs ?? 1e12) - (b.timeMs ?? 1e12));
const mapUid = () => state.mapKey && !state.mapKey.startsWith("nomap:") ? state.mapKey : null;
const mapName = () => maps().find(m => m.key === state.mapKey)?.name || stripFmt(state.mapNames[state.mapKey] || "") || "Map";
const ago = t => {
  if (!t) return "";
  const d = (Date.now() - t) / 864e5;
  return d < 1 ? "today" : d < 2 ? "yesterday" : d < 30 ? `${Math.floor(d)} days ago` : new Date(t).toLocaleDateString();
};
function runLabel(r) {
  const file = (r.fileName || "").replace(/\.(Replay|Ghost)\.Gbx$/i, "");
  return r.nickname || file || "Run";
}
// Player A as { time, label, isYou, key, get() }, or null when none is picked
function playerA() {
  const a = state.a;
  if (a.kind === "run") {
    const r = state.runs.find(x => runKey(x) === a.key && mapKeyOf(x) === state.mapKey);
    return r && { time: r.timeMs, label: runLabel(r), isYou: !!r.local, key: "run:" + runKey(r), get: () => telemetryOf(r) };
  }
  if (a.kind === "lb" && a.uid === state.mapKey) return lbPlayer(a.entry);
  return null;
}
function lbPlayer(e) {
  const uid = mapUid();
  return {
    time: e.time, label: `#${e.position} ${e.name}`, isYou: false, key: "lb:" + e.accountId,
    get: () => e.url ? api("downloadGhost", { uid, accountId: e.accountId, time: e.time, url: e.url })
                     : Promise.reject(new Error("This entry has no downloadable ghost.")),
  };
}
function setMap(key) {
  if (state.mapKey === key) return;
  state.mapKey = key; state.a = { kind: null };
  state.lbOffset = { a: 0, b: 0 };
  const local = runsOn(key);
  if (local.length) { state.a = { kind: "run", key: runKey(local[0]) }; state.tabs.a = "runs"; state.tabs.b = local.length > 1 && !mapUid() ? "runs" : "lb"; }
  else { state.tabs.a = "lb"; state.tabs.b = "lb"; }
}

// ------------------------------------------------------------------ rendering
function renderAll() { renderTabs(); renderMaps(); renderCamps(); renderSide("a"); renderSide("b"); }

function renderTabs() {
  document.querySelectorAll(".tabs[data-group]").forEach(g => {
    const cur = state.tabs[g.dataset.group];
    g.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === cur));
  });
  document.querySelectorAll(".pane[data-pane]").forEach(p => {
    const [g, t] = p.dataset.pane.split(":");
    p.hidden = state.tabs[g] !== t;
  });
}

function renderMaps() {
  const q = $("map-search").value.trim().toLowerCase();
  const list = maps().filter(m => !q || m.name.toLowerCase().includes(q) || (m.uid || "").toLowerCase().includes(q));
  if (!state.mapKey && list.length) setMap(list[0].key);
  $("maps").innerHTML = list.length ? list.map(m => `
    <button class="item${m.key === state.mapKey ? " sel" : ""}" data-key="${esc(m.key)}">
      <span class="name">${esc(m.name)}</span><span class="time">${fmtTime(m.best)}</span>
      <span class="meta">${m.runs.length} run${m.runs.length === 1 ? "" : "s"} · ${esc(ago(m.latest))}</span><span></span>
    </button>`).join("")
    : `<div class="empty">${state.runs.length ? "No maps match." : "No replays found yet. Try the Campaigns tab, open replay or ghost files, or choose your Trackmania folder (⚙ Folder)."}</div>`;
  $("maps").querySelectorAll(".item").forEach(b => b.onclick = () => { setMap(b.dataset.key); renderAll(); });
}

function renderCamps() {
  const c = state.camp, el = $("camps");
  if (state.tabs.map !== "camp") return;
  if (c.open) {
    const o = c.open;
    el.innerHTML = `<div class="crumb"><button class="btn" id="camp-back">‹ Campaigns</button>${esc(stripFmt(o.name || ""))}</div>` +
      (o.loading ? `<div class="empty">Loading maps…</div>` : o.error ? `<div class="empty">Couldn't load: ${esc(o.error)}</div>` :
      o.maps.map(m => {
        const n = runsOn(m.uid).length;
        return `
        <button class="item${m.uid === state.mapKey ? " sel" : ""}" data-uid="${esc(m.uid)}">
          <span class="name">${esc(stripFmt(m.name))}</span><span class="time">${fmtTime(m.authorTime)}</span>
          <span class="meta">Author time${n ? ` · ${n} of your runs` : ""}</span><span></span>
        </button>`;
      }).join(""));
    $("camp-back").onclick = () => { c.open = null; renderCamps(); };
    el.querySelectorAll(".item").forEach(b => b.onclick = () => {
      const m = o.maps.find(x => x.uid === b.dataset.uid);
      state.mapNames[m.uid] = m.name;
      setMap(m.uid); renderAll();
    });
    return;
  }
  if (c.key !== `${c.type}|${c.search}` && !c.loading) { loadCampaigns(true); return; }
  // trackmania.io only searches club campaigns; the official lists are short, so filter them here
  const q = c.type === "club" ? "" : c.search.toLowerCase();
  const rows = c.list.map((x, i) => q && !stripFmt(x.name).toLowerCase().includes(q) ? "" : `
    <button class="item" data-i="${i}">
      <span class="name">${esc(stripFmt(x.name))}</span><span class="time">${x.mapCount ?? ""} maps</span>
      <span class="meta">${esc(stripFmt(x.clubName || ""))}${x.timestamp ? `${x.clubName ? " · " : ""}${new Date(x.timestamp * 1000).toLocaleDateString()}` : ""}</span><span></span>
    </button>`).join("");
  el.innerHTML = rows +
    (c.loading ? `<div class="empty">Loading campaigns…</div>` :
     c.error ? `<div class="empty">Couldn't load campaigns: ${esc(c.error)} <button class="btn" id="camp-retry">Retry</button></div>` :
     !c.list.length ? `<div class="empty">No campaigns found.</div>` :
     c.page + 1 < c.pageCount ? `<button class="btn more" id="camp-more">Load more</button>` : "");
  el.querySelectorAll(".item").forEach(b => b.onclick = () => openCampaign(c.list[+b.dataset.i]));
  if ($("camp-more")) $("camp-more").onclick = () => loadCampaigns(false);
  if ($("camp-retry")) $("camp-retry").onclick = () => { c.key = null; renderCamps(); };
}

async function loadCampaigns(reset) {
  const c = state.camp, key = `${c.type}|${c.search}`;
  if (reset) { c.list = []; c.page = 0; } else c.page++;
  c.key = key; c.loading = true; c.error = null; renderCamps();
  try {
    const r = await api("campaigns", { type: c.type, page: c.page, search: c.search });
    if (c.key !== key) return;
    c.list.push(...r.campaigns); c.pageCount = r.pageCount;
  } catch (err) { if (c.key === key) c.error = err.message; }
  if (c.key === key) { c.loading = false; renderCamps(); }
}

async function openCampaign(x) {
  const c = state.camp;
  const club = c.type === "club" ? String(x.clubId) : c.type;
  const o = c.open = { name: x.name, loading: true, maps: [] };
  renderCamps();
  try { Object.assign(o, await api("campaign", { club, id: x.id })); }
  catch (err) { o.error = err.message; }
  o.loading = false;
  if (c.open === o) renderCamps();
}

// leaderboard pages are cached by map+offset and shared by both sides
const lbCache = new Map();
function lbPage(uid, offset) {
  const k = `${uid}|${offset}`;
  let p = lbCache.get(k);
  if (!p) {
    lbCache.set(k, p = { loading: true, rows: [], error: null });
    api("leaderboard", { uid, offset, length: PAGE })
      .then(rows => { p.rows = rows; }, err => { p.error = err.message; lbCache.delete(k); })
      .finally(() => { p.loading = false; renderSide("a"); renderSide("b"); });
  }
  return p;
}

function renderSide(side) {
  const A = playerA();
  const gapTo = t => (side === "b" && A?.time && t) ? `<span class="gap ${A.time - t > 0 ? "neg-gap" : "pos-gap"}">${fmtGap(t - A.time)}</span>` : "<span></span>";
  const selKey = side === "a" ? A?.key : null;

  // runs & files
  const runs = state.mapKey ? runsOn(state.mapKey).filter(r => side === "a" || "run:" + runKey(r) !== A?.key) : [];
  $(`${side}-runs`).innerHTML = runs.length ? runs.map(r => `
    <button class="item${"run:" + runKey(r) === selKey ? " sel" : ""}" data-key="${esc(runKey(r))}" title="${esc(r.path || r.fileName)}">
      <span class="name">${esc(runLabel(r))}${r.uploadId ? `<span class="tag">opened</span>` : ""}</span><span class="time">${fmtTime(r.timeMs)}</span>
      <span class="meta">${esc(r.fileName)}${side === "a" ? " · " + esc(ago(r.modified)) : ""}</span>${gapTo(r.timeMs)}
    </button>`).join("")
    : `<div class="empty">${!state.mapKey ? "Pick a map." : side === "a" ? "You have no runs on this map. Pick someone from the Leaderboard tab, or open a ghost file." : "No other runs on this map. Use the Leaderboard tab or open a ghost file."}</div>`;
  $(`${side}-runs`).querySelectorAll(".item").forEach(b => b.onclick = () => {
    const r = state.runs.find(x => runKey(x) === b.dataset.key);
    if (side === "a") { state.a = { kind: "run", key: runKey(r) }; renderSide("a"); renderSide("b"); }
    else compare(b, { time: r.timeMs, label: runLabel(r), get: () => telemetryOf(r) });
  });

  // leaderboard
  const uid = mapUid(), offset = state.lbOffset[side];
  const f = finds[side];
  if (f.q && f.uid !== uid) f.q = $(`${side}-find`).value = "";
  if (f.q) return renderFind(side, uid, A, selKey, gapTo);
  const p = uid && state.tabs[side] === "lb" ? lbPage(uid, offset) : null;
  $(`${side}-prev`).disabled = !uid || offset === 0;
  $(`${side}-next`).disabled = !uid || !p || p.loading || p.rows.length < PAGE;
  $(`${side}-range`).textContent = uid ? `Ranks ${offset + 1}–${offset + PAGE}` : "";
  let html;
  if (!uid) html = `<div class="empty">${state.mapKey ? "This file doesn't say which map it is on, so there is no leaderboard." : "Pick a map."}</div>`;
  else if (!p || p.loading) html = `<div class="empty">Loading leaderboard…</div>`;
  else if (p.error) html = `<div class="empty">Couldn't load the leaderboard: ${esc(p.error)} <button class="btn" data-retry>Retry</button></div>`;
  else if (!p.rows.length) html = `<div class="empty">No leaderboard entries here (unranked map, or past the last rank).</div>`;
  else html = p.rows.map((e, i) => {
    const k = "lb:" + e.accountId;
    return `
    <button class="item lb${k === selKey ? " sel" : ""}" data-i="${i}"${side === "b" && k === A?.key ? " disabled title=\"This is Player A\"" : ""}>
      <span class="pos">#${e.position}</span><span class="name">${esc(e.name || "?")}</span><span class="time">${fmtTime(e.time)}</span>
      <span class="meta">${esc(e.zone || "")}</span>${gapTo(e.time)}
    </button>`;
  }).join("");
  const box = $(`${side}-lb`);
  box.innerHTML = html;
  box.querySelector("[data-retry]")?.addEventListener("click", () => renderSide(side));
  box.querySelectorAll(".item").forEach(b => b.onclick = () => {
    const e = p.rows[+b.dataset.i];
    if (side === "a") { state.a = { kind: "lb", uid, entry: e }; renderSide("a"); renderSide("b"); }
    else compare(b, lbPlayer(e));
  });
}

// ------------------------------------------------------------------ find a player by name
// trackmania.io can't look up one player's time without a login, so scan the leaderboard
// 100 ranks per request and keep the names that match.
const FIND_PAGE = 100, FIND_STEP = 1000;
const finds = { a: { q: "" }, b: { q: "" } };
const findPages = new Map(); // `${uid}|${offset}` -> Promise<rows>
function findPage(uid, offset) {
  const k = `${uid}|${offset}`;
  if (!findPages.has(k)) findPages.set(k, api("leaderboard", { uid, offset, length: FIND_PAGE }).catch(err => { findPages.delete(k); throw err; }));
  return findPages.get(k);
}
async function runFind(side, more) {
  const f = finds[side], uid = mapUid();
  if (!f.q || !uid) { renderSide(side); return; }
  const run = f.run = {};
  if (!more) Object.assign(f, { uid, hits: [], checked: 0, limit: FIND_STEP, done: false, error: null });
  else f.limit += FIND_STEP;
  f.loading = true; renderSide(side);
  const q = f.q.toLowerCase();
  try {
    while (f.checked < f.limit && !f.done) {
      const rows = await findPage(uid, f.checked);
      if (f.run !== run) return;            // a newer search replaced this one
      f.hits.push(...rows.filter(e => stripFmt(e.name || "").toLowerCase().includes(q)));
      f.checked += FIND_PAGE;
      if (rows.length < FIND_PAGE) f.done = true;
      renderSide(side);
    }
  } catch (err) { if (f.run === run) f.error = err.message; }
  if (f.run === run) { f.loading = false; renderSide(side); }
}
function renderFind(side, uid, A, selKey, gapTo) {
  const f = finds[side];
  const status = f.error ? `Search stopped: ${esc(f.error)}`
    : f.loading ? `Searching… checked the top ${f.checked.toLocaleString()}`
    : f.done ? `Searched the whole leaderboard (${f.checked.toLocaleString()} ranks).`
    : `Searched the top ${f.checked.toLocaleString()}. <button class="btn" data-more>Search the next ${FIND_STEP.toLocaleString()}</button>`;
  $(`${side}-lb`).innerHTML = f.hits.map((e, i) => {
    const k = "lb:" + e.accountId;
    return `
    <button class="item lb${k === selKey ? " sel" : ""}" data-i="${i}"${side === "b" && k === A?.key ? " disabled title=\"This is Player A\"" : ""}>
      <span class="pos">#${e.position}</span><span class="name">${esc(e.name || "?")}</span><span class="time">${fmtTime(e.time)}</span>
      <span class="meta">${esc(e.zone || "")}</span>${gapTo(e.time)}
    </button>`;
  }).join("") + `<div class="empty">${!f.hits.length && !f.loading ? `No “${esc(f.q)}” found. ` : ""}${status}</div>`;
  $(`${side}-lb`).querySelector("[data-more]")?.addEventListener("click", () => runFind(side, true));
  $(`${side}-lb`).querySelectorAll(".item").forEach(b => b.onclick = () => {
    const e = f.hits[+b.dataset.i];
    if (side === "a") { state.a = { kind: "lb", uid, entry: e }; renderSide("a"); renderSide("b"); }
    else compare(b, lbPlayer(e));
  });
}

// ------------------------------------------------------------------ compare + report
let busy = false;
async function compare(button, B) {
  const A = playerA();
  if (!A) { toast("Pick Player A first (column 2).", true); return; }
  if (busy) return;
  busy = true; button.classList.add("busy");
  const t = button.querySelector(".time"), oldTime = t?.textContent;
  if (t) t.textContent = "loading…";
  try {
    const [me, ref] = await Promise.all([A.get(), B.get()]);
    if (me.mapUid && ref.mapUid && me.mapUid !== ref.mapUid)
      throw new Error("These two runs are on different maps, so they can't be compared.");
    state.last = {
      me, ref, meIsYou: A.isYou,
      meLabel: A.isYou ? (stripFmt(me.nickname) || A.label) : A.label,
      refLabel: B.label || stripFmt(ref.nickname) || "Reference",
    };
    if (state.last.meLabel === state.last.refLabel) state.last.refLabel += " (B)";
    $("mirror").checked = false;
    showReport();
  } catch (err) {
    toast(err.message, true);
  } finally {
    busy = false; button.classList.remove("busy");
    if (t) t.textContent = oldTime;
  }
}

let reportTemplate = null;
async function showReport() {
  const { me, ref, meLabel, refLabel, meIsYou } = state.last;
  const data = analyse(me, ref, { meLabel, refLabel, meIsYou, mirror: $("mirror").checked, mapName: mapName() });
  reportTemplate ??= await (await fetch("report.html")).text();
  // "</" would end the <script> early; JSON stays valid with the escaped slash
  const json = JSON.stringify(data).replace(/<\//g, "<\\/");
  const html = reportTemplate.replace("/*__DATA__*/null", () => json);
  state.last.html = html;
  state.last.fileName = `${data.map.name || "map"} - ${meLabel} vs ${refLabel}.html`.replace(/[\\/:*?"<>|]+/g, "_");
  $("report-title").textContent = `${data.map.name} · ${meLabel} ${fmtTime(data.me.time)} vs ${refLabel} ${fmtTime(data.ref.time)}`;
  $("report").srcdoc = html;
  $("picker").hidden = true;
  $("report-view").hidden = false;
}

// ------------------------------------------------------------------ events
$("open-files").onclick = openFiles;
$("open-files-2").onclick = openFiles;
$("settings-btn").onclick = () => ($("settings").hidden = !$("settings").hidden);
$("rescan").onclick = () => { toast("Rescanning…", false, 1500); loadLibrary(); };
$("pick-folder").onclick = async () => {
  try { if (await api("pickTmFolder")) loadLibrary(); } catch (err) { toast(err.message, true); }
};
$("map-search").oninput = renderMaps;
let campTimer;
$("camp-search").oninput = e => {
  clearTimeout(campTimer);
  campTimer = setTimeout(() => { state.camp.search = e.target.value.trim(); state.camp.open = null; renderCamps(); }, 350);
};
$("camp-type").onchange = e => { state.camp.type = e.target.value; state.camp.open = null; renderCamps(); };
document.querySelectorAll(".tabs[data-group] .tab").forEach(t => t.onclick = () => {
  state.tabs[t.closest(".tabs").dataset.group] = t.dataset.tab; renderAll();
});
for (const side of ["a", "b"]) {
  const go = off => { state.lbOffset[side] = Math.max(0, off); renderSide(side); };
  $(`${side}-prev`).onclick = () => go(state.lbOffset[side] - PAGE);
  $(`${side}-next`).onclick = () => go(state.lbOffset[side] + PAGE);
  $(`${side}-rank`).onchange = e => { finds[side].q = $(`${side}-find`).value = ""; go(Math.floor((Math.max(1, Math.floor(+e.target.value || 1)) - 1) / PAGE) * PAGE); };
  let timer;
  $(`${side}-find`).oninput = e => {
    clearTimeout(timer);
    timer = setTimeout(() => { finds[side].q = e.target.value.trim(); finds[side].run = null; runFind(side, false); }, 400);
  };
}
$("back").onclick = () => { $("report-view").hidden = true; $("picker").hidden = false; $("report").srcdoc = ""; };
$("mirror").onchange = () => showReport();
$("save").onclick = async () => {
  try { if (await api("saveReport", { fileName: state.last.fileName, html: state.last.html })) toast("Report saved."); }
  catch (err) { toast(err.message, true); }
};

// drag & drop: the host receives the dropped File objects with their real paths
let dragDepth = 0;
const hasFiles = e => [...(e.dataTransfer?.types || [])].includes("Files");
addEventListener("dragenter", e => { if (!hasFiles(e)) return; e.preventDefault(); if (++dragDepth === 1) $("drop-overlay").hidden = false; });
addEventListener("dragleave", e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $("drop-overlay").hidden = true; } });
addEventListener("dragover", e => { if (hasFiles(e)) e.preventDefault(); });
addEventListener("drop", async e => {
  e.preventDefault(); dragDepth = 0; $("drop-overlay").hidden = true;
  const files = [...(e.dataTransfer?.files || [])].filter(f => /\.gbx$/i.test(f.name));
  if (!files.length) { toast("Drop .Replay.Gbx or .Ghost.Gbx files.", true); return; }
  if (!$("report-view").hidden) $("back").click();
  try { handleParsed(await api("parseDropped", {}, files)); } catch (err) { toast(err.message, true); }
});

loadLibrary();
