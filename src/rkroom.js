import { newPool, checkTurn, botMove, handPts, tile } from './rkrules.js';

const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const rnd = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(x => 'abcdefghjkmnpqrstuvwxyz23456789'[x % 31]).join(''); };
const COLORS = ['black', 'red', 'blue', 'orange'];
const say = id => { const t = tile(id); return t.j ? 'joker' : `${COLORS[t.c]} ${t.n}`; };

export class RkRoom {
  constructor(state, env) { this.state = state; this.env = env; }
  async load() { if (!this.g) this.g = await this.state.storage.get('g'); return this.g; }
  async save() { this.g.ver++; this.g.updated = Date.now(); await this.state.storage.put('g', this.g); await this.index(); }
  async index() {
    const g = this.g, cur = g.seats[g.turn];
    const sum = { code: g.code, status: g.status, names: g.seats.map(s => s.name), kinds: g.seats.map(s => s.kind), mama: g.seats.findIndex(s => s.mama), turn: g.turn, turnName: cur && cur.name, winner: g.winner, updated: g.updated, last: g.log.slice(-1)[0] };
    try { await this.env.RK.get(this.env.RK.idFromName('idx:' + g.hh)).fetch('https://rk/idxput', { method: 'POST', body: JSON.stringify(sum) }); } catch (e) {}
  }
  seatByTok(tok) { return tok ? this.g.seats.findIndex(s => s.tok && s.tok === tok) : -1; }
  view(i) {
    const g = this.g;
    return { code: g.code, ver: g.ver, status: g.status, turn: g.turn, me: i, table: g.table, pool: g.pool.length, winner: g.winner, log: g.log.slice(-8), lastMove: g.lastMove,
      seats: g.seats.map((s, k) => ({ name: s.name, kind: s.kind, mama: !!s.mama, count: s.rack.length, opened: s.opened, joined: !!s.tok || s.kind === 'bot', me: k === i })),
      rack: i >= 0 ? g.seats[i].rack : null, opened: i >= 0 ? g.seats[i].opened : null };
  }
  log(txt) { this.g.log.push({ at: Date.now(), txt }); if (this.g.log.length > 40) this.g.log.shift(); }
  next() {
    const g = this.g; g.turn = (g.turn + 1) % g.seats.length;
  }
  endIfStuck() {
    const g = this.g;
    if (g.pool.length === 0 && g.passes >= g.seats.length) {
      let best = 0; g.seats.forEach((s, k) => { if (handPts(s.rack) < handPts(g.seats[best].rack)) best = k; });
      g.status = 'over'; g.winner = best; this.log(`No tiles left. ${g.seats[best].name} wins with the fewest points!`); return true;
    }
    return false;
  }
  runBots() {
    const g = this.g; let guard = 0;
    while (g.status === 'play' && g.seats[g.turn].kind === 'bot' && guard++ < 12) {
      const s = g.seats[g.turn]; const nt = botMove(g.table, s.rack, s.opened, s.level ?? 1);
      const c = nt && checkTurn(g.table, nt, s.rack, s.opened);
      if (c && c.ok) {
        g.table = nt; s.opened = true; s.rack = s.rack.filter(id => !c.played.includes(id)); g.passes = 0;
        g.lastMove = { seat: g.turn, played: c.played };
        this.log(`${s.name} played ${c.played.length} tile${c.played.length > 1 ? 's' : ''}.`);
        if (!s.rack.length) { g.status = 'over'; g.winner = g.turn; this.log(`${s.name} played every tile and wins!`); return; }
      } else {
        if (g.pool.length) { s.rack.push(g.pool.shift()); g.passes = 0; } else g.passes++;
        g.lastMove = { seat: g.turn, drew: true }; this.log(`${s.name} drew a tile.`);
        if (this.endIfStuck()) return;
      }
      this.next();
    }
  }
  async invites(creator) {
    try {
      const g = this.g, tf = await this.env.VOICE.get('tfstat', 'json'); if (!tf || tf.status !== 'TWILIO_APPROVED') return;
      const subs = (await this.env.VOICE.get('fsub:' + g.hh, 'json')) || [], tw = await this.env.VOICE.get('cfg:twilio', 'json'); if (!tw) return;
      const mama = (g.seats.find(x => x.mama) || {}).name || 'your family', host = g.seats[creator] ? g.seats[creator].name : mama;
      for (const [k, s] of g.seats.entries()) {
        if (k === creator || s.kind !== 'human' || s.mama || k === g.turn) continue;
        const p = subs.find(x => x.name.toLowerCase().split(' ')[0] === s.name.toLowerCase().split(' ')[0]); if (!p) continue;
        await fetch(`https://api.twilio.com/2010-04-01/Accounts/${tw.sid}/Messages.json`, { method: 'POST', headers: { Authorization: 'Basic ' + btoa(tw.sid + ':' + tw.token), 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ To: p.phone, From: tw.from, Body: `Elder Link Daily: ${host} started a Rummikub game with ${mama === host ? 'you' : mama + ' and you'}! Play here: https://elderlinkdaily.com/rummikub/?g=${g.code}&n=${encodeURIComponent(s.name)} Reply STOP to opt out.` }) });
      }
    } catch (e) {}
  }
  async alertTurn() {
    const g = this.g, s = g.seats[g.turn]; if (g.status !== 'play' || s.kind !== 'human' || s.mama || s.alerted === g.ver) return;
    s.alerted = g.ver;
    try {
      const tf = await this.env.VOICE.get('tfstat', 'json'); if (!tf || tf.status !== 'TWILIO_APPROVED') return;
      const subs = (await this.env.VOICE.get('fsub:' + g.hh, 'json')) || [];
      const p = subs.find(x => x.name.toLowerCase().split(' ')[0] === s.name.toLowerCase().split(' ')[0]); if (!p) return;
      const tw = await this.env.VOICE.get('cfg:twilio', 'json'); if (!tw) return;
      const mama = (g.seats.find(x => x.mama) || {}).name || 'your family';
      await fetch(`https://api.twilio.com/2010-04-01/Accounts/${tw.sid}/Messages.json`, { method: 'POST', headers: { Authorization: 'Basic ' + btoa(tw.sid + ':' + tw.token), 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ To: p.phone, From: tw.from, Body: `Elder Link Daily: It's your turn in Rummikub with ${mama}! https://elderlinkdaily.com/rummikub/?g=${g.code}&n=${encodeURIComponent(s.name)} Reply STOP to opt out.` }) });
    } catch (e) {}
  }
  async fetch(request) { try { return await this.handle(request); } catch (e) { return J({ ok: false, why: 'Server error: ' + (e && e.message), stack: String(e && e.stack).slice(0, 400) }, 500); } }
  async handle(request) {
    const url = new URL(request.url), act = url.pathname.split('/').pop();
    const body = request.method === 'POST' ? JSON.parse((await request.text()) || '{}') : {};
    if (act === 'idxput') { const m = (await this.state.storage.get('idx')) || {}; m[body.code] = body; const keep = Object.values(m).sort((a, b) => b.updated - a.updated).slice(0, 40); const n = {}; keep.forEach(x => n[x.code] = x); await this.state.storage.put('idx', n); return J({ ok: true }); }
    if (act === 'idxget') { const m = (await this.state.storage.get('idx')) || {}; return J(Object.values(m).filter(x => Date.now() - x.updated < 30 * 864e5).sort((a, b) => b.updated - a.updated)); }
    if (act === 'init') {
      if (await this.load()) return J({ ok: false, why: 'exists' }, 409);
      const pool = newPool(); const seats = body.seats.map(s => ({ name: String(s.name).slice(0, 20), kind: s.kind === 'bot' ? 'bot' : 'human', mama: !!s.mama, level: s.level, rack: pool.splice(0, 14), opened: false, tok: null }));
      this.g = { code: body.code, hh: body.hh, created: Date.now(), ver: 0, status: 'play', seats, pool, table: [], turn: 0, passes: 0, log: [], winner: null, lastMove: null };
      this.log(`New game: ${seats.map(s => s.name).join(', ')}. ${seats[0].name} goes first.`);
      const toks = {}; if (body.claim != null) { const t = rnd(16); seats[body.claim].tok = t; toks[body.claim] = t; }
      if (body.mamaTok) { const k = seats.findIndex(s => s.mama); if (k >= 0 && !seats[k].tok) seats[k].tok = body.mamaTok; }
      this.runBots(); await this.save(); await this.alertTurn(); await this.invites(body.claim);
      return J({ ok: true, code: body.code, tok: toks[body.claim] || null });
    }
    if (!(await this.load())) return J({ ok: false, why: 'No game with that code.' }, 404);
    const g = this.g, i = this.seatByTok(body.tok || url.searchParams.get('tok'));
    if (act === 'state') { const v = +(url.searchParams.get('v') || -1); if (v === g.ver && i >= 0) return J({ same: true, ver: g.ver }); return J(this.view(i)); }
    if (act === 'claim') {
      const k = +body.seat; const s = g.seats[k]; if (!s || s.kind !== 'human') return J({ ok: false, why: 'That seat isn’t open.' }, 400);
      if (s.tok && !body.force) return J({ ok: false, why: `${s.name} has already joined on another device. Tap “That’s me” again to switch to this one.`, taken: true }, 409);
      s.tok = body.mamaTok && s.mama ? body.mamaTok : rnd(16); await this.save(); return J({ ok: true, tok: s.tok, seat: k });
    }
    if (i < 0) return J({ ok: false, why: 'Join the game first.' }, 403);
    if (act === 'end') { g.status = 'over'; g.winner = null; this.log(`${g.seats[i].name} ended the game.`); await this.save(); return J({ ok: true }); }
    if (g.status !== 'play') return J({ ok: false, why: 'This game is over.' }, 400);
    if (act === 'nudge') { this.log(`${g.seats[i].name} says: your turn, ${g.seats[g.turn].name}!`); const s = g.seats[g.turn]; s.alerted = -1; await this.save(); await this.alertTurn(); return J({ ok: true }); }
    if (g.turn !== i) return J({ ok: false, why: `It’s ${g.seats[g.turn].name}’s turn.` }, 400);
    const s = g.seats[i];
    if (act === 'draw') {
      let drew = null; if (g.pool.length) { drew = g.pool.shift(); s.rack.push(drew); g.passes = 0; } else g.passes++;
      g.lastMove = { seat: i, drew: true }; this.log(`${s.name} drew a tile.`);
      if (!this.endIfStuck()) { this.next(); this.runBots(); }
      await this.save(); await this.alertTurn(); return J({ ok: true, drew, view: this.view(i) });
    }
    if (act === 'play') {
      const c = checkTurn(g.table, body.table, s.rack, s.opened);
      if (!c.ok) return J({ ok: false, why: c.why, bad: c.bad || null }, 400);
      g.table = body.table.map(x => x.slice()); s.opened = true; s.rack = s.rack.filter(id => !c.played.includes(id)); g.passes = 0;
      g.lastMove = { seat: i, played: c.played };
      this.log(`${s.name} played ${c.played.length} tile${c.played.length > 1 ? 's' : ''}${c.played.length <= 3 ? ': ' + c.played.map(say).join(', ') : ''}.`);
      if (!s.rack.length) { g.status = 'over'; g.winner = i; this.log(`${s.name} played every tile and wins!`); }
      else { this.next(); this.runBots(); }
      await this.save(); await this.alertTurn(); return J({ ok: true, view: this.view(i) });
    }
    return J({ ok: false }, 404);
  }
}

