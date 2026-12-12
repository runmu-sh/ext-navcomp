/**
 * Torchship's burn profile, ported from $space (#4394) so the map flies and draws a burning ship exactly as the
 * game does. Pure arithmetic, no DOM. The game's model (design 17, "gamified turn-and-burn"):
 *
 *   The ship flies a straight line in the TARGET's frame: from its closing speed v0, accelerate `a` for t1, coast
 *   `coast` s (the flip), brake to rest at the aim point (or carry `ve` through it, on a limb route's first leg; or,
 *   on a pass, keep accelerating and fly through). A sideways offset Y = vl·τ·(1 − τ/tf)² blends out the ship's
 *   own lateral speed. Position = target(t) + toff + u·R + w·Y, u = unit launch offset from the aim point at
 *   ignition, w = u turned +90°. Gravity is not part of it. u is fixed (it never swings) except on an orbit-to-orbit
 *   burn round the body the ship already orbits (`nav orbit`, `nav orbit high/low`, `nav <that body>`): there the
 *   game sets `spin` (rad per real s) and u turns by spin·τ, so the ship keeps going round the body while it climbs
 *   or drops instead of freezing its bearing (Torchship 2026-12-11). The turning adds spin × offset to the velocity.
 *
 *   A co-orbital rendezvous (a ship or station on an orbit round the body the ship already orbits) carries `polar`
 *   instead (Torchship 2026-12-11, #4578:_coorbit_leg): the leg is flown in polar coordinates about that body B, not
 *   as a straight line. The bearing round B blends from the ship's own angular rate w0 at ignition to the target's
 *   w1 at arrival (following the orbit round is not thrust); the 1D profile above flies only the "unrolled" leg in
 *   the (radius, arc at rbar) plane along polar.u to the aim (ax, ay); smoothstep/Hermite terms take up the last
 *   residuals dth, drho, drd, so the ship arrives on the target, matched. Position = B(t) + ρ·(cos θ, sin θ).
 *
 *   A spiral departure (Torchship 2026-12-12, #4578:_spiral_leg) carries `spiral`: leg 1 of a two-leg route that
 *   climbs out of the orbit round body B under low, roughly prograde thrust (an Edelbaum quasi-circular spiral plus a
 *   constant-amplitude epicycle, so ignition is continuous from the orbit), for `tn` s, then hands off near escape to
 *   an ordinary leg 2 (the route's second leg, re-solved by the game at the hand-off). It has no profile: the leg's
 *   t1/coast/a only describe it loosely (t1 = tn, a = the dialled accel), its duration is `spiral.tn` and it has no flip.
 *
 * A leg is what Ship.Nav (`under_way.burn`, `plan.legs[]`) and Space.Traffic (`vessels[].burn`) carry: the
 * #4709:_burn_desc keys. Times are real unix seconds (ftime), lengths m, speeds m per real s, accel m per real s².
 */
import { AU_M, type Vec } from './orbit';

export interface BurnLeg {
  /** The body/station/ship the leg rides ('' when unknown: the ignition snapshot is extrapolated). */
  tbody: string;
  /** Ship and target at ignition, AU; the target's velocity then, m per real s. */
  opos: Vec; tpos0: Vec; tvel0: Vec;
  t_start: number; init_dist: number; stop_m: number;
  t1: number; coast: number; a: number; v0: number; vl: number; ve: number;
  pass: boolean; inertial: boolean;
  /** Fixed AU offset of the aim point from the target (a limb waypoint, nav leave). */
  toff: Vec;
  /** rad per real s the axis u turns (an orbit change round the body already orbited); 0: a fixed axis. */
  spin: number;
  /** A co-orbital rendezvous flown round a shared body ($space:_burn_state's polar branch); null: a straight leg. */
  polar: PolarMap | null;
  /** A spiral departure round its body ($space:_burn_state's spiral branch, taken first); null: anything else. */
  spiral: SpiralMap | null;
  /** A plan's later leg: an estimate the game re-solves at the handoff. */
  est: boolean;
}

