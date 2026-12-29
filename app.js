const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
};
let token = null, expires = 0, channelId = null, items = [], picked = [], busy = false;
let page = store.get('fbpage', null), pages = [];
const FB = 'v25.0';
$('cid').value = store.get('cid', '');

const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const say = (t, cls = '') => $('status').innerHTML = `<p class="${cls}">${esc(t)}</p>`;

function login() {
  const cid = $('cid').value.trim();
  if (!cid) return say('Isi Client ID dulu.', 'err');
  if (!window.google?.accounts) return say('Layanan Google belum termuat, coba lagi.', 'err');
  store.set('cid', cid);
  google.accounts.oauth2.initTokenClient({
    client_id: cid,
    scope: 'https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly',
    prompt: 'select_account',
    callback: async r => {
      if (r.error) return say('Gagal masuk: ' + r.error, 'err');
      token = r.access_token; expires = Date.now() + (r.expires_in - 60) * 1000; channelId = null;
      try {
        const res = await api('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true');
        const ch = (await res.json()).items?.[0];
        if (!ch) throw new Error('Akun ini tidak punya channel.');
        channelId = ch.id;
        $('channel').innerHTML = `Terhubung ke channel: <b class="ok">${esc(ch.snippet.title)}</b>`;
        say('');
      } catch (e) { $('channel').textContent = 'Belum terhubung.'; say(e.message, 'err') }
      render();
    }
  }).requestAccessToken();
}

async function api(url, opt = {}) {
  const res = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + token, ...opt.headers } });
  if (!res.ok) throw new Error(await errText(await res.text(), res.status));
  return res;
}
async function errText(body, status) {
  try { return `${status}: ${JSON.parse(body).error.message}` } catch { return 'Error ' + status }
}

async function fbJson(res) {
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error?.message || 'Error ' + res.status);
  return j;
}

function showPage() {
  $('fbinfo').innerHTML = page ? `Terhubung ke Page: <b class="ok">${esc(page.name)}</b>` : '<small>Belum terhubung.</small>';
}

async function loadPages() {
  const t = $('fbtoken').value.trim();
  if (!t) return say('Tempel access token Facebook dulu.', 'err');
  try {
    const j = await fbJson(await fetch(`https://graph.facebook.com/${FB}/me/accounts?fields=id,name,access_token&limit=100`, { headers: { Authorization: 'Bearer ' + t } }));
    pages = j.data || [];
    if (!pages.length) throw new Error('Tidak ada Page. Cek izin pages_show_list saat membuat token.');
    $('fbpage').innerHTML = '<option value="">Pilih Page…</option>' + pages.map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
    $('fbpage').hidden = false; $('fbtoken').value = ''; say('');
  } catch (e) { say('Facebook: ' + e.message, 'err') }
}

function choosePage() {
  const p = pages[$('fbpage').value];
  page = p ? { id: p.id, name: p.name, token: p.access_token } : null;
  store.set('fbpage', page); showPage(); render();
}

async function uploadFb(it, i) {
  const form = new FormData();
  form.append('access_token', page.token);
  form.append('title', it.title);
  form.append('description', [it.title, it.desc].filter(Boolean).join('\n\n'));
  form.append('published', 'false');
  form.append('scheduled_publish_time', Math.floor(it.date / 1000));
  if (it.thumb) form.append('thumb', await shrink(it.thumb), 'thumb.jpg');
  form.append('source', it.video, it.video.name);
  const video = await send('POST', `https://graph-video.facebook.com/${FB}/${page.id}/videos`, form,
    p => $('p' + i).innerHTML = `Facebook <progress value="${p}"></progress>`);
  markDone('fb', it, video.id);
}

// Caption: baris pertama = judul; baris "Tanggal: YYYY-MM-DD HH:MM" opsional; sisanya deskripsi.
function parseCaption(text) {
  let date = null, bad = false;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => {
    const m = l.match(/^\s*tanggal\s*:\s*(.*)$/i);
    if (!m) return true;
    const d = m[1].trim().match(/^(\d{4})-(\d\d)-(\d\d)[ T](\d\d)[:.](\d\d)$/);
    if (d) date = wib(`${d[1]}-${d[2]}-${d[3]}`, `${d[4]}:${d[5]}`);
    if (!date) bad = true;
    return false;
  });
  while (lines.length && !lines[0].trim()) lines.shift();
  const title = (lines.shift() || '').trim();
  return { title, desc: lines.join('\n').trim(), date, bad };
}
function wib(day, time) {
  const d = new Date(`${day}T${time}:00+07:00`);
  // tolak tanggal yang tidak ada, mis. 30 Februari
  return isNaN(d) || new Date(+d + 7 * 36e5).toISOString().slice(0, 10) !== day ? null : d;
}

