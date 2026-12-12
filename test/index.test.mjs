/**
 * `npm test`: the model and orbit maths in plain node, and the extension in the headless μClient host
 * (@runmu.sh/dev/test) with a happy-dom document for the panels. Fixtures in test/fixtures are payloads captured from
 * Torchship's $gmcp (Space.System as an admin; Ship.Nav at a powered cockpit in a 500 km Earth orbit; plans to Mars
 * and to the Meridian Ring).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function find() {
  if (process.env.MUCLIENT_DEV_TEST) return process.env.MUCLIENT_DEV_TEST;
  try { return createRequire(join(ROOT, 'package.json')).resolve('@runmu.sh/dev/test'); } catch { /* next */ }
  throw new Error('@runmu.sh/dev/test was not found. Run npm install (it is in the @runmu.sh/dev devDependency).');
}
const { createHost } = await import(pathToFileURL(find()).href);
const { validate } = await import('./schema.mjs');

const win = new Window();
for (const k of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLCanvasElement', 'Node', 'MouseEvent', 'Event']) globalThis[k] = k === 'window' ? win : win[k];

const fx = (f) => JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', f), 'utf8'));
const SYSTEM = fx('system.json');
const TRAFFIC = fx('traffic.json');
const NAV = fx('nav.json');
const PLAN_MARS = fx('plan-mars.json');
const PLAN_KMER = fx('plan-kmer.json');
// Earth's μ on the real clock (μ·rate², Space.System mu × rate²): what a spin (orbit-change) leg turns by.
const EARTH_MU = 398600441800000 * 2 * 2;
const PILOT_SYSTEM = { ...SYSTEM, admin: 0 };
const PILOT_TRAFFIC = { ...TRAFFIC, admin: 0, vessels: [{ ...TRAFFIC.vessels[0], self: 1 }, TRAFFIC.vessels[1]] };

// The pure parts, through esbuild (the host loader compiles src/index.ts the same way).
const esbuild = await import('esbuild');
const bundle = await esbuild.build({ entryPoints: [join(ROOT, 'src/index.ts')], bundle: true, format: 'esm', write: false, platform: 'neutral', external: ['@muclient/sdk'], logLevel: 'silent' });
const sdkStub = 'export const h = () => null; export const defineExtension = (x) => x;';
const code = bundle.outputFiles[0].text.replace(/from\s*["']@muclient\/sdk["']/g, `from "data:text/javascript,${encodeURIComponent(sdkStub)}"`);
const M = await import(`data:text/javascript,${encodeURIComponent(code)}`);

// ─── orbit maths ─────────────────────────────────────────────────────────────────────────────────────────────

test('orbit: Kepler solves for high eccentricity, positions keep |r| between periapsis and apoapsis, Earth\'s period a game year (half a real one at rate 2)', () => {
  for (const e of [0, 0.2, 0.68, 0.95]) for (const M0 of [0, 1, 3, 5.9]) {
    const E = M.solveKepler(M0, e);
    assert.ok(Math.abs(E - e * Math.sin(E) - M0) < 1e-9, `e=${e} M=${M0}`);
  }
  const earth = SYSTEM.bodies.find((b) => b.name === 'Earth');
  const sun = SYSTEM.bodies.find((b) => b.name === 'Sun');
  const o = M.elementsOf(earth.o);
  for (let t = 0; t < 4e7; t += 3.3e6) {
    const p = M.localPos(o, sun.mu, o.ep + t);
    const r = Math.hypot(p.x, p.y);
    assert.ok(r >= o.a * (1 - o.e) - 1e-9 && r <= o.a * (1 + o.e) + 1e-9, `r=${r}`);
  }
  // The period is in game seconds: a year. At rate 2 the mean anomaly makes a turn in half a real year.
  const yr = M.period(o, sun.mu);
  assert.ok(Math.abs(yr - 365.25 * 86400) / yr < 0.01, `period ${yr}`);
  const p0 = M.localPos(o, sun.mu, o.ep), p1 = M.localPos(o, sun.mu, o.ep + yr / 2);
  assert.ok(Math.hypot(p0.x - p1.x, p0.y - p1.y) < 1e-9, 'back after half a real year');
  // Retrograde: Triton goes the other way round.
  const triton = M.elementsOf(SYSTEM.bodies.find((b) => b.name === 'Triton').o);
  const nep = SYSTEM.bodies.find((b) => b.name === 'Neptune');
  const a = M.localPos(triton, nep.mu, triton.ep), b = M.localPos(triton, nep.mu, triton.ep + 600);
  assert.ok(a.x * b.y - a.y * b.x < 0, 'clockwise');
});

test('formatters: distances in km / AU / ly, durations, IC clock, speeds, G', () => {
  assert.equal(M.fmtDist(0.00003), '4,488 km');
  assert.match(M.fmtDist(1.52), /^1\.520 AU$/);
  assert.match(M.fmtDist(70000), /ly$/);
  assert.equal(M.fmtDur(90061), '1d 1h');
  assert.equal(M.fmtDur(3725), '1h 2m');
  assert.equal(M.fmtDur(65), '1m 5s');
  assert.equal(M.fmtDur(9), '9s');
  assert.equal(M.fmtIC(0), '1970-01-01 00:00:00');
  assert.match(M.fmtKms(7.6126), /7\.61 km\/s/);
  assert.match(M.fmtG(1), /1\.00 ?G/);
});

// ─── the model ───────────────────────────────────────────────────────────────────────────────────────────────

test('catalog: the captured Space.System parses (35 bodies, 14 stations, 7 sites, 7 factions); "#-1"/null are none; influence needs Rsys; {active:false} is null', () => {
  const c = M.catalogOf(SYSTEM);
  assert.equal(c.rootId, '4503');
  assert.deepEqual([c.bodies.size, c.stations.size, c.sites.size, c.factions.size], [35, 14, 7, 7]);
  const sun = c.bodies.get('4503');
  assert.equal(sun.parent, null); assert.equal(sun.o, null); assert.equal(sun.type, 'star');
  assert.deepEqual(c.bodies.get('4506').influence, { factions: ['NETSAT', 'NEXT'], r: 1.7 });
  assert.equal(c.bodies.get('4513').influence, null, 'Luna has a faction but no Rsys');
  assert.equal(c.stations.get('4865').owner, 'SPACER');
  assert.deepEqual(c.stations.get('4865').influence, { factions: ['SPACER'], r: 0.3 });
  assert.equal(c.stations.get('4592').owner, '');
  assert.equal(c.stations.get('4842').o.dir, -1);
  assert.equal(c.bodies.get('4506').featured, true);
  assert.equal(M.catalogOf({ ...SYSTEM, bodies: SYSTEM.bodies.map((b) => (b.id === '4503' ? { ...b, parent: '#-1', o: '#-1' } : b)) }).bodies.get('4503').parent, null, 'MOO-style "#-1"');
  assert.equal(M.catalogOf({ active: false }), null);
  assert.equal(M.catalogOf('nope'), null);
  assert.equal(M.catalogOf({ active: true, bodies: [] }), null, 'no root');
});

test('positions: Earth ~1 AU from the Sun, Luna ~384,000 km from Earth, a station on its parent, a site on its body; chains and extents', () => {
  const c = M.catalogOf(SYSTEM);
  const t = SYSTEM.now;
  const memo = new Map();
  const e = M.posOf(c, c.bodies.get('4506'), t, memo);
  assert.ok(Math.abs(Math.hypot(e.x, e.y) - 1) < 0.02);
  const l = M.posOf(c, c.bodies.get('4513'), t, memo);
  const km = Math.hypot(l.x - e.x, l.y - e.y) * M.AU_KM;
  assert.ok(km > 360000 && km < 410000, `${km}`);
  const site = M.posOf(c, c.sites.get('003DED-A01E6EA9F0'), t, memo);
  assert.deepEqual(site, e);
  assert.deepEqual(M.chainOf(c, '4523').map((b) => b.name), ['Sun', 'Saturn', 'Titan']);
  assert.ok(Math.abs(M.frameExtent(c, '4503') - 39.482 * 1.2488) < 1e-9, 'Pluto apoapsis is the Sol frame');
  assert.ok(M.frameExtent(c, '4506') > 0.0025, 'Luna sets Earth\'s frame');
});

test('traffic: ships parse; a coasting ship follows its elements, a burning one its velocity', () => {
  const c = M.catalogOf(SYSTEM);
  const tr = M.trafficOf(TRAFFIC);
  assert.equal(tr.vessels.length, 3);
  const me = tr.vessels[0];
  assert.equal(me.parent, '4506'); assert.equal(me.burning, false); assert.equal(me.self, false);
  const p = M.vesselPos(c, me, TRAFFIC.now, TRAFFIC.now);
  const e = M.posOf(c, c.bodies.get('4506'), TRAFFIC.now);
  const km = Math.hypot(p.x - e.x, p.y - e.y) * M.AU_KM;
  assert.ok(Math.abs(km - 6878) < 5, `500 km orbit: ${km}`);
  // Its speed about Earth is what the console reports (7.61 km/s), not the heliocentric speed it was sent with.
  const kms = M.orbitSpeed(me.o, c.bodies.get('4506').mu, TRAFFIC.now) / 1000;
  assert.ok(Math.abs(kms - 7.61) < 0.01, `orbital speed ${kms}`);
  // The reported pos agrees with the propagated one (same clock).
  assert.ok(Math.hypot(p.x - me.pos.x, p.y - me.pos.y) * M.AU_KM < 50, 'propagation matches the server');
  const burner = { ...me, burning: true, vel: { x: M.AU_M, y: 0 } };
  const q = M.vesselPos(c, burner, TRAFFIC.now + 2, TRAFFIC.now);
  assert.ok(Math.abs(q.x - me.pos.x - 2) < 1e-9);
  assert.equal(M.trafficOf({}), null);
});

const BURNS = fx('burns.json');
test('burn: the ported profile matches $space:_burn_state on live legs (a 0.92 AU body leg, a rendezvous with lateral speed, a limb leg riding Earth with toff)', () => {
  const c = M.catalogOf(SYSTEM);
  // The fixtures' targets are sampled positions; replay them as the target so only the profile is under test.
  for (const [name, b] of Object.entries(BURNS)) {
    const L = M.legOf(b.leg);
    assert.ok(L, `${name} parses`);
    // (A polar leg's shared body, and a spiral's, is replayed from its own samples, bpos.)
    const at = (id, t) => { const s = b.samples.reduce((m, x) => (Math.abs(x.t - t) < Math.abs(m.t - t) ? x : m)); const p = id === (b.leg.polar?.body ?? b.leg.spiral?.body) ? s.bpos : (s.tpos ?? s.bpos); return Math.abs(s.t - t) < 1e-3 ? { pos: { x: p[0], y: p[1] }, vel: { x: 0, y: 0 }, ...(id === '4506' ? { mu: EARTH_MU } : {}) } : null; };
    for (const s of b.samples) {
      const st = M.burnState(L, s.t, at);
      const km = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_KM;
      assert.ok(km < 0.01, `${name} at +${(s.t - L.t_start).toFixed(0)}s off by ${km} km`);
    }
    assert.ok(Math.abs(M.burnDuration(L) - b.tf) < 1e-3, `${name} duration ${M.burnDuration(L)} vs ${b.tf}`);
    assert.ok(Math.abs(M.burnFlip(L) - b.t_flip) < 1e-3, `${name} flip`);
  }
  // Velocity: with the target's true velocity the server's own vel comes back (Mars ignition, at rest relative to Mars' frame).
  const mars = M.legOf(BURNS.Mars.leg);
  const s0 = M.burnState(mars, mars.t_start, () => ({ pos: mars.tpos0, vel: mars.tvel0 }));
  assert.ok(Math.hypot(s0.vel.x - BURNS.Mars.samples[0].vel[0], s0.vel.y - BURNS.Mars.samples[0].vel[1]) < 1, 'ignition velocity');
  // The catalog's own Mars (no replayed target) lands within a few thousand km at arrival: the fixtures were
  // captured a few game hours after system.json, and Mars' orbit is the same elements.
  const end = mars.t_start + M.burnDuration(mars);
  const live = M.burnState(mars, end, M.targetAt(c, null, end));
  const mp = M.posOf(c, c.bodies.get('4507'), end);
  assert.ok(Math.abs(Math.hypot(live.pos.x - mp.x, live.pos.y - mp.y) * M.AU_KM - 3796.19) < 1, 'arrives at the parking radius (3,796 km) from Mars');
  // The KMER rendezvous ends on KMER (stop 0); the curve bows off the straight line (lateral vl and a moving target).
  const k = M.legOf(BURNS.KMER.leg), kEnd = BURNS.KMER.samples.at(-1);
  const mid = BURNS.KMER.samples[3], a0 = BURNS.KMER.samples[0];
  const dev = Math.abs((kEnd.pos[0] - a0.pos[0]) * (mid.pos[1] - a0.pos[1]) - (kEnd.pos[1] - a0.pos[1]) * (mid.pos[0] - a0.pos[0])) / Math.hypot(kEnd.pos[0] - a0.pos[0], kEnd.pos[1] - a0.pos[1]) * M.AU_KM;
  assert.ok(dev > 1000, `the KMER path bows ${dev} km off the chord`);
  assert.equal(k.tbody, '4850');
  // Garbage is not a leg.
  assert.equal(M.legOf({ a: 1 }), null);
  assert.equal(M.legOf(null), null);
});

test('burn: an orbit change round the body already orbited turns with the orbit (spin), as $space:_burn_state does', () => {
  // Re-captured 2026-12-12 after round 4 B1 (#4394:_spin_path): the same descriptor through the live _burn_state.
  const b = BURNS.OrbitHigh;
  const L = M.legOf(b.leg);
  assert.equal(L.spin, 0.00125);
  const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); return s ? { pos: { x: s.tpos[0], y: s.tpos[1] }, vel: { x: s.tvel[0], y: s.tvel[1] }, mu: EARTH_MU } : null; };
  for (const s of b.samples) {
    const st = M.burnState(L, s.t, at);
    const km = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_KM;
    assert.ok(km < 0.01, `at +${(s.t - L.t_start).toFixed(0)}s off by ${km} km`);
    const dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
    assert.ok(dv < 0.01, `velocity at +${(s.t - L.t_start).toFixed(0)}s off by ${dv} m/s`);
  }
  // Without the turn the ship would freeze its bearing over Earth: at arrival it is far from where it really is.
  const end = b.samples.at(-1), still = M.burnState({ ...L, spin: 0 }, end.t, at);
  assert.ok(Math.hypot(still.pos.x - end.pos[0], still.pos.y - end.pos[1]) * M.AU_KM > 10000, 'a fixed axis is far off');
  // A map that cannot give Earth's μ falls back to the old constant-rate turn: still round Earth, not frozen.
  const noMu = (id, t) => { const r = at(id, t); return r && { pos: r.pos, vel: r.vel }; };
  const rate = M.burnState(L, end.t, noMu);
  assert.ok(Math.hypot(rate.pos.x - end.pos[0], rate.pos.y - end.pos[1]) * M.AU_KM < Math.hypot(still.pos.x - end.pos[0], still.pos.y - end.pos[1]) * M.AU_KM);
  // Legs from an older server have no spin key: a fixed axis.
  const { spin, ...old } = b.leg; void spin;
  assert.equal(M.legOf(old).spin, 0);
});

test('burn: a live orbit change (SpinLive, fx12 3,600 -> 250 km at 0.1 G) flies $space:_spin_path exactly, continuous at both ends', () => {
  // Built by eval, read-only (nothing flown): nav_plan -> #4709:_state_from_plan -> _burn_desc -> $gmcp:_burn_wire, then
  // the game's own _burn_state, world_state(Earth) and _spin_path at 14 times from before ignition to past arrival.
  const b = BURNS.SpinLive, L = M.legOf(b.leg);
  assert.ok(L.spin > 0); assert.equal(L.polar, null); assert.equal(L.spiral, null); assert.equal(L.tbody, '4506');
  const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); return s && id === '4506' ? { pos: { x: s.bpos[0], y: s.bpos[1] }, vel: { x: s.bvel[0], y: s.bvel[1] }, mu: EARTH_MU } : null; };
  assert.ok(b.samples.length >= 8 && b.samples[0].tau < 0 && b.samples.at(-1).tau > b.tf);
  let worst = [0, 0];
  for (const s of b.samples) {
    const st = M.burnState(L, s.t, at);
    const m = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_M, dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
    worst = [Math.max(worst[0], m), Math.max(worst[1], dv)];
    assert.ok(m < 1 && dv < 1e-6, `SpinLive at ${s.f} tf off by ${m} m, ${dv} m/s`);
    // spinPath against _spin_path itself: {R, Rd, phi, w, ar}.
    const p = M.spinPath(L, s.tau, EARTH_MU);
    assert.ok(Math.abs(p.R - s.path[0]) < 1e-6 && Math.abs(p.Rd - s.path[1]) < 1e-9, `R, Rd at ${s.f}`);
    assert.ok(Math.abs(p.phi - s.path[2]) < 1e-12 && Math.abs(p.w - s.path[3]) < 1e-15 && p.ar === s.path[4], `phi, w, ar at ${s.f}: ${p.phi} ${p.w} ${p.ar}`);
  }
  console.log(`# SpinLive: worst ${worst[0].toExponential(2)} m, ${worst[1].toExponential(2)} m/s over ${b.samples.length} samples`);
  assert.ok(Math.abs(M.burnDuration(L) - b.tf) < 1e-6, 'duration = t_end - t_start');
  // Ignition is the ship's own state: relative to Earth it moves at the ship's own orbital speed (no jump, which the
  // constant-rate turn had: 6.32 -> 9.00 km/s), and arrival is on the 250 km circle at its circular speed (7.755 km/s).
  const rel = (s, st) => Math.hypot(st.vel.x - s.bvel[0], st.vel.y - s.bvel[1]) / 2;
  const s0 = b.samples.find((s) => s.tau === 0), s1 = b.samples.find((s) => s.f === 1);
  const v0 = M.burnState(L, s0.t, at), v1 = M.burnState(L, s1.t, at);
  assert.ok(Math.abs(rel(s1, v1) - Math.sqrt(398600441800000 / L.stop_m)) < 1e-6, `arrives at circular speed: ${rel(s1, v1)}`);
  // The old constant-rate turn (no μ) is what the server no longer flies: kilometres off mid-leg and at arrival.
  const noMu = (id, t) => { const r = at(id, t); return r && { pos: r.pos, vel: r.vel }; };
  const o1 = M.burnState(L, s1.t, noMu);
  assert.ok(Math.abs(rel(s1, o1) - rel(s1, v1)) > 1000, 'the old path snaps the speed at arrival');
  assert.ok(Math.abs(rel(s0, M.burnState(L, s0.t, noMu)) - rel(s0, v0)) > 1000, 'the old path jumps the speed at ignition');
});