/**
 * The `polar` map of a co-orbital leg (#4578:_coorbit_leg, sent by $gmcp:_burn_wire): `body` = the shared body's id;
 * rs, rbar (the arc radius), ax, ay (the unrolled aim), drho in m; th0, dth in rad; w0, w1 in rad per real s; tn real
 * s (the leg's arrival, = the profile's tf); drd m per real s (the target's radial rate at arrival); u the unit
 * direction of the unrolled leg.
 */
export interface PolarMap {
  body: string; rs: number; th0: number; w0: number; w1: number; tn: number; rbar: number;
  ax: number; ay: number; u: Vec; dth: number; drho: number; drd: number;
}

/**
 * The `spiral` map of a spiral departure (#4578:_spiral_leg, sent by $gmcp:_burn_wire), all in body B's
 * non-rotating frame and on the real clock: `body` = B's id; rs m (start radius), th0 rad (start angle), dir ±1 (the
 * orbit sense), v0 m per real s (circular speed at rs), mu m³ per real s² (μ(B)·rate²), at m per real s² (the
 * along-track level), tn real s (the hand-off is at t_start + tn), ecc (2·at·μ/v0⁴, the epicycle), drd m per real s and
 * dw rad per real s (the start residuals of a not-quite-circular orbit), tb real s (their blend-out time, 0.5·rs/v0),
 * peak (the largest thrust / dialled accel the planner sampled; informational).
 */
export interface SpiralMap {
  body: string; rs: number; th0: number; dir: number; v0: number; mu: number; at: number; tn: number;
  ecc: number; drd: number; dw: number; tb: number; peak: number;
}

/** The 1D profile at τ s after ignition: range R from the aim along u, its rate, side offset Y along w, its rate. */
export function burnProfile(L: BurnLeg, tau: number): { R: number; Rd: number; Y: number; Yd: number } {
  let D = L.init_dist - L.stop_m;
  const sg = D < 0 ? -1 : 1;
  D = Math.abs(D);
  const { v0, vl, ve, pass, t1, coast: dc } = L;
  const a = Math.abs(L.a);
  const vp = v0 + a * t1;
  const tf = pass ? t1 : t1 + dc + (a > 0 ? (vp - ve) / a : 0);
  let s: number, sd: number;
  if (tau <= 0) { s = 0; sd = v0; }
  else if (tau < t1) { s = v0 * tau + 0.5 * a * tau * tau; sd = v0 + a * tau; }
  else if (pass) { s = D + vp * (tau - t1); sd = vp; }
  else if (tau < t1 + dc) { s = v0 * t1 + 0.5 * a * t1 * t1 + vp * (tau - t1); sd = vp; }
  else if (tau < tf) { const q = tf - tau; s = D - ve * q - 0.5 * a * q * q; sd = ve + a * q; }
  else { s = D + ve * (tau - tf); sd = ve; }
  let Y = 0, Yd = 0;
  if (vl !== 0 && tau <= 0) Yd = vl;
  else if (vl !== 0 && tau < tf) { const x = tau / tf; Y = vl * tau * (1 - x) * (1 - x); Yd = vl * (1 - x) * (1 - 3 * x); }
  return { R: L.init_dist - sg * s, Rd: -sg * sd, Y, Yd };
}

/**
 * Seconds from ignition to arrival at the aim (the end of the brake; a pass: the end of the thrust). A polar leg's is its
 * `tn` (the profile ends there too). A spiral's is `spiral.tn`, the hand-off: its synthetic profile (t1 = tn, a = the
 * dial, v0 = ve = 0) would read as accelerate for tn and brake for tn more, which the game never flies.
 */
export function burnDuration(L: BurnLeg): number {
  if (L.spiral) return L.spiral.tn;
  const a = Math.abs(L.a), vp = L.v0 + a * L.t1;
  return L.pass ? L.t1 : L.t1 + L.coast + (a > 0 ? (vp - L.ve) / a : 0);
}

/** The real time of the flip (the end of the acceleration); a pass has none, nor has a spiral (#4709:_tick: no flip beats). */
export const burnFlip = (L: BurnLeg): number | null => (L.pass || L.spiral ? null : L.t_start + L.t1);

