const $ = id => document.getElementById(id);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)) } catch {} }
};
let token = null, expires = 0, channelId = null, items = [], picked = [], busy = false;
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

const doneKey = it => `${channelId}|${it.video?.name}|${it.video?.size}`;
const problemOf = it => it.problem || (it.date <= Date.now() ? 'Tanggal publish sudah lewat' : '');
let urls = [];
function render() {
  urls.forEach(URL.revokeObjectURL); urls = [];
  const done = store.get('done', {});
  $('list').innerHTML = items.length ? items.map((it, i) => {
    const src = it.thumb ? URL.createObjectURL(it.thumb) : '';
    if (src) urls.push(src);
    const id = done[doneKey(it)];
    const note = id ? `<span class="ok">Sudah diupload (${esc(id)})</span>`
      : problemOf(it) ? `<span class="err">${esc(problemOf(it))}</span>`
      : it.thumb ? '<span class="ok">Siap</span>' : 'Siap (tanpa thumbnail)';
    return `<div class="item"><img alt="" ${src ? `src="${src}"` : ''}><div><b>${esc(it.title || it.video?.name || it.cap.name)}</b><br>
      <small>${esc(it.video?.name || '-')}<br>${it.date ? esc(it.date.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })) + ' WIB' : ''}</small><br>
      ${note}<div id="p${i}"></div></div></div>`;
  }).join('') : '<small>Belum ada konten.</small>';
  $('go').disabled = busy || !channelId || !items.some(it => !problemOf(it) && !done[doneKey(it)]);
}

function put(url, file, onProgress) {
  return new Promise((ok, fail) => {
    const x = new XMLHttpRequest();
    x.open('PUT', url);
    x.upload.onprogress = e => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = async () => x.status < 300 ? ok(JSON.parse(x.responseText)) : fail(new Error(await errText(x.responseText, x.status)));
    x.onerror = () => fail(new Error('Koneksi terputus. Cek YouTube Studio sebelum mengulang.'));
    x.send(file);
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
  const video = await put(start.headers.get('Location'), it.video, p => bar(`<progress value="${p}"></progress>`));
  const done = store.get('done', {}); done[doneKey(it)] = video.id; store.set('done', done);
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
  const warnings = []; let n = 0;
  let lock; try { lock = await navigator.wakeLock?.request('screen') } catch {}
  try {
    for (const [i, it] of items.entries()) {
      if (problemOf(it) || store.get('done', {})[doneKey(it)]) continue;
      if (Date.now() > expires) throw new Error('Sesi Google habis. Tekan "Hubungkan" lagi, lalu "Upload semua".');
      say(`Mengupload: ${it.title}. Biarkan aplikasi tetap terbuka.`);
      const w = await uploadOne(it, i);
      if (w) warnings.push(w);
      n++;
    }
    say([`Selesai: ${n} video terjadwal.`, ...warnings].join(' '), warnings.length ? 'err' : 'ok');
  } catch (e) { say(`Berhenti setelah ${n} video. ${e.message}`, 'err') }
  finally { busy = false; lock?.release(); render() }
}

$('login').onclick = login;
$('go').onclick = uploadAll;
for (const id of ['dir', 'files']) $(id).onchange = e => { picked = [...e.target.files]; e.target.value = ''; build() };
for (const id of ['start', 'time', 'gap']) $(id).onchange = build;

let prompt_;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); prompt_ = e; $('install').hidden = false });
$('install').onclick = () => { prompt_.prompt(); $('install').hidden = true };
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
