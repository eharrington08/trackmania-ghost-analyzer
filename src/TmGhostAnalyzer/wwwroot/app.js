// UI for picking a map, your run and a reference, then showing the comparison report.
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
  mineKey: null,          // selected run (key)
  tab: "world",
  lb: { key: null, offset: 0, rows: null, error: null, loading: false },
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
  state.mapKey = mapKeyOf(first);
  const sameMap = added.filter(r => mapKeyOf(r) === state.mapKey);
  const mineOnMap = state.runs.find(r => runKey(r) === state.mineKey && mapKeyOf(r) === state.mapKey);
  const localOnMap = runsOn(state.mapKey).filter(r => r.local && !added.includes(r));
  if (!mineOnMap) {
    // your own replays of this map stay "your run"; opened files become references.
    // With only opened files, the slowest one is treated as yours.
    state.mineKey = runKey(localOnMap[0] ?? [...sameMap].sort((a, b) => (b.timeMs ?? 0) - (a.timeMs ?? 0))[0]);
  }
  if (sameMap.length > 1 || mineOnMap || localOnMap.length) state.tab = "files";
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
const mineRun = () => state.runs.find(r => runKey(r) === state.mineKey && mapKeyOf(r) === state.mapKey);
const ago = t => {
  if (!t) return "";
  const d = (Date.now() - t) / 864e5;
  return d < 1 ? "today" : d < 2 ? "yesterday" : d < 30 ? `${Math.floor(d)} days ago` : new Date(t).toLocaleDateString();
};
function runLabel(r) {
  const file = (r.fileName || "").replace(/\.(Replay|Ghost)\.Gbx$/i, "");
  return r.nickname || file || "Run";
}

// ------------------------------------------------------------------ rendering
function renderAll() { renderMaps(); renderRuns(); renderRef(); }

function renderMaps() {
  const q = $("map-search").value.trim().toLowerCase();
  const list = maps().filter(m => !q || m.name.toLowerCase().includes(q) || (m.uid || "").toLowerCase().includes(q));
  if (state.mapKey && !maps().some(m => m.key === state.mapKey)) state.mapKey = null;
  if (!state.mapKey && list.length) state.mapKey = list[0].key;
  $("maps").innerHTML = list.length ? list.map(m => `
    <button class="item${m.key === state.mapKey ? " sel" : ""}" data-key="${esc(m.key)}">
      <span class="name">${esc(m.name)}</span><span class="time">${fmtTime(m.best)}</span>
      <span class="meta">${m.runs.length} run${m.runs.length === 1 ? "" : "s"} · ${esc(ago(m.latest))}</span><span></span>
    </button>`).join("")
    : `<div class="empty">${state.runs.length ? "No maps match." : "No replays found yet. Open replay or ghost files, drag them here, or choose your Trackmania folder (⚙ Folder)."}</div>`;
  $("maps").querySelectorAll(".item").forEach(b => b.onclick = () => {
    if (state.mapKey !== b.dataset.key) { state.mapKey = b.dataset.key; state.mineKey = null; }
    renderAll();
  });
}

function renderRuns() {
  const runs = state.mapKey ? runsOn(state.mapKey) : [];
  if (runs.length && !mineRun()) state.mineKey = runKey(runs[0]);
  $("runs").innerHTML = runs.length ? runs.map(r => `
    <button class="item${runKey(r) === state.mineKey ? " sel" : ""}" data-key="${esc(runKey(r))}" title="${esc(r.path || r.fileName)}">
      <span class="name">${esc(runLabel(r))}${r.uploadId ? `<span class="tag">opened</span>` : ""}</span>
      <span class="time">${fmtTime(r.timeMs)}</span>
      <span class="meta">${esc(r.fileName)}</span><span class="meta">${esc(ago(r.modified))}</span>
    </button>`).join("") : `<div class="empty">Pick a map.</div>`;
  $("runs").querySelectorAll(".item").forEach(b => b.onclick = () => { state.mineKey = b.dataset.key; renderAll(); });
}