test('burn: a co-orbital rendezvous (polar) flies round the shared body exactly as $space:_burn_state does', () => {
  // Captured live by eval (nothing flown): fx8 in a 250 km Earth orbit -> the Torch, at 0.5 G and at 0.04 G (2.4 turns).
  const c = M.catalogOf(SYSTEM);
  for (const name of ['Polar', 'PolarSlow']) {
    const b = BURNS[name];
    const L = M.legOf(b.leg);
    assert.equal(L.polar.body, '4506', `${name}: polar.body is Earth's id`);
    assert.deepEqual(L.polar.u, { x: b.leg.polar.u[0], y: b.leg.polar.u[1] });
    // The body (and the target) replayed from the game's own world_state at each sample: only the port is under test.
    const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); if (!s) return null; const [p, v] = id === '4506' ? [s.bpos, s.bvel] : [s.tpos, s.tvel]; return { pos: { x: p[0], y: p[1] }, vel: { x: v[0], y: v[1] } }; };
    for (const s of b.samples) {
      const st = M.burnState(L, s.t, at);
      const m = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_M;
      assert.ok(m < 10, `${name} at +${(s.t - L.t_start).toFixed(0)}s off by ${m} m`);
      const dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
      assert.ok(dv < 0.01, `${name} velocity at +${(s.t - L.t_start).toFixed(0)}s off by ${dv} m/s`);
    }
    assert.ok(Math.abs(M.burnDuration(L) - b.tf) < 1e-3, `${name} duration ${M.burnDuration(L)} vs ${b.tf}`);
    assert.ok(Math.abs(M.burnDuration(L) - L.polar.tn) < 1e-6, `${name}: the profile ends at polar.tn`);
    assert.ok(Math.abs(M.burnFlip(L) - b.t_flip) < 1e-3, `${name} flip`);
    // Arrival is on the target, matched (stop 0).
    const end = b.samples.find((s) => Math.abs(s.t - (L.t_start + b.tf)) < 1e-3);
    assert.ok(Math.hypot(end.pos[0] - end.tpos[0], end.pos[1] - end.tpos[1]) * M.AU_M < 1 && Math.hypot(end.vel[0] - end.tvel[0], end.vel[1] - end.tvel[1]) < 0.01, `${name} arrives matched`);
    // With the catalog's own Earth (no replay) the ship sits where the game put it relative to Earth.
    const live = M.targetAt(c, null, c.now);
    for (const s of b.samples) {
      const st = M.burnState(L, s.t, live), e = live('4506', s.t);
      const m = Math.hypot(st.pos.x - e.pos.x - (s.pos[0] - s.bpos[0]), st.pos.y - e.pos.y - (s.pos[1] - s.bpos[1])) * M.AU_M;
      assert.ok(m < 10, `${name} relative to the catalog's Earth at +${(s.t - L.t_start).toFixed(0)}s off by ${m} m`);
      // It never cuts through Earth: the path keeps at least the start radius (250 km up) on this climb.
      assert.ok(Math.hypot(st.pos.x - e.pos.x, st.pos.y - e.pos.y) * M.AU_M >= L.polar.rs - 1, `${name} dips below the start orbit`);
    }
    // The straight leg the client drew before is far off mid-burn.
    const mid = b.samples[Math.floor(b.samples.length / 2)], flat = M.burnState({ ...L, polar: null }, mid.t, at);
    assert.ok(Math.hypot(flat.pos.x - mid.pos[0], flat.pos.y - mid.pos[1]) * M.AU_KM > 300, `${name}: a straight leg is far off`);
    // A polar leg whose body the map cannot place is drawn as the straight leg (it does not throw).
    const st = M.burnState(L, mid.t, (id, t) => (id === '4506' ? null : at(id, t)));
    assert.ok(Math.hypot(st.pos.x - flat.pos.x, st.pos.y - flat.pos.y) * M.AU_M < 1e-3);
  }
  // Every term of the branch (v0/vl in the unrolled profile, the drho smoothstep, the drd Hermite, a constant rate
  // w0 = w1, past tn): the live 0.5 G descriptor with those keys set by hand in eval, through the MOO's own _burn_state.
  {
    const b = BURNS.PolarTerms, L = M.legOf(b.leg);
    const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); return s ? { pos: { x: s.bpos[0], y: s.bpos[1] }, vel: { x: s.bvel[0], y: s.bvel[1] } } : null; };
    for (const s of b.samples) {
      const st = M.burnState(L, s.t, at);
      const m = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_M, dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
      assert.ok(m < 10 && dv < 0.01, `PolarTerms at +${(s.t - L.t_start).toFixed(0)}s off by ${m} m, ${dv} m/s`);
    }
  }
  // A live counter-orbiting leg (Driftwater orbits Earth the other way; retro 1): the ship reverses round Earth.
  {
    const b = BURNS.PolarRetro, L = M.legOf(b.leg);
    assert.ok(L.polar, 'retro leg parses as polar');
    const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); return s && id === '4506' ? { pos: { x: s.bpos[0], y: s.bpos[1] }, vel: { x: s.bvel[0], y: s.bvel[1] } } : null; };
    for (const s of b.samples) {
      const st = M.burnState(L, s.t, at);
      const m = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_M, dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
      assert.ok(m < 10 && dv < 0.01, `PolarRetro at +${(s.t - L.t_start).toFixed(0)}s off by ${m} m, ${dv} m/s`);
    }
    // The net angle under-counts a reversing leg; given the leg, the sampling bound covers the whole turning.
    assert.ok(M.polarSweep(L.polar, L) > M.polarSweep(L.polar) && M.polarSweep(L.polar, L) > 2, `retro sweep ${M.polarSweep(L.polar, L)}`);
  }
  // The slow one winds 2.4 times round Earth; the map samples it finely enough to stay round.
  assert.ok(M.polarSweep(M.legOf(BURNS.PolarSlow.leg).polar) > 4 * Math.PI);
  // Old servers and straight legs: no polar (0 or missing); a broken map is ignored.
  const { polar, ...old } = BURNS.Polar.leg; void polar;
  assert.equal(M.legOf(old).polar, null);
  assert.equal(M.legOf({ ...old, polar: 0 }).polar, null);
  assert.equal(M.legOf({ ...old, polar: { ...BURNS.Polar.leg.polar, body: '' } }).polar, null);
  assert.equal(M.legOf({ ...old, polar: { ...BURNS.Polar.leg.polar, rbar: 0 } }).polar, null);
  const { drd, ...noDrd } = BURNS.Polar.leg.polar; void drd;
  assert.equal(M.legOf({ ...old, polar: noDrd }).polar.drd, 0, 'drd is optional (circular targets)');
  // A burning ship in traffic flies its polar leg round the catalog's Earth, and is shown in Earth's frame even when
  // it chases a ship the catalog does not know.
  const b = BURNS.Polar, s = b.samples[4];
  const tr = M.trafficOf({ ...TRAFFIC, vessels: [{ ...TRAFFIC.vessels[0], burning: 1, o: null, parent: null, pos: b.leg.opos, burn: { ...b.leg, tbody: 'nosuchship' } }] });
  const p = M.vesselPos(c, tr.vessels[0], s.t, TRAFFIC.now, undefined, tr), e = M.posOf(c, c.bodies.get('4506'), s.t);
  assert.ok(Math.hypot(p.x - e.x - (s.pos[0] - s.bpos[0]), p.y - e.y - (s.pos[1] - s.bpos[1])) * M.AU_M < 10, 'traffic rides the polar leg');
  assert.equal(M.frameOfVessel(M.catalogOf({ ...SYSTEM, now: b.leg.t_start }), tr.vessels[0]), '4506');
  assert.equal(M.frameOfVessel(M.catalogOf({ ...SYSTEM, now: b.leg.t_start }), { ...tr.vessels[0], burn: { ...tr.vessels[0].burn, polar: null } }), '4503', 'without polar: the root');
});

