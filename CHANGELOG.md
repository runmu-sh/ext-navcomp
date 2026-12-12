# Changelog

## 0.2.3

- **Orbit changes match the game again.** Torchship now turns an orbit change (`nav orbit`, `nav orbit high/low`, `nav <body>` round the body you already orbit) at the circular rate of the height reached, starting from the ship's own rate, so the speed no longer jumps at ignition or snaps at arrival. The map draws and flies these burns with the same formula (`spinPath`, ported from `$space:_spin_path`), to well under a metre on a live leg. When the map cannot give the body's μ it falls back to the old constant-rate turn.
- **Route row after a spiral.** On leg 2 of a spiral departure the Navigation panel's Route row reads `spiral out from Earth (clear)` instead of `via Earth`, from the new `under_way.route_kind`.
- Server contract, additive: `Ship.Nav` `under_way.route_kind` (`spiral`, `limb`, `polar`, `spin` or `direct`). A server without it reads as before.

## 0.2.2

- **Rendezvous in orbit follow the orbit.** Torchship now flies a rendezvous with a ship or station that orbits the same body as you round that body: the ship keeps circling while it climbs or drops to the target's orbit and catches it up, instead of cutting straight across (which ran through the planet or took days). The map draws and flies these burns the same way, so the course winds round the planet, several times on a slow burn, and ends on the target. It matches `$space:_burn_state` to well under a metre on live legs. A burning ship on such a leg is shown in that body's frame. Other burns are unchanged.
- Server contract, additive: a leg's `polar` map (`body` as an id, the rest numbers, `u` a pair). Legs without it, or with `0`, are straight as before. A counter-orbiting rendezvous (a station going round the other way) carries `retro: 1`; the client draws it from the same formulas and samples it by its whole turning, since the ship reverses round the body.
- **Spiral departures.** At low burn settings Torchship can now leave an orbit on a long spiral: the drive pushes roughly prograde and the ship winds outward round the planet, over many turns at 0.01 G, until it is nearly free of its pull, and then flies an ordinary leg to the target. The map draws and flies the climb exactly as the game does (to well under a metre on a live burn), sampled by the angle it turns so a slow spiral of many turns stays smooth, with a `clear` mark where it hands over. The estimated second leg runs on from there, dotted. The Navigation panel's Route row reads `spiral out from Earth`, in the plan and on the climb.
- Server contract, additive: a leg's `spiral` map (`body` as an id; `rs th0 dir v0 mu at tn ecc drd dw tb`, optional `peak`), leg 1 of a two-leg route; leg 2 comes as the plan's second leg (`est`). Legs without it, or with `0`, are drawn as before.

## 0.2.1

- **Orbit changes follow the orbit.** Torchship now flies `nav orbit`, `nav orbit high/low` and `nav <body>` round the body you already orbit so that the ship keeps circling while it climbs or drops (before, it held its bearing and fell far behind). The map draws and flies these burns the same way: the course curves round the planet instead of running straight out, and the ship stays on it. Other burns are unchanged.
- Server contract, additive: a leg's `spin` (rad per real s). Legs without it keep a fixed axis.

## 0.2.0

- **Real flight paths.** Courses are drawn along the path the game flies: Torchship's turn-and-burn profile is ported to `src/burn.ts`, and it matches `$space:_burn_state` to within 10 m on live legs. The line rides the target and is shown relative to the frame you are viewing. A plotted course is dashed, the flown part solid; there is a flip tick, a limb waypoint, an aim crosshair with an ETA, and the target's arrival position. A limb route's leg 2 is dotted. A blocked plan is red.
- **Burning ships fly their legs.** Burning ships are positioned on the map by their burn leg rather than straight-line extrapolation, so they stay right under time warp. An admin sees every burning ship's path. A burning ship is shown in its target's local frame (Earth for Luna or a station on Earth) while it is near it.
- Server contract, additive: `Ship.Nav` `plan.legs`, `under_way.burn`, `under_way.leg`, `under_way.t_final`, and `Space.Traffic` `vessels[].burn`. Without them the straight line is still drawn.

## 0.1.0

- First version, for Torchship (`Space 1`, `Ship 1`).
- **System map.** The solar system propagated live from Kepler elements, one frame at a time, with breadcrumbs, pan and zoom, and a time warp up to 30 days per second. Shows faction territory with a legend, charted stations, landing sites and ships (yours highlighted, burning ships with a trail), and draws your plotted course. A click opens the facts, and Plot course / Pass send `=nav`. Admins always see the whole system and every ship. A seated pilot sees the public catalog, their own ship and their contacts.
- **Navigation.** A panel for the pilot console: ship and orbit, the flight plan with its error and warning plates, Execute / Execute anyway / Cancel, the burn under way with Abort, a burn slider, orbit and leave buttons, and a filterable list of contacts, destinations and bodies. Every button sends the real `=nav` command.
- Settings `map.territory` and `map.traffic`.
