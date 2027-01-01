// The rules of Slipstream Rivals: the canyon, how a ship flies, what hurts it,
// guns, bumps, points, and how a bot decides. No drawing and no network in here,
// so every browser runs the same rules, and a test can play a thousand races.
//
// Where a ship is along the canyon is the pace line plus its own `off`: ahead of
// the pack (boosting) or behind it (after a crash). Only `off` and `x` are sent.

export const W = 360, ROW = 22, R = 9;      // the canyon's width, the length of one slice, a ship's radius
export const RUNUP = 690;                   // the straight before the canyon: the 3 second countdown
export const V0 = 230, GROW = 36;           // the speed at the start, and after how many seconds it has doubled
export const STEER = 520, DRAG = 900, ACC = STEER / 0.15;   // sideways: keys, a finger, and 150 ms to get there
export const AHEAD = 330, STORM = -230, LAST = -320;        // as far ahead as anyone gets; where the storm begins; as far behind
export const BOOST = 0.55, BURN = 0.62;     // this much faster, and how much of the tank goes each second
export const GUN = { every: 0.2, speed: 640, range: 380, harm: 3, wide: 12, heat: 0.085, cool: 0.30 };
export const COMBO_MAX = 6, DRAFT_MAX = 2.5, GRAZE = 16, SHAVE = 1.3, LINE = 14, DRAFT = 200;
export const FINISH = 4;                    // how many seconds the bots fly on when the last player is out
export const LEAD = 2, HIT = 4, DOWN = 150, MEND = 30; // in front: double points. A bolt that lands, a rival taken out, and the hull that gives back

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mix = (a, b, t) => a + (b - a) * t;

/** Time follows from distance, so every browser builds the same canyon and the same speed from the seed alone. */
export const timeAt = (d) => d <= 0 ? 0 : Math.sqrt(GROW * GROW + 2 * GROW * d / V0) - GROW;
export const speedAt = (d) => V0 * (1 + timeAt(d) / GROW);