export async function rkList(env, hh) { const r = await env.RK.get(env.RK.idFromName('idx:' + hh)).fetch('https://rk/idxget'); return (await r.json()).slice(0, 12); }
/* worker-side routes: /rkapi/new, /rkapi/mine, /rkapi/g/<code>/<act> */
export async function rkRoute(request, env, url) {
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[1] === 'new' && request.method === 'POST') {
    const b = JSON.parse(await request.text());
    const hh = (b.hh || 'main').replace(/[^a-z0-9]/g, '') || 'main';
    const seats = (b.seats || []).slice(0, 4).filter(s => s && s.name); if (seats.length < 2) return J({ ok: false, why: 'Pick at least one other player.' }, 400);
    const code = rnd(6).toUpperCase();
    const stub = env.RK.get(env.RK.idFromName(code));
    const r = await stub.fetch('https://rk/init', { method: 'POST', body: JSON.stringify({ code, hh, seats, claim: b.claim, mamaTok: b.mamaTok }) });
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }
  if (parts[1] === 'mine') {
    const hh = (url.searchParams.get('h') || 'main').replace(/[^a-z0-9]/g, '') || 'main';
    return J(await rkList(env, hh));
  }
  if (parts[1] === 'g' && parts[2]) {
    const code = parts[2].toUpperCase().replace(/[^A-Z0-9]/g, ''); const stub = env.RK.get(env.RK.idFromName(code));
    const r = await stub.fetch(new Request('https://rk/' + (parts[3] || 'state') + url.search, { method: request.method, body: request.method === 'POST' ? await request.text() : undefined }));
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }
  return J({ ok: false }, 404);
}