async function build() {
  const groups = new Map();
  for (const f of picked) {
    const m = f.name.match(/^(.*?)\.(mp4|mov|webm|jpe?g|png|txt)$/i);
    if (!m) continue;
    const num = m[1].match(/\d+/);
    const folder = (f.webkitRelativePath || '').split('/').slice(0, -1).join('/');
    const key = folder + '|' + (num ? Number(num[0]) : m[1].toLowerCase());
    const g = groups.get(key) || { key, extra: [] };
    const ext = m[2].toLowerCase();
    const type = ext === 'txt' ? 'cap' : /jpe?g|png/.test(ext) ? 'thumb' : 'video';
    if (g[type]) g.extra.push(f.name); else g[type] = f;
    groups.set(key, g);
  }
  const sorted = [...groups.values()].filter(g => g.video || g.cap)
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  const base = $('start').value && $('time').value ? wib($('start').value, $('time').value) : null;
  const gap = Math.max(1, parseInt($('gap').value) || 1);
  items = [];
  for (const [i, g] of sorted.entries()) {
    const c = g.cap ? parseCaption(await g.cap.text()) : { title: '', desc: '' };
    const date = c.date || (base && !c.bad ? new Date(+base + i * gap * 864e5) : null);
    const problem =
      !g.video ? 'Video tidak ada' :
      !g.cap ? 'File caption .txt tidak ada' :
      g.extra.length ? 'Nomor ganda: ' + g.extra.join(', ') :
      !c.title ? 'Judul kosong' :
      c.title.length > 100 ? 'Judul lebih dari 100 karakter' :
      /[<>]/.test(c.title + c.desc) ? 'Judul/deskripsi tidak boleh berisi < atau >' :
      c.bad ? 'Format Tanggal salah (YYYY-MM-DD HH:MM)' :
      !date ? 'Tanggal publish belum ada' : '';
    items.push({ ...g, ...c, date, problem });
  }
  render();
}

const NAMES = { yt: 'YouTube', fb: 'Facebook' };
const targets = () => ['yt', 'fb'].filter(t => $(t === 'yt' ? 'useYt' : 'useFb').checked);
const account = t => t === 'yt' ? channelId : page?.id;
const doneKey = (t, it) => `${t === 'fb' ? 'fb:' : ''}${account(t)}|${it.video?.name}|${it.video?.size}`;
const doneId = (t, it) => account(t) ? store.get('done', {})[doneKey(t, it)] : null;
function markDone(t, it, id) { const done = store.get('done', {}); done[doneKey(t, it)] = id; store.set('done', done) }
function problemOf(t, it) {
  if (it.problem) return it.problem;
  if (it.date <= Date.now()) return 'Tanggal publish sudah lewat';
  if (t === 'fb' && (it.date - Date.now() < 11 * 6e4 || it.date - Date.now() > 30 * 864e5))
    return 'Facebook: jadwal harus 11 menit sampai 30 hari dari sekarang';
  return '';
}
const pending = (t, it) => account(t) && !doneId(t, it) && !problemOf(t, it);

let urls = [];
function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  $('list').innerHTML = items.length ? items.map((it, i) => {
    const src = it.thumb ? URL.createObjectURL(it.thumb) : '';
    if (src) urls.push(src);
    const notes = targets().map(t => {
      const id = doneId(t, it), bad = problemOf(t, it);
      return `${NAMES[t]}: ` + (id ? `<span class="ok">sudah diupload (${esc(id)})</span>`
        : bad ? `<span class="err">${esc(bad)}</span>`
        : !account(t) ? '<span class="err">belum terhubung</span>'
        : `<span class="ok">siap</span>${it.thumb ? '' : ' (tanpa thumbnail)'}`);
    }).join('<br>') || '<span class="err">Centang tujuan upload</span>';
    return `<div class="item"><img alt="" ${src ? `src="${src}"` : ''}><div><b>${esc(it.title || it.video?.name || it.cap.name)}</b><br>
      <small>${esc(it.video?.name || '-')}<br>${it.date ? esc(it.date.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })) + ' WIB' : ''}</small><br>
      ${notes}<div id="p${i}"></div></div></div>`;
  }).join('') : '<small>Belum ada konten.</small>';
  const t = targets();
  $('go').disabled = busy || !t.length || !t.every(account) || !items.some(it => t.some(x => pending(x, it)));
}

