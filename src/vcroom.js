/* Video rooms: a tiny WebSocket "switchboard" so browsers can connect to each other directly (WebRTC). */
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

export class VcRoom {
  constructor(state, env) { this.state = state; this.env = env; }
  socks() { return this.state.getWebSockets().filter(w => { try { return !!w.deserializeAttachment(); } catch (e) { return false; } }); }
  bcast(m, except) { const s = JSON.stringify(m); for (const w of this.socks()) if (w !== except) { try { w.send(s); } catch (e) {} } }
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith('/count')) return J({ n: this.socks().length, names: this.socks().map(w => w.deserializeAttachment().name) });
    if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket only', { status: 426 });
    const id = (url.searchParams.get('id') || '').replace(/[^a-z0-9]/gi, '').slice(0, 16), name = (url.searchParams.get('name') || 'Guest').slice(0, 30);
    if (!id) return new Response('id', { status: 400 });
    for (const w of this.state.getWebSockets(id)) { try { w.close(4000, 'replaced'); } catch (e) {} }
    const [client, server] = Object.values(new WebSocketPair());
    this.state.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, name, cam: true });
    const peers = this.socks().filter(w => w !== server).map(w => w.deserializeAttachment());
    server.send(JSON.stringify({ t: 'peers', peers }));
    this.bcast({ t: 'join', id, name }, server);
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, msg) {
    let m; try { m = JSON.parse(msg); } catch (e) { return; }
    const me = ws.deserializeAttachment(); if (!me) return;
    if (m.t === 'ping') { ws.send('{"t":"pong"}'); return; }
    m.from = me.id; m.fromName = me.name;
    if (m.t === 'state') { me.cam = !!m.cam; me.mic = !!m.mic; ws.serializeAttachment(me); }
    if (m.to) { for (const w of this.state.getWebSockets(m.to)) { try { w.send(JSON.stringify(m)); } catch (e) {} } return; }
    this.bcast(m, ws);
  }
  async webSocketClose(ws) { this.gone(ws); }
  async webSocketError(ws) { this.gone(ws); }
  gone(ws) { let me = null; try { me = ws.deserializeAttachment(); ws.serializeAttachment(null); } catch (e) {} if (me) this.bcast({ t: 'leave', id: me.id, name: me.name }, ws); }
}

/* ICE servers: Cloudflare's free STUN, plus TURN relay if a TURN key is saved (cfg:turn = {id, token}) */
async function iceServers(env) {
  const out = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const t = await env.VOICE.get('cfg:turn', 'json');
  if (t && t.id && t.token) {
    try {
      const r = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${t.id}/credentials/generate-ice-servers`, { method: 'POST', headers: { Authorization: 'Bearer ' + t.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ttl: 86400 }) });
      if (r.ok) { const d = await r.json(); if (d.iceServers) return [].concat(d.iceServers); }
    } catch (e) {}
  }
  return out;
}

export async function vcRoute(request, env, url, helpers) {
  const p = url.pathname;
  if (p === '/vc/ws') {
    const room = (url.searchParams.get('room') || '').replace(/[^a-z0-9-]/gi, '').slice(0, 60);
    if (room.length < 6) return new Response('room', { status: 400 });
    return env.VC.get(env.VC.idFromName(room)).fetch(request);
  }
  if (p === '/vc/ice') return J({ iceServers: await iceServers(env) });
  if (p === '/vc/count') { const room = (url.searchParams.get('room') || '').replace(/[^a-z0-9-]/gi, ''); return env.VC.get(env.VC.idFromName(room)).fetch('https://vc/count'); }
  const hh = ((url.searchParams.get('h') || 'main').replace(/[^a-z0-9]/g, '')) || 'main';
  const dir = url.searchParams.get('dir') === 'out' ? 'out' : 'in';
  if (p === '/vc/ring' && request.method === 'GET') {
    const r = await env.VOICE.get('vcring:' + hh + ':' + dir, 'json');
    return J(r && Date.now() - r.at < 120e3 ? r : null);
  }
  if (p === '/vc/ring' && request.method === 'POST') {
    const b = await request.json().catch(() => ({}));
    if (b.cancel) { await env.VOICE.delete('vcring:' + hh + ':in'); await env.VOICE.delete('vcring:' + hh + ':out'); return J({ ok: true }); }
    const out = !!b.fromApp; /* out = from the senior's iPad to family; in = family calling the senior (family key required) */
    if (!out && !(helpers && helpers.famAuth && await helpers.famAuth(env, url))) return J({ ok: false, why: 'family link required' }, 403);
    const room = String(b.room || '').replace(/[^a-z0-9-]/gi, '').slice(0, 60), from = String(b.from || '').slice(0, 30);
    if (room.length < 10 || !from) return J({ ok: false }, 400);
    const to = Array.isArray(b.to) ? b.to.map(x => String(x).slice(0, 30)).slice(0, 8) : [];
    let allTo = to;
    if (out) { const prev = await env.VOICE.get('vcring:' + hh + ':out', 'json'); if (prev && prev.room === room) allTo = [...new Set([...(prev.to || []), ...to])].slice(0, 12); }
    const ring = { room, from, to: allTo, at: Date.now(), id: Math.random().toString(36).slice(2, 9) };
    await env.VOICE.put('vcring:' + hh + ':' + (out ? 'out' : 'in'), JSON.stringify(ring), { expirationTtl: 300 });
    let texted = 0;
    if (out && helpers && helpers.textByName && to.length) for (const n of to) if (await helpers.textByName(env, hh, n, `${from} is calling you on video! Tap to join: https://elderlinkdaily.com/call/?room=${room}&name=${encodeURIComponent(n)}`)) texted++;
    return J({ ok: true, texted });
  }
  return J({ ok: false }, 404);
}