/** Unit launch offset u of a leg from its aim point τ s after ignition ($space:_burn_axis): fixed, or turned by spin·τ. */
export function burnAxis(L: BurnLeg, tau = 0): Vec {
  const bx = L.opos.x - L.tpos0.x - L.toff.x, by = L.opos.y - L.tpos0.y - L.toff.y;
  const n = Math.hypot(bx, by);
  if (!(n > 0)) return { x: 0, y: 0 };
  const ux = bx / n, uy = by / n;
  if (!L.spin) return { x: ux, y: uy };
  const c = Math.cos(L.spin * tau), s = Math.sin(L.spin * tau);
  return { x: c * ux - s * uy, y: s * ux + c * uy };
}

/** Where the leg's target is at `t`: `target(t)` when the map knows it, else the ignition snapshot carried on. */
export type TargetAt = (id: string, t: number) => { pos: Vec; vel: Vec } | null;
const carried = (L: BurnLeg, t: number) => { const k = (t - L.t_start) / AU_M; return { pos: { x: L.tpos0.x + L.tvel0.x * k, y: L.tpos0.y + L.tvel0.y * k }, vel: L.tvel0 }; };

/**
 * The ship's state at real time `t` on a leg ($space:_burn_state): position AU, velocity m per real s. A polar leg
 * places its shared body with `body` (default `target`; the game reads the body's live state at every depth, as a
 * body never recurses); one whose body the map cannot place falls back to the straight leg.
 */
export function burnState(L: BurnLeg, t: number, target?: TargetAt, body: TargetAt | undefined = target): { pos: Vec; vel: Vec } {
  const tau = t - L.t_start;
  // A spiral departure first, as in the game. Its body is the leg's tbody, and tpos0/tvel0 are the body at ignition: one
  // the map cannot place is carried on from there (the game always can; this keeps the curve, not a straight leg).
  const sv = L.spiral;
  if (sv) {
    const B = (sv.body && body?.(sv.body, t)) || carried(L, t);
    const s = spiralState(sv, tau);
    let px = s.x, py = s.y;
    if (tau > sv.tn) { px = px + s.vx * (tau - sv.tn); py = py + s.vy * (tau - sv.tn); }
    return { pos: { x: B.pos.x + px / AU_M, y: B.pos.y + py / AU_M }, vel: { x: B.vel.x + s.vx, y: B.vel.y + s.vy } };
  }
  const p = burnProfile(L, tau);
  const pl = L.polar, B = pl && pl.body ? body?.(pl.body, t) : null;
  if (pl && B) return polarState(pl, tau, p, B);
  const { R, Y } = p;
  // A turning axis: the rotating frame adds spin × (R, Y) to the rates along u and w.
  const Rd = p.Rd - L.spin * Y, Yd = p.Yd + L.spin * R;
  const tg = (!L.inertial && L.tbody && target?.(L.tbody, t)) || carried(L, t);
  const u = burnAxis(L, tau);
  const k = R / AU_M, j = Y / AU_M;
  return {
    pos: { x: tg.pos.x + L.toff.x + u.x * k - u.y * j, y: tg.pos.y + L.toff.y + u.y * k + u.x * j },
    vel: { x: tg.vel.x + Rd * u.x - Yd * u.y, y: tg.vel.y + Rd * u.y + Yd * u.x },
  };
}

