// Parity test: JS analysis vs. golden outputs from the original Python implementation.
// Usage: node tests/analysis.test.js <golden-dir>
// Each golden JSON holds {mine, ref, expect, expectDelta, expectLat} (row-based samples).
// Goldens contain players' ghost telemetry, so they are not committed.
const fs = require("fs"), path = require("path");
const A = require("../src/TmGhostAnalyzer/wwwroot/analysis.js");

const dir = process.argv[2];
if (!dir) { console.error("usage: node tests/analysis.test.js <golden-dir>"); process.exit(2); }

function toTelemetry(g) {
  const cols = {};
  for (const k of ["t", "x", "y", "z", "speed", "steer", "gas", "brake", "ground"]) cols[k] = g.samples.map(s => s[k]);
  return { source: g.source, mapUid: g.map?.uid, mapName: g.map?.name, nickname: g.ghost.nickname,
    raceTimeMs: g.ghost.raceTimeMs, checkpointsMs: g.ghost.checkpointsMs, respawns: g.ghost.respawns, samples: cols };
}
const near = (a, b, tol) => a == null || b == null ? a == b : Math.abs(a - b) <= tol;
let fails = 0;
for (const f of fs.readdirSync(dir).filter(f => f.endsWith(".json"))) {
  const g = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
  const r = A.analyse(toTelemetry(g.mine), toTelemetry(g.ref));
  const e = g.expect, errs = [];
  if (r.zDown !== e.zDown) errs.push(`zDown ${r.zDown} vs ${e.zDown}`);
  if (!near(r.length, e.length, 0.01)) errs.push(`length ${r.length} vs ${e.length}`);
  if (r.sectors.length !== e.sectors.length) errs.push(`sector count ${r.sectors.length} vs ${e.sectors.length}`);
  r.sectors.forEach((s, i) => { const x = e.sectors[i]; if (x && (!near(s.s1, x.s1, 0.01) || s.loss !== x.loss || !near(s.avgMe, x.avgMe, 0.01))) errs.push(`sector ${i + 1}`); });
  if (!near(r.check.worstMs, e.check.worstMs, 0.11)) errs.push(`check ${r.check.worstMs} vs ${e.check.worstMs}`);
  for (const kind of ["losses", "gains"]) {
    if (r[kind].length !== e[kind].length) { errs.push(`${kind} count ${r[kind].length} vs ${e[kind].length}`); continue; }
    r[kind].forEach((z, i) => {
      const x = e[kind][i];
      if (!near(z.s0, x.s0, 0.01) || !near(z.s1, x.s1, 0.01) || !near(z.ms, x.ms, 0.01)) errs.push(`${kind}[${i}] span/ms ${z.s0}-${z.s1}/${z.ms} vs ${x.s0}-${x.s1}/${x.ms}`);
      if (JSON.stringify(z.tips) !== JSON.stringify(x.tips)) errs.push(`${kind}[${i}] tips\n    js: ${JSON.stringify(z.tips)}\n    py: ${JSON.stringify(x.tips)}`);
    });
  }
  const sm = r.series.me, stride = Math.max(1, Math.floor(sm.delta.length / g.expectDelta.length));
  g.expectDelta.forEach((d, k) => { const i = k * stride; if (i < sm.delta.length && Math.abs(sm.delta[i] - d) > 1) errs.push(`delta[${i}] ${sm.delta[i]} vs ${d}`); });
  console.log(`${errs.length ? "FAIL" : "ok  "} ${f}  (${r.losses.length} losses, ${r.gains.length} gains, check ${r.check.worstMs} ms)`);
  errs.slice(0, 8).forEach(x => console.log("   - " + x));
  if (errs.length) fails++;
}
process.exit(fails ? 1 : 0);
