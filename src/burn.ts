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

/** Seconds from ignition to arrival at the aim (the end of the brake; a pass: the end of the thrust). A polar leg's is its `tn`. */
export function burnDuration(L: BurnLeg): number {
  const a = Math.abs(L.a), vp = L.v0 + a * L.t1;
  return L.pass ? L.t1 : L.t1 + L.coast + (a > 0 ? (vp - L.ve) / a : 0);
}

/** The real time of the flip (the end of the acceleration); a pass has none. */
export const burnFlip = (L: BurnLeg): number | null => (L.pass ? null : L.t_start + L.t1);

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

/** Positions along a leg at `n` + 1 evenly spaced times from `from` (clamped to the leg) to its arrival. */
export function sampleLeg(L: BurnLeg, from: number, n: number, target?: TargetAt): { t: number; pos: Vec }[] {
  const end = L.t_start + burnDuration(L);
  const t0 = Math.max(L.t_start, Math.min(from, end));
  const out: { t: number; pos: Vec }[] = [];
  for (let i = 0; i <= n; i++) { const t = t0 + ((end - t0) * i) / n; out.push({ t, pos: burnState(L, t, target).pos }); }
  return out;
}
