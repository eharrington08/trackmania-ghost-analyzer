// Ghost comparison analysis: aligns your run to a reference ghost and finds where time is lost.
// Pure functions, no DOM. Loaded as a plain script in the app (window.TmAnalysis) and
// required by tests/analysis.test.js under Node.
(function (root) {
  "use strict";
  const DT = 0.05; // TM2020 ghost sample interval (s)

  const FMT = /\$(?:[0-9a-fA-F]{1,3}|[lLhHpP](?:\[[^\]]*\])?|[wnoitsgzmWNOITSGZM<>]|(?=\$))/g;
  /** Remove Trackmania $-formatting codes from a name. */
  function stripFmt(name) {
    if (!name) return "";
    return name.replace(FMT, "").replace(/\$\$/g, "$").replace(/\s+/g, " ").trim();
  }

  const dist3 = (ax, ay, az, bx, by, bz) => Math.hypot(ax - bx, ay - by, az - bz);

  function cumdist(xs, ys, zs) {
    const d = [0];
    for (let i = 1; i < xs.length; i++) d.push(d[i - 1] + dist3(xs[i - 1], ys[i - 1], zs[i - 1], xs[i], ys[i], zs[i]));
    return d;
  }

  /** index of the last element <= q (like bisect_right - 1) */
  function bisectRight(xs, q) {
    let lo = 0, hi = xs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (q < xs[m]) hi = m; else lo = m + 1; }
    return lo - 1;
  }

  function interp(xq, xs, ys) {
    if (xq <= xs[0]) return ys[0];
    if (xq >= xs[xs.length - 1]) return ys[ys.length - 1];
    const j = bisectRight(xs, xq);
    const x0 = xs[j], x1 = xs[j + 1];
    const u = x1 === x0 ? 0 : (xq - x0) / (x1 - x0);
    return ys[j] + u * (ys[j + 1] - ys[j]);
  }

  function unpack(tel) {
    const s = tel.samples;
    const cols = {};
    for (const k of ["t", "x", "y", "z", "speed", "steer", "gas", "brake", "ground"]) cols[k] = Array.from(s[k]);
    cols.d = cumdist(cols.x, cols.y, cols.z);
    return cols;
  }

  /**
   * Project each of my samples onto the reference path. Searches a forward window from the
   * previous match so looping / self-crossing tracks don't snap to the wrong pass; falls back
   * to a global search (respawns, shortcuts).
   */
  function align(me, ref) {
    const rx = ref.x, ry = ref.y, rz = ref.z, rt = ref.t, rd = ref.d;
    const nseg = rx.length - 1;
    const project = (j, px, py, pz) => {
      const ax = rx[j], ay = ry[j], az = rz[j];
      const vx = rx[j + 1] - ax, vy = ry[j + 1] - ay, vz = rz[j + 1] - az;
      const L2 = vx * vx + vy * vy + vz * vz;
      const u = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy + (pz - az) * vz) / L2));
      const qx = ax + u * vx, qy = ay + u * vy, qz = az + u * vz;
      return { e2: (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2, u, qx, qz, vx, vz, j };
    };
    const S = [], T = [], LAT = [], ERR = [];
    let k = 0;
    for (let i = 0; i < me.t.length; i++) {
      const px = me.x[i], py = me.y[i], pz = me.z[i];
      const lo = Math.max(0, k - 3), hi = Math.min(nseg, k + 120); // ~6 s of reference ahead
      let best = null;
      for (let j = lo; j < hi; j++) { const c = project(j, px, py, pz); if (!best || c.e2 < best.e2) best = c; }
      if (best.e2 > 25 * 25) { // lost track: global search, preferring nearby segments
        let bk = Infinity; best = null;
        for (let j = 0; j < nseg; j++) {
          const c = project(j, px, py, pz), key = c.e2 + 1e-3 * Math.abs(j - k);
          if (key < bk) { bk = key; best = c; }
        }
      }
      const { e2, u, qx, qz, vx, vz, j } = best;
      k = j;
      S.push(rd[j] + u * (rd[j + 1] - rd[j]));
      T.push(rt[j] + u * (rt[j + 1] - rt[j]));
      const hl = Math.hypot(vx, vz) || 1;
      LAT.push(((pz - qz) * vx - (px - qx) * vz) / hl);
      ERR.push(Math.sqrt(e2));
    }
    return { s: S, tref: T, lat: LAT, err: ERR };
  }

  function smooth(vals, w) {
    const half = w >> 1, n = vals.length, pref = [0];
    for (const v of vals) pref.push(pref[pref.length - 1] + v);
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - half), b = Math.min(n, i + half + 1);
      out.push((pref[b] - pref[a]) / (b - a));
    }
    return out;
  }

  /**
   * Most costly stretches: windows of ~winS seconds of reference time where the gap grows
   * the most (sign=+1, time lost) or shrinks the most (sign=-1, time gained). Greedy pick of
   * non-overlapping windows, each trimmed to 5%..95% of its change. Largest first.
   */
  function findZones(gridS, gridT, gridD, sign, minMs, maxZones, winS = 2.5) {
    const sd = smooth(gridD, 5), n = sd.length;
    const cands = [];
    let j = 0;
    for (let i = 0; i < n; i++) {
      j = Math.max(j, i);
      while (j < n - 1 && gridT[j] - gridT[i] < winS * 1000) j++;
      cands.push([sign * (sd[j] - sd[i]), i, j]);
    }
    cands.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2]);
    const used = new Array(n).fill(false), zones = [];
    for (const [mag, i, jj] of cands) {
      if (mag < minMs || zones.length >= maxZones) break;
      let overlap = false;
      for (let q = i; q <= jj; q++) if (used[q]) { overlap = true; break; }
      if (overlap) continue;
      let a = i, b = jj;
      while (a < b && sign * (sd[a] - sd[i]) < 0.05 * mag) a++;
      while (b > a && sign * (sd[b] - sd[i]) > 0.95 * mag) b--;
      a = Math.max(i, a - 1); b = Math.min(jj, b + 1);
      for (let q = i; q <= jj; q++) used[q] = true;
      zones.push({ s0: gridS[a], s1: gridS[b], ms: mag });
    }
    return zones;
  }

  /** +1 if positive steer increases the heading angle atan2(vx, vz), else -1 (steer +1 = right turn). */
  function steerOrientation(c) {
    let agree = 0;
    const { x, z, steer: st, ground: gr } = c;
    for (let i = 1; i < x.length - 1; i++) {
      if (!gr[i] || Math.abs(st[i]) < 0.3) continue;
      const a1 = Math.atan2(x[i] - x[i - 1], z[i] - z[i - 1]);
      const a2 = Math.atan2(x[i + 1] - x[i], z[i + 1] - z[i]);
      if (Math.hypot(x[i - 1] - x[i], z[i - 1] - z[i]) < 0.5) continue;
      let dth = (a2 - a1 + Math.PI) % (2 * Math.PI);
      if (dth < 0) dth += 2 * Math.PI;
      dth -= Math.PI;
      agree += (dth > 0) === (st[i] > 0) ? 1 : -1;
    }
    return agree > 0 ? 1 : -1;
  }

  const idxIn = (vals, s0, s1) => { const o = []; vals.forEach((s, i) => { if (s >= s0 && s <= s1) o.push(i); }); return o; };
  const sum = a => a.reduce((p, v) => p + v, 0);
  const maxAbs = a => a.reduce((m, v) => (Math.abs(v) > Math.abs(m) ? v : m), a[0]);
  const f0 = v => Math.round(v).toFixed(0);
  const f2 = v => v.toFixed(2);

  function describeZone(z0, me, ref, sectors, sign) {
    const mi = idxIn(me.s, z0.s0, z0.s1), ri = idxIn(ref.d, z0.s0, z0.s1);
    const z = { ...z0 };
    const mid = (z.s0 + z.s1) / 2;
    z.sector = sectors.find(sec => sec.s0 <= mid && mid <= sec.s1)?.n ?? null;
    if (!mi.length || !ri.length) { z.tips = []; return z; }
    const mSp = mi.map(i => me.speed[i]), rSp = ri.map(i => ref.speed[i]);
    z.minMe = Math.min(...mSp); z.minRef = Math.min(...rSp);
    const tips = [];
    // respawn = teleport: a jump between samples far beyond what the speed allows
    const loI = Math.max(1, mi[0] - 20), hiI = Math.min(me.x.length - 1, mi[mi.length - 1] + 1);
    for (let i = loI; i < hiI; i++) {
      const step = dist3(me.x[i - 1], me.y[i - 1], me.z[i - 1], me.x[i], me.y[i], me.z[i]);
      if (step > Math.max(me.speed[i - 1], me.speed[i]) / 3.6 * DT * 2 + 8) {
        if (sign > 0) tips.unshift("you respawned here (most of this loss is the respawn)");
        break;
      }
    }
    if (sign > 0) {
      const entryR = interp(z.s0, ref.d, ref.speed);
      if (entryR - mSp[0] > 8) tips.push(`you arrived ${f0(entryR - mSp[0])} km/h slower, so this loss started earlier`);
      if (z.minRef - z.minMe > 8) tips.push(`minimum speed ${f0(z.minMe)} vs ${f0(z.minRef)} km/h`);
    }
    const count = (idx, pred) => idx.filter(pred).length * DT;
    const mb = count(mi, i => me.brake[i] > 0.5), rb = count(ri, i => ref.brake[i] > 0.5);
    if (Math.abs(mb - rb) >= 0.15) tips.push(`braking ${f2(mb)}s vs ${f2(rb)}s`);
    const mg = count(mi, i => me.gas[i] < 0.5), rg = count(ri, i => ref.gas[i] < 0.5);
    if (Math.abs(mg - rg) >= 0.15) tips.push(`off throttle ${f2(mg)}s vs ${f2(rg)}s`);
    const ma = count(mi, i => !me.ground[i]), ra = count(ri, i => !ref.ground[i]);
    if (Math.abs(ma - ra) >= 0.2) tips.push(`airtime ${f2(ma)}s vs ${f2(ra)}s`);
    const far = maxAbs(mi.map(i => me.lat[i]));
    const side = far > 0 ? "right" : "left";
    if (Math.abs(far) >= 15) tips.unshift(`different route: up to ${f0(Math.abs(far))} m ${side} of the reference's path`);
    else if (Math.abs(far) >= 2.5) tips.push(`line up to ${Math.abs(far).toFixed(1)} m ${side} of the reference`);
    const avg = sum(mSp) / mSp.length - sum(rSp) / rSp.length;
    if (!tips.length || Math.abs(avg) >= 5) tips.push(`average speed ${f0(Math.abs(avg))} km/h ${avg > 0 ? "higher" : "lower"}`);
    z.tips = tips;
    return z;
  }

  /**
   * Compare two telemetry objects (as produced by the C# GhostReader).
   * Returns everything the report needs.
   */
  function analyse(mine, refT, opts = {}) {
    const me = unpack(mine), ref = unpack(refT);
    const al = align(me, ref);
    let orient = steerOrientation(ref);
    if (opts.mirror) orient = -orient;
    const s = al.s, lat = al.lat.map(v => v * -orient); // positive = driver's right
    me.s = s; me.lat = lat;
    const delta = me.t.map((t, i) => t - al.tref[i]);

    const rtMe = mine.raceTimeMs, rtRef = refT.raceTimeMs;
    const cpMe = mine.checkpointsMs?.length ? mine.checkpointsMs : (rtMe ? [rtMe] : []);
    const cpRef = refT.checkpointsMs?.length ? refT.checkpointsMs : (rtRef ? [rtRef] : []);

    // sectors split at the reference's checkpoint distances
    const ncp = Math.min(cpMe.length, cpRef.length);
    const sectors = [], checks = [];
    let prevS = 0, prevMe = 0, prevRef = 0;
    for (let k = 0; k < ncp; k++) {
      const sK = interp(cpRef[k], ref.t, ref.d);
      const mi = idxIn(s, prevS, sK), ri = idxIn(ref.d, prevS, sK);
      const sm = cpMe[k] - prevMe, sr = cpRef[k] - prevRef;
      const cnt = (idx, pred) => idx.filter(pred).length * DT;
      sectors.push({
        n: k + 1, s0: prevS, s1: sK, me: sm, ref: sr, loss: sm - sr, cumMe: cpMe[k], cumRef: cpRef[k],
        avgMe: mi.length ? sum(mi.map(i => me.speed[i])) / mi.length : null,
        avgRef: ri.length ? sum(ri.map(i => ref.speed[i])) / ri.length : null,
        brakeMe: cnt(mi, i => me.brake[i] > 0.5), brakeRef: cnt(ri, i => ref.brake[i] > 0.5),
        airMe: cnt(mi, i => !me.ground[i]), airRef: cnt(ri, i => !ref.ground[i]),
      });
      // self-check: the aligned gap at my checkpoint time must equal the official split gap
      const aligned = interp(cpMe[k], me.t, delta), split = cpMe[k] - cpRef[k];
      checks.push({ cp: k + 1, split, aligned: Math.round(aligned * 10) / 10, err: Math.round((aligned - split) * 10) / 10 });
      prevS = sK; prevMe = cpMe[k]; prevRef = cpRef[k];
    }
    const worst = checks.reduce((m, c) => Math.max(m, Math.abs(c.err)), 0);

    // gap on a distance grid (first time I reach each point) -> loss / gain zones
    const total = ref.d[ref.d.length - 1];
    const order = []; let runMax = -1;
    s.forEach((si, i) => { if (si > runMax) { runMax = si; order.push(i); } });
    const omS = order.map(i => s[i]), omD = order.map(i => delta[i]);
    const step = Math.max(2, total / 1500);
    const gridS = [];
    const nGrid = Math.floor(Math.min(total, omS[omS.length - 1]) / step) + 1;
    for (let g = 0; g < nGrid; g++) gridS.push(g * step);
    const gridD = gridS.map(g => interp(g, omS, omD));
    const gridT = gridS.map(g => interp(g, ref.d, ref.t));
    let losses = findZones(gridS, gridT, gridD, +1, 20, 6).map(z => describeZone(z, me, ref, sectors, +1));
    const gains = findZones(gridS, gridT, gridD, -1, 20, 3).map(z => describeZone(z, me, ref, sectors, -1));

    // time spent after reaching the reference's finish point (wider line into / overshooting the finish)
    let firstEnd = s.findIndex(si => si >= total - 1);
    if (firstEnd < 0) firstEnd = s.length - 1;
    const tail = delta[delta.length - 1] - delta[firstEnd];
    if (tail >= 20) {
      const far = maxAbs(lat.slice(firstEnd));
      losses = losses.filter(z => z.s1 < total - 25);
      losses.push({
        s0: Math.max(0, total - 25), s1: total, ms: tail, finish: true,
        sector: sectors.length ? sectors[sectors.length - 1].n : null,
        tips: [`after passing the reference's finish point you needed ${(tail / 1000).toFixed(2)}s more to finish`,
               `your path ended up to ${f0(Math.abs(far))} m ${far > 0 ? "right" : "left"} of the reference's: a different (longer) way into the finish`],
      });
      losses.sort((a, b) => b.ms - a.ms);
    }

    const r2 = a => a.map(v => Math.round(v * 100) / 100);
    const b01 = a => a.map(v => (v ? 1 : 0));
    return {
      map: { uid: mine.mapUid ?? refT.mapUid, name: stripFmt(mine.mapName || refT.mapName || opts.mapName || "") },
      me: { isYou: opts.meIsYou ?? true, label: opts.meLabel ?? (stripFmt(mine.nickname) || "You"), time: rtMe, cps: cpMe, respawns: mine.respawns, source: mine.source },
      ref: { label: opts.refLabel ?? (stripFmt(refT.nickname) || "Reference"), time: rtRef, cps: cpRef, respawns: refT.respawns, source: refT.source },
      series: {
        me: { t: me.t, x: r2(me.x), z: r2(me.z), s: r2(s), speed: r2(me.speed), delta: delta.map(Math.round), lat: r2(lat),
              brake: r2(me.brake), gas: r2(me.gas), steer: r2(me.steer), ground: b01(me.ground) },
        ref: { t: ref.t, x: r2(ref.x), z: r2(ref.z), s: r2(ref.d), speed: r2(ref.speed), brake: r2(ref.brake), gas: r2(ref.gas),
               steer: r2(ref.steer), ground: b01(ref.ground) },
      },
      sectors, losses, gains,
      check: { items: checks, worstMs: worst, ok: worst <= 120, maxLineErr: Math.round(Math.max(...al.err) * 10) / 10 },
      length: total,
      zDown: orient < 0,
    };
  }

  function fmtTime(ms) {
    if (ms == null) return "–";
    const neg = ms < 0; ms = Math.round(Math.abs(ms));
    const m = Math.floor(ms / 60000), s = Math.floor(ms / 1000) % 60, x = ms % 1000;
    const body = m ? `${m}:${String(s).padStart(2, "0")}.${String(x).padStart(3, "0")}` : `${s}.${String(x).padStart(3, "0")}`;
    return (neg ? "-" : "") + body;
  }

  const api = { analyse, stripFmt, fmtTime, _internal: { align, findZones, steerOrientation, interp, smooth } };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.TmAnalysis = api;
})(typeof window !== "undefined" ? window : globalThis);