function renderRef() {
  document.querySelectorAll(".tab").forEach(t => t.classList.toggle("on", t.dataset.tab === state.tab));
  $("ref-world").hidden = state.tab !== "world";
  $("ref-files").hidden = state.tab !== "files";
  const mine = mineRun();
  const gapTo = t => (mine?.timeMs && t) ? `<span class="gap ${mine.timeMs - t > 0 ? "neg-gap" : "pos-gap"}">${fmtGap(t - mine.timeMs)}</span>` : "<span></span>";

  // your other runs / opened files on this map
  const others = state.mapKey ? runsOn(state.mapKey).filter(r => runKey(r) !== state.mineKey) : [];
  $("ref-runs").innerHTML = others.length ? others.map(r => `
    <button class="item" data-key="${esc(runKey(r))}">
      <span class="name">${esc(runLabel(r))}${r.uploadId ? `<span class="tag">opened</span>` : ""}</span><span class="time">${fmtTime(r.timeMs)}</span>
      <span class="meta">${esc(r.fileName)}</span>${gapTo(r.timeMs)}
    </button>`).join("") : `<div class="empty">No other runs on this map. Open a ghost or replay file to compare against it.</div>`;
  $("ref-runs").querySelectorAll(".item").forEach(b => b.onclick = () => {
    const ref = state.runs.find(r => runKey(r) === b.dataset.key);
    compare(b, ref, () => telemetryOf(ref), runLabel(ref));
  });

  // world leaderboard
  const uid = state.mapKey && !state.mapKey.startsWith("nomap:") ? state.mapKey : null;
  const lb = state.lb;
  if (state.tab === "world" && uid && lb.key !== `${uid}|${lb.offset}` && !lb.loading) loadLeaderboard(uid, lb.key?.startsWith(uid + "|") ? lb.offset : 0);
  $("lb-prev").disabled = !uid || lb.offset === 0 || lb.loading;
  $("lb-next").disabled = !uid || lb.loading || (lb.rows && lb.rows.length < PAGE);
  $("lb-range").textContent = uid ? `Ranks ${lb.offset + 1}–${lb.offset + PAGE}` : "";
  let html;
  if (!uid) html = `<div class="empty">${state.mapKey ? "This file doesn't say which map it is on, so there is no leaderboard." : "Pick a map."}</div>`;
  else if (lb.loading || lb.key !== `${uid}|${lb.offset}`) html = `<div class="empty">Loading leaderboard…</div>`;
  else if (lb.error) html = `<div class="empty">Couldn't load the leaderboard: ${esc(lb.error)} <button class="btn" id="lb-retry">Retry</button></div>`;
  else if (!lb.rows.length) html = `<div class="empty">No leaderboard entries here (unranked map, or past the last rank).</div>`;
  else html = lb.rows.map((e, i) => `
    <button class="item lb" data-i="${i}">
      <span class="pos">#${e.position}</span><span class="name">${esc(e.name || "?")}</span><span class="time">${fmtTime(e.time)}</span>
      <span class="meta">${esc(e.zone || "")}</span>${gapTo(e.time)}
    </button>`).join("");
  $("lb").innerHTML = html;
  if ($("lb-retry")) $("lb-retry").onclick = () => { loadLeaderboard(uid, lb.offset); renderRef(); };
  $("lb").querySelectorAll(".item").forEach(b => b.onclick = () => {
    const e = lb.rows[+b.dataset.i];
    if (!e.url) { toast("This entry has no downloadable ghost.", true); return; }
    compare(b, null, () => api("downloadGhost", { uid, accountId: e.accountId, time: e.time, url: e.url }), `#${e.position} ${e.name}`);
  });
}

async function loadLeaderboard(uid, offset) {
  const lb = state.lb;
  lb.loading = true; lb.offset = offset; lb.error = null;
  try { lb.rows = await api("leaderboard", { uid, offset, length: PAGE }); }
  catch (err) { lb.rows = []; lb.error = err.message; }
  lb.key = `${uid}|${offset}`; lb.loading = false;
  renderRef();
}

// ------------------------------------------------------------------ compare + report
let busy = false;
async function compare(button, refRun, getRef, refLabel) {
  const mine = mineRun();
  if (!mine) { toast("Pick your run first (column 2).", true); return; }
  if (busy) return;
  busy = true; button.classList.add("busy");
  const oldTime = button.querySelector(".time")?.textContent;
  if (button.querySelector(".time")) button.querySelector(".time").textContent = "loading…";
  try {
    const [me, ref] = await Promise.all([telemetryOf(mine), getRef()]);
    if (me.mapUid && ref.mapUid && me.mapUid !== ref.mapUid)
      throw new Error("These two runs are on different maps, so they can't be compared.");
    state.last = { me, ref, meLabel: stripFmt(me.nickname) || runLabel(mine), refLabel: refLabel || stripFmt(ref.nickname) || "Reference" };
    if (state.last.meLabel === state.last.refLabel) state.last.refLabel += " (reference)";
    $("mirror").checked = false;
    showReport();
  } catch (err) {
    toast(err.message, true);
  } finally {
    busy = false; button.classList.remove("busy");
    if (oldTime != null && button.querySelector(".time")) button.querySelector(".time").textContent = oldTime;
  }
}

let reportTemplate = null;
async function showReport() {
  const { me, ref, meLabel, refLabel } = state.last;
  const map = maps().find(m => m.key === state.mapKey);
  const data = analyse(me, ref, { meLabel, refLabel, mirror: $("mirror").checked, mapName: map?.name });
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
document.querySelectorAll(".tab").forEach(t => t.onclick = () => { state.tab = t.dataset.tab; renderRef(); });
$("lb-prev").onclick = () => { const uid = state.mapKey; loadLeaderboard(uid, Math.max(0, state.lb.offset - PAGE)); renderRef(); };
$("lb-next").onclick = () => { const uid = state.mapKey; loadLeaderboard(uid, state.lb.offset + PAGE); renderRef(); };
$("lb-rank").onchange = e => {
  const rank = Math.max(1, Math.floor(+e.target.value || 1));
  loadLeaderboard(state.mapKey, Math.floor((rank - 1) / PAGE) * PAGE); renderRef();
};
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