/** The polar branch of $space:_burn_state, line for line: profile p at τ, the shared body's state B at t. */
function polarState(pl: PolarMap, tau: number, p: { R: number; Rd: number; Y: number; Yd: number }, B: { pos: Vec; vel: Vec }): { pos: Vec; vel: Vec } {
  const { R, Rd, Y, Yd } = p;
  const u1 = pl.u.x, u2 = pl.u.y, tn = pl.tn;
  const tc = Math.min(Math.max(tau, 0), tn);
  const x = tn > 0 ? tc / tn : 1;
  const ss = x * x * (3 - 2 * x);
  const sd = tn > 0 && tau > 0 && tau < tn ? (6 * x * (1 - x)) / tn : 0;
  const drd = pl.drd;
  const rho = pl.ax + u1 * R - u2 * Y + pl.drho * ss + drd * (tn * x * x * (x - 1) + (tau - tc));
  const arc = pl.ay + u2 * R + u1 * Y;
  const th = pl.th0 + pl.w0 * tc + ((pl.w1 - pl.w0) * tc * tc) / (2 * Math.max(tn, 1e-9)) + pl.w1 * (tau - tc) + arc / pl.rbar + pl.dth * ss;
  const rhod = u1 * Rd - u2 * Yd + pl.drho * sd + drd * (tau < tn ? x * (3 * x - 2) : 1);
  const thd = (tau < tn ? pl.w0 + (pl.w1 - pl.w0) * x : pl.w1) + (u2 * Rd + u1 * Yd) / pl.rbar + pl.dth * sd;
  const c = Math.cos(th), s = Math.sin(th), k = rho / AU_M;
  return {
    pos: { x: B.pos.x + c * k, y: B.pos.y + s * k },
    vel: { x: B.vel.x + rhod * c - rho * thd * s, y: B.vel.y + rhod * s + rho * thd * c },
  };
}

/**
 * The angle (rad) a polar leg turns round its body from ignition to arrival, for sampling: the drift plus the unrolled
 * arc and residual. A counter-orbiting leg (Torchship 2026-12-12, `retro`: the frame turns at the target's rate and the
 * ship's own opposite rate rides in the profile's v0/vl) reverses round the body, so the net angle under-counts what is
 * drawn; with the leg given, the bound is the total turning instead: |drift| + (peak arc speed × tn) / rbar + |dth|.
 */
export function polarSweep(pl: PolarMap, L?: BurnLeg): number {
  const net = Math.abs(((pl.w0 + pl.w1) * pl.tn) / 2 + pl.ay / pl.rbar + pl.dth);
  if (!L) return net;
  const vmax = Math.abs(L.v0) + Math.abs(L.vl) + Math.abs(L.a) * L.t1;
  const total = (Math.max(Math.abs(pl.w0), Math.abs(pl.w1)) * pl.tn) + (vmax * pl.tn) / pl.rbar + Math.abs(pl.dth);
  return Math.max(net, total);
}

/**
 * $space:_spiral_state, line for line: a spiral departure τ s after ignition relative to its body, m and m per real s;
 * {ax, ay} the THRUST (m per real s², the exact second derivative plus μ·r/r³: B's gravity is not thrust), 0 outside
 * 0 ≤ τ < tn. τ is clamped to [0, tn] (callers coast on past tn). Felt G = |(ax, ay)| / rate² / 9.80665.
 */
export function spiralState(sp: SpiralMap, tau: number): { x: number; y: number; vx: number; vy: number; r: number; ax: number; ay: number } {
  const tc = Math.min(Math.max(tau, 0), sp.tn);
  const { v0, mu, at, ecc, drd, dw, tb, dir } = sp;
  const v = v0 - at * tc;
  const v2 = v * v;
  const P = (v0 * v0 * v0 * v0 - v2 * v2) / (4.0 * at * mu);
  const Pd = (v2 * v) / mu;
  const Pdd = (-3.0 * v2 * at) / mu;
  const rq = mu / v2;
  const rqd = (2.0 * mu * at) / (v2 * v);
  const rqdd = (6.0 * mu * at * at) / (v2 * v2);
  let h = 0, hd = 0, hdd = 0;
  if (tc < tb) {
    const x = tc / tb, q = 1.0 - x;
    h = tc * q * q;
    hd = q * (1.0 - 3.0 * x);
    hdd = (6.0 * x - 4.0) / tb;
  }
  const snp = Math.sin(P), csp = Math.cos(P);
  const r = rq * (1.0 - ecc * snp) + drd * h;
  const rd = rqd * (1.0 - ecc * snp) - rq * ecc * csp * Pd + drd * hd;
  const th = sp.th0 + dir * (P + 2.0 * ecc * (1.0 - csp)) + dw * h;
  const thd = dir * Pd * (1.0 + 2.0 * ecc * snp) + dw * hd;
  const c = Math.cos(th), s = Math.sin(th);
  let ax = 0, ay = 0;
  if (tau >= 0.0 && tau < sp.tn) {
    const rdd = rqdd * (1.0 - ecc * snp) - 2.0 * rqd * ecc * csp * Pd + rq * ecc * snp * Pd * Pd - rq * ecc * csp * Pdd + drd * hdd;
    const thdd = dir * (Pdd * (1.0 + 2.0 * ecc * snp) + 2.0 * ecc * csp * Pd * Pd) + dw * hdd;
    const ar = rdd - r * thd * thd + mu / (r * r);
    const aw = r * thdd + 2.0 * rd * thd;
    ax = ar * c - aw * s;
    ay = ar * s + aw * c;
  }
  return { x: r * c, y: r * s, vx: rd * c - r * thd * s, vy: rd * s + r * thd * c, r, ax, ay };
}

