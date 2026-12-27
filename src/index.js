import { RkRoom, rkRoute, rkList, rkReminders } from './rkroom.js';
export { RkRoom };
import { VcRoom, vcRoute } from './vcroom.js';
export { VcRoom };
// Elder Link Daily worker: static files, Range support for audio, and Laurie's voice (/tts).
const VOICE_ID = 'Rfr8Cn9daYiYJv4iZLHl';
const VER = 'v3';
const DAILY_CHAR_CAP = 8000;
// Voice-cost protection for families other than Mama C ("main"): each family gets a daily and monthly
// allowance of new copied-voice speech; all other families together share a daily pool, so Mama C always has room.
// Saved lines and real booth recordings are free and never count. Over the limit, the iPad's own voice reads instead.
const HH_DAY_CAP = 1500, HH_MONTH_CAP = 12000, OTHERS_DAY_CAP = 4000;

async function sha(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

async function tts(request, env, url) {
  const ref = request.headers.get('Referer') || request.headers.get('Origin') || '';
  const okRef = /^https:\/\/((www\.)?elderlinkdaily\.com|[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev|[a-z0-9.-]*claudeusercontent\.com|claude\.ai)(\/|$)/.test(ref) || url.searchParams.get('k') === env.WARM_KEY && env.WARM_KEY
    // Some iPads send no Referer at all; accept the app's own same-site requests too.
    || /^same-(origin|site)$/.test(request.headers.get('Sec-Fetch-Site') || '')
    || request.headers.get('X-Eld') === '1';
  if (!okRef) return new Response('forbidden', { status: 403 });
  let text = (url.searchParams.get('t') || '').replace(/\s+/g, ' ').trim();
  if (!text || text.length > 900) return new Response('bad text', { status: 400 });
  const hhv = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  let voiceId = VOICE_ID;
  if (hhv) { const v = await env.VOICE.get('hhv:' + hhv, 'json'); if (v && v.id) voiceId = v.id; else return new Response('no custom voice', { status: 404 }); }
  const rec = await env.VOICE.getWithMetadata((voiceId === VOICE_ID ? 'rec:' : 'rec:' + hhv + ':') + await sha(norm(text)), 'arrayBuffer');
  if (rec.value && url.searchParams.get('cut')) {
    const ck = (voiceId === VOICE_ID ? 'rec:' : 'rec:' + hhv + ':') + await sha(norm(text)); const c = await env.VOICE.get('cut:' + ck, 'json');
    return new Response(rec.value, { headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': (rec.metadata && rec.metadata.type) || 'audio/mp4', 'Cache-Control': 'no-cache', 'X-Voice': 'rec', 'X-Cut': c && c.a != null ? c.a + ',' + (c.b == null ? '' : c.b) : '', 'Access-Control-Expose-Headers': 'X-Voice, X-Video, X-Cut' } });
  }
  if (!rec.value && url.searchParams.get('rec_only')) return new Response('no recording', { status: 404, headers: { 'Access-Control-Allow-Origin': '*' } });
  if (rec.value) return new Response(rec.value, { headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': (rec.metadata && rec.metadata.type) || 'audio/mp4', 'Cache-Control': 'no-cache', 'X-Voice': 'rec', 'X-Video': /^video\//.test((rec.metadata && rec.metadata.type) || '') ? '1' : '0', 'Access-Control-Expose-Headers': 'X-Voice, X-Video' } });
  const key = VER + ':' + (voiceId === VOICE_ID ? '' : voiceId + ':') + await sha(text);
  const hit = env.VOICE && await env.VOICE.get(key, 'arrayBuffer');
  const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'X-Voice', 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-cache', 'X-Voice': 'cache' };
  if (hit) return new Response(hit, { headers });
  const apiKey = env.ELEVEN_KEY || await env.VOICE.get('cfg:eleven');
  if (!apiKey) return new Response('no key', { status: 503 });
  // daily spending guard
  const day = 'chars:' + new Date().toISOString().slice(0, 10);
  const used = Number(await env.VOICE.get(day) || 0);
  if (used + text.length > DAILY_CHAR_CAP && url.searchParams.get('k') !== env.WARM_KEY) return new Response('daily cap', { status: 429 });
  const who = (url.searchParams.get('u') || hhv || '').replace(/[^a-z0-9]/g, '');
  const mon = new Date().toISOString().slice(0, 7), dayS = new Date().toISOString().slice(0, 10);
  let hhDay = 0, hhMon = 0, others = 0, monCap = HH_MONTH_CAP;
  if (who && who !== 'main') {
    [hhDay, hhMon, others] = (await Promise.all([env.VOICE.get('vu:' + who + ':' + dayS), env.VOICE.get('vu:' + who + ':' + mon), env.VOICE.get('vu:others:' + dayS)])).map(x => Number(x || 0));
    const lim = await env.VOICE.get('vlim:' + who); if (lim != null && lim !== '') monCap = Number(lim);
    const dayCap = Math.max(HH_DAY_CAP, Math.round(monCap / 8));
    if (hhDay + text.length > dayCap || hhMon + text.length > monCap || others + text.length > OTHERS_DAY_CAP) return new Response('family voice limit', { status: 429 });
  }
  const model = 'eleven_multilingual_v2';
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.4, similarity_boost: 1.0, style: 0.3, use_speaker_boost: true } })
  });
  if (!r.ok) return new Response('tts error ' + r.status, { status: 502 });
  const buf = await r.arrayBuffer();
  await env.VOICE.put(key, buf);
  await env.VOICE.put(day, String(used + text.length), { expirationTtl: 3 * 86400 });
  if (who && who !== 'main') await Promise.all([
    env.VOICE.put('vu:' + who + ':' + dayS, String(hhDay + text.length), { expirationTtl: 3 * 86400 }),
    env.VOICE.put('vu:' + who + ':' + mon, String(hhMon + text.length), { expirationTtl: 70 * 86400 }),
    env.VOICE.put('vu:others:' + dayS, String(others + text.length), { expirationTtl: 3 * 86400 })]);
  headers['X-Voice'] = 'new';
  return new Response(buf, { headers });
}

const LAURIE_HASH = '3389ffb066991f7714f4676370e5615caab1e0a9a5499647f96b507e049adbd0';
const norm = t => String(t).toLowerCase().replace(/[\u2018\u2019\u201c\u201d'"]/g,'').replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim();

async function recAuth(env, url) {
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  const k = url.searchParams.get('k') || '';
  if (hh) return (await env.VOICE.get('hhk:' + hh)) === await sha(k) ? 'rec:' + hh + ':' : null;
  return (await sha(k)) === LAURIE_HASH ? 'rec:' : null;
}

async function recSave(request, env, url) {
  const pre = await recAuth(env, url);
  if (!pre) return new Response('forbidden', { status: 403 });
  const text = url.searchParams.get('t') || '';
  const n = norm(text);
  if (!n) return new Response('bad', { status: 400 });
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 2000 || buf.byteLength > 12e6) return new Response('bad size', { status: 400 });
  const type = request.headers.get('Content-Type') || 'audio/mp4';
  const key = pre + await sha(n);
  await env.VOICE.put(key, buf, { metadata: { type, text: text.slice(0, 300), at: Date.now() } });
  if (pre === 'rec:' && /mama c/i.test(text)) { try { await nameCut(env, key, buf, type, text); } catch (e) {} }
  return new Response('saved', { headers: { 'Access-Control-Allow-Origin': '*' } });
}

/* Find where "Mama C" is spoken in one of Laurie's recordings, so the app can swap in another family's name. */
async function nameCut(env, key, buf, type, text) {
  if ((text.match(/mama c/gi) || []).length !== 1) { await env.VOICE.put('cut:' + key, JSON.stringify({ skip: 'count' })); return null; }
  const apiKey = env.ELEVEN_KEY || await env.VOICE.get('cfg:eleven');
  const fd = new FormData(); fd.append('file', new Blob([buf], { type }), /video/.test(type) ? 'line.mp4' : 'line.m4a'); fd.append('text', text);
  const r = await fetch('https://api.elevenlabs.io/v1/forced-alignment', { method: 'POST', headers: { 'xi-api-key': apiKey }, body: fd });
  if (!r.ok) return null;
  const w = ((await r.json()).words || []).filter(x => x.text.trim());
  const i = w.findIndex((x, k) => /^mama$/i.test(x.text.replace(/[^a-z]/gi, '')) && w[k + 1] && /^c$/i.test(w[k + 1].text.replace(/[^a-z]/gi, '')));
  if (i < 0) { await env.VOICE.put('cut:' + key, JSON.stringify({ skip: 'nomatch' })); return null; }
  const prevEnd = i > 0 ? w[i - 1].end : 0, a = Math.max(prevEnd, w[i].start - 0.04);
  const b = w[i + 2] ? Math.max(w[i + 1].end, w[i + 2].start - 0.03) : null;
  const cut = { a: +a.toFixed(3), b: b == null ? null : +b.toFixed(3) };
  await env.VOICE.put('cut:' + key, JSON.stringify(cut)); return cut;
}
async function cutsBackfill(env, url) {
  if (!await adminOk(url)) return new Response('forbidden', { status: 403 });
  let cursor, done = 0, todo = 0; const max = Number(url.searchParams.get('n') || 12);
  do {
    const l = await env.VOICE.list({ prefix: 'rec:', cursor }); cursor = l.list_complete ? null : l.cursor;
    for (const k of l.keys) {
      if (k.name.split(':').length !== 2 || !k.metadata || !/mama c/i.test(k.metadata.text || '')) continue;
      if (await env.VOICE.get('cut:' + k.name)) continue;
      if (done >= max) { todo++; continue; }
      const v = await env.VOICE.getWithMetadata(k.name, 'arrayBuffer');
      await nameCut(env, k.name, v.value, (v.metadata && v.metadata.type) || 'audio/mp4', v.metadata.text); done++;
    }
  } while (cursor);
  return J({ done, left: todo });
}
const NAME_V = [['ex', '!'], ['calm', '.'], ['q', '?'], ['mid', ',']];
const nameText = (v, p, nm) => `[name:${v}] ${nm}${p}`;
async function recNames(env, url) {
  const pre = await recAuth(env, url); if (pre !== 'rec:') return J([], 403);
  const hs = await households(env); const out = [];
  for (const o of hs) { const nm = o.rep && o.rep.name; if (o.h === 'main' || /^zz/.test(o.h) || !nm || /^mama c$/i.test(nm)) continue; if (!out.some(x => x.name === nm)) out.push({ name: nm }); }
  return J(out);
}

async function recList(env, url) {
  const pre = await recAuth(env, url);
  if (!pre) return new Response('forbidden', { status: 403 });
  let out = [], cursor;
  do { const l = await env.VOICE.list({ prefix: pre, cursor }); out = out.concat(l.keys.filter(k => pre !== 'rec:' || /^rec:[0-9a-f]{64}$/.test(k.name)).filter(k => k.metadata && k.metadata.text).map(k => url.searchParams.get('full') ? { t: k.metadata.text, v: /^video\//.test(k.metadata.type || '') } : k.metadata.text)); cursor = l.list_complete ? null : l.cursor; } while (cursor);
  return new Response(JSON.stringify(out.map(x => typeof x === 'string' ? norm(x) : { t: norm(x.t), v: x.v })), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}

async function recGet(env, url) {
  const t = url.searchParams.get('t') || '';
  const r = await env.VOICE.getWithMetadata('rec:' + await sha(norm(t)), 'arrayBuffer');
  if (!r.value) return new Response('none', { status: 404 });
  return new Response(r.value, { headers: { 'Content-Type': (r.metadata && r.metadata.type) || 'audio/mp4', 'Cache-Control': 'no-store' } });
}


async function hhCheck(env, hh, hk) {
  if (!hh || hk.length < 8) return false;
  const stored = await env.VOICE.get('hhk:' + hh); const h2 = await sha(hk);
  if (!stored) { await env.VOICE.put('hhk:' + hh, h2); return true; }
  return stored === h2;
}

async function voiceNew(request, env, url) {
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  if (!await hhCheck(env, hh, url.searchParams.get('hk') || '')) return new Response('forbidden', { status: 403 });
  const name = (url.searchParams.get('name') || 'Narrator').slice(0, 40);
  const apiKey = env.ELEVEN_KEY || await env.VOICE.get('cfg:eleven');
  const audio = await request.arrayBuffer();
  if (audio.byteLength < 50000 || audio.byteLength > 20e6) return new Response('Recording too short. Please read for at least a minute.', { status: 400 });
  const type = request.headers.get('Content-Type') || 'audio/mp4';
  const fd = new FormData();
  fd.append('name', `Elder Link – ${name} (${hh})`);
  fd.append('description', 'Narrator voice for an Elder Link Daily household');
  fd.append('remove_background_noise', 'true');
  fd.append('files', new Blob([audio], { type }), type.includes('webm') ? 'sample.webm' : 'sample.m4a');
  const r = await fetch('https://api.elevenlabs.io/v1/voices/add', { method: 'POST', headers: { 'xi-api-key': apiKey }, body: fd });
  const txt = await r.text();
  if (!r.ok) {
    const why = /permission|missing_permissions|unauthor/i.test(txt) ? 'needs-permission' : /voice_limit|limit/i.test(txt) ? 'no-slots' : 'error';
    return new Response(JSON.stringify({ ok: false, why, status: r.status, detail: txt.slice(0, 300) }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
  const id = JSON.parse(txt).voice_id;
  const old = await env.VOICE.get('hhv:' + hh, 'json');
  await env.VOICE.put('hhv:' + hh, JSON.stringify({ id, name, at: Date.now() }));
  if (old && old.id && old.id !== id) { try { await fetch('https://api.elevenlabs.io/v1/voices/' + old.id, { method: 'DELETE', headers: { 'xi-api-key': apiKey } }); } catch (e) {} }
  return new Response(JSON.stringify({ ok: true, name }), { headers: { 'Content-Type': 'application/json' } });
}


const ADMIN_HASH = '09afc38c0641a653fc31d7982cda8668b99c8aa12ec7faf8601015c25c40322d';
const LABELS = { name: 'Name', born: 'Year born', narrator: 'Narrator name', voiceMode: 'Narrator voice (laurie / custom / ipad)', adminPin: 'Helper PIN (blank = no lock)', size: 'Text size (L / XL)',
  breaks: 'Breaks during games', breakMin: 'Minutes between breaks', help: 'Highlight playable cards', speak: 'Narration on', sound: 'Sound effects', autoplay: 'Auto-play games',
  mealsOn: 'Meal reminders', showerOn: 'Shower reminders', water: 'Water reminders', o2On: 'Oxygen checks', o2Min: 'Oxygen low warning %', callsOn: 'Call-family reminders', callsPerDay: 'Calls per day', callers: 'Family to call (comma list)',
  storyOn: 'Stories', mystOn: 'Mysteries', singOn: 'Sing-along', inspOn: 'Inspiration', movieOn: 'Movie night', movieFree: 'Movies free (no ticket)', qotdAuto: 'Auto question of the day',
  lauSpeed: 'Voice speed (1, 1.12, 1.25)', lauPtsMin: 'Points reminder every N min (0 = off)', tapMin: 'Tap-the-picture every N min (0 = off)', others: 'Card opponents (comma list)', reportOn: 'Send activity report' };

async function adminOk(url) { return (await sha(url.searchParams.get('a') || '')) === ADMIN_HASH; }

async function households(env) {
  const out = [];
  const lr = await env.VOICE.list({ prefix: 'rep:2' });
  const lastLegacy = lr.keys.map(k => k.name).filter(n => /^rep:\d{4}-/.test(n)).sort().pop();
  out.push({ h: 'main', label: 'Mama C (original iPad)', rep: lastLegacy ? await env.VOICE.get(lastLegacy, 'json') : null });
  const hk = await env.VOICE.list({ prefix: 'hhk:' });
  for (const k of hk.keys) {
    const h = k.name.slice(4); if (h.startsWith('zztest')) continue;
    const l = await env.VOICE.list({ prefix: 'rep:' + h + ':' });
    const last = l.keys.map(x => x.name).sort().pop();
    out.push({ h, rep: last ? await env.VOICE.get(last, 'json') : null });
  }
  for (const o of out) o.push = await env.VOICE.get('cfg:' + o.h, 'json');
  return out;
}

async function adminPage(env, url) {
  if (!await adminOk(url)) return new Response('Not found', { status: 404 });
  const hs = await households(env);
  const monK = new Date().toISOString().slice(0, 7);
  await Promise.all(hs.map(async o => { if (o.h === 'main') return; const nm = o.rep && o.rep.name;
    if (nm) { o.nmRec = 0; for (const [v, pu] of NAME_V) if (await env.VOICE.get('rec:' + await sha(norm(nameText(v, pu, nm))))) o.nmRec++; } o.vu = Number(await env.VOICE.get('vu:' + o.h + ':' + monK) || 0); const l = await env.VOICE.get('vlim:' + o.h); o.vlim = l == null || l === '' ? HH_MONTH_CAP : Number(l); }));
  const fq = (await env.VOICE.get('facq', 'json')) || [];
  const jr = ((await env.VOICE.get('joinreq', 'json')) || []).slice().reverse();
  const dr = ((await env.VOICE.get('donreq', 'json')) || []).slice().reverse();
  const a = esc(url.searchParams.get('a'));
  const card = o => {
    const r = o.rep || {}, cfg = r.cfg || {};
    const fields = Object.keys(LABELS).filter(k => k in cfg || ['adminPin', 'name', 'born', 'narrator', 'voiceMode'].includes(k)).map(k => {
      const v = cfg[k];
      const val = Array.isArray(v) ? v.filter(Boolean).join(', ') : (v ?? '');
      if (typeof v === 'boolean') return `<label class="f"><span>${LABELS[k]}</span><select name="${k}"><option value="">(no change)</option><option value="true"${v ? ' data-cur' : ''}>On${v ? ' (now)' : ''}</option><option value="false"${!v ? ' data-cur' : ''}>Off${!v ? ' (now)' : ''}</option></select></label>`;
      return `<label class="f"><span>${LABELS[k]}</span><input name="${k}" placeholder="${esc(k === 'adminPin' ? '(hidden)' : val)}" data-type="${Array.isArray(v) ? 'list' : typeof v}"></label>`;
    }).join('');
    return `<section><h2>${esc(o.label || (r.name ? r.name + '’s iPad' : 'Household ' + o.h))}</h2>
      <p class="u">Last seen: ${r.updated ? new Date(r.updated).toLocaleString('en-US', { timeZone: 'America/New_York' }) : 'never'} · App ${esc(r.ver || '?')} · Voice ${esc(r.voice || '?')} · ID ${o.h}</p>
      ${o.h !== 'main' ? `<p class="u">🎙️ Copied-voice speech this month: <b>${(o.vu || 0).toLocaleString()}</b> of ${(o.vlim || 0).toLocaleString()} characters (about $${((o.vu || 0) * 0.00015).toFixed(2)}). Over the limit, the iPad voice reads instead.</p>` : '<p class="u">🎙️ Mama C has no voice limit.</p>'}
      ${o.h !== 'main' && o.rep && o.rep.name ? `<p class="u">🗣️ Laurie saying “${esc(o.rep.name)}”: <b>${o.nmRec || 0} of 4</b> recorded${(o.nmRec || 0) < 4 ? ' (it’s waiting at the top of Laurie’s booth)' : ' ✔ Laurie’s real recordings now use their name'}.</p>` : ''}
      ${o.push ? `<p class="pend">Pending change (sent ${new Date(o.push.v).toLocaleString('en-US', { timeZone: 'America/New_York' })}): ${esc(JSON.stringify(o.push.set))}</p>` : ''}
      <details><summary>Change settings</summary><form data-h="${o.h}">${fields}${o.h !== 'main' ? `<label class="f"><span>Monthly copied-voice allowance (characters; default ${HH_MONTH_CAP.toLocaleString()}, 0 = iPad voice only)</span><input name="vlim" placeholder="${o.vlim}" data-type="number"></label>` : ''}<button type="submit">Send changes</button><p class="u">Only fields you fill in are changed. They apply the next time the app is open (within 10 minutes).</p></form></details></section>`;
  };
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Elder Link Admin</title>
<style>body{font-family:-apple-system,system-ui,sans-serif;background:#f7f2e8;color:#1b2a4a;margin:0 auto;padding:16px;max-width:680px}h1{font-family:Georgia,serif}section{background:#fff;border-radius:16px;padding:14px 16px;margin:14px 0;box-shadow:0 2px 10px rgba(0,0,0,.06)}
h2{margin:0;font-size:1.2rem}.u{color:#888;font-size:.85rem}.pend{background:#fff6dc;padding:8px;border-radius:8px;font-size:.85rem;word-break:break-all}summary{cursor:pointer;font-weight:700;margin:8px 0}
.f{display:block;margin:8px 0}.f span{display:block;font-size:.85rem;font-weight:600;margin-bottom:2px}.f input,.f select{width:100%;box-sizing:border-box;padding:10px;border:1px solid #d8cdb4;border-radius:10px;font-size:1rem}
button{background:#2e6b47;color:#fff;border:0;border-radius:12px;padding:12px 18px;font-size:1rem;font-weight:700;margin-top:8px}</style></head><body>
<h1>🛠️ Elder Link Admin</h1>${dr.length ? `<section><h2>🎁 Tablet donations (${dr.filter(x => x.kind === 'give').length} offered · ${dr.filter(x => x.kind === 'need').length} needed)</h2>${dr.map(x => `<p>${x.kind === 'need' ? '🙋 <b>Needs a tablet</b>' : '🎁 <b>Has a tablet</b>'} · <b>${esc(x.name)}</b>${x.city ? ', ' + esc(x.city) : ''}${x.phone ? ' · ' + esc(x.phone) : ''}${x.email ? ' · ' + esc(x.email) : ''}${x.tablet ? '<br>📱 ' + esc(x.tablet) : ''}${x.note ? '<br>' + esc(x.note) : ''}<br><small class="u">${esc(new Date(x.at).toLocaleDateString('en-US', { timeZone: 'America/New_York' }))}</small></p>`).join('')}</section>` : ''}${jr.length ? `<section><h2>🏡 Communities asking to join (${jr.length})</h2>${jr.map(x => `<p><b>${esc(x.community)}</b>${x.city ? ', ' + esc(x.city) : ''} · ${esc(x.contact)}${x.phone ? ' · ' + esc(x.phone) : ''}${x.email ? ' · ' + esc(x.email) : ''}<br><small class="u">${esc(new Date(x.at).toLocaleDateString('en-US', { timeZone: 'America/New_York' }))}${x.note ? ' · ' + esc(x.note) : ''}</small></p>`).join('')}</section>` : ''}${(fq.length?`<section><h2>🗓️ Calendars waiting to be typed in</h2>${fq.map(x=>`<p>${esc(x.f)} · ${esc(x.m)} · <a href="/fac-photo?f=${esc(x.f)}&m=${esc(x.m)}" target="_blank">view photo</a></p>`).join('')}<p class="u">Ask Claude to type these in. Until then, users of that community can view the photo in the app.</p></section>`:'')}<p class="u">Every iPad using the app. Changes you send are applied the next time that iPad has the app open.</p>${hs.map(card).join('')}
<script>document.querySelectorAll('form').forEach(f=>f.onsubmit=async e=>{e.preventDefault();const set={};
f.querySelectorAll('input,select').forEach(i=>{const v=i.value.trim();if(i.name==='adminPin'&&v==='-'){set.adminPin='';return}if(v==='')return;const t=i.dataset.type;
 set[i.name]=i.tagName==='SELECT'?v==='true':t==='number'?Number(v):t==='list'?v.split(',').map(x=>x.trim()).filter(Boolean):v});
if(!Object.keys(set).length){alert('Fill in at least one field.');return}
const r=await fetch('/admin-push?a=${a}&h='+f.dataset.h,{method:'POST',body:JSON.stringify(set)});alert(r.ok?'Sent! It applies the next time the app is open.':'Something went wrong.');if(r.ok)location.reload()})</script></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

async function adminPush(request, env, url) {
  if (!await adminOk(url)) return new Response('forbidden', { status: 403 });
  const h = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  const set = JSON.parse(await request.text());
  if ('vlim' in set) { const v = String(set.vlim).trim(); delete set.vlim; if (v === '') await env.VOICE.delete('vlim:' + h); else await env.VOICE.put('vlim:' + h, String(Math.max(0, Math.round(Number(v) || 0)))); if (!Object.keys(set).length) return new Response('ok'); }
  const prev = await env.VOICE.get('cfg:' + h, 'json');
  const merged = Object.assign({}, prev && prev.set, set);
  await env.VOICE.put('cfg:' + h, JSON.stringify({ v: Date.now(), set: merged }), { expirationTtl: 60 * 86400 });
  return new Response('ok');
}

async function cfgGet(env, url) {
  const h = (url.searchParams.get('h') || 'main').replace(/[^a-z0-9]/g, '');
  if (h !== 'main') { const stored = await env.VOICE.get('hhk:' + h); if (!stored || stored !== await sha(url.searchParams.get('k') || '')) return new Response('{}', { headers: { 'Content-Type': 'application/json' } }); }
  const c = await env.VOICE.get('cfg:' + h);
  return new Response(c || '{}', { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
}


/* ---------- communities (facilities) and their activity calendars ---------- */
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const J = (o, st) => new Response(JSON.stringify(o), { status: st || 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } });
async function facList(env) { return (await env.VOICE.get('fac:list', 'json')) || []; }
async function facRoute(request, env, url) {
  const p = url.pathname, f = slug(url.searchParams.get('f') || ''), m = (url.searchParams.get('m') || '').replace(/[^0-9-]/g, '').slice(0, 7);
  if (p === '/fac-list') return J(await facList(env));
  if (p === '/fac-events') {
    const ev = await env.VOICE.get(`fac:${f}:${m}`, 'json');
    const ph = await env.VOICE.get(`facph:${f}:${m}`, 'json');
    const nl = await env.VOICE.get(`facnl:${f}:${m}`, 'json');
    return J({ events: ev ? ev.events : null, photo: !!ph, photoAt: ph && ph.at, nl: nl || null });
  }
  if (p === '/fac-rotm' && request.method === 'GET') {
    const v = await env.VOICE.get(`facrotm:${f}:${m}`, 'arrayBuffer');
    if (!v) return new Response('none', { status: 404 });
    return new Response(v, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' } });
  }
  if (p === '/fac-photo' && request.method === 'GET') {
    const r = await env.VOICE.getWithMetadata(`facimg:${f}:${m}`, 'arrayBuffer');
    if (!r.value) return new Response('none', { status: 404 });
    return new Response(r.value, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache' } });
  }
  // household-, upload-link- or admin-authorised writes
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  const admin = await adminOk(url);
  if (p === '/fac-ukey' && admin) { await env.VOICE.put('facuk:' + f, await sha(url.searchParams.get('u') || '')); return J({ ok: true }); }
  if (p === '/fac-info') { const uk = await env.VOICE.get('facuk:' + f); if (!uk || uk !== await sha(url.searchParams.get('u') || '')) return J({ ok: false }, 403); const fl = (await facList(env)).find(x => x.id === f); return J({ ok: true, name: fl ? fl.name : f }); }
  const upOk = (p === '/fac-photo') && f && (await env.VOICE.get('facuk:' + f)) === await sha(url.searchParams.get('u') || 'x');
  const mainOk = !hh && /^https:\/\/(www\.)?elderlinkdaily\.com/.test(request.headers.get('Referer') || request.headers.get('Origin') || '');
  if (!admin && !upOk && !mainOk && !await hhCheck(env, hh, url.searchParams.get('hk') || '')) return J({ ok: false, why: 'auth' }, 403);
  if (p === '/fac-add' && request.method === 'POST') {
    const name = (url.searchParams.get('name') || '').trim().slice(0, 60), city = (url.searchParams.get('city') || '').trim().slice(0, 40);
    if (name.length < 3) return J({ ok: false }, 400);
    const list = await facList(env); const id = slug(name + (city ? ' ' + city : ''));
    if (!list.some(x => x.id === id)) { list.push({ id, name, city, by: hh || 'admin', at: Date.now() }); await env.VOICE.put('fac:list', JSON.stringify(list)); }
    return J({ ok: true, id });
  }
  if (p === '/fac-photo' && request.method === 'POST') {
    if (!/^\d{4}-\d{2}$/.test(m) || !f) return J({ ok: false }, 400);
    const buf = await request.arrayBuffer(); if (buf.byteLength < 10000 || buf.byteLength > 8e6) return J({ ok: false, why: 'size' }, 400);
    const isNl = url.searchParams.get('k') === 'nl';
    if (isNl) await env.VOICE.put(`facnlimg:${f}:${m}`, buf);
    else { await env.VOICE.put(`facimg:${f}:${m}`, buf);
      await env.VOICE.put(`facph:${f}:${m}`, JSON.stringify({ at: Date.now(), by: hh || (upOk ? 'upload-link' : 'admin') })); }
    const q = (await env.VOICE.get('facq', 'json')) || []; const kk = isNl ? 'nl' : 'cal'; if (!q.some(x => x.f === f && x.m === m && (x.k || 'cal') === kk)) q.push({ f, m, k: kk, at: Date.now() }); await env.VOICE.put('facq', JSON.stringify(q));
    return J({ ok: true });
  }
  if (p === '/fac-nl-set' && request.method === 'POST' && admin) {
    const body = JSON.parse(await request.text()); body.at = Date.now(); await env.VOICE.put(`facnl:${f}:${m}`, JSON.stringify(body));
    const q = ((await env.VOICE.get('facq', 'json')) || []).filter(x => !(x.f === f && x.m === m && x.k === 'nl')); await env.VOICE.put('facq', JSON.stringify(q));
    return J({ ok: true });
  }
  if (p === '/fac-rotm-set' && request.method === 'POST' && admin) { await env.VOICE.put(`facrotm:${f}:${m}`, await request.arrayBuffer()); return J({ ok: true }); }
  if (p === '/fac-events-set' && request.method === 'POST' && admin) {
    const body = JSON.parse(await request.text()); await env.VOICE.put(`fac:${f}:${m}`, JSON.stringify({ events: body.events, at: Date.now() }));
    const q = ((await env.VOICE.get('facq', 'json')) || []).filter(x => !(x.f === f && x.m === m)); await env.VOICE.put('facq', JSON.stringify(q));
    return J({ ok: true, n: body.events.length });
  }
  return J({ ok: false }, 404);
}


/* ---------- local news & local history by ZIP ---------- */
const BAD = /covid|coronavirus|obituar|funeral|crematory|celebration of life|passed away|dies at|died at|overdose|abuse|rape|sexual|molest|child porn|kidnap|abduct|hostage|captiv|suicide|cough|outbreak|exposed|measles|flu cases|ballot|election|levy|levies|data center|layoff|closing|closes|lawmaker|congress|senator|governor|trump|democrat|republican|campaign|protest|immigra|ice agents|deport|tariff|air quality|aqi|recall/i;
const UA = { 'User-Agent': 'ElderLinkDaily/1.0 (https://elderlinkdaily.com; family app for seniors)' };
async function zipPlace(env, zip) {
  const k = 'zip:' + zip; const c = await env.VOICE.get(k, 'json'); if (c) return c;
  const r = await fetch('https://api.zippopotam.us/us/' + zip); if (!r.ok) return null;
  const d = await r.json(); const p = d.places && d.places[0]; if (!p) return null;
  const o = { zip, city: p['place name'], state: p.state, st: p['state abbreviation'], lat: +p.latitude, lon: +p.longitude };
  await env.VOICE.put(k, JSON.stringify(o)); return o;
}
const unesc = s => s.replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/<[^>]+>/g, '');
const SPAM = /advisor|homeowners|zip code|real estate|for sale|lawyer|attorney|dentist|plumber|roofing|insurance|mortgage|top \d+|best .* in |near me|jobs? |hiring|apartments|almanac|whooping/i;
async function localNews(env, pl) {
  const k = 'lnews6:' + pl.zip; const c = await env.VOICE.get(k, 'json'); if (c) return c;
  const qs = [`"${pl.city}" ${pl.st}`, `"${pl.city}" holiday OR festival OR parade OR concert`, `"${pl.city}" library OR park OR community OR volunteers OR opens`];
  let items = [];
  for (const q of qs) { try { const r = await fetch(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss&setlang=en-us&cc=us`, { headers: UA }); if (!r.ok) continue; const x = await r.text();
    for (const m of x.matchAll(/<item>([\s\S]*?)<\/item>/g)) { const it = m[1], g = re => { const mm = it.match(re); return mm ? unesc(mm[1]).trim() : '' };
      items.push({ t: g(/<title>([\s\S]*?)<\/title>/), b: g(/<description>([\s\S]*?)<\/description>/).slice(0, 400), src: g(/<News:Source>([\s\S]*?)<\/News:Source>/), date: g(/<pubDate>([\s\S]*?)<\/pubDate>/) }); } } catch (e) {} }
  const cut = Date.now() - 45 * 86400000;
  items = items.filter(n => n.t && n.t.length > 30 && /\s/.test(n.t.replace(pl.city, '')) && n.t.toLowerCase() !== `${pl.city}, ${pl.state}`.toLowerCase() && n.t.toLowerCase().includes(pl.city.toLowerCase()) && !BAD.test(n.t + ' ' + n.b.slice(0, 160)) && !SPAM.test(n.t) && (!n.date || new Date(n.date) > cut))
    .map(n => ({ ...n, t: n.t.replace(/\s*\((photos|video|watch)\)/ig, '').replace(/\.?\s*Here'?’?s (why|when|what|how).*$/i, '') }));
  const seen = new Set(), out = [];
  for (const n of items.sort((a, b) => new Date(b.date) - new Date(a.date))) { const key = n.t.toLowerCase().replace(/[^a-z]/g, '').slice(0, 30); if (seen.has(key)) continue; seen.add(key); out.push(n); if (out.length >= 10) break; }
  if (out.length) await env.VOICE.put(k, JSON.stringify(out), { expirationTtl: 3 * 3600 }); return out;
}
function chunks(text, max) { const sents = text.replace(/\s+/g, ' ').match(/[^.!?]+[.!?]+(\s|$)/g) || []; const out = []; let cur = '';
  for (const s of sents) { if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ''; } cur += s; } if (cur.trim().length > 60) out.push(cur.trim()); return out; }
async function localHistory(env, pl) {
  const k = 'lhist7:' + pl.zip; const c = await env.VOICE.get(k, 'json'); if (c) return c;
  const out = [];
  try {
    const title = `${pl.city}, ${pl.state}`;
    const r = await fetch(`https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&redirects=1&format=json&titles=${encodeURIComponent(title)}`, { headers: UA });
    const d = await r.json(); const pg = Object.values(d.query.pages)[0]; const ex = pg.extract || '';
    const secs = ex.split(/\n== /); const hist = secs.find(s => /^History/.test(s));
    if (hist) { const body = hist.replace(/^History ==\n?/, '').replace(/\n=== ([^=]+) ===/g, '\n').trim();
      chunks(body, 520).slice(0, 14).forEach((b, i) => out.push({ t: i === 0 ? `How ${pl.city} began` : `${pl.city} long ago, part ${i + 1}`, b, kind: 'history' })); }
  } catch (e) {}
  try {
    const g = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${pl.lat}|${pl.lon}&gsradius=10000&gslimit=50&format=json`, { headers: UA }).then(r => r.json());
    const skip = /kidnap|abduct|hostage|abuse|health system|metrohealth|shopping center|commons$|steelyard|hospital|disaster|wreck|foundation|learning center|mall$|prison|jail|school|church|station|cemetery|township|county|elementary|high school|district|route|interchange|tower|\(Ohio\)$|census|precinct|ward|apartments|plaza$|road$|street$|avenue$/i;
    const titles = g.query.geosearch.map(x => x.title).filter(t => !skip.test(t) && !t.startsWith(pl.city + ',')).slice(0, 14);
    for (const t of titles) {
      try { const s = await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(t.replace(/ /g, '_')), { headers: UA }).then(r => r.json());
        if (s.extract && s.extract.length > 120 && !BAD.test(s.title + ' ' + s.extract.slice(0, 300))) out.push({ t: `Did you know? ${s.title}`, b: s.extract.slice(0, 600), kind: 'place' }); } catch (e) {}
      if (out.filter(o => o.kind === 'place').length >= 10) break;
    }
  } catch (e) {}
  try {
    const q = `"${pl.city}" ${pl.state} (murder OR gangster OR mob OR robbery OR heist OR bootlegger OR detective OR "unsolved")`;
    const g = await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=20&format=json`, { headers: UA }).then(r => r.json());
    const have = new Set(out.map(o => o.t));
    let n = 0;
    for (const x of g.query.search) { if (n >= 8) break; if (/^List of|season|\(film\)|\(TV|\(album|\(song|\(novel|episode|County|, Ohio$/i.test(x.title) || /kidnap|abduct|abuse|rape|sexual|child/i.test(x.title)) continue;
      try { const s2 = await fetch('https://en.wikipedia.org/api/rest_v1/page/summary/' + encodeURIComponent(x.title.replace(/ /g, '_')), { headers: UA }).then(r => r.json());
        const ex = s2.extract || ''; if (ex.length < 150 || /rape|sexual|molest|abuse|child|kidnap|abduct/i.test(ex) || !ex.includes(pl.city) || !/murder|mob\b|mobster|gang|robber|heist|bootleg|detective|crime|criminal|killed|convicted|stole|theft|prohibition|racketeer|outlaw|bandit|swindl|fraud/i.test(ex) || have.has(s2.title)) continue;
        out.push({ t: `True crime: ${s2.title}`, b: ex.slice(0, 700), kind: 'crime' }); n++; } catch (e) {} }
  } catch (e) {}
  if (out.length) await env.VOICE.put(k, JSON.stringify(out), { expirationTtl: 30 * 86400 });
  return out;
}
async function localRoute(env, url) {
  const zip = (url.searchParams.get('zip') || '').replace(/\D/g, '').slice(0, 5);
  if (zip.length !== 5) return J({ ok: false }, 400);
  const pl = await zipPlace(env, zip); if (!pl) return J({ ok: false, why: 'zip' }, 404);
  const want = url.searchParams.get('w') || 'all';
  const [news, hist] = await Promise.all([want !== 'hist' ? localNews(env, pl) : [], want !== 'news' ? localHistory(env, pl) : []]);
  return J({ ok: true, place: pl, news, history: hist });
}


/* ---------- family: upcoming events, text reminders, calendar feed, messages ---------- */
const FSTOP = new Set('the and with for at of to in on a an our up sign day until pm am all'.split(' '));
const fWords = n => new Set(n.toLowerCase().replace(/\(.*?\)/g, ' ').replace(/[^a-z ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !FSTOP.has(w)).map(w => w.replace(/s$/, '')));
function fSame(a, b) { const A = fWords(a), B = fWords(b); if (!A.size || !B.size) return false; let n = 0; A.forEach(w => { if (B.has(w)) n++ }); const m = Math.min(A.size, B.size); return n >= Math.min(2, m) && n / m >= 0.5; }
const etDay = (off = 0) => new Date(Date.now() + off * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const t12 = t => { if (!t) return 'All day'; let [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12; return `${h}:${String(m).padStart(2, '0')} ${ap}`; };
const niceDay = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
async function facMonth(env, f, m) {
  const k = f + ':' + m; const [ev, nl] = await Promise.all([env.VOICE.get('fac:' + k, 'json'), env.VOICE.get('facnl:' + k, 'json')]);
  return { cal: (ev && ev.events) || [], nl: nl || {} };
}
async function facDays(env, f, from, n) {
  const months = {}; const out = [];
  for (let i = 0; i < n; i++) {
    const d = new Date(new Date(from + 'T12:00:00').getTime() + i * 864e5).toISOString().slice(0, 10), m = d.slice(0, 7);
    if (!months[m]) months[m] = await facMonth(env, f, m);
    const M = months[m]; const evs = M.cal.filter(e => e.d === d).map(e => ({ ...e })); const seen = new Set(); const list = [];
    for (const e of evs) { const kk = e.t + '|' + e.n.toLowerCase(); if (!seen.has(kk)) { seen.add(kk); list.push(e); } }
    for (const e of (M.nl.events || []).filter(e => e.d === d)) { const tw = list.find(c => fSame(c.n, e.n)); if (tw) { tw.hi = true; if (!tw.t && e.t) tw.t = e.t; } else list.push({ ...e }); }
    list.sort((a, b) => a.t < b.t ? -1 : 1);
    out.push({ d, events: list, special: list.filter(e => e.hi), bdays: (M.nl.birthdays || []).filter(b => b.d === d).map(b => b.n), rotm: M.nl.rotm, notes: M.nl.notes || [] });
  }
  return out;
}
async function famAuth(env, url) {
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, ''), k = url.searchParams.get('k') || '';
  if (hh) { const st = await env.VOICE.get('hhk:' + hh); return st && st === await sha(k) ? hh : null; }
  return await sha(k) === FAMILY_HASH ? 'main' : null;
}
async function famInfo(env, hh) {
  const list = await env.VOICE.list({ prefix: hh === 'main' ? 'rep:2' : 'rep:' + hh + ':' });
  const last = list.keys.map(x => x.name).sort().pop(); const r = last ? await env.VOICE.get(last, 'json') : null;
  const c = (r && r.cfg) || {};
  return { name: (r && r.name) || 'Mama C', f: c.facility || (hh === 'main' ? 'the-gardens-of-cuyahoga-falls' : ''), fname: c.facName || (hh === 'main' ? 'The Gardens' : 'her community') };
}
function smsBody(info, days, who, extra) {
  const [y, t, tm] = days, parts = [`Elder Link Daily: ${info.name}'s day${info.f ? ' at ' + info.fname : ''}.`].concat(extra || []);
  const ev = d => (d.special.length ? d.special : d.events.slice(0, 3)).map(e => `${e.t ? t12(e.t) + ' ' : ''}${e.n}`).join('; ');
  if (t.events.length) parts.push(`TODAY: ${ev(t)}.`);
  if (t.bdays.length) parts.push(`Birthday today: ${t.bdays.join(', ')}.`);
  if (tm.special.length) parts.push(`TOMORROW: ${ev(tm)}.`);
  if (y.special.length) parts.push(`Ask her about yesterday's ${y.special[0].n.replace(/\s*\(.*\)$/, '').replace(/:.*$/, '')}!`);
  if (!t.events.length && !tm.special.length && !y.special.length && !(extra && extra.length)) return null;
  return parts.join(' ').slice(0, 560) + ' Reply STOP to opt out, HELP for help.';
}
async function sendSms(env, to, body) {
  const tw = await env.VOICE.get('cfg:twilio', 'json');
  if (!tw) { await env.VOICE.put('smslog:' + Date.now(), JSON.stringify({ to, body, sent: false }), { expirationTtl: 14 * 86400 }); return { ok: false, why: 'Text service not set up yet' }; }
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${tw.sid}/Messages.json`, { method: 'POST', headers: { Authorization: 'Basic ' + btoa(tw.sid + ':' + tw.token), 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: to, From: tw.from, Body: body }) });
  const ok = r.ok; await env.VOICE.put('smslog:' + Date.now(), JSON.stringify({ to: to.slice(0, 6) + '…', ok, st: r.status }), { expirationTtl: 14 * 86400 });
  return { ok, why: ok ? '' : 'Text failed (' + r.status + ')' };
}
async function tfStatus(env) {
  const tw = await env.VOICE.get('cfg:twilio', 'json'); if (!tw) return null;
  const prev = (await env.VOICE.get('tfstat', 'json')) || {};
  try {
    const r = await fetch('https://messaging.twilio.com/v1/Tollfree/Verifications', { headers: { Authorization: 'Basic ' + btoa(tw.sid + ':' + tw.token) } });
    const d = await r.json(); const v = (d.verifications || []).sort((a, b) => a.date_created < b.date_created ? 1 : -1)[0];
    const st = { status: v ? v.status : 'NONE', why: v && v.rejection_reason || '', checked: Date.now(), announced: prev.announced || false };
    if (st.status === 'TWILIO_APPROVED' && !st.announced) {
      const subs = await env.VOICE.list({ prefix: 'fsub:' });
      for (const k of subs.keys) for (const p of ((await env.VOICE.get(k.name, 'json')) || [])) await sendSms(env, p.phone, `Elder Link Daily: Good news, ${p.name}! Text reminders are now turned on. You'll get a short text each morning at 8. Reply STOP to opt out, HELP for help.`);
      st.announced = true;
    }
    await env.VOICE.put('tfstat', JSON.stringify(st)); return st;
  } catch (e) { return prev; }
}
async function textByName(env, hh, name, body) {
  const tf = await env.VOICE.get('tfstat', 'json'); if (!tf || tf.status !== 'TWILIO_APPROVED') return false;
  const subs = (await env.VOICE.get('fsub:' + hh, 'json')) || []; const p = subs.find(x => x.name.toLowerCase().split(' ')[0] === String(name).toLowerCase().split(' ')[0]); if (!p) return false;
  const r = await sendSms(env, p.phone, 'Elder Link Daily: ' + body + ' Reply STOP to opt out.'); return r.ok;
}
async function dailyTexts(env) {
  const subs = await env.VOICE.list({ prefix: 'fsub:' });
  for (const k of subs.keys) {
    const hh = k.name.slice(5); const list = (await env.VOICE.get(k.name, 'json')) || []; if (!list.length) continue;
    const info = await famInfo(env, hh); const E = { special: [], events: [], bdays: [] };
    const days = info.f ? await facDays(env, info.f, etDay(-1), 3) : [E, E, E];
    const ap = await apptsFor(env, hh, true), extra = [];
    const aStr = a => `${a.title}${a.t ? ' at ' + t12(a.t) : ''}${a.ride ? ' (' + a.ride + ' driving)' : ''}`;
    const at = ap.filter(a => a.d === etDay(0)), atm = ap.filter(a => a.d === etDay(1));
    if (at.length) extra.push(`APPOINTMENT TODAY: ${at.map(aStr).join('; ')}.`);
    if (atm.length) extra.push(`Appointment tomorrow: ${atm.map(aStr).join('; ')}.`);
    const fl = ((await env.VOICE.get('feel:' + hh, 'json')) || []).find(x => x.day === etDay(-1));
    if (fl) extra.push(`Yesterday she said she felt ${(FEEL_W[fl.mood] || '').replace(/^\S+ /, '').toLowerCase()}${fl.tags && fl.tags.length ? ' (' + fl.tags.map(t => TAG_W[t]).join(', ') + ')' : ''}.`);
    const body = smsBody(info, days, null, extra);
    if (!body) continue;
    for (const p of list) await sendSms(env, p.phone, body);
  }
}
const normPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '+1' + d : d.length === 11 && d[0] === '1' ? '+' + d : null; };
async function famRoute(request, env, url) {
  const p = url.pathname, hh = await famAuth(env, url);
  if (p === '/fam-msg' && request.method === 'GET') {
    const h2 = (url.searchParams.get('h') || 'main').replace(/[^a-z0-9]/g, '') || 'main';
    const m = ((await env.VOICE.get('fmsg:' + h2, 'json')) || []).filter(x => Date.now() - x.at < 3 * 864e5);
    return J(m);
  }
  if (!hh) return J({ ok: false }, 403);
  { const hr = await famHealthRoute(request, env, url, hh); if (hr) return hr; }
  if (p === '/fam-msg' && request.method === 'POST') {
    const b = JSON.parse(await request.text());
    if (b.del) { const m = ((await env.VOICE.get('fmsg:' + hh, 'json')) || []).filter(x => x.id !== b.del); await env.VOICE.put('fmsg:' + hh, JSON.stringify(m)); return J({ ok: true }); }
    const from = String(b.from || '').trim().slice(0, 30), text = String(b.text || '').trim().slice(0, 300);
    if (!from || !text) return J({ ok: false }, 400);
    const m = ((await env.VOICE.get('fmsg:' + hh, 'json')) || []).filter(x => Date.now() - x.at < 3 * 864e5); m.push({ id: Date.now().toString(36), from, text, at: Date.now() });
    await env.VOICE.put('fmsg:' + hh, JSON.stringify(m.slice(-20))); return J({ ok: true });
  }
  if (p === '/fam-share' && request.method === 'POST') {
    const b = JSON.parse(await request.text()); const phone = normPhone(b.phone);
    const from = String(b.from || '').trim().slice(0, 30), to = String(b.to || '').trim().slice(0, 30);
    if (!phone || !from || !to) return J({ ok: false, why: 'Please enter both names and a 10-digit phone number.' }, 400);
    const ck = 'shcnt:' + hh + ':' + etDay(0), n = Number(await env.VOICE.get(ck) || 0);
    if (n >= 15) return J({ ok: false, why: 'That’s a lot of invites for one day. Try again tomorrow, or use the Share button.' }, 429);
    await env.VOICE.put(ck, String(n + 1), { expirationTtl: 2 * 86400 });
    const info = await famInfo(env, hh);
    const link = url.origin + '/family?' + (url.searchParams.get('h') ? 'h=' + encodeURIComponent(url.searchParams.get('h')) + '&' : '') + 'k=' + encodeURIComponent(url.searchParams.get('k') || '');
    const r = await sendSms(env, phone, `Elder Link Daily: Hi ${to}! ${from} invited you to ${info.name}'s family page. See her activities, send messages and photos, play games and video call: ${link} (One-time invite. Reply STOP to opt out.)`);
    return J({ ok: r.ok, why: r.ok ? '' : 'The text didn’t go through. Try the Share button instead.' });
  }
  if (p === '/fam-sub' && request.method === 'POST') {
    const b = JSON.parse(await request.text()); const phone = normPhone(b.phone), name = String(b.name || '').trim().slice(0, 30);
    let list = (await env.VOICE.get('fsub:' + hh, 'json')) || [];
    if (b.remove) { list = list.filter(x => x.phone !== phone); await env.VOICE.put('fsub:' + hh, JSON.stringify(list)); return J({ ok: true, removed: true }); }
    if (!phone || !name) return J({ ok: false, why: 'Please enter a name and a 10-digit phone number.' }, 400);
    if (!b.consent) return J({ ok: false, why: 'Please check the box to agree to receive texts.' }, 400);
    list = list.filter(x => x.phone !== phone); list.push({ name, phone, at: Date.now(), consent: { at: Date.now(), ip: request.headers.get('CF-Connecting-IP') || '', via: 'family page web form' } }); await env.VOICE.put('fsub:' + hh, JSON.stringify(list));
    const info = await famInfo(env, hh);
    const r = await sendSms(env, phone, `Elder Link Daily: Hi ${name}! You're signed up for text reminders about ${info.name}. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to cancel.`);
    return J({ ok: true, texted: r.ok, why: r.why });
  }
  if (p === '/fam-ics') {
    const info = await famInfo(env, hh); const days = info.f ? await facDays(env, info.f, etDay(0), 45) : [];
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Elder Link Daily//EN', 'CALSCALE:GREGORIAN', `X-WR-CALNAME:${info.name} at ${info.fname}`, 'X-WR-TIMEZONE:America/New_York', 'REFRESH-INTERVAL;VALUE=DURATION:PT6H'];
    const ie = s => s.replace(/[\;,]/g, m => '\\' + m);
    for (const d of days) {
      const ds = d.d.replace(/-/g, '');
      for (const e of d.special) {
        L.push('BEGIN:VEVENT', `UID:${ds}-${fWords(e.n).values().next().value || 'ev'}-${(e.t || '').replace(':', '')}@elderlinkdaily.com`, 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z');
        if (e.t) { const [h, m] = e.t.split(':'); const eh = String(Math.min(23, +h + 1)).padStart(2, '0'); L.push(`DTSTART;TZID=America/New_York:${ds}T${h}${m}00`, `DTEND;TZID=America/New_York:${ds}T${eh}${m}00`); }
        else { const nx = new Date(new Date(d.d + 'T12:00:00').getTime() + 864e5).toISOString().slice(0, 10).replace(/-/g, ''); L.push(`DTSTART;VALUE=DATE:${ds}`, `DTEND;VALUE=DATE:${nx}`); }
        L.push(`SUMMARY:${ie(info.name + ': ' + e.n)}`, `DESCRIPTION:${ie('At ' + info.fname + '. Remind her, join her, or ask her about it afterward!')}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${ie(info.name + ': ' + e.n)}`, e.t ? 'TRIGGER:-PT2H' : 'TRIGGER;RELATED=START:-PT15H', 'END:VALARM', 'END:VEVENT');
      }
      for (const b of d.bdays) L.push('BEGIN:VEVENT', `UID:${ds}-bday-${b.replace(/\W/g, '')}@elderlinkdaily.com`, 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z', `DTSTART;VALUE=DATE:${ds}`, `SUMMARY:${ie('🎂 ' + b + ' (a friend at ' + info.fname + ')')}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
    }
    for (const a of await apptsFor(env, hh)) {
      if (a.src === 'cal') continue; const ds = a.d.replace(/-/g, ''), st = 'DTSTAMP:' + new Date().toISOString().replace(/[-:]/g, '').slice(0, 15) + 'Z';
      L.push('BEGIN:VEVENT', `UID:appt-${a.id}@elderlinkdaily.com`, st);
      if (a.t) { const [h, m] = a.t.split(':'); const eh = String(Math.min(23, +h + 1)).padStart(2, '0'); L.push(`DTSTART;TZID=America/New_York:${ds}T${h}${m}00`, `DTEND;TZID=America/New_York:${ds}T${eh}${m}00`); }
      else { const nx = new Date(new Date(a.d + 'T12:00:00').getTime() + 864e5).toISOString().slice(0, 10).replace(/-/g, ''); L.push(`DTSTART;VALUE=DATE:${ds}`, `DTEND;VALUE=DATE:${nx}`); }
      L.push(`SUMMARY:${ie('🩺 ' + info.name + ': ' + a.title)}`, `DESCRIPTION:${ie([a.where && 'At ' + a.where, a.ride && a.ride + ' is driving', a.note].filter(Boolean).join('. '))}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${ie(info.name + ': ' + a.title)}`, a.t ? 'TRIGGER:-PT2H' : 'TRIGGER;RELATED=START:-PT15H', 'END:VALARM', 'END:VEVENT');
    }
    L.push('END:VCALENDAR');
    return new Response(L.join('\r\n'), { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-cache' } });
  }
  if (p === '/fam-twilio' && request.method === 'POST' && await adminOk(url)) { const b = JSON.parse(await request.text()); if (!/^AC[0-9a-f]{32}$/.test(b.sid || '') || !b.token || !/^\+1\d{10}$/.test(b.from || '')) return J({ ok: false }, 400); await env.VOICE.put('cfg:twilio', JSON.stringify({ sid: b.sid, token: b.token, from: b.from })); return J({ ok: true }); }
  if (p === '/fam-smstest' && request.method === 'POST' && await adminOk(url)) { const b = JSON.parse(await request.text()); return J(await sendSms(env, normPhone(b.to), b.body || 'Elder Link Daily: test message. Reply STOP to opt out, HELP for help.')); }
  if (p === '/fam-turn' && request.method === 'POST' && await adminOk(url)) { const b = JSON.parse(await request.text()); if (!b.id || !b.token) return J({ ok: false }, 400); await env.VOICE.put('cfg:turn', JSON.stringify({ id: String(b.id).trim(), token: String(b.token).trim() })); return J({ ok: true }); }
  if (p === '/fam-tfcheck' && await adminOk(url)) return J(await tfStatus(env));
  if (p === '/fam-test' && await adminOk(url)) { await dailyTexts(env); return J({ ok: true }); }
  return J({ ok: false }, 404);
}
async function rkFamily(env, hh, first) {
  const games = (await rkList(env, hh)).filter(g => g.status === 'play').slice(0, 6);
  const sons = hh === 'main' ? ['Bill', 'Bob', 'David', 'Marty', 'Ricky'] : [];
  return `<section class="top"><h2>🀄 Rummikub with ${esc(first)}</h2>
  ${games.length ? `<ul>${games.map(g => `<li><span>${esc(g.names.join(', '))}<br><small class="u">${g.turnName ? (g.turn === g.mama ? `${esc(first)}’s turn` : `${esc(g.turnName)}’s turn`) : ''}</small></span><a class="mini" style="text-decoration:none" href="/rummikub/?g=${g.code}">Open ›</a></li>`).join('')}</ul>` : '<p class="u">No games going right now.</p>'}
  <h3>Start a game with ${esc(first)}</h3>
  <div class="f"><input id="rkme" placeholder="Your name"></div>
  ${sons.length ? `<p class="u" style="margin:8px 0 2px">Add more family (they’ll join from their phones):</p><div class="f">${sons.map(n => `<label style="font-size:1rem"><input type="checkbox" class="rkf" value="${n}" style="width:auto;min-width:0"> ${n}</label>`).join(' ')}</div>` : ''}
  <label style="display:block;margin-top:6px"><input type="checkbox" id="rkbot" style="width:auto;min-width:0"> Add a computer player</label>
  <button onclick="rkStart()">🀄 Start the game</button><p class="u">${esc(first)} gets a pop-up on her iPad to play. Everyone takes their turn whenever they can, even over a few days.</p>
  <script>
  const rkM=${JSON.stringify(first)},rkH=${JSON.stringify(hh)};rkme.value=localStorage.getItem('famFrom')||'';
  async function rkStart(){const me=rkme.value.trim();if(!me){alert('Please type your name.');return}localStorage.setItem('famFrom',me);
    const seats=[{name:rkM,kind:'human',mama:true},{name:me,kind:'human'}];document.querySelectorAll('.rkf:checked').forEach(c=>{if(c.value.toLowerCase()!==me.toLowerCase())seats.push({name:c.value,kind:'human'})});
    if(rkbot.checked)seats.push({name:'Ruby',kind:'bot'});
    const r=await fetch('/rkapi/new',{method:'POST',body:JSON.stringify({hh:rkH,seats:seats.slice(0,4),claim:1})}).then(r=>r.json());
    if(!r.ok){alert(r.why||'Could not start the game.');return}localStorage.setItem('rk_tok_'+r.code,r.tok);location.href='/rummikub/?g='+r.code}
  </script></section>`;
}
async function familyTop(env, hh, url) {
  const info = await famInfo(env, hh); if (!info.f) return familyHealth(env, hh, url, info.name);
  const days = await facDays(env, info.f, etDay(-1), 9); const [y, ...ahead] = days;
  const subs = (await env.VOICE.get('fsub:' + hh, 'json')) || [];
  const tf = await env.VOICE.get('tfstat', 'json'); const tfLine = !tf ? '' : tf.status === 'TWILIO_APPROVED' ? '<p class="u">✅ Texting is on.</p>' : tf.status === 'TWILIO_REJECTED' ? `<p class="note">⚠️ The phone company didn’t approve texting yet${tf.why ? ': ' + esc(tf.why) : ''}. Calendar reminders below still work.</p>` : `<p class="note">⏳ Texting is waiting for phone-company approval (checked ${new Date(tf.checked).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })}). Sign up now and texts start as soon as it’s approved.</p>`;
  const q = `h=${hh === 'main' ? '' : hh}&k=${encodeURIComponent(url.searchParams.get('k') || '')}`;
  const ics = `webcal://elderlinkdaily.com/fam-ics?${q}`, first = info.name;
  const dayCard = d => {
    const items = d.special.map(e => `<li><b>${esc(t12(e.t))}</b> ${esc(e.n)}<button class="mini" onclick="remind(this)" data-t="${esc(e.n.replace(/\s*\(.*\)$/, ''))}" data-w="${esc(d.d === etDay(0) ? (e.t ? 'today at ' + t12(e.t) : 'today') : niceDay(d.d).split(',')[0] + (e.t ? ' at ' + t12(e.t) : ''))}">💬 Remind her</button></li>`).concat(d.bdays.map(b => `<li>🎂 ${esc(b)}'s birthday</li>`));
    return items.length ? `<div class="day"><h3>${d.d === etDay(0) ? 'Today' : d.d === etDay(1) ? 'Tomorrow' : niceDay(d.d)}</h3><ul>${items.join('')}</ul></div>` : '';
  };
  const talk = [];
  if (y.special.length) talk.push(`Yesterday was <b>${esc(y.special.map(e => e.n.replace(/\s*\(.*\)$/, '')).join(', '))}</b>. Ask ${esc(first)} if she went and how it was.`);
  const rotm = (ahead[0] || {}).rotm; if (rotm) talk.push(`This month's Resident of the Month is <b>${esc(rotm.name)}</b>. Ask ${esc(first)} if she knows her.`);
  const notes = ((ahead[0] || {}).notes || []).map(n => `<p class="note">📌 ${esc(n)}</p>`).join('');
  const up = ahead.map(dayCard).join('');
  return `<section class="top"><h2>🗓️ Coming up at ${esc(info.fname)}</h2>${up || '<p class="u">Nothing special listed for the next week yet.</p>'}
  ${talk.length ? `<h2 style="margin-top:14px">💬 Things to talk about</h2><ul class="talk">${talk.map(t => `<li>${t}</li>`).join('')}</ul>` : ''}${notes}</section>
  <section class="top"><h2>📱 Text me reminders</h2><p class="u">Get one text each morning about ${esc(first)}'s day: events to remind her of, birthdays, and something to talk about.</p>${tfLine}
  <div class="f"><input id="sn" placeholder="Your name"><input id="sp" placeholder="Cell phone" inputmode="tel"></div><label style="display:flex;gap:8px;align-items:flex-start;margin:8px 0;font-size:.92rem"><input type="checkbox" id="sc" style="width:auto;margin-top:4px"><span class="u">Yes, send me Elder Link Daily text reminders about ${esc(first)}. Message frequency varies (about 1–3 per day). Message and data rates may apply. Reply STOP to cancel, HELP for help. Consent is not required to use Elder Link Daily. See our <a href="/terms/#sms">Terms</a> and <a href="/privacy/">Privacy Policy</a>.</span></label><div class="f"><button onclick="sub()">Sign me up</button></div><p id="sm" class="u"></p>
  ${subs.length ? `<h3>Getting texts now</h3><ul>${subs.map(x => `<li>📱 ${esc(x.name)} <span class="u">(…${x.phone.slice(-4)})</span><button class="mini cx" onclick="unsub('${x.phone}','${esc(x.name)}')">✖ Cancel texts</button></li>`).join('')}</ul>` : ''}
  <details style="margin-top:8px"><summary class="u">Cancel texts for a number not listed?</summary><div class="f"><input id="cp" placeholder="Cell phone" inputmode="tel"><button class="cx2" onclick="unsub(cp.value,'')">✖ Cancel texts</button></div></details>
  <h2 style="margin-top:14px">📅 Put it on my phone's calendar</h2><p class="u">Adds ${esc(first)}'s special events to your own calendar, with a reminder, and keeps it updated each month.</p><a class="btn" href="${ics}">📅 Add to my calendar</a></section>
  <script>const Q=${JSON.stringify(q)};
  async function post(p,b){const r=await fetch(p+'?'+Q,{method:'POST',body:JSON.stringify(b)});return r.json()}
  async function sub(){const m=document.getElementById('sm');if(!document.getElementById('sc').checked){m.textContent='Please check the box to agree to receive texts.';return}m.textContent='Signing up…';const r=await post('/fam-sub',{name:sn.value,phone:sp.value,consent:true});m.textContent=r.ok?(r.texted?'✔ Done! Check your phone for a welcome text.':'✔ You’re on the list. ('+(r.why||'')+')'):(r.why||'Something went wrong.');if(r.ok)setTimeout(()=>location.reload(),2500)}
  async function unsub(p,n){if(!p)return;if(!confirm('Stop the morning texts'+(n?' for '+n:'')+'?'))return;await post('/fam-sub',{phone:p,remove:true});document.getElementById('sm').textContent='✔ Texts canceled.';setTimeout(()=>location.reload(),1200)}
  async function remind(b){const from=localStorage.getItem('famFrom')||prompt('Your name, so she knows who it’s from:');if(!from)return;localStorage.setItem('famFrom',from);
    const text=prompt('Message for ${esc(first)} (Laurie will read it to her):',"Don't forget "+b.dataset.t+' '+b.dataset.w+'! Love you.');if(!text)return;const r=await post('/fam-msg',{from,text});b.textContent=r.ok?'✔ Sent':'Try again'}
  async function note(){const from=localStorage.getItem('famFrom')||prompt('Your name:');if(!from)return;localStorage.setItem('famFrom',from);const text=document.getElementById('nt').value.trim();if(!text)return;const r=await post('/fam-msg',{from,text});document.getElementById('nm').textContent=r.ok?'✔ Sent. It will pop up on her iPad within 10 minutes.':'Try again';if(r.ok)nt.value=''}
  </script>
  ${await familyHealth(env, hh, url, first)}
  ${await rkFamily(env, hh, first)}
  <section class="top" id="vcsec"><h2>📹 Video call ${esc(first)}</h2><div id="vcin"></div><p class="u">Her iPad will ring, and Laurie tells her who’s calling.</p><button onclick="vcall()">📹 Call ${esc(first)} now</button></section>
  <script>
  const MAMA=${JSON.stringify(first)};
  function vname(){let n=localStorage.getItem('famFrom');if(!n){n=prompt('Your name, so she knows who’s calling:');if(n)localStorage.setItem('famFrom',n.trim())}return n&&n.trim()}
  async function vcall(){const n=vname();if(!n)return;const room='call-'+Math.random().toString(36).slice(2,8)+Math.random().toString(36).slice(2,8);
    const r=await post('/vc/ring',{room,from:n,to:[MAMA]});if(!r.ok){alert('Could not ring her iPad. Please try again.');return}
    location.href='/call/?room='+room+'&name='+encodeURIComponent(n)+'&to='+encodeURIComponent(MAMA)+'&auto=1&'+Q}
  async function vpoll(){try{const r=await fetch('/vc/ring?dir=out&'+Q,{cache:'no-store'}).then(r=>r.json());const el=document.getElementById('vcin');const me=(localStorage.getItem('famFrom')||'').toLowerCase().split(' ')[0];
    if(r&&r.room&&(!r.to.length||!me||r.to.some(x=>x.toLowerCase().split(' ')[0]===me))){el.innerHTML='<div class="note" style="font-size:1.2rem;background:#e3f1e8">📹 <b>'+r.from.replace(/</g,'')+' is calling you!</b><br><a class="btn" href="/call/?room='+r.room+'&name='+encodeURIComponent(localStorage.getItem('famFrom')||'')+'">Join the call</a></div>';if(!window._rang){window._rang=1;try{navigator.vibrate&&navigator.vibrate([300,200,300])}catch(e){}}}
    else el.innerHTML=''}catch(e){}}
  vpoll();setInterval(vpoll,8000);
  </script>
  <section class="top"><h2>💌 Send ${esc(first)} a note</h2><p class="u">It pops up on her iPad and Laurie reads it to her.</p><textarea id="nt" rows="2" placeholder="Thinking of you, Mom!"></textarea><button onclick="note()">Send</button><p id="nm" class="u"></p></section>`;
}

const FAMILY_HASH = 'a0fd6079e0d6ff651d9b86ba60fe7988f5b4842d9b302f10913a15903b567c5d';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function saveReport(request, env) {
  const ref = request.headers.get('Referer') || request.headers.get('Origin') || '';
  if (!/^https:\/\/(www\.)?elderlinkdaily\.com/.test(ref)) return new Response('forbidden', { status: 403 });
  const txt = await request.text();
  if (txt.length > 20000) return new Response('too big', { status: 413 });
  let d; try { d = JSON.parse(txt) } catch (e) { return new Response('bad', { status: 400 }) }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.day || '')) return new Response('bad day', { status: 400 });
  const hh = String(d.hh || '').replace(/[^a-z0-9]/g, '').slice(0, 16), hk = String(d.hk || '');
  delete d.hk;
  if (hh) {
    const stored = await env.VOICE.get('hhk:' + hh);
    const hk2 = await sha(hk);
    if (!stored) { if (hk.length < 8) return new Response('bad key', { status: 400 }); await env.VOICE.put('hhk:' + hh, hk2); }
    else if (stored !== hk2) return new Response('forbidden', { status: 403 });
    await env.VOICE.put('rep:' + hh + ':' + d.day, JSON.stringify(d), { expirationTtl: 180 * 86400 });
    return new Response('ok');
  }
  await env.VOICE.put('rep:' + d.day, JSON.stringify(d), { expirationTtl: 180 * 86400 });
  return new Response('ok');
}

function shareBlock(name) {
  const nm = esc(name);
  return `<section id="share" style="border:2px solid #e6dcc6;margin-bottom:90px"><h2>📲 Share with family and friends</h2>
<p>The more family and friends on this page, the more messages, photos and calls ${nm} gets. Send it to brothers, sisters, kids, grandkids and old friends. It only takes a second.</p>
<button class="shb" onclick="shShare()">📲 Share the link</button>
<p class="u" style="margin-top:12px">Or we’ll text it for you:</p>
<input id="shFrom" placeholder="Your name"><input id="shTo" placeholder="Their name"><input id="shPh" placeholder="Their cell phone" inputmode="tel">
<button class="shb" style="background:#2f6b4f" onclick="shText()">💬 Text them the link</button><p id="shMsg" class="u"></p>
<p class="u">Only share with family and friends ${nm} would want to see this page. Anyone with the link can see it.</p></section>
<div class="shbar"><button onclick="shShare()">📲 Share with family and friends</button></div>
<style>.shb{font:inherit;font-weight:800;font-size:1.05rem;border:0;border-radius:12px;padding:13px 18px;background:#1b2a4a;color:#fff;width:100%;margin-top:6px}
#share input{font:inherit;font-size:1.05rem;padding:10px;border-radius:10px;border:2px solid #d8cdb4;margin:4px 0;width:100%;box-sizing:border-box}
.shbar{position:fixed;left:0;right:0;bottom:0;padding:10px 14px calc(10px + env(safe-area-inset-bottom));background:rgba(247,242,232,.96);border-top:1px solid #e6dcc6;z-index:50;text-align:center}
.shbar button{font:inherit;font-weight:800;font-size:1.05rem;border:0;border-radius:14px;padding:13px 18px;background:#b4553a;color:#fff;width:100%;max-width:520px}</style>
<script>(function(){const NM=${JSON.stringify(name)};const LINK=location.origin+'/family'+location.search;
const MSG='Come join '+NM+'\u2019s Elder Link Daily page for family and friends! See what she\u2019s up to, send messages and photos, play games and video call: ';
window.shShare=async()=>{if(navigator.share){try{await navigator.share({title:NM+'\u2019s family page',text:MSG,url:LINK});return}catch(e){if(e&&e.name==='AbortError')return}}
location.href='sms:'+(/iPhone|iPad|Mac/.test(navigator.userAgent)?'&':'?')+'body='+encodeURIComponent(MSG+LINK)};
window.shText=async()=>{const m=document.getElementById('shMsg');const b={from:shFrom.value,to:shTo.value,phone:shPh.value};
if(!b.from.trim()||!b.to.trim()||!b.phone.trim()){m.textContent='Please fill in all three boxes.';return}m.textContent='Sending\u2026';
try{const r=await fetch('/fam-share'+location.search,{method:'POST',body:JSON.stringify(b)}).then(r=>r.json());m.textContent=r.ok?'\u2714 Sent! '+b.to+' should get it in a minute.':(r.why||'That didn\u2019t send.');if(r.ok){shTo.value='';shPh.value=''}}catch(e){m.textContent='That didn\u2019t send. Please try again.'}};
if(!localStorage.getItem('shNudge')){setTimeout(()=>{const s=document.getElementById('share');if(s){s.style.boxShadow='0 0 0 4px #f2c14e';setTimeout(()=>s.style.boxShadow='',4000)}},6000);try{localStorage.setItem('shNudge','1')}catch(e){}}})();</script>`;
}
async function familyPage(env, url) {
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  const k = url.searchParams.get('k') || '';
  let prefix = 'rep:';
  if (hh) { const stored = await env.VOICE.get('hhk:' + hh); if (!stored || stored !== await sha(k)) return new Response('Not found', { status: 404 }); prefix = 'rep:' + hh + ':'; }
  else if (await sha(k) !== FAMILY_HASH) return new Response('Not found', { status: 404 });
  const list = await env.VOICE.list({ prefix });
  const days = list.keys.map(k => k.name).filter(n => hh || /^rep:\d{4}-/.test(n)).sort().reverse().slice(0, 30);
  const rows = (await Promise.all(days.map(k => env.VOICE.get(k, 'json')))).filter(Boolean);
  const n = v => v || 0;
  const card = r => {
    const d = new Date(r.day + 'T12:00:00');
    const items = [
      ['🎮 Minutes in the app', Math.round(n(r.play) / 60)], ['🃏 Games played', n(r.games)], ['🏆 Games won', n(r.wins)],
      ['❓ Questions right', `${n(r.qr)} of ${n(r.qa)}`], ['💬 Question of the day', n(r.qotd)], ['📰 News questions right', n(r.newsq)],
      ['🧠 Memory minute', n(r.memory)], ['🦃 Tap the picture', n(r.tapit)], ['🎶 Songs sung', n(r.songs)], ['📖 Stories', n(r.stories)],
      ['🕵️ Mysteries', n(r.myst)], ['📺 Shows / movies', n(r.shows)], ['🤸 Stretches', n(r.stretch)], ['💧 Water sips', n(r.water)],
      ['🚿 Showered', r.shower ? 'Yes ✔' : '—'], ['📞 Called', (r.calls || []).join(', ') || '—'],
      ['🫁 Oxygen', (r.o2 || []).map(o => `${o.v}% at ${o.t}`).join(', ') || '—'], ['⭐ Points now', r.pts ?? '—'], ['🎟️ Tickets', r.tickets ?? '—'], ['🔊 Voice used last', r.voice || '—'], ['📱 App version', r.ver || '—']];
    return `<section><h2>${d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
      <p class="u">Last update ${r.updated ? new Date(r.updated).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }) : ''}</p>
      <table>${items.map(([a, b]) => `<tr><td>${a}</td><td>${esc(b)}</td></tr>`).join('')}</table></section>`;
  };
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Mama C's Activity</title><style>body{font-family:-apple-system,system-ui,sans-serif;background:#f7f2e8;color:#1b2a4a;margin:0;padding:18px;max-width:640px;margin:auto}
h1{font-family:Georgia,serif;font-size:1.7rem;margin:8px 0}section{background:#fff;border-radius:16px;padding:14px 16px;margin:14px 0;box-shadow:0 2px 10px rgba(0,0,0,.06)}
h2{font-size:1.15rem;margin:0}.u{color:#888;font-size:.85rem;margin:2px 0 8px}table{width:100%;border-collapse:collapse}td{padding:6px 2px;border-top:1px solid #eee;font-size:1rem}td:last-child{text-align:right;font-weight:600}h3{margin:10px 0 4px;font-size:1rem;color:#2f6b4f}ul{margin:0;padding-left:0;list-style:none}li{padding:7px 0;border-top:1px solid #f0ebe0;display:flex;gap:8px;align-items:center;flex-wrap:wrap}li b{min-width:70px}.talk li{display:block}.mini{margin-left:auto;font-size:.85rem;padding:6px 10px;border-radius:10px;border:1px solid #2f6b4f;background:#e3f1e8;color:#1b2a4a}.f{display:flex;gap:8px;flex-wrap:wrap}input,textarea{flex:1;min-width:140px;font-size:1rem;padding:10px;border-radius:10px;border:1px solid #ccc;font-family:inherit;width:100%;box-sizing:border-box}button,.btn{font-size:1rem;padding:10px 16px;border-radius:10px;border:0;background:#2f6b4f;color:#fff;font-weight:700;text-decoration:none;display:inline-block;margin-top:6px}.cx{border-color:#b33;background:#fdecec;color:#8a1f1f}.cx2{background:#b33}details summary{cursor:pointer;margin:6px 0}.note{background:#fff7e6;padding:10px;border-radius:10px}</style></head>
<body><h1>👪 ${esc(rows[0] && rows[0].name || 'Mama C')}'s family page</h1>${await familyTop(env, hh || 'main', url)}<h1 style="margin-top:24px">📊 Activity</h1><p class="u">From her iPad on elderlinkdaily.com. Updates every couple of minutes while she's using it.</p>
${rows.length ? rows.map(card).join('') : '<section>Nothing yet. On her iPad, open ⚙︎ Settings → Activity report and tap “Yes, this is hers.”</section>'}${shareBlock(rows[0] && rows[0].name || 'Mama C')}</body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

export default {
  async scheduled(event, env, ctx) { ctx.waitUntil((async () => { if (event.cron === '*/5 * * * *') return rkReminders(env); const st = await tfStatus(env); if (!st || st.status === 'TWILIO_APPROVED') await dailyTexts(env); })()); },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/local') return localRoute(env, url);
    if (url.pathname === '/face') {
      const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
      if (request.method === 'POST') {
        if (!await hhCheck(env, hh, url.searchParams.get('hk') || '')) return new Response('forbidden', { status: 403 });
        const buf = await request.arrayBuffer(); if (buf.byteLength < 3000 || buf.byteLength > 3e6) return new Response('bad size', { status: 400 });
        await env.VOICE.put('hhface:' + hh, buf); return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
      }
      const img = await env.VOICE.get('hhface:' + hh, 'arrayBuffer');
      return img ? new Response(img, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache', 'Access-Control-Allow-Origin': '*' } }) : new Response('none', { status: 404 });
    }
    if (url.pathname.startsWith('/fac-')) return facRoute(request, env, url);
    if (url.pathname === '/admin') return adminPage(env, url);
    if (url.pathname === '/admin-push' && request.method === 'POST') return adminPush(request, env, url);
    if (url.pathname === '/cfg') return cfgGet(env, url);
    if (url.pathname === '/voice-new' && request.method === 'POST') return voiceNew(request, env, url);
    if (url.pathname === '/rec' && request.method === 'POST') return recSave(request, env, url);
    if (url.pathname === '/rec' && request.method === 'DELETE') { const pre = await recAuth(env, url); if (!pre) return new Response('forbidden', { status: 403 }); await env.VOICE.delete(pre + await sha(norm(url.searchParams.get('t') || ''))); return J({ ok: true }); }
    if (url.pathname === '/rec-list') return recList(env, url);
    if (url.pathname === '/rec-names') return recNames(env, url);
    if (url.pathname === '/join' && request.method === 'POST') {
      const b = JSON.parse(await request.text()); const c = k => String(b[k] || '').trim().slice(0, 300);
      if (!c('community') || !c('contact')) return J({ ok: false }, 400);
      const l = (await env.VOICE.get('joinreq', 'json')) || []; l.push({ at: Date.now(), community: c('community'), city: c('city'), contact: c('contact'), phone: c('phone'), email: c('email'), note: c('note') });
      await env.VOICE.put('joinreq', JSON.stringify(l.slice(-200))); return J({ ok: true });
    }
    if (url.pathname === '/donate' && request.method === 'POST') {
      const b = JSON.parse(await request.text()); const c = k => String(b[k] || '').trim().slice(0, 400);
      if (!c('name') || (!c('phone') && !c('email'))) return J({ ok: false }, 400);
      const l = (await env.VOICE.get('donreq', 'json')) || []; l.push({ at: Date.now(), kind: c('kind') === 'need' ? 'need' : 'give', name: c('name'), phone: c('phone'), email: c('email'), city: c('city'), tablet: c('tablet'), note: c('note') });
      await env.VOICE.put('donreq', JSON.stringify(l.slice(-300))); return J({ ok: true });
    }
    if (url.pathname === '/admin-cuts') return cutsBackfill(env, url);
    if (url.pathname === '/rec-get') { if (await sha(url.searchParams.get('k') || '') !== LAURIE_HASH) return new Response('forbidden', { status: 403 }); return recGet(env, url); }
    if (url.pathname === '/report' && request.method === 'POST') return saveReport(request, env);
    if (url.pathname === '/family') return familyPage(env, url);
    if (url.pathname.startsWith('/fam-')) return famRoute(request, env, url);
    if (url.pathname.startsWith('/me-')) return meRoute(request, env, url);
    if (url.pathname.startsWith('/vc/')) return vcRoute(request, env, url, { textByName, famAuth });
    if (url.pathname.startsWith('/rkapi/')) return rkRoute(request, env, url);
    if (url.pathname === '/tts') {
      try { return await tts(request, env, url); } catch (e) { return new Response('error', { status: 500 }); }
    }
    const res = await env.ASSETS.fetch(request);
    const range = request.headers.get('Range');
    if (!range || res.status !== 200) return res;
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m) return res;
    const buf = await res.arrayBuffer();
    const size = buf.byteLength;
    let start, end;
    if (m[1] === '') { start = Math.max(0, size - Number(m[2])); end = size - 1; }
    else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
    const h = new Headers(res.headers);
    h.set('Content-Range', `bytes ${start}-${end}/${size}`);
    h.set('Content-Length', String(end - start + 1));
    h.set('Accept-Ranges', 'bytes');
    return new Response(buf.slice(start, end + 1), { status: 206, headers: h });
  }
};

/* ---------- health check-ins, appointments, voice notes ---------- */
async function meAuth(env, url, request) {
  const hh = (url.searchParams.get('h') || '').replace(/[^a-z0-9]/g, '');
  if (hh) { const st = await env.VOICE.get('hhk:' + hh); return st && st === await sha(url.searchParams.get('hk') || '') ? hh : null; }
  const ref = request.headers.get('Referer') || request.headers.get('Origin') || '';
  return /^https:\/\/(www\.)?elderlinkdaily\.com/.test(ref) ? 'main' : null;
}
const etParts = dt => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(dt); const g = k => (f.find(x => x.type === k) || {}).value; return { d: `${g('year')}-${g('month')}-${g('day')}`, t: `${g('hour')}:${g('minute')}` }; };
async function icsFetch(u) {
  u = String(u || '').trim().replace(/^webcal:/i, 'https:');
  const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 ElderLinkDaily' }, cf: { cacheTtl: 0 } }); if (!r.ok) throw new Error('fetch ' + r.status);
  const txt = (await r.text()).replace(/\r?\n[ \t]/g, '');
  if (!/BEGIN:VCALENDAR/.test(txt)) throw new Error('not a calendar');
  const out = [], from = etDay(-1), to = etDay(45);
  const un = s => (s || '').replace(/^[^:]*:/, '').replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1').trim();
  for (const blk of txt.split('BEGIN:VEVENT').slice(1)) {
    const get = n => { const m = blk.match(new RegExp('^' + n + '([;:][^\\r\\n]*)', 'm')); return m ? m[1] : null; };
    if (/^STATUS:CANCELLED/m.test(blk)) continue;
    const ds = get('DTSTART'); if (!ds) continue;
    const val = ds.slice(ds.lastIndexOf(':') + 1).trim(); let d, t = '';
    if (/^\d{8}$/.test(val)) d = `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}`;
    else {
      const m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/); if (!m) continue;
      if (/Z$/.test(val)) { const p = etParts(new Date(Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5]))); d = p.d; t = p.t; }
      else { d = `${m[1]}-${m[2]}-${m[3]}`; t = `${m[4]}:${m[5]}`; }
    }
    if (d < from || d > to) continue;
    const title = un(get('SUMMARY')); if (!title) continue;
    out.push({ id: 'c' + (await sha(d + t + title)).slice(0, 10), d, t, title: title.slice(0, 80), where: un(get('LOCATION')).split(',')[0].slice(0, 60), ride: '', note: '', src: 'cal' });
    if (out.length > 80) break;
  }
  return out;
}
async function apptsFor(env, hh, fresh) {
  const from = etDay(-1), to = etDay(45);
  const man = ((await env.VOICE.get('appt:' + hh, 'json')) || []).filter(a => a.d >= from);
  let cal = []; const cu = await env.VOICE.get('cal:' + hh);
  if (cu) {
    const c = await env.VOICE.get('calc:' + hh, 'json');
    if (c && !fresh && Date.now() - c.at < 3600e3) cal = c.list;
    else { try { cal = await icsFetch(cu); await env.VOICE.put('calc:' + hh, JSON.stringify({ at: Date.now(), list: cal })); } catch (e) { cal = (c && c.list) || []; } }
  }
  return man.concat(cal).filter(a => a.d >= from && a.d <= to).sort((a, b) => (a.d + (a.t || '')).localeCompare(b.d + (b.t || '')));
}
const FEEL_W = { 1: '😄 Great', 2: '🙂 Good', 3: '😐 Okay', 4: '😟 Not so good' };
const TAG_W = { tired: 'tired', pain: 'something hurts', dizzy: 'dizzy', breath: 'short of breath', sleep: 'didn’t sleep well', stomach: 'upset stomach', lonely: 'lonely', sad: 'sad' };
async function textFamily(env, hh, body, throttleKey, ttl) {
  if (throttleKey) { if (await env.VOICE.get(throttleKey)) return 0; await env.VOICE.put(throttleKey, '1', { expirationTtl: ttl || 86400 }); }
  const tf = await env.VOICE.get('tfstat', 'json'); if (!tf || tf.status !== 'TWILIO_APPROVED') return 0;
  const subs = (await env.VOICE.get('fsub:' + hh, 'json')) || []; let n = 0;
  for (const p of subs) { const r = await sendSms(env, p.phone, 'Elder Link Daily: ' + body + ' Reply STOP to opt out.'); if (r.ok) n++; }
  return n;
}
async function meRoute(request, env, url) {
  const hh = await meAuth(env, url, request); if (!hh) return J({ ok: false }, 403);
  const p = url.pathname;
  if (p === '/me-appt') return J(await apptsFor(env, hh));
  if (p === '/me-help' && request.method === 'POST') {
    const b = JSON.parse(await request.text() || '{}'); const name = String(b.name || 'Mom').slice(0, 30);
    await env.VOICE.put('help:' + hh, String(Date.now()), { expirationTtl: 86400 });
    const n = await textFamily(env, hh, `${name} tapped "I need help" on her iPad. Please give her a call.`, 'helpa:' + hh, 1800);
    return J({ ok: true, texted: n });
  }
  if (p === '/me-feel' && request.method === 'POST') {
    const b = JSON.parse(await request.text()); const mood = Math.max(1, Math.min(4, +b.mood || 0)); if (!mood) return J({ ok: false }, 400);
    const tags = (Array.isArray(b.tags) ? b.tags : []).filter(t => TAG_W[t]).slice(0, 8), day = etDay(0), name = String(b.name || 'Mom').slice(0, 30);
    const list = ((await env.VOICE.get('feel:' + hh, 'json')) || []).filter(x => x.day !== day); list.push({ day, at: Date.now(), mood, tags });
    await env.VOICE.put('feel:' + hh, JSON.stringify(list.slice(-30)));
    let texted = 0;
    if (mood >= 4 || tags.some(t => ['pain', 'dizzy', 'breath'].includes(t)))
      texted = await textFamily(env, hh, `${name} checked in on her iPad and said she's not feeling so good today${tags.length ? ' (' + tags.map(t => TAG_W[t]).join(', ') + ')' : ''}. You might give her a call.`, 'feela:' + hh + ':' + day);
    return J({ ok: true, texted });
  }
  if (p === '/me-memo' && request.method === 'POST') {
    const buf = await request.arrayBuffer(); if (buf.byteLength < 1500 || buf.byteLength > 24e6) return J({ ok: false, why: 'size' }, 400);
    const why = String(url.searchParams.get('why') || '').slice(0, 80), type = (request.headers.get('Content-Type') || 'audio/mp4').split(';')[0];
    const to = String(url.searchParams.get('to') || '').split(',').map(x => x.trim().slice(0, 30)).filter(Boolean).slice(0, 16);
    await env.VOICE.put('memo:' + hh + ':' + Date.now(), buf, { metadata: { at: Date.now(), why, type, to }, expirationTtl: 90 * 86400 });
    const info = await famInfo(env, hh), kind = /^video\//.test(type) ? 'video message' : 'voice message';
    const body = `${info.name} sent you a ${kind}${why ? ' (' + why + ')' : ''}! Open the Elder Link family page to watch it.`;
    const tf = await env.VOICE.get('tfstat', 'json');
    if (tf && tf.status === 'TWILIO_APPROVED') { if (to.length) { for (const n of to) await textByName(env, hh, n, body); } else await textFamily(env, hh, body, 'memoa:' + hh, 3600); }
    return J({ ok: true });
  }
  return J({ ok: false }, 404);
}
async function famHealthRoute(request, env, url, hh) {
  const p = url.pathname;
  if (p === '/fam-appt' && request.method === 'POST') {
    const b = JSON.parse(await request.text()); let list = (await env.VOICE.get('appt:' + hh, 'json')) || [];
    if (b.del) list = list.filter(a => a.id !== b.del);
    else {
      const a = b.add || {}; const c = s => String(s || '').trim();
      if (!c(a.title) || !/^\d{4}-\d{2}-\d{2}$/.test(a.d || '') || (a.t && !/^\d{2}:\d{2}$/.test(a.t))) return J({ ok: false, why: 'Please fill in what it is and the date.' }, 400);
      list.push({ id: 'm' + Date.now().toString(36), d: a.d, t: a.t || '', title: c(a.title).slice(0, 80), where: c(a.where).slice(0, 60), ride: c(a.ride).slice(0, 30), note: c(a.note).slice(0, 160), src: 'manual', by: c(b.by).slice(0, 30) });
    }
    list = list.filter(a => a.d >= etDay(-2)); await env.VOICE.put('appt:' + hh, JSON.stringify(list)); return J({ ok: true });
  }
  if (p === '/fam-cal' && request.method === 'POST') {
    const b = JSON.parse(await request.text()); const u = String(b.url || '').trim();
    if (!u) { await env.VOICE.delete('cal:' + hh); await env.VOICE.delete('calc:' + hh); return J({ ok: true, removed: true }); }
    if (!/^(https|webcal):\/\//i.test(u)) return J({ ok: false, why: 'That doesn’t look like a calendar link. It should start with https:// or webcal://' }, 400);
    try { const l = await icsFetch(u); await env.VOICE.put('cal:' + hh, u); await env.VOICE.put('calc:' + hh, JSON.stringify({ at: Date.now(), list: l })); return J({ ok: true, n: l.length }); }
    catch (e) { return J({ ok: false, why: 'Couldn’t read that calendar (' + e.message + '). Make sure it’s the private/secret iCal address.' }, 400); }
  }
  if (p === '/fam-memo' && request.method === 'GET') {
    const id = String(url.searchParams.get('id') || '').replace(/\D/g, ''); const r = await env.VOICE.getWithMetadata('memo:' + hh + ':' + id, 'arrayBuffer');
    if (!r.value) return new Response('gone', { status: 404 });
    return new Response(r.value, { headers: { 'Content-Type': (r.metadata && r.metadata.type) || 'audio/mp4', 'Cache-Control': 'private, max-age=3600' } });
  }
  if (p === '/fam-memo' && request.method === 'POST') { const b = JSON.parse(await request.text()); if (b.del) await env.VOICE.delete('memo:' + hh + ':' + String(b.del).replace(/\D/g, '')); return J({ ok: true }); }
  return null;
}
async function familyHealth(env, hh, url, first) {
  const q = `h=${hh === 'main' ? '' : hh}&k=${encodeURIComponent(url.searchParams.get('k') || '')}`;
  const feel = ((await env.VOICE.get('feel:' + hh, 'json')) || []).slice(-7).reverse();
  const appts = await apptsFor(env, hh); const cu = await env.VOICE.get('cal:' + hh);
  const ml = await env.VOICE.list({ prefix: 'memo:' + hh + ':' }); const memos = ml.keys.slice(-10).reverse();
  const dlabel = d => d === etDay(0) ? 'Today' : d === etDay(1) ? 'Tomorrow' : d === etDay(-1) ? 'Yesterday' : niceDay(d);
  const aLi = a => `<li><span><b>${esc(dlabel(a.d))}${a.t ? ' ' + esc(t12(a.t)) : ''}</b> ${esc(a.title)}${a.where ? ` <span class="u">at ${esc(a.where)}</span>` : ''}${a.ride ? `<br><small class="u">🚗 ${esc(a.ride)} is driving</small>` : ''}${a.note ? `<br><small class="u">📝 ${esc(a.note)}</small>` : ''}${a.src === 'cal' ? '<br><small class="u">📅 from the linked calendar</small>' : ''}</span>${a.src === 'manual' ? `<button class="mini cx" onclick="hDel('${a.id}')">✖</button>` : ''}</li>`;
  const helpAt = Number(await env.VOICE.get('help:' + hh) || 0);
  return `${helpAt && Date.now() - helpAt < 6 * 3600e3 ? `<section class="top" style="background:#fff3d6;border:2px solid #d9bd78"><h2>🙋 ${esc(first)} asked for help</h2><p>She tapped “I need help” on her iPad at ${esc(new Date(helpAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }))}. Please give her a call.</p></section>` : ''}<section class="top" id="health"><h2>💛 How ${esc(first)} is feeling</h2>
  ${feel.length ? `<ul>${feel.map(f => `<li><span><b>${esc(dlabel(f.day))}</b> ${FEEL_W[f.mood] || ''}${f.tags && f.tags.length ? `<br><small class="u">${esc(f.tags.map(t => TAG_W[t]).join(', '))}</small>` : ''}</span></li>`).join('')}</ul>` : `<p class="u">Each morning her iPad asks “How are you feeling today?” Her answers show up here.</p>`}
  <p class="u">If she says she’s not feeling well, or taps pain, dizzy or short of breath, everyone signed up for texts gets a text right away.</p>
  ${memos.length ? `<h2 style="margin-top:14px">💌 Messages from ${esc(first)}</h2><ul>${memos.map(k => { const id = k.name.split(':').pop(), m = k.metadata || {}; const isV = /^video\//.test(m.type || ''); return `<li style="flex-wrap:wrap"><span><b>${esc(new Date(m.at || +id).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' }))}</b>${m.why ? ' · ' + esc(m.why) : ''}${m.to && m.to.length ? `<br><small class="u">For ${esc(m.to.join(', '))}</small>` : ''}</span>${isV ? `<video controls playsinline preload="metadata" style="width:100%;max-width:420px;margin-top:6px;border-radius:12px" src="/fam-memo?${q}&id=${id}#t=0.1"></video>` : `<audio controls preload="none" style="width:100%;margin-top:6px" src="/fam-memo?${q}&id=${id}"></audio>`}<button class="mini cx" onclick="hMemoDel('${id}')">✖ Delete</button></li>`; }).join('')}</ul>` : ''}
  </section>
  <section class="top"><h2>🩺 ${esc(first)}’s appointments</h2>
  ${appts.length ? `<ul>${appts.map(aLi).join('')}</ul>` : '<p class="u">No appointments yet.</p>'}
  <p class="u">Her iPad reminds her the evening before, that morning, and about an hour before. Afterward it asks how it went and lets her record a voice note for the family.</p>
  <h3>Add an appointment</h3>
  <div class="f"><input id="aT" placeholder="What (e.g. Dr. Patel, eye doctor)"><input id="aD" type="date"><input id="aH" type="time"><input id="aW" placeholder="Where (optional)"><input id="aR" placeholder="Who’s driving (optional)"><input id="aN" placeholder="Note for her (optional)"><button onclick="hAdd()">➕ Add</button></div><p id="aM" class="u"></p>
  <h3>Or link a calendar that already has them</h3>
  <p class="u">${cu ? '✅ A calendar is linked. ' : ''}Paste the <b>private iCal link</b>. <b>Google Calendar</b> (on a computer): Settings › click the calendar › “Secret address in iCal format”. <b>Apple/iCloud</b>: in the Calendar app, tap ⓘ next to the calendar › turn on “Public Calendar” › Share Link. Events for the next 6 weeks show up on her iPad (checked every hour).</p>
  <div class="f"><input id="cU" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" value=""><button onclick="hCal()">🔗 Link calendar</button>${cu ? '<button class="cx2" onclick="hCal(1)">✖ Unlink</button>' : ''}</div><p id="cM" class="u"></p>
  </section>
  <script>const HQ=${JSON.stringify(q)};
  async function hPost(p,b){const r=await fetch(p+'?'+HQ,{method:'POST',body:JSON.stringify(b)});return r.json()}
  aD.value=new Date().toLocaleDateString('en-CA');
  async function hAdd(){aM.textContent='Saving…';const r=await hPost('/fam-appt',{by:localStorage.getItem('famFrom')||'',add:{title:aT.value,d:aD.value,t:aH.value,where:aW.value,ride:aR.value,note:aN.value}});aM.textContent=r.ok?'✔ Added. It shows on her iPad within 30 minutes.':(r.why||'Try again');if(r.ok)setTimeout(()=>location.reload(),1200)}
  async function hDel(id){if(!confirm('Remove this appointment?'))return;await hPost('/fam-appt',{del:id});location.reload()}
  async function hMemoDel(id){if(!confirm('Delete this voice note?'))return;await hPost('/fam-memo',{del:id});location.reload()}
  async function hCal(off){cM.textContent=off?'Unlinking…':'Checking the calendar…';const r=await hPost('/fam-cal',{url:off?'':cU.value});cM.textContent=r.ok?(r.removed?'✔ Unlinked.':'✔ Linked! Found '+r.n+' upcoming event'+(r.n===1?'':'s')+'.'):(r.why||'Try again');if(r.ok)setTimeout(()=>location.reload(),1800)}
  </script>`;
}