function send(method, url, body, onProgress) {
  return new Promise((ok, fail) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = async () => x.status < 300 ? ok(JSON.parse(x.responseText)) : fail(new Error(await errText(x.responseText, x.status)));
    x.onerror = () => fail(new Error('Koneksi terputus. Cek hasilnya di YouTube Studio / Meta Business Suite sebelum mengulang.'));
    x.send(body);
  });
}

// YouTube membatasi thumbnail 2 MB
async function shrink(file) {
  if (file.size <= 2e6) return file;
  const img = await createImageBitmap(file);
  const s = Math.min(1, 1280 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = img.width * s; c.height = img.height * s;
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
}

async function uploadOne(it, i) {
  const bar = t => $('p' + i).innerHTML = t;
  const type = it.video.type || 'video/mp4';
  const start = await api('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': it.video.size },
    body: JSON.stringify({
      snippet: { title: it.title, description: it.desc, categoryId: '22' },
      status: { privacyStatus: 'private', publishAt: it.date.toISOString(), selfDeclaredMadeForKids: false, containsSyntheticMedia: $('ai').checked }
    })
  });
  const video = await send('PUT', start.headers.get('Location'), it.video, p => bar(`YouTube <progress value="${p}"></progress>`));
  markDone('yt', it, video.id);
  if (it.thumb) {
    try {
      const t = await shrink(it.thumb);
      await api('https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=' + video.id,
        { method: 'POST', headers: { 'Content-Type': t.type || 'image/jpeg' }, body: t });
    } catch (e) { return `${it.title}: video terupload, thumbnail gagal (${e.message})` }
  }
}

async function uploadAll() {
  busy = true; render();
  const warnings = [], errors = [], stopped = new Set(); let n = 0;
  let lock; try { lock = await navigator.wakeLock?.request('screen') } catch {}
  try {
    for (const [i, it] of items.entries()) {
      for (const t of targets()) {
        if (stopped.has(t) || !pending(t, it)) continue;
        say(`Mengupload ke ${NAMES[t]}: ${it.title}. Biarkan aplikasi tetap terbuka.`);
        try {
          if (t === 'yt') {
            if (Date.now() > expires) throw new Error('Sesi Google habis. Tekan "Hubungkan" lagi, lalu "Upload semua".');
            const w = await uploadOne(it, i);
            if (w) warnings.push(w);
          } else await uploadFb(it, i);
          n++;
        } catch (e) { stopped.add(t); errors.push(`${NAMES[t]} berhenti di "${it.title}": ${e.message}`) }
      }
    }
    say([`Selesai: ${n} upload terjadwal.`, ...errors, ...warnings].join(' '), errors.length || warnings.length ? 'err' : 'ok');
  } catch (e) { say(e.message, 'err') }
  finally { busy = false; lock?.release(); render() }
}

$('login').onclick = login;
$('go').onclick = uploadAll;
$('fbload').onclick = loadPages;
$('fbpage').onchange = choosePage;
function toggle() {
  store.set('targets', [$('useYt').checked, $('useFb').checked]);
  $('ytBox').hidden = !$('useYt').checked; $('fbBox').hidden = !$('useFb').checked; render();
}
[$('useYt').checked, $('useFb').checked] = store.get('targets', [true, false]);
$('useYt').onchange = $('useFb').onchange = toggle;
showPage(); toggle();
for (const id of ['dir', 'files']) $(id).onchange = e => { picked = [...e.target.files]; e.target.value = ''; build() };
for (const id of ['start', 'time', 'gap']) $(id).onchange = build;

let prompt_;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt_ = e; $('install').hidden = false });
$('install').onclick = () => { prompt_.prompt(); $('install').hidden = true };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