/** The spiral's phase P (rad, the quasi-circular angle turned) τ s after ignition, τ clamped to [0, tn]. */
export function spiralPhase(sp: SpiralMap, tau: number): number {
  const v = sp.v0 - sp.at * Math.min(Math.max(tau, 0), sp.tn), v0 = sp.v0;
  return (v0 * v0 * v0 * v0 - v * v * v * v) / (4 * sp.at * sp.mu);
}

/** τ (real s) at which the spiral's phase reaches P: the inverse of spiralPhase (P clamped to the leg). */
export function spiralTau(sp: SpiralMap, P: number): number {
  const v0 = sp.v0, v4 = v0 * v0 * v0 * v0 - 4 * sp.at * sp.mu * Math.min(Math.max(P, 0), spiralPhase(sp, sp.tn));
  return Math.min(sp.tn, Math.max(0, (v0 - Math.sqrt(Math.sqrt(Math.max(v4, 0)))) / sp.at));
}

/**
 * The angle (rad) a spiral turns round its body from τ (default ignition) to the hand-off, for sampling: the phase turned
 * plus a bound on the epicycle (≤ 4·ecc) and the start-residual blend (|dw|·max h = |dw|·4·tb/27). The angle only grows
 * (ecc < ½), so this is the whole turning.
 */
export function spiralSweep(sp: SpiralMap, tau = 0): number {
  return spiralPhase(sp, sp.tn) - spiralPhase(sp, tau) + 4 * Math.abs(sp.ecc) + (Math.abs(sp.dw) * 4 * sp.tb) / 27;
}

/**
 * The real times to sample a spiral at from `t0` to `t1`: even steps of its phase (so of the angle round the body; the
 * ship turns fastest at ignition and slows as it climbs), `n` + 1 of them, the ends exact.
 */
export function spiralTimes(L: BurnLeg & { spiral: SpiralMap }, t0: number, t1: number, n: number): number[] {
  const sp = L.spiral, p0 = spiralPhase(sp, t0 - L.t_start), p1 = spiralPhase(sp, t1 - L.t_start);
  const out: number[] = [];
  for (let k = 0; k <= n; k++) out.push(k === 0 ? t0 : k === n ? t1 : L.t_start + spiralTau(sp, p0 + ((p1 - p0) * k) / n));
  return out;
}

/** Positions along a leg at `n` + 1 evenly spaced times (a spiral: evenly spaced angles) from `from` (clamped to the leg) to its arrival. */
export function sampleLeg(L: BurnLeg, from: number, n: number, target?: TargetAt): { t: number; pos: Vec }[] {
  const end = L.t_start + burnDuration(L);
  const t0 = Math.max(L.t_start, Math.min(from, end));
  const out: { t: number; pos: Vec }[] = [];
  // A spiral in even steps of its angle round the body; anything else in even steps of time.
  const ts = L.spiral ? spiralTimes(L as BurnLeg & { spiral: SpiralMap }, t0, end, n) : Array.from({ length: n + 1 }, (_, i) => t0 + ((end - t0) * i) / n);
  for (const t of ts) out.push({ t, pos: burnState(L, t, target).pos });
  return out;
}