test('burn: a spiral departure (spiral) climbs out round its body exactly as $space:_burn_state does', () => {
  // Captured live by eval (read-only) from fx8's spiral burn in flight round Earth: the installed descriptor through
  // $gmcp:_burn_wire, and the game's own _burn_state, world_state(Earth), _burn_accel and _spiral_state at 14 times.
  const b = BURNS.SpiralLive, L = M.legOf(b.leg), sp = L.spiral;
  assert.ok(sp, 'parses as a spiral'); assert.equal(sp.body, '4506'); assert.equal(sp.dir, 1); assert.equal(L.polar, null);
  assert.equal(L.tbody, '4506', 'leg 1 rides the body it spirals round');
  const at = (id, t) => { const s = b.samples.find((x) => Math.abs(x.t - t) < 1e-3); return s && id === '4506' ? { pos: { x: s.bpos[0], y: s.bpos[1] }, vel: { x: s.bvel[0], y: s.bvel[1] } } : null; };
  let worst = [0, 0];
  for (const s of b.samples) {
    const tau = s.t - L.t_start, st = M.burnState(L, s.t, at);
    const m = Math.hypot(st.pos.x - s.pos[0], st.pos.y - s.pos[1]) * M.AU_M, dv = Math.hypot(st.vel.x - s.vel[0], st.vel.y - s.vel[1]);
    worst = [Math.max(worst[0], m), Math.max(worst[1], dv)];
    assert.ok(m < 1 && dv < 1e-6, `SpiralLive at ${(tau / sp.tn).toFixed(3)} tn off by ${m} m, ${dv} m/s`);
    // The relative state and the thrust, against _spiral_state and _burn_accel themselves.
    const r = M.spiralState(sp, s.tau);
    assert.ok(Math.hypot(r.x - s.rel[0], r.y - s.rel[1]) < 1e-6 && Math.hypot(r.vx - s.rel[2], r.vy - s.rel[3]) < 1e-9 && Math.abs(r.r - s.rel[4]) < 1e-6, `spiralState at ${s.tau}`);
    assert.ok(Math.hypot(r.ax - s.acc[0], r.ay - s.acc[1]) < 1e-12, `thrust at ${s.tau}: ${r.ax},${r.ay} vs ${s.acc}`);
  }
  console.log(`# SpiralLive: worst ${worst[0].toExponential(2)} m, ${worst[1].toExponential(2)} m/s over ${b.samples.length} samples`);
  // Ignition is the ship's own state (the sample at tau 0 is world_state at t_start); duration tn, no flip.
  assert.equal(M.burnDuration(L), sp.tn); assert.equal(M.burnFlip(L), null);
  // The drive never exceeds the dial, and the climb never dips under the start radius.
  let peak = 0, low = Infinity;
  for (let k = 0; k < 2000; k++) { const r = M.spiralState(sp, (sp.tn * k) / 2000); peak = Math.max(peak, Math.hypot(r.ax, r.ay) / L.a); low = Math.min(low, r.r); }
  assert.ok(peak <= 1.005 && peak > 0.9, `peak thrust / dial ${peak}`);
  assert.ok(low >= sp.rs - 1e-3, `lowest radius ${low} vs ${sp.rs}`);
  // The hand-off is where the planner put it: Earth + toff at t_start + tn (where the plan's leg 2 starts).
  const end = M.spiralState(sp, sp.tn);
  assert.ok(Math.hypot(end.x - L.toff.x * M.AU_M, end.y - L.toff.y * M.AU_M) < 1, `hand-off ${end.x},${end.y} vs toff`);
  // Without a resolver for Earth it carries Earth on from tpos0/tvel0 (the curve, not a straight leg).
  const mid = b.samples[6], cs = M.burnState(L, mid.t);
  const k = (mid.t - L.t_start) / M.AU_M, ex = L.tpos0.x + L.tvel0.x * k, ey = L.tpos0.y + L.tvel0.y * k;
  assert.ok(Math.abs(Math.hypot(cs.pos.x - ex, cs.pos.y - ey) * M.AU_M - mid.rel[4]) < 1, 'carried Earth: same radius');
  // With the catalog's own Earth the ship keeps the game's offset from Earth.
  const c = M.catalogOf(SYSTEM), live = M.targetAt(c, null, c.now);
  for (const s of b.samples) {
    const st = M.burnState(L, s.t, live), e = live('4506', s.t);
    assert.ok(Math.hypot(st.pos.x - e.pos.x - (s.pos[0] - s.bpos[0]), st.pos.y - e.pos.y - (s.pos[1] - s.bpos[1])) * M.AU_M < 1, 'relative to the catalog Earth');
  }
  // A burning ship in traffic flies it, in Earth's frame.
  const tr = M.trafficOf({ ...TRAFFIC, vessels: [{ ...TRAFFIC.vessels[0], burning: 1, o: null, parent: null, pos: b.leg.opos, burn: b.leg }] });
  const p = M.vesselPos(c, tr.vessels[0], mid.t, TRAFFIC.now, undefined, tr), e = M.posOf(c, c.bodies.get('4506'), mid.t);
  assert.ok(Math.hypot(p.x - e.x - mid.rel[0] / M.AU_M, p.y - e.y - mid.rel[1] / M.AU_M) * M.AU_M < 1, 'traffic rides the spiral');
  assert.equal(M.frameOfVessel(M.catalogOf({ ...SYSTEM, now: b.leg.t_start }), tr.vessels[0]), '4506');
  // Old servers and every other leg: no spiral (0 or missing); a broken map is ignored (the straight leg is drawn).
  const { spiral, ...old } = b.leg; void spiral;
  assert.equal(M.legOf(old).spiral, null);
  assert.equal(M.legOf({ ...old, spiral: 0 }).spiral, null);
  for (const bad of [{ body: '' }, { at: 0 }, { mu: -1 }, { dir: 0 }, { tn: 1e9 }, { ecc: 'x' }]) assert.equal(M.legOf({ ...old, spiral: { ...b.leg.spiral, ...bad } }).spiral, null, JSON.stringify(bad));
  const { peak: pk, ...noPeak } = b.leg.spiral; void pk;
  assert.ok(M.legOf({ ...old, spiral: noPeak }).spiral, 'peak is informational');
  for (const n of ['Polar', 'KMER', 'OrbitHigh']) assert.equal(M.legOf(BURNS[n].leg).spiral, null);
});

