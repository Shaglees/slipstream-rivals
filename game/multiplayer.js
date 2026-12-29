// multiplayer.js: rooms for small games. One file, no dependencies. Copy it into your game.
// On the live site it talks to the room server on the game's own address, for players who are signed in.
// On your own computer (localhost) it runs the same room rules in a SharedWorker, so two tabs can play each other.

export const LIMITS = { sendMs: 100, moveMs: 60, perSec: 15, things: 64, burst: 45, bytes: 4096, fullBytes: 32768, holdMs: 30000, fillMs: 5000, voteMs: 5000, seats: 8, rooms: 400, dayMsgs: 400000, dayMine: 60000, newRooms: 12, resultMs: 10000, againMs: 3000, picBytes: 120000, picMs: 1500 };

// ───────────── Room rules (shared by the live room server and the local test mode) ─────────────
const A = "Brave Calm Clever Cosmic Dizzy Eager Fancy Gentle Happy Jolly Lucky Mighty Neon Nimble Polite Quick Quiet Rapid Shiny Silly Snappy Sunny Swift Witty".split(" ");
const B = "Badger Bat Beaver Bison Camel Crab Crane Dingo Falcon Ferret Fox Gecko Heron Koala Lemur Lynx Moose Newt Otter Panda Puffin Raven Seal Tapir Tiger Walrus Wombat Yak".split(" ");
const CODE = "BCDFGHJKLMNPQRSTVWXZ23456789";
const rnd = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const code = (n) => Array.from({ length: n }, () => CODE[rnd(CODE.length)]).join("");
const int = (v, lo, hi, d) => (Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** Numbers, true/false, null, lists and objects of those, and player ids. No other text. Names of keys and events are the one place where letters get through: a game must never show them. */
const KEY = /^[A-Za-z0-9_]{1,16}$/, ID = /^([BCDFGHJKLMNPQRSTVWXZ23456789]{6}|bot[0-9]?)$/;
export function clean(v, depth = 0) {
  if (v === null || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (typeof v === "string") return ID.test(v);
  if (depth > 5 || typeof v !== "object") return false;
  if (Array.isArray(v)) return v.every((x) => clean(x, depth + 1));
  for (const k in v) if (!KEY.test(k) || k === "__proto__" || !clean(v[k], depth + 1)) return false;
  return true;
}
const okEvent = (e) => Array.isArray(e) && e.length <= 3 && typeof e[0] === "string" && KEY.test(e[0]) && clean(e[1]) && (e[2] === undefined || e[2] === "host" || ID.test(e[2]));

/**
 * All rooms of one game. `io` is how it reaches the outside:
 *   send(conn, string), close(conn, code, why), tag(conn, {r, id}), save(code, room|null), wake(ms), report(record), now()
 * The live server adds: hello(conn, m) to check who it is, picture(room, seat, m) to have a drawing judged, changed(room), left(room, seat),
 * and store(key, value|null) with load(key) for the last drawings.
 */
export class Desk {
  constructor(io, rooms = []) { this.io = io; this.rooms = new Map(rooms.map((r) => [r.code, r])); this.conns = new Map(); this.by = new Map(); this.made = new Map(); this.day = { d: 0, n: 0 }; this.rate = new Map(); this.mine = new Map(); this.mem = new Map(); this.stats = { in: 0, out: 0, bytesIn: 0, bytesOut: 0, refused: 0 }; }
  /** Puts back a connection that outlived a sleep of the server. */
  attach(conn, tag) { if (tag && this.rooms.has(tag.r)) { this.conns.set(conn, tag); const s = this.rooms.get(tag.r).seats.find((x) => x.id === tag.id); if (s && tag.hid) s.hid = true; if (!this.by.has(tag.r)) this.by.set(tag.r, new Map()); this.by.get(tag.r).set(conn, tag); } }
  detach(conn) { const t = this.conns.get(conn); this.conns.delete(conn); this.rate.delete(conn); if (t && this.by.has(t.r)) this.by.get(t.r).delete(conn); return t; }
  /** After a restart: seats whose line didn't survive start their 30 seconds now. */
  settle() { for (const r of this.rooms.values()) { const up = new Set([...this.in(r)].map(([, t]) => t.id)); let hit = false; for (const s of r.seats) if (!s.away && !up.has(s.id)) { s.away = this.io.now(); hit = true; } if (hit) { this.fixHost(r); this.sync(r); } } this.plan(); }
  /** Each game has its own daily allowance, so one game can't use up everyone's, and so has each player in it. */
  spend(who) { const d = Math.floor(this.io.now() / 864e5); if (this.day.d !== d) { this.day = { d, n: 0 }; this.mine.clear(); } if (who) { const n = (this.mine.get(who) || 0) + 1; this.mine.set(who, n); if (n > LIMITS.dayMine) return false; } return ++this.day.n <= LIMITS.dayMsgs; }
  store(k, v) { if (this.io.store) this.io.store(k, v); else if (v === null) this.mem.delete(k); else this.mem.set(k, v); }
  load(k) { return this.io.load ? this.io.load(k) : this.mem.get(k); }

  tell(conn, msg) { const s = typeof msg === "string" ? msg : JSON.stringify(msg); this.stats.out++; this.stats.bytesOut += s.length; this.io.send(conn, s); }
  *in(room) { yield* [...(this.by.get(room.code) || [])]; }
  view(room) { return { code: room.code, host: room.host, open: room.open, started: room.started, over: !!room.over, match: room.match, startIn: room.startAt ? Math.max(0, room.startAt - this.io.now()) : null, need: room.min, size: room.size, seats: room.seats.map((s) => ({ id: s.id, n: s.n, name: s.name, away: !!s.away })) }; }
  sync(room) { const s = JSON.stringify({ t: "seats", ...this.view(room) }); for (const [c] of this.in(room)) this.tell(c, s); this.io.save(room.code, room); this.io.changed && this.io.changed(room); this.plan(); }
  plan() { let t = Infinity; for (const r of this.rooms.values()) { if (r.startAt) t = Math.min(t, r.startAt); if (r.voteAt) t = Math.min(t, r.voteAt); for (const s of r.seats) if (s.away) t = Math.min(t, s.away + LIMITS.holdMs); } if (t < Infinity) this.io.wake(t); }

  /** The queue: the fullest open room of the same shape, else a new one. */
  find(h) {
    let best = null;
    for (const r of this.rooms.values()) {
      if (!r.open || r.over || r.size !== h.size || r.min !== h.min || r.late !== h.late || r.seats.length >= r.size) continue;
      if (r.started && !r.late) continue;
      if (!r.seats.some((s) => !s.away)) continue;
      if (!best || r.seats.length > best.seats.length || (r.seats.length === best.seats.length && r.made < best.made)) best = r;
    }
    return best;
  }

  hello(conn, m, who = "") {
    const now = this.io.now(), busy = () => { this.tell(conn, { t: "no", why: "busy" }); this.io.close(conn, 4003, "busy"); return "busy"; }; if (!this.spend(who)) return busy();
    const want = typeof m.code === "string" ? m.code.toUpperCase() : "";
    // A key gets its seat back. An account has one seat: a second tab takes it over, or gives it up for the room it was invited to.
    const shut = (r) => !r ? "gone" : r.seats.length >= r.size ? "full" : r.started && !r.late ? "started" : "";
    for (const r of [...this.rooms.values()]) for (const s of [...r.seats]) {
      if (who ? s.p !== who : typeof m.key !== "string" || s.key !== m.key) continue;
      if (who && want && want !== r.code && s.key !== m.key && !shut(this.rooms.get(want))) { for (const [c, t] of this.in(r)) if (t.id === s.id) { this.detach(c); this.io.tag(c, null); this.io.close(c, 4001, "opened elsewhere"); } this.gone(r, s); continue; }
      return this.seat(conn, r, s, true);
    }
    const h = { size: int(m.size, 2, LIMITS.seats, 4), late: m.late !== false };
    h.min = int(m.min, 1, h.size, h.late ? 1 : 2);
    let r;
    if (want) {
      r = this.rooms.get(want);
      const why = shut(r);
      if (why) { this.tell(conn, { t: "no", why }); this.io.close(conn, 4004, why); return why; }
    } else r = m.private ? null : this.find(h);
    if (!r) {
      const mk = this.made.get(who) || { at: now, n: 0 }; if (now - mk.at > 60000) Object.assign(mk, { at: now, n: 0 }); if (this.made.size > 2000) this.made.clear(); this.made.set(who, mk);
      if (this.rooms.size >= LIMITS.rooms || ++mk.n > LIMITS.newRooms) return busy();
      let c; do c = code(6); while (this.rooms.has(c));
      r = { code: c, ...h, open: !m.private, started: false, startAt: 0, host: "", made: now, match: 1, began: 0, voteAt: 0, votes: {}, peak: 0, drops: 0, back: 0, over: false, seats: [] };
      this.rooms.set(c, r);
    }
    let n = 0; while (r.seats.some((s) => s.n === n)) n++;
    let name; do name = `${A[rnd(A.length)]} ${B[rnd(B.length)]}`; while (r.seats.some((s) => s.name === name));
    const s = { id: code(6), n, name, key: code(20), p: who, away: 0, hid: false, at: now };
    r.seats.push(s); r.peak = Math.max(r.peak, r.seats.length);
    this.seat(conn, r, s, false);
  }

  seat(conn, r, s, back) {
    for (const [c, t] of this.in(r)) if (t.id === s.id) { this.detach(c); this.io.tag(c, null); this.io.close(c, 4001, "opened elsewhere"); }
    if (back) { s.away = 0; r.back++; }
    const tag = { r: r.code, id: s.id }; this.attach(conn, tag); this.io.tag(conn, tag);
    const h0 = r.host; s.hid = false; this.fixHost(r); if (h0 !== r.host) r.from = h0; // hidden till now, and the only one who knows how the game stands
    this.tell(conn, { t: "you", id: s.id, key: s.key, back });
    if (!r.started) { const here = r.seats.filter((x) => !x.away).length; if (here >= r.size || (r.late && here >= r.min)) this.start(r); else if (here >= r.min && !r.startAt) r.startAt = this.io.now() + LIMITS.fillMs; }
    this.sync(r);
    // The browsers hold the game's state, not this server: ask everyone for it.
    for (const [c, t] of this.in(r)) if (t.id !== s.id) this.tell(c, { t: "want", to: s.id });
    // Everyone's last drawing, and your own back after a reload.
    for (const x of r.seats) if (x.pic && (back || x.id !== s.id)) { const d = this.load("d:" + x.id); if (d) this.tell(conn, { t: "pic", f: x.id, ...d }); }
    if (r.over && r.result) this.tell(conn, { t: "end", ...r.result }); // it came while this line was down
  }
  start(r) { r.started = true; r.startAt = 0; r.began = this.io.now(); }

  message(conn, raw) {
    this.stats.in++; this.stats.bytesIn += raw.length;
    const now = this.io.now(), tag = this.conns.get(conn), r = tag && this.rooms.get(tag.r), s = r && r.seats.find((x) => x.id === tag.id), who = (s && s.p) || conn; // by account where there is one, so that a new line is no fresh start
    if (this.rate.size > 5000) for (const [k, v] of this.rate) if (now - v.at > 60000) this.rate.delete(k);
    let b = this.rate.get(who); if (!b) this.rate.set(who, (b = { n: LIMITS.burst, at: now, bad: 0 }));
    b.n = Math.min(LIMITS.burst, b.n + ((now - b.at) * LIMITS.perSec) / 1000); b.at = now;
    if (b.n < 1) { this.stats.refused++; if (++b.bad > 200) { b.bad = 0; this.io.close(conn, 4008, "too many messages"); } return; } b.n--;
    if (!this.spend(s && s.p)) { this.tell(conn, { t: "no", why: "busy" }); return this.io.close(conn, 4003, "busy"); }
    const pic = typeof raw === "string" && raw.startsWith('{"t":"pic"');
    if (typeof raw !== "string" || raw.length > (pic ? LIMITS.picBytes : LIMITS.fullBytes)) return this.io.close(conn, 4009, "too big");
    let m; try { m = JSON.parse(raw); } catch { return this.io.close(conn, 4000, "not json"); }
    if (!m || typeof m !== "object") return this.io.close(conn, 4000, "not json");
    if (!tag) return m.t === "hi" ? (this.io.hello ? this.io.hello(conn, m) : this.hello(conn, m)) : this.io.close(conn, 4000, "say hi first");
    if (!s) return this.io.close(conn, 4004, "gone");
    if (m.t === "s" || m.t === "full") {
      if ((m.t === "s" && raw.length > LIMITS.bytes) || !clean(m.p ?? null) || !clean(m.w ?? null) || !(m.e === undefined || (Array.isArray(m.e) && m.e.every(okEvent)))) { this.stats.refused++; return this.tell(conn, { t: "bad", why: raw.length > LIMITS.bytes && m.t === "s" ? "too big" : "words" }); }
      const isHost = r.host === s.id, out = { t: m.t, f: s.id };
      const hands = m.t === "full" && r.from === s.id && m.to === r.host; if (hands) r.from = "";
      if (m.p) out.p = m.p; if (m.w && (isHost || hands)) out.w = m.w;
      if (m.t === "full") { if (out.p || out.w) { const str = JSON.stringify(out); for (const [c, t] of this.in(r)) if (t.id === m.to) this.tell(c, str); } return; }
      const all = Array.isArray(m.e) ? m.e.slice(0, 20) : [];
      const pub = all.filter((e) => !e[2]); if (pub.length) out.e = pub;
      const str = out.p || out.w || out.e ? JSON.stringify(out) : "";
      for (const [c, t] of this.in(r)) {
        if (t.id === s.id) continue;
        const mine = all.filter((e) => e[2] && (e[2] === t.id || (e[2] === "host" && t.id === r.host)));
        if (mine.length) this.tell(c, { ...out, e: [...pub, ...mine] }); else if (str) this.tell(c, str);
      }
    } else if (m.t === "hid") { if (!!m.h !== s.hid) { s.hid = !!m.h; if (now - (s.hidAt || 0) > 1000) { s.hidAt = now; const h0 = r.host; this.fixHost(r); if (h0 !== r.host) this.sync(r); } tag.hid = s.hid; this.io.tag(conn, tag); } }
    else if (m.t === "end") { if (m.m === r.match && !r.over) this.vote(r, s, m.scores); }
    else if (m.t === "again") { if (r.host === s.id && r.over && this.calm(r, now)) { Object.assign(r, { over: false, result: null, match: r.match + 1, votes: {}, voteAt: 0, began: now, drops: 0, back: 0 }); this.sync(r); } }
    else if (m.t === "pic") { if (typeof m.d === "string") { const p = { d: m.d, n: int(m.n, 0, 1e6, 0) }; this.io.picture ? this.io.picture(r, s, p) : this.show(r, s, p); } }
    else if (m.t === "bye") { this.detach(conn); this.gone(r, s); this.io.close(conn, 1000, "bye"); }
  }

  /** Passes on a drawing {d, n}, and keeps it for whoever joins next. On the live site only after it was judged. */
  show(r, s, p) { for (const [c, t] of this.in(r)) if (t.id !== s.id) this.tell(c, { t: "pic", f: s.id, ...p }); this.store("d:" + s.id, p); if (!s.pic) { s.pic = true; this.io.save(r.code, r); } }
  unshow(r, s) { if (s.pic) { this.store("d:" + s.id, null); s.pic = false; this.io.save(r.code, r); } }

  /** The host is someone who is here with the game in view, if anyone is. */
  fixHost(r) { const ok = (x) => x && !x.away && !x.hid, now = r.seats.find((x) => x.id === r.host); if (ok(now)) return; const next = r.seats.find(ok) || (now && !now.away ? now : r.seats.find((x) => !x.away)); if (next) r.host = next.id; }

  vote(r, s, scores) {
    if (r.seats.length < 2 || r.votes[s.id]) return;
    const v = {}; for (const x of r.seats) { const n = scores && scores[x.id]; if (Number.isFinite(n)) v[x.id] = n; }
    r.votes[s.id] = v; if (!r.voteAt) r.voteAt = this.io.now() + LIMITS.voteMs;
    if (r.seats.every((x) => x.away || r.votes[x.id])) this.tally(r); else this.plan();
  }
  /** Games one after another: ten at once, then one every 3 seconds. Each one is written down. */
  calm(r, now) { const b = r.again || { n: 10, at: now }; r.again = { n: Math.min(10, b.n + (now - b.at) / LIMITS.againMs), at: now }; if (r.again.n < 1) return false; r.again.n--; return true; }
  /** The result everyone's browser agrees on. No majority: kept, but not confirmed. */
  tally(r) {
    const count = {}; for (const v of Object.values(r.votes)) { const k = JSON.stringify(Object.entries(v).sort()); count[k] = (count[k] || 0) + 1; }
    const [k, n] = Object.entries(count).sort((a, b) => b[1] - a[1])[0] || ["[]", 0];
    const agreed = n >= 2 && n > Object.keys(r.votes).length / 2, scores = Object.fromEntries(JSON.parse(k));
    const now = this.io.now();
    if (now - (r.told || 0) >= LIMITS.resultMs) { r.told = now; this.io.report({ kind: "match", room: r.code, match: r.match, seconds: Math.round((now - (r.began || r.made)) / 1000), players: r.seats.map((x) => ({ id: x.id, player: x.p, name: x.name, score: scores[x.id] ?? null, here: !x.away })), confirmed: agreed, dropped: r.drops, came_back: r.back }); }
    for (const [c] of this.in(r)) this.tell(c, { t: "end", scores, confirmed: agreed });
    Object.assign(r, { votes: {}, voteAt: 0, over: true, result: { scores, confirmed: agreed } }); this.sync(r);
  }

  /** A line went dead: keep the seat for 30 seconds. */
  drop(conn) {
    const tag = this.detach(conn); if (!tag) return;
    const r = this.rooms.get(tag.r), s = r && r.seats.find((x) => x.id === tag.id); if (!s) return;
    for (const [, t] of this.in(r)) if (t.id === s.id) return;
    s.away = this.io.now(); r.drops++; this.fixHost(r);
    if (r.startAt && r.seats.filter((x) => !x.away).length < r.min) r.startAt = 0;
    this.sync(r);
  }
  gone(r, s) {
    this.unshow(r, s); r.seats = r.seats.filter((x) => x !== s); delete r.votes[s.id]; this.io.left && this.io.left(r, s);
    if (s.p) r.left = [...(r.left || []), { id: s.id, p: s.p, at: this.io.now() }].slice(-16); // so that someone who just left can still be reported
    if (!r.seats.length) { this.rooms.delete(r.code); this.by.delete(r.code); return this.io.save(r.code, null); }
    this.fixHost(r);
    if (!r.started && r.seats.length < r.min) r.startAt = 0;
    this.sync(r);
  }
  alarm() {
    const now = this.io.now();
    for (const r of [...this.rooms.values()]) {
      for (const s of r.seats.filter((x) => x.away && x.away + LIMITS.holdMs <= now)) this.gone(r, s);
      if (r.startAt && r.startAt <= now) { this.start(r); this.sync(r); }
      if (r.voteAt && r.voteAt <= now) this.tally(r);
    }
    this.plan();
  }
  online() { return this.conns.size; }
}

// ───────────── Movement ─────────────
// Whoever moves something sends where it is and how fast it goes. Every browser, the sender's too, guesses from that where it is now, and the
// sender speaks up again only when that guess is getting wrong. So a car on a straight costs one message a second and still moves every frame.
const AXES = ["x", "y", "z", "angle"], turn = (a) => Math.atan2(Math.sin(a), Math.cos(a));
/** Where a packet [time, line, x, y, z, angle, and the speed of each] says its thing is, `t` ms after it was made. */
const guess = (k, t) => { const s = Math.min(Math.max(0, t), 1500) / 1000; return [k[2] + k[6] * s, k[3] + k[7] * s, k[4] + k[8] * s, k[5] + k[9] * s]; };
/** Milliseconds that go on across a reload, so that nobody's clock jumps back. */
const tick = () => performance.now() + (performance.timeOrigin || 0) - 1.79e12;
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** One moving thing, on the side that moves it (put) or on a side that watches it (hear). `at()` is where to draw it now. */
export class Mover {
  constructor() { this.top = 0; this.past = []; this.sent = null; this.pos = null; this.k = null; this.seen = null; this.when = 0; this.wrong = 0; this.due = false; this.nudge = []; }
  /** The mover's own side: its place this frame. `due` when the others' guess is off by more than it covers in `slack` ms at its top speed. */
  put(pos, now, slack = 25) {
    const p = AXES.map((k) => (Number.isFinite(pos[k]) ? pos[k] : 0)), near = 1e-5 * (1 + Math.max(...p.slice(0, 3).map(Math.abs)));
    if (!this.pos && !this.k) this.jumped = true; // new here: nothing to glide from
    if (this.past.length && now - this.past.at(-1)[0] < 2) this.past.pop(); // twice in one frame
    const last = this.past.at(-1), dt = last ? now - last[0] : 0, sp = dt ? (far(p, last[1]) / dt) * 1000 : 0;
    // A respawn or a portal: shown at once, not glided to. Twice in a row is just a fast start.
    const leap = !!pos.jump || (dt > 0 && dt < 200 && this.top > 0 && sp * dt > this.top * 350 && !this.leapt); this.leapt = leap && !pos.jump;
    if (leap) { this.past = []; this.jumped = true; }
    // A speed counts once it has held for two frames, so that one odd frame is no top speed. Forgotten in some seconds, and only while moving.
    else if (dt && dt < 200) this.top = Math.max(sp > this.top / 20 ? this.top * 0.5 ** (dt / 5000) : this.top, Math.min(sp, last[2]));
    this.past.push([now, p, pos.jump ? 0 : sp]); while (this.past.length > 2 && now - this.past[1][0] >= 50) this.past.shift(); this.pos = p;
    if (!this.sent || this.jumped) return (this.due = true);
    const age = now - this.sent[0], g = guess(this.sent, age), d = far(g, p), e = d > near ? (d / (this.top || 1)) * 1000 : 0, w = Math.abs(turn(g[3] - p[3])), moving = this.sent.slice(6, 10).some((v) => v);
    this.wrong = e; return (this.due ||= e > slack || w > 0.15 || (age > 1000 && (moving || e > slack / 5 || w > 0.03)));
  }
  /** No news from the game for a while: it stands still. */
  rest() { if (this.pos && this.sent && this.sent.slice(6, 10).some((v) => v)) { this.past = this.past.slice(-1); this.due = true; } return this.due; }
  /** How fast it goes now, a second: in x, y, z and angle. */
  speed(now) {
    if (!this.pos) return this.k && this.clock.age(this.k, now) < 1500 ? this.k.slice(6, 10) : [0, 0, 0, 0];
    const p = this.pos, [t0, a] = this.past[0], t1 = this.past.at(-1)[0], dt = this.past.length > 1 && now - t1 <= 250 ? (t1 - t0) / 1000 : 0; if (!dt) return [0, 0, 0, 0];
    const v = p.map((x, i) => (i < 3 ? x - a[i] : turn(x - a[i])) / dt), sp = Math.hypot(v[0], v[1], v[2]), most = this.top * 1.1; return sp > most ? v.map((x, i) => (i < 3 ? (x * most) / sp : x)) : v;
  }
  /** What to say about it now. mark() when it goes to everyone. */
  packet(now, line = 0) {
    const p = this.pos || this.seen, v = this.pos ? this.speed(now) : [0, 0, 0, 0];
    const d = this.top ? Math.min(6, Math.max(0, Math.ceil(-Math.log10(this.top / 500)))) : 4, cut = (x, n) => +x.toFixed(n);
    return [Math.round(now), Math.round(line), cut(p[0], d), cut(p[1], d), cut(p[2], d), cut(turn(p[3]), 2), cut(v[0], d), cut(v[1], d), cut(v[2], d), cut(v[3], 2), ...(this.jumped ? [1] : [])];
  }
  mark(k) { this.jumped = this.due = false; this.wrong = 0; this.sent = k; }
  /** The watching side: a packet came in. `clock` tells the sender's time from ours. */
  hear(k, now, clock, line) {
    if (clock === this.clock && this.k && k[0] < this.k[0]) clock.off = null; // messages keep their order, so the other computer's clock was set back
    const drawn = this.pos || !this.k ? this.pos : (this.at(now), this.seen);
    clearTimeout(this.timer); this.clock = clock; clock.hear(k, now, line); this.k = k; this.seen = k[10] ? null : drawn; this.when = now; this.pos = null; this.past = []; this.sent = null; this.top = 0; this.due = false;
    if (drawn && !k[10]) { this.nudge.push([now, far(drawn, guess(k, clock.age(k, now)))]); if (this.nudge.length > 100) this.nudge.shift(); }
  }
  /** Its mover's line broke: it stays where it is until there is news. */
  hold(now) { if (this.at(now) && !this.pos) this.k = [this.k[0], this.k[1], ...this.seen, 0, 0, 0, 0]; }
  at(now) {
    if (this.pos) return this._out(this.pos, now);
    if (!this.k) return null;
    const g = guess(this.k, this.clock.age(this.k, now)), dt = now - this.when;
    if (!this.seen || dt > 500) this.seen = g;
    else if (dt > 0) { const was = guess(this.k, this.clock.age(this.k, this.when)), q = 1 - Math.exp(-dt / 60); this.seen = this.seen.map((x, i) => { const y = x + g[i] - was[i]; return y + (i < 3 ? g[i] - y : turn(g[i] - y)) * q; }); }
    this.when = now; return this._out(this.seen, now);
  }
  _out(p, now) { const v = this.speed(now); return { x: p[0], y: p[1], z: p[2], angle: turn(p[3]), vx: v[0], vy: v[1], vz: v[2] }; }
}
/** Another browser wrote it, so it is checked: nothing that could turn a game's sums into nonsense. */
const isPacket = (k) => Array.isArray(k) && k.length >= 10 && k.length <= 11 && k.every((x) => typeof x === "number" && Math.abs(x) < 1e12);
/** How far another browser's clock is from ours: its quickest message counts, plus half of each side's line. */
class Clock {
  constructor() { this.off = null; this.line = 0; this.late = 0; }
  hear(k, now, line) { const o = now - k[0]; this.late = o > this.off + 700 ? this.late + 1 : 0; this.off = this.off === null || o < this.off || o > this.off + 5000 || this.late > 2 ? o : this.off + Math.min(1, (o - this.off) / 200); this.line = k[1] + line; }
  age(k, now) { return now - k[0] - this.off + this.line; }
}

// ───────────── What your game uses ─────────────
class Player {
  constructor(s) { Object.assign(this, { id: s.id, n: s.n, name: s.name, away: s.away, state: {}, bot: false }); this._a = null; this._b = null; this._m = new Mover(); this._clock = new Clock(); this._held = false; }
  /** Where to draw this player now, {x, y, z, angle}, from what they gave room.move(). null until they have. */
  at() { const now = tick(); if (!this.away) this._held = false; else if (!this._held) { this._held = true; this._m.hold(now); } return this._m.at(now); }
  _set(p, mine) { const seen = {}; if (!mine) for (const k in this.state) seen[k] = this.smooth(k); Object.assign(this.state, p); this._a = this._b && !mine ? { at: this._b.at, v: seen } : null; this._b = { at: performance.now(), v: { ...this.state } }; }
  /** A number from this player's state, eased between updates so movement looks smooth. */
  smooth(k) {
    const a = this._a && this._a.v[k], b = this._b && this._b.v[k]; if (typeof b !== "number") return this.state[k]; if (typeof a !== "number") return b;
    const span = Math.min(250, Math.max(LIMITS.sendMs, this._b.at - this._a.at)); return a + (b - a) * Math.min(1, (performance.now() - this._b.at) / span);
  }
}

export class Room {
  constructor(opts) { this.players = []; this.me = null; this.shared = {}; this.code = ""; this.host = ""; this.started = false; this.status = "connecting"; this.stats = { sent: 0, got: 0, bytes: 0 }; this._o = opts; this._on = {}; this._p = {}; this._w = {}; this._e = []; this._tries = 0; this._fresh = true; this._later = []; this._things = new Map(); this._taken = new Set(); this._tok = 30; this._tokAt = 0; this._sent = []; this._zero = tick(); this._time = null; this._slack = Math.min(200, Math.max(5, opts.slack || 25)); }
  /** Runs f once I know what everyone shares, so that a drawing is not taken for another round's. */
  _told(f) { if (this.isHost || this.players.length < 2 || Object.keys(this.shared).length) return f(); this._later.push(f); setTimeout(() => { for (const g of this._later.splice(0)) g(); }, 2000); }
  on(name, fn) { (this._on[name] ||= []).push(fn); if (name === "start" && this.started) queueMicrotask(fn); return this; }
  _fire(name, ...a) { for (const f of this._on[name] || []) f(...a); }
  /** True while I decide for everyone. Never true while my line is down: someone else is deciding then. */
  get isHost() { return !!this.me && this.host === this.me.id && (this.status === "live" || this.status === "solo"); }
  player(id) { return this.players.find((p) => p.id === id); }
  /** Set part of my own state. Everyone sees it on my player. Call it every frame if you like: it goes out at most 10 times a second. */
  set(p) { if (!this._ok(p, true)) return; diff(this.me && this.me.state, p, this._p); if (this.me) this.me._set(p, true); this._soon(); }
  /**
   * Where I am, every frame: {x, y}, and z and angle (radians) if you have them, in your game's own units. The others draw me with player.at().
   * Add jump: true when I was put somewhere else (a respawn, a portal), so that nobody sees me fly there.
   * With a name, the host moves something that belongs to nobody: room.move(pos, "ball"). null takes it away, and room.move(null) takes me away.
   */
  move(pos, name) {
    if (name !== undefined) { if (!this.isHost) return; if (!/^[A-Za-z0-9_]{1,15}$/.test(name)) return void this._ok("bad name"); if (pos === null) { if (this._things.delete(name)) { this._w["_" + name] = null; this._taken.add(name); if (this._taken.size > LIMITS.things) this._taken.delete(this._taken.values().next().value); this._soon(); } return; } this._taken.delete(name); }
    const m = name === undefined ? this.me && this.me._m : this._thing(name); if (!m) return;
    if (!pos) { if (m.pos) { clearTimeout(m.timer); this.me._m = new Mover(); this._p._ = null; this._soon(); } return; }
    clearTimeout(m.timer); m.timer = setTimeout(() => m.rest() && this._due(), 200); if (m.put(pos, tick(), this._slack)) this._due();
  }
  _thing(name, clock) {
    let m = this._things.get(name); if (m) return m;
    if (this._things.size >= LIMITS.things) { // room for a new one: what the last host left goes first
      const old = [...this._things].find(([, v]) => (clock ? v.clock !== clock : !v.pos)); if (old) this._things.delete(old[0]); else { if (!clock && !this._many) console.error("multiplayer: only", LIMITS.things, "things at a time, so this one is not sent:", name); if (!clock) this._many = true; return; }
    }
    this._things.set(name, (m = new Mover())); return m;
  }
  /** A clock everyone in the room shares, in ms: for a countdown, a wave, or how far along a track things are. Good to about 20 ms, and it goes on when the host changes. */
  time() { return this._time && !this.isHost ? tick() - this._time.off + this._time.line : tick() - this._zero; }
  /** Something the host moves, by name: {x, y, z, angle} to draw it at now, or null when there is none. */
  thing(name) { const m = this._things.get(name); return m ? m.at(tick()) : null; }
  get things() { return [...this._things.keys()]; }
  _due() { this._soon(this._tokens() > 10 ? LIMITS.moveMs : LIMITS.sendMs); }
  /** My share of what the server lets through: short bursts may be quick, the average may not. */
  _tokens() { const now = performance.now(); this._tok = Math.min(30, this._tok + ((now - this._tokAt) * 13) / 1000); this._tokAt = now; return this._tok; }
  /** Adds where my things are to a message that goes out anyway, if the others' guess is off at all, and as many as fit. all: for one newcomer, everything there is. */
  _ride(m, all, lead = this.isHost) {
    const now = tick(), line = this._lag() / 2, full = !!(m.p || m.w || m.e), mine = lead ? [...this._things].map(([k, v]) => ["w", "_" + k, v]) : []; let left = 0, size = JSON.stringify(m).length + 250;
    if (this.me) mine.unshift(["p", "_", this.me._m]); if (!all) mine.sort((a, b) => (a[2].sent ? a[2].sent[0] : 0) - (b[2].sent ? b[2].sent[0] : 0));
    for (const [o, k, v] of mine) {
      if (all && k === "_" && !v.pos) { m.p = { ...m.p, _: null }; continue; } // not in play
      if (all ? !v.pos && !v.at(now) : !v.pos || !(v.due || v.wrong > this._slack / 4)) continue;
      const one = v.packet(now, line); size += JSON.stringify(one).length + k.length + 4; if (size > (all ? LIMITS.fullBytes : LIMITS.bytes)) { left++; continue; }
      m[o] = { ...m[o], [k]: one }; if (!all) v.mark(one);
    }
    if (left && !all) { this._crowded = full; this._more(); }
    if (lead && (m.w || all)) m.w = { ...m.w, __: [Math.round(this.time()), Math.round(line)] };
    return m;
  }
  _more() { queueMicrotask(() => this._due()); }
  _lag() { return (this._line && this._line.lag && this._line.lag()) || 0; }
  /** How it is going, over the last 10 seconds or so: messages and bytes sent a second, the delay to the server and back in ms, and how far off, in your game's units, the others were drawn when news came. */
  net() {
    const now = tick(), out = (this._sent = this._sent.filter((x) => now - x[0] < 10000)), s = Math.min(10, Math.max(1, (now - (this._since ?? now)) / 1000));
    const list = (a) => a.flatMap((v) => v.nudge.filter((x) => now - x[0] < 10000).map((x) => x[1])), mean = (a) => two(a.reduce((x, y) => x + y, 0) / (a.length || 1)), two = (x) => +x.toPrecision(2), off = list(this.players.map((p) => p._m));
    return { sends: +(out.length / s).toFixed(1), bytes: Math.round(out.reduce((x, y) => x + y[1], 0) / s), lag: Math.round(this._lag()), off: mean(off), worst: two(Math.max(0, ...off)), things: mean(list([...this._things.values()])) };
  }
  /** Host only: set part of the state everyone shares (the score, the ball, whose turn it is). */
  share(w) { if (!this.isHost || !this._ok(w, true)) return; diff(this.shared, w, this._w); Object.assign(this.shared, w); this._fresh = true; queueMicrotask(() => this._fire("shared", this.shared)); const quiet = performance.now() - (this._shared || -1e9) > 400; this._shared = performance.now(); this._soon(quiet && this._tokens() > 10 ? 10 : LIMITS.sendMs); }
  /** Send a one-time event. `to` is a player id, "host", or nothing for everyone else. */
  send(name, data = null, to) {
    if (!KEY.test(name) || !this._ok(data)) return;
    if (to === "host" && this.isHost) return queueMicrotask(() => this._fire("event", name, data, this.me));
    this._e.push(to ? [name, data, to] : [name, data]); const quiet = performance.now() - (this._quick || -1e9) > 90; if (quiet) this._quick = performance.now(); this._soon(quiet && this._tokens() > 10 ? 10 : LIMITS.sendMs); // a hit or a grab goes at once
  }
  /** Every player calls this with the same scores, as { playerId: number }. */
  finish(scores) {
    if (this.over || this._voted === this.match || (this.status !== "live" && this.status !== "solo")) return;
    if (!this._fresh && Object.keys(this.shared).length) return; // a new game has begun, but this is still the old one's score
    if (this.players.length < 2) { this.over = true; return queueMicrotask(() => this._fire("end", scores, false)); }
    this._voted = this.match; this._now(); this._raw({ t: "end", m: this.match, scores });
  }
  /** Host only: play again with the same people. Everyone gets "start". */
  again() { if (!this.isHost || !this.over) return; if (this.players.length < 2) { this.over = false; this._voted = 0; this.match++; queueMicrotask(() => this._fire("start")); if (this.solo) return; } this._raw({ t: "again" }); }
  _ok(v, top) { if (top && v && Object.keys(v).some((k) => k[0] === "_")) return void console.error("multiplayer: not sent. Names that start with _ are the library's own:", v); if (clean(v)) return true; console.error("multiplayer: not sent. Send numbers, true/false, lists and player ids, never words:", v); return false; }
  /** Show a drawing to everyone else: give it the canvas, when the pen lifts, and the round's number if you have rounds. It is checked before anyone sees it, which takes a second or two. Too often is fine: the newest goes. */
  picture(canvas, round = 0) {
    this._pic = [canvas, round]; if (this._picT) return;
    this._picT = setTimeout(() => {
      this._picT = 0; if (this.players.length < 2) return; // sent when someone joins
      const [c, n] = this._pic, d = shrink(c); if (!d) return console.error("multiplayer: drawing not sent, too detailed. Drawings only, no photos.");
      if (d + n === this._picWas) return; this._picAt = performance.now();
      if (!isLive() && /[#&]unseen/.test(location.hash)) return this._fire("unseen"); // to test it on your own computer
      if (this._raw({ t: "pic", d, n })) this._picWas = d + n;
    }, Math.max(0, LIMITS.picMs - (performance.now() - (this._picAt || -1e9))));
  }
  leave() { this._left = true; this._raw({ t: "bye" }); keep(""); this._line && this._line.close(); this._status("left"); ask(false, "left"); }

  _status(s) { if (this.status !== s) { this.status = s; this._fire("status", s); } }
  /** Until I have my seat back, the server hears no more than who I am: it closes a line that says a lot before that. */
  _open(m) { return !!this._line && this._line.ready() && (!this._dialled || m.t === "hi" || m.t === "hid"); }
  _raw(m) { if (this._open(m)) { const s = JSON.stringify(m); if (m.t !== "pic" && s.length > LIMITS.fullBytes) return void console.error("multiplayer: too much to send at once:", s.length, "characters"); this.stats.sent++; this.stats.bytes += s.length; this._since ??= tick(); this._sent.push([tick(), s.length]); if (this._sent.length > 300) this._sent.shift(); this._tok = Math.max(0, this._tokens() - 1); this._line.send(s); const now = performance.now(); if (m.t === "s") this._next = Math.min(now + 200, Math.max(now, this._next || 0) + LIMITS.sendMs); return true; } return false; }
  /** Sends what there is, `gap` ms after the last message at the earliest. */
  _soon(gap = LIMITS.sendMs) { const at = Math.max(performance.now(), (this._last ?? -1e9) + gap, gap === LIMITS.sendMs ? this._next || 0 : 0); if (this._t && at >= this._tAt - 1) return; clearTimeout(this._t); this._tAt = at; this._t = setTimeout(() => { this._t = 0; this._now(); }, at - performance.now()); }
  _now() {
    if (this.players.length < 2) { this._p = {}; this._w = {}; this._e = []; return; } // nobody to tell, so nothing is sent
    if (this._crowded && this._open({ t: "s" })) { this._crowded = false; const k = this._ride({ t: "s" }); if (k.p || k.w) { this._raw(k); this._last = performance.now(); return this._soon(); } } // no room next to a big share: on its own
    const m = { t: "s" }; if (Object.keys(this._p).length) m.p = this._p; if (Object.keys(this._w).length) m.w = this._w; if (this._e.length) m.e = this._e.slice(0, 20);
    if (!m.p && !m.w && !m.e && ![this.me && this.me._m, ...this._things.values()].some((v) => v && v.due)) return;
    if (!this._open(m)) return; this._ride(m); if (!m.p && !m.w && !m.e) return; this._raw(m); this._last = performance.now(); this._p = {}; this._w = {}; this._e = this._e.slice(20); if (this._e.length) this._soon();
  }
  _get(m) {
    this.stats.got++;
    if (m.t === "you") { this._id = m.id; this._key = m.key; this._tries = 0; this._down = 0; this._back = m.back; this._news = performance.now() + 1500; this._dialled = false; if (globalThis.document?.hidden) this._raw({ t: "hid", h: true }); }
    else if (m.t === "seats") {
      const was = new Map(this.players.map((p) => [p.id, p])), oldHost = this.host, began = this.started, rematch = this.over && !m.over, moved = this.code !== m.code; this.over = m.over; if (rematch || moved) this._voted = this._ended = 0; if (rematch) this._fresh = false; this.match = m.match; this.code = m.code; this.host = m.host; this.started = m.started; this.need = m.need; this.size = m.size; this.startIn = m.startIn;
      this.players = m.seats.sort((a, b) => a.n - b.n).map((s) => { const p = was.get(s.id) || new Player(s); p.away = s.away; p.at(); return p; });
      this.me = this.player(this._id) || this.me; keep(m.code + this._key); const first = this.status === "connecting"; this._status("live"); this._up = performance.now();
      if (oldHost === this._id && !this.isHost) this._heir = m.host;
      if (this._back) { // what I said into the dead line is lost, so say it again
        this._back = false; if (this.isHost && oldHost === this._id) this._news = 0; // nobody knows better than me
        for (const v of [this.me._m, ...this._things.values()]) if (v.pos) v.due = true;
        if (this.players.length > 1) {
          const p = { ...this.me.state, ...this._p }, w = this.isHost && oldHost === this._id ? { ...this.shared, ...this._w } : {}; if (!this.me._m.pos) p._ = null; if (this.isHost) for (const n of this._taken) w["_" + n] = null;
          let m = { t: "s" }, size = 0; const out = [m];
          for (const [o, all] of [["p", p], ["w", w]]) for (const k in all) { const n = JSON.stringify(all[k]).length + k.length + 4; if (size && size + n > LIMITS.bytes - 600) { out.push((m = { t: "s" })); size = 0; } size += n; (m[o] ||= {})[k] = all[k]; }
          if (size) for (const x of out) this._raw(x); this._p = {}; this._w = {}; this._due();
        }
      }
      // Everybody else is hidden, so I'm the host at once: the game starts when the last host has told me where it stands.
      if (first) { if (this.isHost && this.players.some((p) => p !== this.me && !p.away)) this._begin = setTimeout(() => { this._begin = 0; this._ready(this); }, 1500); else this._ready(this); }
      for (const p of this.players) if (!was.has(p.id) && p !== this.me) { this._fire("join", p); if (this._pic && !this._picWas) this.picture(...this._pic); }
      for (const [id, p] of was) if (!this.player(id)) this._fire("leave", p);
      if (oldHost !== this.host && this.isHost && this._time) this._zero = this._time.off - this._time.line; // the clock goes on with me
      if (oldHost !== this.host) this._fire("host", this.player(this.host), this.isHost);
      if ((!began && this.started) || rematch) this._fire("start"); this._fire("players", this.players);
    } else if (m.t === "want") { const lead = this.isHost || this._heir === m.to; if (lead) this._heir = ""; this._raw(this._ride({ t: "full", to: m.to, p: this.me ? { ...this.me.state } : {}, ...(lead ? { w: { ...this.shared } } : {}) }, true, lead)); }
    else if (m.t === "s" || m.t === "full") {
      const p = this.player(m.f); if (!p) return; const told = m.t === "full" && m.w && this.isHost; // the last host hands over
      if (told && !(performance.now() < this._news)) delete m.w;
      this._hear(p, m); if (told) { this._news = 0; if (this._time) this._zero = this._time.off - this._time.line; } if (m.p) p._set(m.p); if (m.w) { this._fresh = true; Object.assign(this.shared, m.w); this._fire("shared", this.shared); for (const f of this._later.splice(0)) f(); }
      for (const e of m.e || []) this._fire("event", e[0], e[1], p);
      if (told && m.w) for (const x of this.players) if (x !== this.me && x !== p && !x.away) this._get({ t: "want", to: x.id }); // whoever came in right after me asked too early
      if (told && this._begin) { clearTimeout(this._begin); this._begin = 0; this._ready(this); }
    } else if (m.t === "pic") { const p = this.player(m.f); if (!p || typeof m.d !== "string") return; const img = new Image(); img.onload = () => this._told(() => this._fire("picture", img, p, m.n || 0)); img.src = "data:image/png;base64," + m.d; }
    else if (m.t === "unseen") { this._picWas = ""; this._fire("unseen"); }
    else if (m.t === "end") { if (this._ended !== this.match) { this._ended = this.match; this.over = true; this._fire("end", m.scores, m.confirmed); } }
    else if (m.t === "no") { if (["busy", "signin", "out", "off"].includes(m.why)) this._solo(m.why); else { this.missed = m.why; this._o = { ...this._o, code: undefined }; this._key = undefined; } }
    else if (m.t === "bad") { console.error("multiplayer: refused,", m.why); if (this.me) Object.assign(this._p, this.me.state); }
  }
  /** Takes the movement out of a message, so that the rest is the game's own state. */
  _hear(p, m) {
    const now = tick(), line = this._lag() / 2; for (const o of ["p", "w"]) if (m[o] && typeof m[o] !== "object") delete m[o]; // another browser wrote it
    if (m.p && "_" in m.p) { p._held = false; if (isPacket(m.p._)) p._m.hear(m.p._, now, p._clock, line); else if (m.p._ === null) p._m = new Mover(); delete m.p._; if (!Object.keys(m.p).length) delete m.p; }
    if (m.w) {
      const here = new Set();
      for (const k of Object.keys(m.w)) if (k[0] === "_") {
        const n = k.slice(1), v = m.w[k]; delete m.w[k]; if (this.isHost && m.t !== "full") continue;
        if (n === "_") { if (Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Math.abs(x) < 1e12)) (this._time ||= new Clock()).hear(v, now, line); }
        else if (v === null) this._things.delete(n); else if (isPacket(v)) { const t = this._thing(n, p._clock); if (t) { t.hear(v, now, p._clock, line); here.add(n); } }
      }
      if (m.t === "full") for (const n of this._things.keys()) if (!here.has(n)) this._things.delete(n); // taken away while my line was down
      if (m.t === "s" && !Object.keys(m.w).length) delete m.w;
    }
  }
  /** No room server (offline, or the day's allowance is used): play on alone, so the game always starts. */
  _solo(why) {
    if (this._time && !this.isHost) this._zero = this._time.off - this._time.line; this._left = true; this.solo = true; this.missed = why; const was = this.me; this.me = was || new Player({ id: "bot0", n: 0, name: "You", away: false }); this._id = this.me.id;
    const gone = this.players.filter((p) => p !== this.me); this.players = [this.me]; this.host = this.me.id; this.started = true; this.match ||= 1; this._status("solo"); ask(false, why); if (!was) this._ready(this); for (const p of gone) this._fire("leave", p); this._fire("start");
  }
  _connect() {
    this._dialled = true;
    if (this._left) return; if (this.me) this._down ||= performance.now();
    clearTimeout(this._slow); if (!this.me) this._slow = setTimeout(() => { if (!this.me && !this._left) { this._solo("offline"); this._line && this._line.close(); } }, 6000);
    this._line = (this._o.server || isLive() ? socket : local)(this._o.server, (m) => this._get(m), () => {
      const o = this._o; let key = this._key; if (!key) { const k = keep(); if (!o.code || k.slice(0, 6) === o.code.toUpperCase()) key = k.slice(6) || undefined; } // the seat I had before a reload, unless an invite goes elsewhere
      this._raw({ t: "hi", v: 1, pair: this._pair, size: o.size, min: o.min, late: o.late, private: o.private, code: o.code || (this._key && this.code) || undefined, key }); if (document.hidden) this._raw({ t: "hid", h: true });
    }, (why) => {
      if (this._left) return; if (why === 4001) { this._left = true; ask(false, "elsewhere"); return this._status("left"); }
      const t0 = this.me ? this._down : (this._first ||= performance.now()); if (t0 && performance.now() - t0 > (this.me ? 45000 : 4000)) return this._solo("offline");
      if (this.me) this._status("reconnecting"); setTimeout(() => this._connect(), Math.min(3000, 250 * 2 ** this._tries++));
    });
  }
}
/** A canvas as a small PNG on white: 280 to 512 pixels a side and up to 80 KB, or "" when it can't be. */
function shrink(canvas) {
  for (const most of [512, 400, 300]) {
    const c = document.createElement("canvas"), k = Math.min(1, most / Math.max(canvas.width, canvas.height)), w = Math.round(canvas.width * k), h = Math.round(canvas.height * k);
    c.width = Math.max(280, w); c.height = Math.max(280, h);
    const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(canvas, (c.width - w) / 2, (c.height - h) / 2, w, h);
    const d = c.toDataURL("image/png").split(",")[1]; if (d && d.length <= 106000) return d;
  }
  return "";
}
function diff(old, next, out) { for (const k in next) if (!old || typeof next[k] === "object" || old[k] !== next[k]) out[k] = next[k]; }
/** The seat to come back to after a reload: the room's code and my key. */
function keep(v) { try { if (v === undefined) return sessionStorage.getItem("mp-seat") || ""; v ? sessionStorage.setItem("mp-seat", v) : sessionStorage.removeItem("mp-seat"); } catch {} return ""; }
/** Tells the site around the game that it wants a room, or no longer does. */
function ask(want, why) { if (isLive() && parent !== self) parent.postMessage({ type: "bbb:room", want, why }, "*"); }
/** The site hands a signed-in player's game a pair, which ties its line to the site's own. The game learns nothing about the account. */
function pair() {
  if (parent === self) return Promise.resolve({ why: "offline" });
  return new Promise((ok) => {
    const done = (v) => { removeEventListener("message", hear); clearTimeout(t); ok(v); }, t = setTimeout(() => done({ why: "offline" }), 8000);
    const hear = (e) => { const m = e.data; if (e.source === parent && m && m.type === "bbb:pair") done(/^[A-Za-z0-9_-]{22}$/.test(m.pair) ? m : { why: typeof m.why === "string" ? m.why : "signin" }); };
    addEventListener("message", hear); ask(true);
  });
}
const isLive = () => !/^(localhost|127\.|\[::1\]|192\.168\.|10\.)/.test(location.host) && location.protocol === "https:";
function socket(url, get, open, shut) {
  const ws = new WebSocket(url || `wss://${location.host}/__rooms`); let done = false; const end = (e) => { if (!done) { done = true; shut(e && e.code); } };
  // A dead line gives no sign by itself, so ask: "ping" is answered without waking the server. Only a question that a later tick still finds
  // unanswered counts, because a hidden tab's clock ticks once a minute.
  let heard = performance.now(), asked = 0, lag = 0;
  const beat = setInterval(() => { const now = performance.now(); if (asked && heard < asked) { if (now - asked > 7000) { ws.close(); end(); } } else if ((now - heard > 7000 || now - asked > 20000) && ws.readyState === 1) { ws.send("ping"); asked = performance.now(); } }, 4000);
  const ping = () => { if (ws.readyState === 1) { ws.send("ping"); asked = performance.now(); } }; let pongs = 0; ws.onopen = () => { open(); ping(); }; ws.onmessage = (e) => { heard = performance.now() + 0.001; if (e.data !== "pong") return get(JSON.parse(e.data)); const l = heard - asked; lag = !lag ? Math.min(l, 300) : l > lag ? lag + (Math.min(l, 1000) - lag) / 8 : l; if (++pongs < 4) setTimeout(ping, 500); }; // the first may wait for a page that is still loading
  ws.onclose = (e) => { clearInterval(beat); end(e); }; ws.onerror = () => ws.close();
  return { send: (s) => ws.send(s), ready: () => ws.readyState === 1, close: () => ws.close(), lag: () => lag };
}
function local(_, get, open) {
  const port = new SharedWorker(new URL("./multiplayer.js", import.meta.url), { type: "module", name: "rooms" }).port;
  // #lag=120 at the end of the address: every message takes as long as on a line with 120 ms there and back, and now and then longer.
  const lag = Math.min(1000, +(/[#&]lag=(\d+)/.exec(location.hash) || [0, 0])[1]), way = () => { let last = 0; return (f) => { if (!lag) return f(); const at = Math.max(last, performance.now() + (lag / 2) * (1 + Math.random() * 0.4) + (Math.random() < 0.02 ? lag : 0)); last = at; setTimeout(f, at - performance.now()); }; }, to = way(), from = way();
  port.onmessage = (e) => { from(() => get(JSON.parse(e.data))); }; port.start(); addEventListener("pagehide", () => port.postMessage(null)); queueMicrotask(open);
  return { send: (s) => to(() => port.postMessage(s)), ready: () => true, close: () => to(() => port.postMessage(null)), lag: () => lag * 1.2 };
}

/**
 * Join a game. Resolves as soon as you have a seat, and always resolves: with no room server you play alone (room.solo).
 * size: most players (2 to 8). late: may people join after the start (default true). min: players needed to start.
 * private: true makes a room only an invite can reach. code: join that room (an invite link's code is used by itself).
 */
export function join(opts = {}) {
  opts = { ...opts }; const room = new Room(opts);
  document.addEventListener("visibilitychange", () => room._raw({ t: "hid", h: document.hidden }));
  return new Promise(async (ok) => {
    room._ready = ok;
    if (isLive() && !opts.server) { const p = await pair(); if (!p.pair) return room._solo(p.why); room._pair = p.pair; if (/^[A-Za-z0-9]{6}$/.test(p.room)) opts.code ||= p.room; }
    else { const inv = /[#&]room=([A-Za-z0-9]{6})/.exec(location.hash); if (inv) opts.code ||= inv[1]; }
    room._connect();
    // #net at the end of the address, on your own computer: what room.net() says, in a corner.
    if (!isLive() && /[#&]net\b/.test(location.hash)) { const el = document.body.appendChild(document.createElement("pre")); el.style.cssText = "position:fixed;right:6px;top:6px;margin:0;padding:6px 8px;background:#000b;color:#fff;font:12px/1.4 monospace;z-index:99999;pointer-events:none"; setInterval(() => { const n = room.net(); el.textContent = `sent ${n.sends}/s, ${n.bytes} bytes/s\ndelay ${n.lag} ms\nothers off by ${n.off}, worst ${n.worst}\nthings off by ${n.things}`; }, 500); }
  });
}

// ───────────── Local test mode: this same file, running as a SharedWorker ─────────────
if (typeof SharedWorkerGlobalScope !== "undefined" && self instanceof SharedWorkerGlobalScope) {
  let timer; const desk = new Desk({ send: (c, s) => c.postMessage(s), close: (c) => desk.drop(c), tag() {}, save() {}, report: (r) => console.log("result", JSON.stringify(r)), now: () => Date.now(), wake: (t) => { clearTimeout(timer); timer = setTimeout(() => desk.alarm(), Math.max(0, t - Date.now())); } });
  self.onconnect = (e) => { const p = e.ports[0]; p.onmessage = (m) => (m.data === null ? desk.drop(p) : desk.message(p, m.data)); p.start(); };
}