export function random(seed) {
  return () => {
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// ───────────── the canyon ─────────────
/** row(k): the slice at distance k * ROW, as {cx, hw, post}. A post is a rock in the ice: {d, x, r}. */
export function canyon(seed) {
  const rnd = random(seed), rows = []; let gen = Math.floor(rnd() * 500), next = 46, side = 1;
  function add() {
    const k = rows.length, prev = rows[k - 1], t = timeAt(k * ROW - 400), hard = Math.min(1, t / 50);
    const hw = Math.max(39, mix(82, 39, hard)) + Math.sin(t * 0.7) * 6;
    gen++;
    // The middle sweeps from side to side: a canyon that comes back to the
    // middle could be survived by never touching the controls.
    const reach = Math.max(0, W / 2 - hw - 10), to = W / 2 + Math.sin(gen * 0.038) * reach * 0.86 + Math.sin(gen * 0.0111 + 2.1) * reach * 0.14;
    const cx = clamp(prev ? prev.cx + (to - prev.cx) * 0.09 + (rnd() * 2 - 1) * (2 + 5 * hard) : W / 2, hw + 8, W - hw - 8);
    const row = { cx, hw, post: null };
    // a rock in the way, never one that leaves no room to pass
    if (k >= next) {
      const r = mix(11, 9, hard) + rnd() * 3; side = rnd() < 0.7 ? -side : side;
      const o = side * Math.min(hw - r * 0.5, hw * (0.12 + 0.5 * rnd())), room = hw + Math.abs(o) - r;
      if (room > R * 2 + 16) { row.post = { d: k * ROW, x: cx + o, r }; }
      next = k + Math.round(speedAt(k * ROW) * mix(1.9, 0.95, hard) * (0.75 + rnd() * 0.5) / ROW);
    }
    rows.push(row);
  }
  const row = (k) => { if (k < 0) k = 0; while (rows.length <= k) add(); return rows[k]; };
  return { rows, row,
    /** How much room is left at x, for something r wide at d: to the nearest wall, and which way is out. Negative: inside the rock. */
    room(x, d, r = R) {
      // The walls run straight from slice to slice, just as they are drawn: look at both ends, the middle, and every corner between.
      let lo = 0, hi = W; const at = (q) => { const k = Math.max(0, q / ROW), i = Math.floor(k), t = k - i, a = row(i), b = t ? row(i + 1) : a; lo = Math.max(lo, mix(a.cx - a.hw, b.cx - b.hw, t) + r); hi = Math.min(hi, mix(a.cx + a.hw, b.cx + b.hw, t) - r); };
      at(d - r); at(d); at(d + r); for (let i = Math.ceil((d - r) / ROW); i * ROW < d + r; i++) at(i * ROW);
      return { clear: Math.min(x - lo, hi - x), lo, hi: Math.max(lo, hi) };
    },
    /** The rock something at x, d touches, or null. */
    hitPost(x, d, r = R) { const b = Math.ceil((d + 24) / ROW); for (let i = Math.max(0, Math.floor((d - 24) / ROW)); i <= b; i++) { const p = row(i).post; if (p && (p.x - x) ** 2 + (p.d - d) ** 2 < (p.r + r - 2) ** 2) return p; } return null; },
  };
}

// ───────────── a ship ─────────────
export const ship = (o) => ({ x: W / 2, vx: 0, d: 0, off: 0, hull: 100, tank: 0.35, on: false, gun: false, combo: 1, top: 1, score: 0, grazes: 0, lined: false, lead: false, shield: 0, stun: 0, slow: 0, v: 0, side: 0, grazing: false, heat: 0, hot: false, shaved: 0, wallSide: 0, ...o });

/** One step of flying. `want` is the sideways speed asked for, `go` asks for the boost. Says what it ran into: null, "wall" or "post". */
export function fly(s, want, go, cy, dt) {
  const v = speedAt(s.d); let hit = null;
  s.shield = Math.max(0, s.shield - dt); s.stun = Math.max(0, s.stun - dt); s.slow = Math.max(0, s.slow - dt);
  // the boost: starts with some in the tank, runs until you let go or it is empty
  s.on = !!go && s.d > 0 && (s.on ? s.tank > 0 : s.tank > 0.12) && s.slow <= 0;
  s.tank = s.on ? Math.max(0, s.tank - BURN * dt) : Math.min(1, s.tank + 0.035 * dt);
  // After a knock the ship doesn't answer for a moment: that is what makes a bump count.
  const a = (s.stun > 0 ? 0.22 : 1) * ACC * dt; s.vx += clamp(want - s.vx, -a, a); s.x += s.vx * dt;
  // The pack pulls everyone back together, a little.
  let f = (s.on ? BOOST : 0) - (s.slow > 0 ? 0.34 : 0); if (!s.on) f -= s.off > 0 ? 0.05 * s.off / AHEAD : 0.07 * s.off / -LAST;
  const was = s.off; s.off = clamp(s.off + f * v * dt, LAST, AHEAD); s.d += v * dt + s.off - was;
  const w = cy.room(s.x, s.d);
  if (s.d < 0 || s.shield > 0) { s.x = clamp(s.x, Math.min(w.lo + 1, w.hi), Math.max(w.hi - 1, w.lo)); return null; }   // the run-up, or just hit: the wall holds you
  if (s.off < STORM) s.hull -= 11 * dt;
  if (w.clear <= 0) {
    hit = "wall"; const into = s.x < (w.lo + w.hi) / 2 ? 1 : -1;
    s.hull -= 8 + v * 0.014; s.vx = into * 250; s.x = clamp(s.x, w.lo + 1, Math.max(w.lo + 1, w.hi - 1));
  } else {
    const p = cy.hitPost(s.x, s.d); if (!p) return null;
    hit = "post"; const out = s.x < p.x ? -1 : 1, free = out < 0 ? p.x - p.r - w.lo : w.hi - p.x - p.r, way = free > 4 ? out : -out;
    s.hull -= 10 + v * 0.016; s.vx = way * 330;
  }
  s.shield = 0.75; s.stun = 0.16; s.slow = 0.55; s.on = false; s.combo = 1;
  return hit;
}

/** Points and the tank: shave a wall, or sit in a rival's slipstream. `others` are the ships still flying. */
export function earn(s, others, cy, dt) {
  if (s.d < 0) { s.lined = s.lead = s.grazing = false; return; }
  const w = cy.room(s.x, s.d), near = s.shield > 0 ? 0 : clamp(1 - w.clear / GRAZE, 0, 1);
  s.side = s.x < (w.lo + w.hi) / 2 ? -1 : 1;
  // One wall pays for a moment, then you have to leave it, or cross to the other one.
  if (near && s.side !== s.wallSide) { s.wallSide = s.side; s.shaved = 0; } s.shaved = near ? s.shaved + dt : Math.max(0, s.shaved - dt * 1.2);
  s.grazing = near > 0 && s.shaved < SHAVE;
  s.lined = others.some((o) => o.d > s.d + 12 && o.d < s.d + DRAFT && Math.abs(o.x - s.x) < LINE); s.lead = others.length > 0 && others.every((o) => o.d < s.d);
  if (s.grazing) { s.combo = Math.min(COMBO_MAX, s.combo + 0.45 * dt * (1 + near)); s.tank = Math.min(1, s.tank + 0.26 * dt * (1 + near)); }
  else if (s.lined && s.combo < DRAFT_MAX) s.combo = Math.min(DRAFT_MAX, s.combo + 0.30 * dt);
  else s.combo = Math.max(1, s.combo - 0.55 * dt);
  if (s.lined && !s.on) s.tank = Math.min(1, s.tank + 0.34 * dt);
  s.top = Math.max(s.top, s.combo);
  s.score += speedAt(s.d) * dt * 0.06 * s.combo * (s.lead ? LEAD : 1);
}

// ───────────── ships that touch ─────────────
export const touching = (a, b) => Math.abs(a.x - b.x) < R * 2 - 1 && Math.abs(a.d - b.d) < R * 2 + 3;
/** How hard each is thrown sideways. A ship on its boost weighs more. Both browsers can work this out, and get the same. */
export function knock(a, b) {
  const s = a.x < b.x ? -1 : 1, close = Math.max(0, -(a.vx - b.vx) * s), j = 115 + Math.min(420, close) * 0.5, wa = a.on ? 1.8 : 1, wb = b.on ? 1.8 : 1;
  return [s * clamp(j * 2 * wb / (wa + wb), 70, 360), -s * clamp(j * 2 * wa / (wa + wb), 70, 360)];
}
export function shove(s, push) { s.vx = push; s.stun = Math.max(s.stun, 0.24); if (s.d > 0 && s.shield <= 0) s.hull -= 0.5 + Math.abs(push) * 0.004; }

// ───────────── guns ─────────────
/** One step of one bolt. Says "gone" when its way is over, "rock" when it hit some. */
export function shoot(b, cy, dt) {
  const go = (GUN.speed + speedAt(b.d)) * dt; b.was = b.d; b.d += go; b.left -= GUN.speed * dt;
  if (b.left <= 0) return "gone";
  const w = cy.row(Math.round(b.d / ROW)); return b.d > 0 && (Math.abs(b.x - w.cx) > w.hw || cy.hitPost(b.x, b.d, 3)) ? "rock" : "";
}
/** May this ship fire now? Firing heats the guns; too hot, and they rest until they are cool. */
export function trigger(s, pressed, dt) { s.heat = Math.max(0, s.heat - GUN.cool * dt); if (s.heat >= 1) s.hot = true; if (s.hot && s.heat < 0.35) s.hot = false; s.gun = pressed && !s.hot; if (s.gun) s.heat = Math.min(1, s.heat + (GUN.heat / GUN.every + GUN.cool) * dt); return s.gun; }
export const bolt = (s) => ({ x: s.x, d: s.d + 14, was: s.d, left: GUN.range });
/** Did it pass through this ship in its last step? `moved` is how far the ship itself went meanwhile. */
export const struck = (b, s, moved = 0) => Math.abs(b.x - s.x) < GUN.wide && b.was <= s.d - moved + R && b.d >= s.d - R;

// ───────────── bots ─────────────
/**
 * What a bot wants to do: {want, go, gun}. skill from 0 to 1: how soon it reacts, how well it aims, how close it dares.
 * It sees what a player sees: the canyon a second ahead, and where the others are drawn.
 */
export function think(s, others, cy, skill, dt, rnd = Math.random) {
  const m = s.mind || (s.mind = { t: 0, to: s.x, aim: 0, dodge: 0, way: 1, gun: false, go: false, err: 0, hold: 0, rest: 0, shave: 0, edge: 1, ram: 1 + rnd() * 3, mood: rnd() });
  if (s.d < -130) return { want: 0, go: false, gun: false };      // side by side on the straight
  const v = speedAt(s.d); m.t -= dt; m.dodge -= dt; m.hold -= dt; m.ram -= dt; m.rest -= dt;
  if (m.t <= 0) {
    m.t = mix(0.22, 0.10, skill) * (0.8 + rnd() * 0.4); m.err += ((rnd() * 2 - 1) * mix(52, 8, Math.sqrt(skill)) - m.err) * 0.25;
    let prey = null, hunter = null, beside = null;
    for (const o of others) { const a = o.d - s.d; if (a > 24 && a < GUN.range && (!prey || a < prey.d - s.d)) prey = o; if (a < -24 && a > -GUN.range && o.gun && Math.abs(o.x - s.x) < 20) hunter = o; if (Math.abs(a) < 34 && Math.abs(o.x - s.x) < 90) beside = o; }
    if (hunter && m.dodge <= 0 && rnd() < mix(0.25, 0.8, skill)) { m.dodge = 0.35 + rnd() * 0.5; m.way = rnd() < 0.5 ? -1 : 1; }
    const here = cy.row(Math.round((s.d + v * 0.2) / ROW));
    let goal = here.cx + Math.sin(s.d * 0.0052 + m.mood * 6) * here.hw * 0.7;
    if (m.shave > 0) goal = here.cx + m.edge * (here.hw - R - 10 + 4 * skill); m.shave -= m.t; if (m.shave < -mix(6, 0.8, skill)) { m.shave = 0.7 + rnd() * 0.6; m.edge = -m.edge; }
    if (prey && m.shave <= 0) goal = prey.x; if (beside) {   // lean on it now and then, and give it room the rest of the time
      if (m.ram < 0) goal = beside.x + Math.sign(beside.x - s.x) * 14; else goal = s.x + Math.sign(s.x - beside.x || 1) * 30;
      if (m.ram < -0.6) m.ram = mix(9, 4, skill) * (0.6 + rnd() * 0.8);
    } if (m.dodge > 0) goal = s.x + m.way * 46;
    // of a few ways to go, the one that stays clear of the rock and comes closest to the goal
    let best = Infinity, to = s.x;
    for (let u = -4; u <= 4; u++) {
      const a = cy.row(Math.round((s.d + v * 0.34) / ROW)), x = a.cx + u / 4 * Math.max(4, a.hw - R - 3); let cost = Math.abs(x - goal) * 0.5;
      for (const t of [0.08, 0.17, 0.27, 0.38, 0.52, 0.68]) {
        const d = s.d + v * t, c = cy.row(Math.round(d / ROW)), at = s.x + clamp(x - s.x, -430 * t, 430 * t) + (t > 0.34 ? (c.cx - a.cx) * 0.8 : 0), clear = c.hw - Math.abs(at - c.cx) - R, p = cy.hitPost(at, d, R + mix(3, 8, skill));
        if (clear < 9) cost += (9 - clear) * mix(5, 16, skill) * (1 - t); if (p) cost += mix(130, 420, skill) * (1 - t * 0.8);
      }
      if (cost < best) { best = cost; to = x; }
    }
    m.to = to + m.err; const lined = prey && Math.abs(prey.x - s.x) < 15;
    // bursts, with a pause after each
    if (lined && m.rest <= 0 && s.d > 300) { m.hold = 0.3 + rnd() * 0.5; m.rest = m.hold + mix(4.5, 0.5, skill) * (0.6 + rnd() * 0.8); }
    m.gun = m.hold > 0;
    m.go = s.on ? s.tank > 0.04 && s.off < AHEAD - 20 : s.off < STORM + 50 || s.tank > mix(1.05, 0.5, Math.min(1, skill * 1.5)) && (s.off < 120 || rnd() < 0.05);
  }
  const gap = m.to - s.x; return { want: Math.sign(gap) * Math.min(560, Math.abs(gap) * 11, Math.sqrt(1.4 * ACC * Math.abs(gap))), go: m.go, gun: m.gun };
}