/** A synthetic spiral out of a 250 km Earth orbit at `g` G (real frame at rate 2), handed off at Battin's escape condition, as #4578:_spiral_leg sizes it. */
function synthSpiral(g, k = 1.8) {
  const mu = 3.986004418e14 * 4, rs = 6628140, v0 = Math.sqrt(mu / rs), a = g * 9.80665 * 4, at = a / k;
  const ve = Math.pow((2 * at * mu) / 0.45, 0.25), tn = (v0 - ve) / at;
  return { a, sp: { body: '4506', rs, th0: 0.3, dir: 1, v0, mu, at, tn, ecc: (2 * at * mu) / v0 ** 4, drd: 0, dw: 0, tb: 0.5 * rs / v0, peak: 0.95 } };
}

test('map: a slow spiral of many turns is sampled in even steps of angle, bounded a turn and in all, and draws smoothly', () => {
  for (const g of [0.01, 0.02, 0.04, 0.1]) {
    const { a, sp } = synthSpiral(g);
    const L = M.legOf({ tbody: '4506', opos: [0, 1], tpos0: [0, 1], tvel0: [0, 0], t_start: 1e9, init_dist: 0, stop_m: 0, t1: sp.tn, coast: 0, a, v0: 0, vl: 0, ve: 0, toff: [0, 0], spiral: sp });
    assert.ok(L.spiral, `${g} G parses`);
    const turns = M.spiralSweep(sp) / (2 * Math.PI), n = M.spiralSamples(sp);
    assert.ok(n <= M.SPIRAL_MAX && n >= 96 && n >= Math.min(M.SPIRAL_MAX, turns * M.SPIRAL_PER_TURN), `${g} G: ${n} samples for ${turns.toFixed(1)} turns`);
    const Bf = () => ({ pos: { x: 0, y: 1 }, vel: { x: 0, y: 0 } });
    const pts = M.spiralTimes(L, L.t_start, L.t_start + sp.tn, n).map((t) => ({ t, s: M.spiralState(sp, t - L.t_start) }));
    assert.equal(pts[0].t, L.t_start); assert.equal(pts.at(-1).t, L.t_start + sp.tn);
    // Each step: at most ~3° round Earth, and the chord's midpoint within 0.1% of the radius of the true curve there.
    let maxStep = 0, maxSag = 0;
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1], q = pts[i];
      assert.ok(q.t >= p.t, 'times increase');
      let d = Math.atan2(q.s.y, q.s.x) - Math.atan2(p.s.y, p.s.x); d = ((d % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      maxStep = Math.max(maxStep, Math.abs(d));
      const m = M.spiralState(sp, (p.t + q.t) / 2 - L.t_start);
      maxSag = Math.max(maxSag, Math.hypot((p.s.x + q.s.x) / 2 - m.x, (p.s.y + q.s.y) / 2 - m.y) / m.r);
    }
    assert.ok(maxStep < 0.06 && maxSag < 1e-3, `${g} G: ${turns.toFixed(1)} turns, ${n} samples, step ${(maxStep * 180 / Math.PI).toFixed(2)}°, sag ${maxSag.toExponential(1)}`);
    // burnState agrees with the relative state on the body, and sampleLeg follows the same times.
    const sl = M.sampleLeg(L, L.t_start, 8, Bf);
    for (const x of sl) { const r = M.spiralState(sp, x.t - L.t_start); assert.ok(Math.hypot(x.pos.x - r.x / M.AU_M, x.pos.y - 1 - r.y / M.AU_M) * M.AU_M < 1e-3); }
    console.log(`# spiral ${g} G: ${turns.toFixed(1)} turns, ${n} samples, step ≤ ${(maxStep * 180 / Math.PI).toFixed(2)}°, sag ≤ ${maxSag.toExponential(1)} r`);
  }
  // A spiral so slow it would need more is capped at SPIRAL_MAX; one already flown in part gets fewer.
  const { sp } = synthSpiral(0.002);
  assert.equal(M.spiralSamples(sp), M.SPIRAL_MAX);
  const s1 = synthSpiral(0.04).sp;
  assert.ok(M.spiralSamples(s1, s1.tn * 0.9) < M.spiralSamples(s1));
  // spiralTau inverts spiralPhase.
  for (const f of [0, 0.1, 0.5, 0.99, 1]) { const tau = s1.tn * f; assert.ok(Math.abs(M.spiralTau(s1, M.spiralPhase(s1, tau)) - tau) < 1e-6 * s1.tn); }
});

