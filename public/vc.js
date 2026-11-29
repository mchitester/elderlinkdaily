/* Elder Link video: everyone in a room connects directly to everyone else (works well for up to ~6 people). */
window.VC = (function () {
  let ws = null, room = '', name = '', me = '', local = null, closed = false, pingT = null, cb = {};
  let ice = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
  const peers = {}; let camOn = true, micOn = true;
  const fire = () => { try { cb.onChange && cb.onChange(); } catch (e) {} };
  const send = m => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };

  async function start(opts) {
    cb = opts || {}; room = opts.room; name = opts.name || 'Guest'; closed = false;
    me = (localStorage.getItem('vc_id') || Math.random().toString(36).slice(2, 10)); try { localStorage.setItem('vc_id', me); } catch (e) {}
    me = me + Math.random().toString(36).slice(2, 4);
    try { const r = await fetch('/vc/ice'); const j = await r.json(); if (j.iceServers && j.iceServers.length) ice = j.iceServers; } catch (e) {}
    try {
      local = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 20, max: 24 } }, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      try { local = await navigator.mediaDevices.getUserMedia({ audio: true }); camOn = false; cb.onError && cb.onError('nocam'); }
      catch (e2) { local = null; camOn = false; micOn = false; cb.onError && cb.onError('nomedia'); }
    }
    cb.onLocal && cb.onLocal(local);
    connect();
  }
  function connect() {
    if (closed) return;
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/vc/ws?room=' + encodeURIComponent(room) + '&id=' + me + '&name=' + encodeURIComponent(name));
    ws.onopen = () => { send({ t: 'state', cam: camOn, mic: micOn }); clearInterval(pingT); pingT = setInterval(() => send({ t: 'ping' }), 25000); cb.onStatus && cb.onStatus('open'); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } handle(m); };
    ws.onclose = () => { clearInterval(pingT); cb.onStatus && cb.onStatus('closed'); if (!closed) setTimeout(connect, 2500); };
  }
  function handle(m) {
    if (m.t === 'peers') m.peers.forEach(p => { if (p.id !== me) mk(p.id, p.name, true, p.cam); });
    else if (m.t === 'join') { if (!peers[m.id]) mk(m.id, m.name, false); }
    else if (m.t === 'leave') drop(m.id);
    else if (m.t === 'sig') onSig(m);
    else if (m.t === 'state') { const p = peers[m.from]; if (p) { p.cam = m.cam; p.mic = m.mic; fire(); } }
    else if (m.t === 'hi') { const p = peers[m.from]; if (p) { p.name = m.fromName; fire(); } }
  }
  function mk(id, nm, initiator, cam) {
    if (peers[id]) drop(id, true);
    const pc = new RTCPeerConnection({ iceServers: ice });
    const p = { id, name: nm, pc, stream: new MediaStream(), cam: cam !== false, mic: true, q: [], init: initiator };
    peers[id] = p;
    if (local) local.getTracks().forEach(t => pc.addTrack(t, local));
    pc.ontrack = e => { const s = e.streams && e.streams[0]; if (s) p.stream = s; else p.stream.addTrack(e.track); fire(); };
    pc.onicecandidate = e => { if (e.candidate) send({ t: 'sig', to: id, c: e.candidate }); };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' && p.init) { pc.createOffer({ iceRestart: true }).then(o => pc.setLocalDescription(o)).then(() => send({ t: 'sig', to: id, d: pc.localDescription })).catch(() => {}); }
      fire();
    };
    if (initiator) pc.createOffer().then(o => pc.setLocalDescription(o)).then(() => send({ t: 'sig', to: id, d: pc.localDescription })).catch(() => {});
    send({ t: 'state', cam: camOn, mic: micOn });
    fire(); return p;
  }
  async function onSig(m) {
    let p = peers[m.from]; if (!p) p = mk(m.from, m.fromName, false);
    try {
      if (m.d) {
        await p.pc.setRemoteDescription(m.d);
        if (m.d.type === 'offer') { const a = await p.pc.createAnswer(); await p.pc.setLocalDescription(a); send({ t: 'sig', to: m.from, d: p.pc.localDescription }); }
        for (const c of p.q.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      } else if (m.c) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(m.c).catch(() => {}); else p.q.push(m.c);
      }
    } catch (e) {}
  }
  function drop(id, quiet) { const p = peers[id]; if (!p) return; try { p.pc.close(); } catch (e) {} delete peers[id]; if (!quiet) fire(); }
  function stop() {
    closed = true; clearInterval(pingT);
    Object.keys(peers).forEach(id => drop(id, true));
    try { ws && ws.close(); } catch (e) {}
    if (local) local.getTracks().forEach(t => t.stop()); local = null; fire();
  }
  function setCam(on) { camOn = on; if (local) local.getVideoTracks().forEach(t => t.enabled = on); send({ t: 'state', cam: camOn, mic: micOn }); fire(); }
  function setMic(on) { micOn = on; if (local) local.getAudioTracks().forEach(t => t.enabled = on); send({ t: 'state', cam: camOn, mic: micOn }); fire(); }
  /* attach a stream to a <video>, iPad-safe */
  function attach(v, stream, mute) {
    if (!v || !stream) return; if (v.srcObject !== stream) v.srcObject = stream;
    v.muted = !!mute; v.playsInline = true; v.setAttribute('playsinline', ''); v.autoplay = true;
    const pr = v.play(); if (pr && pr.catch) pr.catch(() => {});
  }
  return {
    start, stop, setCam, setMic, attach,
    get peers() { return Object.values(peers); }, get local() { return local; },
    get cam() { return camOn; }, get mic() { return micOn; }, get name() { return name; },
    live: p => p.pc && ['connected', 'completed'].includes(p.pc.connectionState || p.pc.iceConnectionState),
  };
})();