test('course: a spiral route draws leg 1 to the hand-off and the estimated leg 2 on from there; the Route row says "spiral out from Earth"', () => {
  const b = BURNS.SpiralLive, sp = b.leg.spiral;
  const th = b.leg.t_start + sp.tn, B = b.samples.find((s) => Math.abs(s.t - th) < 1e-3);
  // Leg 2 as $gmcp:_route_leg2 sends it: opos = Earth(t_h) + leg-1 toff, est.
  const L2 = { ...BURNS.Luna.leg, t_start: th, opos: [B.bpos[0] + b.leg.toff[0], B.bpos[1] + b.leg.toff[1]], est: true };
  const plan = M.navOf({ ...NAV, plan: { ...PLAN_KMER, route: 'Earth', legs: [b.leg, L2] } });
  const c = M.courseOf(plan, null);
  assert.equal(c.legs.length, 2); assert.ok(c.legs[0].spiral); assert.equal(c.legs[1].spiral, null); assert.equal(c.legs[1].est, true);
  // Leg 1 ends where leg 2 starts (Earth replayed at t_h).
  const at = (id, t) => (Math.abs(t - th) < 1e-3 && id === '4506' ? { pos: { x: B.bpos[0], y: B.bpos[1] }, vel: { x: B.bvel[0], y: B.bvel[1] } } : null);
  const e1 = M.burnState(c.legs[0], c.legs[0].t_start + M.burnDuration(c.legs[0]), at).pos;
  assert.ok(Math.hypot(e1.x - c.legs[1].opos.x, e1.y - c.legs[1].opos.y) * M.AU_M < 1, 'leg 1 hands off at leg 2\'s start');
  assert.equal(M.routeText(plan.plan.route, plan.plan.legs[0]), 'spiral out from Earth');
  assert.equal(M.routeText('Earth', M.legOf(BURNS.Luna.leg)), 'via Earth', 'a limb route as before');
  // Under way on leg 1 the whole trip's arrival is marked at t_final.
  const uw = M.navOf({ ...NAV, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, phase: 'accel', frac: 0.1, eta: 1, g: 0.07, route: 'Earth', burn: b.leg, leg: 1, t_final: 1797103772.5 } });
  const u = M.courseOf(uw, null);
  assert.ok(u.legs[0].spiral); assert.deepEqual(u.then, { id: '4855', t: 1797103772.5 });
});

test('nav panel: a spiral departure reads "Route spiral out from Earth" in the plan and under way', async () => {
  const { host, mount } = await setup();
  const b = BURNS.SpiralLive;
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: { ...PLAN_KMER, route: 'Earth', legs: [b.leg] } });
  const n = mount('navcomp.nav');
  assert.match(n.el.textContent, /spiral out from Earth/);
  host.gmcp('s1', 'Ship.Nav', { ...NAV, orbit: { course: 'BURNING' }, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, maneuver: 'COURSE to Gateway', phase: 'accel', label: 'Accelerating under thrust', frac: 0.1, eta: 9000, g: 0.07, pass: 0, route: 'Earth', replan: '', warnings: [], burn: b.leg, leg: 1, t_final: 1797103772.5 } });
  assert.match(n.el.textContent, /spiral out from Earth/);
  host.gmcp('s1', 'Ship.Nav', { ...NAV, orbit: { course: 'BURNING' }, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, maneuver: 'COURSE to Gateway', phase: 'accel', label: 'Accelerating under thrust', frac: 0.5, eta: 9000, g: 0.07, pass: 0, route: 'Earth', replan: '', warnings: [], burn: BURNS.Luna.leg, leg: 2, t_final: 1797103772.5 } });
  assert.match(n.el.textContent, /via Earth/); assert.doesNotMatch(n.el.textContent, /spiral out/);
  // A server that sends under_way.route_kind: leg 2 of a spiral route reads "spiral out from Earth (clear)".
  host.gmcp('s1', 'Ship.Nav', { ...NAV, orbit: { course: 'BURNING' }, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, maneuver: 'COURSE to Gateway', phase: 'accel', label: 'Accelerating under thrust', frac: 0.5, eta: 9000, g: 0.07, pass: 0, route: 'Earth', route_kind: 'spiral', replan: '', warnings: [], burn: BURNS.Luna.leg, leg: 2, t_final: 1797103772.5 } });
  assert.match(n.el.textContent, /spiral out from Earth \(clear\)/); assert.doesNotMatch(n.el.textContent, /via Earth/);
  // A limb route's leg 2 with the key is still "via Earth".
  host.gmcp('s1', 'Ship.Nav', { ...NAV, orbit: { course: 'BURNING' }, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, maneuver: 'COURSE to Gateway', phase: 'accel', label: 'Accelerating under thrust', frac: 0.5, eta: 9000, g: 0.07, pass: 0, route: 'Earth', route_kind: 'limb', replan: '', warnings: [], burn: BURNS.Luna.leg, leg: 2, t_final: 1797103772.5 } });
  assert.match(n.el.textContent, /via Earth/); assert.doesNotMatch(n.el.textContent, /spiral out/);
  assert.equal(host.errors.length, 0);
});

test('nav: under_way.route_kind is optional (older servers), parsed only from the known values', () => {
  const uw = (x) => M.navOf({ ...NAV, plan: 0, under_way: { target: { id: '4855', name: 'Gateway' }, burn: BURNS.Luna.leg, leg: 2, route: 'Earth', ...x } }).under_way;
  assert.equal(uw({}).route_kind, ''); assert.equal(M.routeKind(uw({})), 'limb');
  assert.equal(M.routeKind(uw({ route: '' })), 'direct');
  for (const k of ['spiral', 'limb', 'polar', 'spin', 'direct']) assert.equal(M.routeKind(uw({ route_kind: k })), k);
  assert.equal(uw({ route_kind: 'warp' }).route_kind, ''); assert.equal(uw({ route_kind: 3 }).route_kind, '');
  assert.equal(M.routeText('Earth', null, 'spiral', 2), 'spiral out from Earth (clear)');
  assert.equal(M.routeText('Earth', null, 'spiral', 1), 'spiral out from Earth');
  assert.equal(M.routeText('Earth', M.legOf(BURNS.SpiralLive.leg)), 'spiral out from Earth');
  assert.equal(M.routeText('Earth', null, 'limb', 2), 'via Earth');
  assert.equal(M.routeText('Earth', null, '', 2), 'via Earth');
});

test('burn: Ship.Nav carries plan.legs and under_way.burn; a burning ship in traffic flies its leg', () => {
  const c = M.catalogOf(SYSTEM);
  const L = BURNS.KMER.leg;
  const n = M.navOf({ ...NAV, plan: { ...PLAN_KMER.plan ?? PLAN_KMER, legs: [L, { ...BURNS.Luna.leg, est: true }] } });
  assert.equal(n.plan.legs.length, 2); assert.equal(n.plan.legs[1].est, true);
  const u = M.navOf({ ...NAV, plan: 0, under_way: { target: { id: '4850', name: 'KMER' }, phase: 'accel', frac: 0.2, eta: 100, g: 1, burn: L, leg: 0 } });
  assert.equal(u.under_way.burn.tbody, '4850'); assert.equal(u.under_way.leg, 0); assert.equal(u.under_way.t_final, null);
  const tr = M.trafficOf({ ...TRAFFIC, vessels: [{ ...TRAFFIC.vessels[0], burning: 1, o: null, parent: null, burn: L }] });
  const t = BURNS.KMER.samples[3].t;
  const p = M.vesselPos(c, tr.vessels[0], t, TRAFFIC.now, undefined, tr);
  const k = M.posOf(c, c.stations.get('4850'), t);
  const want = BURNS.KMER.samples[3], wantK = want.tpos;
  // Relative to its target the ship sits where the game put it (the catalog's KMER is propagated, not replayed).
  const rel = { x: p.x - k.x, y: p.y - k.y }, wrel = { x: want.pos[0] - wantK[0], y: want.pos[1] - wantK[1] };
  assert.ok(Math.hypot(rel.x - wrel.x, rel.y - wrel.y) * M.AU_KM < 1, 'burning ship rides its target');
  // A coasting ship ignores a stray burn record.
  assert.equal(M.trafficOf({ ...TRAFFIC, vessels: [{ ...TRAFFIC.vessels[0], burn: L }] }).vessels[0].burn, null);
});

test('course: a plan draws its legs from ignition; under way the flown leg, and on a limb route leg 1 the arrival at t_final; nothing flyable, none', () => {
  const L = BURNS.KMER.leg, L2 = { ...BURNS.Luna.leg, est: true };
  const plan = M.navOf({ ...NAV, plan: { ...PLAN_KMER, legs: [BURNS.Luna.leg, L2] } });
  const c = M.courseOf(plan, null);
  assert.equal(c.legs.length, 2); assert.equal(c.live, false); assert.equal(c.from, BURNS.Luna.leg.t_start);
  const uw = M.navOf({ ...NAV, plan: 0, under_way: { target: { id: '4513', name: 'Luna' }, phase: 'accel', frac: 0.1, eta: 1, g: 1, burn: L, leg: 1, t_final: 1794710000 } });
  const u = M.courseOf(uw, null);
  assert.equal(u.live, true); assert.equal(u.legs.length, 1); assert.deepEqual(u.then, { id: '4513', t: 1794710000 });
  const leg2 = M.courseOf(M.navOf({ ...NAV, plan: 0, under_way: { target: { id: '4513', name: 'Luna' }, burn: L, leg: 2, t_final: 1794710000 } }), null);
  assert.equal(leg2.then, null);
  assert.equal(M.courseOf(M.navOf({ ...NAV, plan: { ...PLAN_KMER } }), null), null, 'an old server: no legs, the straight line');
  assert.equal(M.courseOf(null, null), null);
});

test('nav: the captured Ship.Nav parses; plans to a body and to a station; console tags; inactive is null', () => {
  const n = M.navOf(NAV);
  assert.equal(n.ship.squawk, 'V-o444');
  assert.equal(n.orbit.body, 'Earth'); assert.equal(n.orbit.body_id, '4506');
  assert.equal(n.contacts.length, 3); assert.equal(n.destinations.length, 14);
  assert.equal(n.plan, null); assert.equal(n.under_way, null);
  assert.deepEqual(n.coast, ['[WARNING] DRIFTING: NO COURSE']);
  assert.ok(n.burn.max > 1.8 && n.burn.min === 0.01);
  const p = M.planOf(PLAN_MARS);
  assert.equal(p.target.id, '4507'); assert.equal(p.confirm, true); assert.equal(p.blocked, false);
  assert.equal(p.warnings.length, 2); assert.deepEqual(p.aim, { x: PLAN_MARS.aim[0], y: PLAN_MARS.aim[1] });
  assert.equal(M.planOf(PLAN_KMER).closing_kms, PLAN_KMER.closing_kms);
  assert.deepEqual(M.tagOf('[WARNING] DRIFTING: NO COURSE'), { tag: 'WARNING', text: 'DRIFTING: NO COURSE' });
  assert.deepEqual(M.tagOf('plain'), { tag: '', text: 'plain' });
  assert.equal(M.navOf({ active: false }), null);
  const s = M.navOf({ active: true, ship: { id: 'x', name: 'n', squawk: 'V-1' }, scrambled: ['[ERROR] CONSOLE SCRAMBLED'] });
  assert.deepEqual(s.scrambled, ['[ERROR] CONSOLE SCRAMBLED']);
});

test('targets: contacts nearest first, then destinations (deduplicated), then bodies (not the star, not the one orbited); filter by callsign or full name', () => {
  const c = M.catalogOf(SYSTEM);
  const n = M.navOf(NAV);
  const rows = M.targetRows(n, c);
  assert.deepEqual(rows.filter((r) => r.group === 'contacts').map((r) => r.name), ['FDRF', 'V-6T15', 'KMER']);
  const dest = rows.filter((r) => r.group === 'destinations').map((r) => r.name);
  assert.ok(!dest.includes('KMER') && !dest.includes('FDRF'), 'each id once');
  assert.equal(dest[0], 'CGTW', 'nearest first');
  const bodies = rows.filter((r) => r.group === 'bodies').map((r) => r.name);
  assert.ok(bodies.includes('Mars') && bodies.includes('Luna'));
  assert.ok(!bodies.includes('Sun') && !bodies.includes('Earth'));
  assert.equal(rows.find((r) => r.name === 'KMER').label, 'Meridian Ring');
  assert.deepEqual(M.targetRows(n, c, 'meridian').map((r) => r.name), ['KMER']);
  assert.deepEqual(M.targetRows(n, c, 'mars').map((r) => r.name), ['Mars']);
  assert.equal(M.clampG(5, 0.01, 1.83), 1.83);
});

test('navName: bodies and stations by name, ships by callsign, never the star, the orbited body, a site, yourself; nothing without a console', () => {
  const c = M.catalogOf(SYSTEM);
  const n = M.navOf(NAV);
  assert.equal(M.navName(c.bodies.get('4507'), n), 'Mars');
  assert.equal(M.navName(c.bodies.get('4503'), n), '');
  assert.equal(M.navName(c.bodies.get('4506'), n), '', 'already orbiting Earth');
  assert.equal(M.navName(c.stations.get('4850'), n), 'Meridian Ring');
  assert.equal(M.navName(c.sites.get('003CE5-A01E6C5406'), n), '');
  const tr = M.trafficOf(PILOT_TRAFFIC);
  assert.equal(M.navName(tr.vessels[0], n), '', 'yourself');
  assert.equal(M.navName(tr.vessels[1], n), 'V-l79q');
  assert.equal(M.navName(c.bodies.get('4507'), null), '');
});

test('projector: the frame centre at the panel centre, the extent at the edge radius, compressed between; zoom and pan', () => {
  const p = M.projector({ x: 0, y: 0 }, 10, 400, 300, 1, { x: 0, y: 0 });
  assert.deepEqual(p({ x: 0, y: 0 }), { x: 200, y: 150 });
  const edge = p({ x: 10, y: 0 });
  assert.ok(Math.abs(edge.x - (200 + 150 - 34)) < 1e-9);
  const mid = p({ x: 1, y: 0 });
  assert.ok(mid.x - 200 > (edge.x - 200) * 0.3, 'inner orbits get more room than linear');
  const up = p({ x: 0, y: 10 });
  assert.ok(up.y < 150, 'north is up');
  const z = M.projector({ x: 0, y: 0 }, 10, 400, 300, 2, { x: 5, y: 0 });
  assert.ok(Math.abs(z({ x: 10, y: 0 }).x - (205 + 2 * 116)) < 1e-9);
});

// ─── the extension in the host ───────────────────────────────────────────────────────────────────────────────

function fake(host) {
  const touches = [], opens = [];
  host.mu.panels.touch = (id, sid) => touches.push([id, sid]);
  host.mu.panels.open = (id, params, o) => opens.push([id, o?.sid]);
  host.mu.ui.css = { ...host.mu.ui.css, cmd: 'sh-cmd', toggle: 'sh-toggle', plate: 'sh-plate', count: 'sh-count', field: 'sh-field', row: 'sh-row', label: 'sh-label', secHead: 'sec-head', secClose: 'sec-close', empty: 'empty', sq: 'sq', dim: 'dim', ok: 'ok', gold: 'gold', hot: 'hot', warn: 'warn' };
  return { touches, opens };
}
async function setup() {
  const host = createHost({ root: ROOT, sessions: [{ id: 's1', worldId: 'w1' }] });
  const f = fake(host);
  await host.load('src/index.ts');
  const mount = (id, sid = 's1') => {
    const el = document.createElement('div');
    document.body.append(el);
    const off = host.panels.get(id).mount(el, { sid, worldId: 'w1', params: {} });
    return { el, off, q: (s) => el.querySelector(s), all: (s) => [...el.querySelectorAll(s)] };
  };
  const cmds = () => host.sends('command').map((s) => s.text);
  return { host, mount, cmds, ...f };
}

test('registration: two panels (map float 60, nav right-top 61, singleton, show auto); manifest declares Space 1 and Ship 1, onGmcp activation, send-commands; settings; everything disposed', async () => {
  const { host } = await setup();
  const pick = (id) => { const { title, defaultPosition, order, singleton, show } = host.panels.get(id); return { title, defaultPosition, order, singleton, show }; };
  assert.deepEqual(pick('navcomp.map'), { title: 'System map', defaultPosition: 'float', order: 60, singleton: true, show: 'auto' });
  assert.deepEqual(pick('navcomp.nav'), { title: 'Navigation', defaultPosition: 'right-top', order: 61, singleton: true, show: 'auto' });
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.muclient.contributes.gmcp.map((g) => g.package), ['Space 1', 'Ship 1']);
  assert.deepEqual(Object.keys(pkg.muclient.contributes.gmcp[0].messages), ['Space.System', 'Space.Traffic', 'Space.Get']);
  assert.deepEqual(pkg.muclient.activation, ['onGmcp:Space', 'onGmcp:Ship']);
  assert.deepEqual(pkg.muclient.capabilities, ['send-commands']);
  assert.deepEqual(pkg.muclient.categories, ['interface']);
  assert.deepEqual(host.settingsSchema.items.map((i) => [i.key, i.default, i.scope]), [['map.territory', true, 'world'], ['map.traffic', true, 'world']]);
  assert.equal(host.errors.length, 0);
  await host.unload();
  assert.deepEqual(host.live(), []);
});

test('schemas: the captured payloads validate; Space.Get is an empty object', () => {
  const schema = (f) => JSON.parse(readFileSync(join(ROOT, 'schema', f), 'utf8'));
  assert.equal(validate(schema('system.json'), SYSTEM), null);
  assert.equal(validate(schema('system.json'), { active: false }), null);
  assert.equal(validate(schema('traffic.json'), TRAFFIC), null);
  assert.equal(validate(schema('nav.json'), NAV), null);
  assert.equal(validate(schema('nav.json'), { ...NAV, plan: PLAN_MARS }), null);
  assert.equal(validate(schema('nav.json'), { active: false }), null);
  assert.equal(validate(schema('empty.json'), {}), null);
  assert.match(validate(schema('traffic.json'), { vessels: [{ id: 'x' }] }), /name|pos/);
});

test('map: waiting until a catalog; mounting asks once with Space.Get; then breadcrumbs, featured frames, IC clock, touched once', async () => {
  const { host, mount, touches } = await setup();
  const m = mount('navcomp.map');
  assert.equal(m.q('[data-testid=nc-empty]').hidden, false);
  assert.equal(m.q('[data-testid=nc-empty]').textContent, 'Waiting for navcomp');
  assert.deepEqual(host.sends('gmcp').map((s) => [s.pkg, s.data]), [['Space.Get', {}]]);
  mount('navcomp.map');
  assert.equal(host.sends('gmcp').length, 1, 'asked once per session');
  host.gmcp('s1', 'Space.System', SYSTEM);
  assert.equal(m.q('[data-testid=nc-empty]').hidden, true);
  const crumbs = m.all('[data-testid=nc-crumb]').map((b) => b.textContent);
  assert.deepEqual(crumbs, ['Sun3◆', 'Earth3◆', 'Mars1◆', 'Saturn']);
  assert.equal(m.q('[data-testid=nc-crumb][aria-current=true]').dataset.id, '4503');
  assert.equal(m.q('[data-testid=nc-mode]').textContent, 'admin · all traffic');
  host.gmcp('s1', 'Space.System', SYSTEM);
  assert.deepEqual(touches, [['navcomp.map', 's1']]);
  assert.equal(host.errors.length, 0);
});

test('map: frames, the In-frame list, detail with facts, territory legend in Sol only, warp buttons', async () => {
  const { host, mount } = await setup();
  host.gmcp('s1', 'Space.System', SYSTEM);
  const m = mount('navcomp.map');
  assert.ok(m.all('[data-testid=nc-faction]').length >= 5, 'legend in Sol');
  m.q('[data-testid=nc-crumb][data-id="4506"]').click();
  assert.equal(m.q('[data-testid=nc-crumb][aria-current=true]').dataset.id, '4506');
  assert.equal(m.q('[data-testid=nc-legend]').hidden, true, 'no territory outside Sol');
  m.q('[data-testid=nc-list]').click();
  const items = m.all('[data-testid=nc-item]').map((b) => b.querySelector('.nm').textContent);
  assert.deepEqual(items, ['Earth', 'Luna', 'Torchship', 'Meridian Ring', 'Driftwater', 'New California']);
  m.all('[data-testid=nc-item]').find((b) => b.dataset.id === '4513').click();
  assert.equal(m.q('[data-testid=nc-detail-name]').textContent, 'Luna');
  const facts = m.all('[data-testid=nc-facts] dt').map((d) => d.textContent);
  assert.deepEqual(facts.slice(0, 5), ['Type', 'Orbits', 'Radius', 'Orbit', 'Ecc.']);
  assert.ok(m.q('[data-testid=nc-enter]'), 'Luna has a frame (Gateway Orbital, Coldlight)');
  assert.equal(m.q('[data-testid=nc-plot]'), null, 'no console: no course to plot');
  m.q('[data-testid=nc-enter]').click();
  assert.deepEqual(m.all('[data-testid=nc-crumb]').slice(0, 3).map((b) => b.dataset.id), ['4503', '4506', '4513']);
  // Territory off.
  m.q('[data-testid=nc-crumb][data-id="4503"]').click();
  m.q('[data-testid=nc-territory]').click();
  assert.equal(m.q('[data-testid=nc-territory]').getAttribute('aria-pressed'), 'false');
  assert.equal(m.q('[data-testid=nc-legend]').hidden, true);
  // Warp.
  const warp = m.all('[data-testid=nc-warp-btn]');
  assert.deepEqual(warp.map((b) => b.textContent), ['1×', '1m/s', '1h/s', '1d/s', '30d/s']);
  assert.equal(m.q('[data-testid=nc-now]').disabled, true);
  warp[3].click();
  assert.equal(m.all('[data-testid=nc-warp-btn]')[3].getAttribute('aria-pressed'), 'true');
  assert.equal(m.q('[data-testid=nc-now]').disabled, false);
  m.q('[data-testid=nc-now]').click();
  assert.equal(m.all('[data-testid=nc-warp-btn]')[0].getAttribute('aria-pressed'), 'true');
  assert.equal(host.errors.length, 0);
});

test('map as a pilot: opens on the ship\'s frame; ship detail; PLOT COURSE on a body sends =nav <name>, PASS on a ship =nav pass', async () => {
  const { host, mount, cmds } = await setup();
  host.gmcp('s1', 'Space.System', PILOT_SYSTEM);
  host.gmcp('s1', 'Space.Traffic', PILOT_TRAFFIC);
  host.gmcp('s1', 'Ship.Nav', NAV);
  const m = mount('navcomp.map');
  assert.equal(m.q('[data-testid=nc-crumb][aria-current=true]').dataset.id, '4506', 'centred on Earth, where the ship is');
  assert.equal(m.q('[data-testid=nc-mode]').textContent, 'pilot · V-o444');
  m.q('[data-testid=nc-goto-ship]').click();
  assert.equal(m.q('[data-testid=nc-detail-name]').textContent, 'V-o444');
  assert.equal(m.q('[data-testid=nc-plot]'), null, 'not yourself');
  m.q('[data-testid=nc-list]').click();
  const ids = m.all('[data-testid=nc-item]').map((b) => b.dataset.id);
  assert.ok(ids.includes('2EB06E-A1A98368D7'), 'contact ship listed');
  m.all('[data-testid=nc-item]').find((b) => b.dataset.id === '2EB06E-A1A98368D7').click();
  m.q('[data-testid=nc-pass]').click();
  m.q('[data-testid=nc-plot]').click();
  m.q('[data-testid=nc-crumb][data-id="4503"]').click();
  m.q('[data-testid=nc-list]').click();
  m.all('[data-testid=nc-item]').find((b) => b.dataset.id === '4507').click();
  m.q('[data-testid=nc-plot]').click();
  assert.deepEqual(cmds(), ['=nav pass V-l79q', '=nav V-l79q', '=nav Mars']);
  assert.equal(host.errors.length, 0);
});

test('nav panel: SIT AT A POWERED PILOT CONSOLE until Ship.Nav; the ship block; no course; burn slider; target picker; touched once', async () => {
  const { host, mount, cmds, touches } = await setup();
  const n = mount('navcomp.nav');
  assert.equal(n.q('[data-testid=nv-empty]').textContent, 'Sit at a powered pilot console');
  host.gmcp('s1', 'Space.System', PILOT_SYSTEM);
  host.gmcp('s1', 'Ship.Nav', NAV);
  assert.equal(n.q('[data-testid=nv-squawk]').textContent, 'V-o444');
  assert.match(n.q('.kv').textContent, /Earth · alt 500 km · 7\.61 km\/s/);
  assert.match(n.q('.kv').textContent, /CLEAR via DRIFTWATER/);
  assert.ok(n.q('[data-testid=nv-no-course]'));
  assert.deepEqual(n.all('[data-testid=nv-coast]').map((l) => l.textContent), ['warningDRIFTING: NO COURSE']);
  // Burn.
  const r = n.q('[data-testid=nv-burn]');
  assert.equal(r.min, '0.01'); assert.equal(Number(r.value), 1);
  assert.equal(n.q('[data-testid=nv-burn-set]').disabled, true, 'unchanged');
  r.value = '1.5'; r.dispatchEvent(new Event('input'));
  assert.match(n.q('[data-testid=nv-burn-value]').textContent, /1\.50/);
  n.q('[data-testid=nv-burn-set]').click();
  // Orbit intents.
  n.q('[data-testid=nv-orbit-high]').click();
  n.q('[data-testid=nv-leave]').click();
  // Targets.
  const tg = n.all('[data-testid=nv-target]');
  assert.equal(tg[0].dataset.id, '4842');
  const filter = n.q('[data-testid=nv-filter]');
  filter.value = 'merid'; filter.dispatchEvent(new Event('input'));
  assert.deepEqual(n.all('[data-testid=nv-target] .nm').map((x) => x.textContent), ['KMER']);
  n.q('[data-testid=nv-target-plot]').click();
  filter.value = 'zzz'; filter.dispatchEvent(new Event('input'));
  assert.equal(n.q('.targets').textContent, 'No matching target');
  assert.deepEqual(cmds(), ['=nav burn 1.50', '=nav orbit high', '=nav leave', '=nav KMER']);
  host.gmcp('s1', 'Ship.Nav', NAV);
  assert.equal(n.q('[data-testid=nv-filter]').value, 'zzz', 'the filter survives a redraw');
  assert.deepEqual(touches.filter(([id]) => id === 'navcomp.nav'), [['navcomp.nav', 's1']]);
  host.gmcp('s1', 'Ship.Nav', { active: false });
  assert.equal(n.q('[data-testid=nv-empty]').textContent, 'Sit at a powered pilot console');
  assert.equal(host.errors.length, 0);
});

test('nav panel: a plotted course with warnings needs EXECUTE ANYWAY (=nav execute confirm); a clean one EXECUTE; CANCEL; a blocked one cannot run; errors as plates; the target row is current', async () => {
  const { host, mount, cmds } = await setup();
  host.gmcp('s1', 'Space.System', PILOT_SYSTEM);
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: PLAN_MARS, coast: [] });
  const n = mount('navcomp.nav');
  assert.equal(n.q('[data-testid=nv-maneuver]').textContent, 'COURSE to Mars -- low orbit, 400km');
  const kv = n.all('.kv')[1].textContent;
  assert.match(kv, /0\.920 AU/); assert.match(kv, /2d 17h/); assert.match(kv, /35\.5%/);
  assert.equal(n.all('[data-testid=nv-warning]').length, 2);
  assert.equal(n.q('[data-testid=nv-execute]'), null);
  n.q('[data-testid=nv-execute-confirm]').click();
  n.q('[data-testid=nv-cancel]').click();
  assert.equal(n.q('[data-testid=nv-target-plot][aria-current=true] .nm').textContent, 'Mars');
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: { ...PLAN_KMER, confirm: 0, warnings: [] } });
  assert.match(n.all('.kv')[1].textContent, /Closing/);
  n.q('[data-testid=nv-execute]').click();
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: { ...PLAN_MARS, blocked: 1, errors: ['[ERROR] INSUFFICIENT PROPELLANT'] } });
  assert.ok(n.q('[data-testid=nv-blocked]'));
  assert.equal(n.q('[data-testid=nv-execute]'), null); assert.equal(n.q('[data-testid=nv-execute-confirm]'), null);
  assert.equal(n.q('[data-testid=nv-error] .tx').textContent, 'INSUFFICIENT PROPELLANT');
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: { lost: true, target: { id: '', name: 'V-zz' } } });
  assert.equal(n.q('[data-testid=nv-lost]').textContent, 'V-zz is no longer on sensors');
  assert.deepEqual(cmds(), ['=nav execute confirm', '=nav cancel', '=nav execute']);
  assert.equal(host.errors.length, 0);
});

test('nav panel: under way shows phase, progress and ETA with ABORT BURN (=nav abort) and hides the planner; combat disables execute; scrambled withholds everything', async () => {
  const { host, mount, cmds } = await setup();
  const UW = { target: { id: '4507', name: 'Mars' }, maneuver: 'COURSE to Mars -- low orbit, 400km', phase: 'accel', label: 'Accelerating under thrust', frac: 0.25, eta: 200000, g: 1, pass: 0, route: '', replan: '', warnings: ['[WARNING] THRUSTERS DAMAGED: 55% CONDITION'], aim: [0, 1.5] };
  host.gmcp('s1', 'Ship.Nav', { ...NAV, orbit: { course: 'BURNING' }, under_way: UW });
  const n = mount('navcomp.nav');
  assert.equal(n.q('[data-testid=nv-progress]').getAttribute('aria-valuenow'), '25');
  assert.match(n.all('.kv')[1].textContent, /Accelerating under thrust/);
  assert.equal(n.q('[data-testid=nv-burn]'), null); assert.equal(n.q('[data-testid=nv-filter]'), null);
  n.q('[data-testid=nv-abort]').click();
  host.gmcp('s1', 'Ship.Nav', { ...NAV, combat: 1, plan: PLAN_KMER });
  assert.ok(n.q('[data-testid=nv-combat]'));
  assert.equal(n.q('[data-testid=nv-execute-confirm]').disabled, true);
  host.gmcp('s1', 'Ship.Nav', { active: true, ship: { id: 'x', name: 'altair', squawk: 'V-o444' }, scrambled: ['[ERROR] NAVCOMP SCRAMBLED'] });
  assert.equal(n.q('[data-testid=nv-burn]'), null);
  assert.equal(n.q('[data-testid=nv-scrambled] .tx').textContent, 'NAVCOMP SCRAMBLED');
  assert.deepEqual(cmds(), ['=nav abort']);
  assert.equal(host.errors.length, 0);
});

test('nav → map: the ⌕ on the plan opens the map and selects the target; selected later when the map was closed', async () => {
  const { host, mount, opens } = await setup();
  host.gmcp('s1', 'Space.System', PILOT_SYSTEM);
  host.gmcp('s1', 'Space.Traffic', PILOT_TRAFFIC);
  host.gmcp('s1', 'Ship.Nav', { ...NAV, plan: PLAN_MARS });
  const n = mount('navcomp.nav');
  n.q('[data-testid=nv-show-target]').click();
  assert.deepEqual(opens, [['navcomp.map', 's1']]);
  const m = mount('navcomp.map');
  assert.equal(m.q('[data-testid=nc-detail-name]').textContent, 'Mars');
  assert.equal(m.q('[data-testid=nc-crumb][aria-current=true]').dataset.id, '4507', 'Mars has a frame');
  n.q('[data-testid=nv-show-ship]').click();
  assert.equal(m.q('[data-testid=nc-detail-name]').textContent, 'V-o444');
  assert.equal(host.errors.length, 0);
});

test('session end: state goes; a remounted panel waits again', async () => {
  const { host, mount } = await setup();
  host.gmcp('s1', 'Space.System', SYSTEM);
  host.gmcp('s1', 'Space.System', { active: false });
  const m = mount('navcomp.map');
  assert.equal(m.q('[data-testid=nc-empty]').hidden, false);
  m.off();
  assert.equal(m.el.children.length, 0);
  assert.equal(host.errors.length, 0);
});
