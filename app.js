const $ = id => document.getElementById(id);
const PREFIX = 'kirimfile-id-';
const peers = new Map(); // pin -> { pin, name, info, conn, rx, tx, queue }
let peer = null;
let myPin = '';
let selected = null;
let staged = [];
let scanner = null;
let wantedPin = new URLSearchParams(location.search).get('pin');

/* Utilitas Dasar */
function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    return null;
  }
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

const button = (label, onclick, className = '') =>
  el('button', { textContent: label, onclick, className });

const size = n => {
  const i = n ? Math.min(3, Math.floor(Math.log(n) / Math.log(1024))) : 0;
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${['B', 'KB', 'MB', 'GB'][i]}`;
};

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

/* Tema, Suara, & Pengaturan */
function setTheme(t) {
  document.documentElement.dataset.theme = t;
}

setTheme(store('theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));

$('theme').onclick = () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  setTheme(t);
  store('theme', t);
};

$('auto').checked = store('auto') === '1';
$('sound').checked = store('sound') !== '0';

for (const id of ['auto', 'sound']) {
  $(id).onchange = e => store(id, e.target.checked ? '1' : '0');
}

let audio;
addEventListener('pointerdown', () => {
  audio ||= new AudioContext();
  audio.resume();
});

function beep() {
  if (!$('sound').checked || !audio) return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime;
  osc.frequency.value = 660;
  gain.gain.setValueAtTime(0.08, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + 0.25);
}

/* Identitas Perangkat */
const ua = navigator.userAgent;
const browser = /Edg/.test(ua) ? 'Edge'
  : /OPR/.test(ua) ? 'Opera'
  : /Firefox|FxiOS/.test(ua) ? 'Firefox'
  : /Chrome|CriOS/.test(ua) ? 'Chrome'
  : /Safari/.test(ua) ? 'Safari'
  : 'Browser';

const system = /Android/.test(ua) ? 'Android'
  : /iPhone|iPad/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1) ? 'iOS'
  : /Windows/.test(ua) ? 'Windows'
  : /Mac/.test(ua) ? 'macOS'
  : /Linux/.test(ua) ? 'Linux'
  : 'OS lain';

const deviceInfo = `${browser} · ${system}`;
$('name').value = store('name') || `${system} ${Math.floor(10 + Math.random() * 90)}`;
store('name', $('name').value);

$('name').onchange = () => {
  const name = $('name').value.trim();
  if (!name) {
    $('name').value = store('name');
    return;
  }
  store('name', name);
  peers.forEach(p => {
    if (p.conn?.open) p.conn.send({ t: 'hello', pin: myPin, name, info: deviceInfo });
  });
};

/* Inisialisasi PeerJS Serverless */
function randomPin() {
  return String(Math.floor(1000 + Math.random() * 9000));
}

function initPeer(candidatePin = randomPin()) {
  if (!window.Peer) {
    $('server').textContent = 'Gagal memuat pustaka PeerJS. Periksa koneksi internet.';
    return;
  }
  $('server').textContent = 'Menghubungkan ke jaringan PeerJS…';
  const p = new Peer(PREFIX + candidatePin, {
    debug: 1,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  });

  p.on('open', () => {
    peer = p;
    myPin = candidatePin;
    $('pin').replaceChildren(...[...myPin].map(d => el('span', { textContent: d })));
    $('server').textContent = '';
    if (wantedPin && wantedPin !== myPin) {
      findPin(wantedPin);
      wantedPin = null;
    }
  });

  p.on('connection', conn => {
    wireConnection(conn, false);
  });

  p.on('disconnected', () => {
    $('server').textContent = 'Koneksi terputus. Menyambung ulang…';
    p.reconnect();
  });

  p.on('error', err => {
    if (err.type === 'unavailable-id') {
      p.destroy();
      initPeer(randomPin());
    } else if (err.type === 'peer-unavailable') {
      toast('PIN tidak ditemukan atau perangkat tujuan sedang offline.');
    } else {
      toast(`Koneksi bermasalah: ${err.type}`);
    }
  });
}

initPeer();

function wireConnection(conn, isInitiator) {
  const remotePin = conn.peer.replace(PREFIX, '');
  let entry = peers.get(remotePin);

  if (entry && entry.conn && entry.conn !== conn) {
    try { entry.conn.close(); } catch {}
  }

  entry = {
    pin: remotePin,
    name: `Perangkat ${remotePin}`,
    info: 'WebRTC P2P',
    conn,
    rx: null,
    tx: new Map(),
    queue: Promise.resolve()
  };
  peers.set(remotePin, entry);
  if (isInitiator) selected = remotePin;
  render();

  conn.on('open', () => {
    conn.send({ t: 'hello', pin: myPin, name: $('name').value, info: deviceInfo });
    render();
  });

  conn.on('data', data => receive(entry, data));

  conn.on('close', () => {
    const cur = peers.get(remotePin);
    if (cur && cur.conn === conn) {
      cur.tx.forEach(job => job.stop('Koneksi terputus'));
      cur.rx?.job.stop('Koneksi terputus');
      peers.delete(remotePin);
      if (selected === remotePin) selected = null;
      render();
    }
  });

  conn.on('error', () => {
    toast(`Gagal terhubung ke PIN ${remotePin}`);
  });
}

function findPin(pin) {
  const cleanPin = String(pin || '').trim();
  if (!/^\d{4}$/.test(cleanPin)) return toast('Masukkan 4 digit angka PIN.');
  if (cleanPin === myPin) return toast('Tidak bisa menghubungkan ke PIN sendiri.');
  if (!peer || peer.disconnected) return toast('Belum terhubung ke jaringan.');

  if (peers.get(cleanPin)?.conn?.open) {
    selected = cleanPin;
    render();
    $('composer').scrollIntoView({ block: 'nearest' });
    return;
  }

  toast(`Menghubungkan ke PIN ${cleanPin}…`);
  const conn = peer.connect(PREFIX + cleanPin, { reliable: true });
  wireConnection(conn, true);
}

/* Daftar Perangkat UI */
function deviceIcon(info) {
  const tile = el('span', { className: 'tile' });
  tile.innerHTML = `<svg><use href="#i-${/Android|iOS/.test(info) ? 'phone' : 'laptop'}"/></svg>`;
  return tile;
}

function render() {
  $('peers').replaceChildren(...[...peers.values()].map(p => {
    const open = Boolean(p.conn?.open);
    const b = el('button', { onclick: () => select(p.pin) },
      deviceIcon(p.info),
      el('span', { className: 'who' }, el('strong', { textContent: p.name }), el('small', { textContent: `${p.info} · PIN ${p.pin}` })),
      el('small', { className: open ? 'state on' : 'state', textContent: open ? 'Tersambung' : 'Menyambung…' })
    );
    b.setAttribute('aria-pressed', p.pin === selected);
    return el('li', {}, b);
  }));

  $('empty').hidden = peers.size > 0;
  $('composer').hidden = !selected || !peers.has(selected);
  if (selected && peers.has(selected)) {
    $('target').textContent = peers.get(selected).name;
  }
}

function select(pin) {
  selected = pin;
  render();
  $('composer').scrollIntoView({ block: 'nearest' });
}

function ready(pin) {
  const entry = peers.get(pin);
  if (entry?.conn?.open) return entry;
  toast('Koneksi P2P belum siap. Tunggu sebentar atau hubungkan ulang PIN.');
  return null;
}

/* Kartu Riwayat & Progress */
function card(title) {
  const status = el('small');
  const body = el('div');
  const actions = el('div', { className: 'actions' });
  const node = el('li', {}, el('strong', { textContent: title }), status, body, actions);
  $('history').prepend(node);
  return { status, body, actions };
}

function transfer(entry, id, title, total) {
  const c = card(title);
  const bar = el('progress', { max: total || 1, value: 0 });
  let started = 0;
  let painted = 0;
  c.body.append(bar);

  const job = {
    ...c,
    over: false,
    update(done) {
      const now = performance.now();
      started ||= now;
      if (now - painted < 200 && done < total) return;
      painted = now;
      bar.value = done;
      const speed = done / Math.max((now - started) / 1000, 0.2);
      const left = speed ? Math.ceil((total - done) / speed) : 0;
      c.status.textContent = `${Math.floor(done / (total || 1) * 100)}% · ${size(done)} / ${size(total)} · ${(speed / 1048576).toFixed(1)} MB/s · sisa ${left} dtk`;
    },
    stop(reason) {
      if (job.over) return;
      job.over = true;
      job.answer?.(false);
      bar.remove();
      c.actions.replaceChildren();
      c.status.textContent = reason;
    },
    cancel() {
      if (entry.conn?.open) entry.conn.send({ t: 'cancel', id });
      job.stop('Dibatalkan');
      if (entry.rx?.id === id) entry.rx = null;
    }
  };

  c.actions.append(button('Batalkan transfer', job.cancel));
  return job;
}

/* Pengiriman File */
function sendFiles(targetPin, files) {
  const entry = ready(targetPin);
  if (!entry) return false;

  const id = Math.random().toString(36).slice(2);
  const total = files.reduce((s, f) => s + f.size, 0);
  const job = transfer(entry, id, `Ke ${entry.name}: ${files.map(f => f.name).join(', ')}`, total);
  job.status.textContent = 'Dalam antrean';
  entry.tx.set(id, job);

  entry.queue = entry.queue.then(async () => {
    if (job.over) return;
    const accepted = new Promise(resolve => { job.answer = resolve; });
    entry.conn.send({ t: 'offer', id, files: files.map(f => ({ name: f.name, size: f.size, type: f.type })) });
    job.status.textContent = 'Menunggu persetujuan penerima';
    if (!await accepted) return;

    const chunk = 32768;
    const dc = entry.conn.dataChannel;
    let sent = 0;

    for (let i = 0; i < files.length; i++) {
      entry.conn.send({ t: 'start', id, i });
      for (let at = 0; at < files[i].size; at += chunk) {
        const data = await files[i].slice(at, at + chunk).arrayBuffer();
        while (dc && dc.bufferedAmount > 4 << 20 && !job.over) {
          await new Promise(done => setTimeout(done, 100));
        }
        if (job.over || !entry.conn.open) return;
        entry.conn.send(data);
        sent += data.byteLength;
        job.update(Math.max(0, sent - (dc?.bufferedAmount || 0)));
      }
      entry.conn.send({ t: 'end', id, i });
    }
    job.status.textContent = 'Menunggu konfirmasi penerima';
  }).catch(err => {
    if (entry.conn?.open) entry.conn.send({ t: 'cancel', id });
    job.stop(`Gagal: ${err.message}`);
  });

  job.files = files;
  return true;
}

function fileRow(file, autoDownload) {
  const url = URL.createObjectURL(file);
  const save = el('a', { href: url, download: file.name, textContent: `Unduh ${file.name}` });
  let preview;

  if (/^image\/(jpeg|png|webp)$/.test(file.type)) {
    preview = el('img', { src: url, alt: file.name, className: 'preview' });
  } else if (/^(audio|video)\//.test(file.type) && file.size < 50 << 20) {
    preview = el(file.type.split('/')[0], { src: url, controls: true });
  }

  if (autoDownload) setTimeout(() => save.click());
  return el('div', {}, preview, el('div', {}, save, el('small', { textContent: ` (${size(file.size)})` })));
}

function complete(job, label, files, autoDownload) {
  job.stop(label);
  job.body.append(...files.map(f => fileRow(f, autoDownload)));
  beep();
}

/* Penerimaan Data & File */
function receive(entry, data) {
  const rx = entry.rx;

  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data) || data instanceof Blob) {
    if (!rx?.accepted || rx.job.over) return;
    const byteLen = data.byteLength ?? data.size ?? 0;
    rx.parts.push(data);
    rx.buffered += byteLen;
    rx.done += byteLen;
    if (rx.buffered >= 8 << 20) {
      rx.blobs.push(new Blob(rx.parts));
      rx.parts = [];
      rx.buffered = 0;
    }
    rx.job.update(rx.done);
    return;
  }

  const m = typeof data === 'string' ? JSON.parse(data) : data;
  if (!m || !m.t) return;

  if (m.t === 'hello') {
    entry.name = String(m.name || entry.name).slice(0, 30);
    entry.info = String(m.info || entry.info).slice(0, 40);
    render();
    return;
  }

  const name = entry.name;
  const job = entry.tx.get(m.id);

  if (m.t === 'text') {
    showText(`Dari ${name}`, m.text);
    beep();
  } else if (m.t === 'offer') {
    const total = m.files.reduce((s, f) => s + f.size, 0);
    const next = { id: m.id, files: m.files, out: [], parts: [], blobs: [], buffered: 0, done: 0, accepted: false };
    next.job = transfer(entry, m.id, `Dari ${name}: ${m.files.map(f => f.name).join(', ')}`, total);
    entry.rx = next;

    const accept = () => {
      if (next.job.over) return;
      next.accepted = true;
      next.job.actions.replaceChildren(button('Batalkan transfer', next.job.cancel));
      entry.conn.send({ t: 'accept', id: m.id });
    };

    beep();
    if ($('auto').checked) return accept();

    next.job.status.textContent = `${m.files.length} file, ${size(total)}`;
    next.job.actions.replaceChildren(
      button('Terima', accept, 'primary'),
      button('Tolak', () => {
        entry.conn.send({ t: 'reject', id: m.id });
        next.job.stop('Ditolak');
      })
    );
  } else if (m.t === 'accept') {
    job?.answer?.(true);
  } else if (m.t === 'reject') {
    job?.stop('Ditolak penerima');
  } else if (m.t === 'done') {
    if (job && !job.over) complete(job, 'Terkirim', job.files, false);
  } else if (m.t === 'cancel') {
    job?.stop('Dibatalkan penerima');
    if (rx?.id === m.id) rx.job.stop('Dibatalkan pengirim');
  } else if (rx?.id === m.id && rx.accepted && !rx.job.over) {
    if (m.t === 'start') {
      rx.parts = [];
      rx.blobs = [];
      rx.buffered = 0;
    }
    if (m.t === 'end') {
      const meta = rx.files[m.i];
      rx.out.push(new File([...rx.blobs, ...rx.parts], meta.name, { type: meta.type }));
      rx.parts = [];
      rx.blobs = [];
      if (rx.out.length === rx.files.length) {
        entry.conn.send({ t: 'done', id: rx.id });
        complete(rx.job, 'Diterima', rx.out, true);
        entry.rx = null;
      }
    }
  }
}

/* Kirim Teks & Link */
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el('textarea', { value: text });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) return toast('Gagal menyalin. Salin manual.');
  }
  toast('Tersalin');
}

function showText(title, text) {
  const c = card(title);
  c.body.append(el('pre', { textContent: text }));
  if (/^https?:\/\/\S+$/i.test(text.trim())) {
    c.actions.append(el('a', { href: text.trim(), target: '_blank', rel: 'noopener noreferrer', textContent: 'Buka tautan' }));
  }
  c.actions.append(button('Salin', () => copy(text)));
}

$('sendText').onclick = () => {
  const text = $('text').value;
  if (!text.trim()) return;
  const entry = ready(selected);
  if (!entry) return;
  if (text.length > 10000) return toast('Teks terlalu panjang (maksimal 10.000 karakter).');

  entry.conn.send({ t: 'text', text });
  showText(`Ke ${entry.name}`, text);
  $('text').value = '';
  beep();
};

/* Pilih, Seret, & Tempel File */
function stage(list) {
  if (!list.length) return;
  staged.push(...list);
  showStaged();
  if (!selected) toast('File siap. Hubungkan perangkat tujuan terlebih dahulu.');
}

function showStaged() {
  $('staged').replaceChildren(...staged.map(f => el('li', { textContent: `${f.name} (${size(f.size)})` })));
  $('zipRow').hidden = staged.length < 2;
  $('sendFiles').disabled = $('clear').disabled = !staged.length;
}

$('files').onchange = e => {
  stage([...e.target.files]);
  e.target.value = '';
};

$('clear').onclick = () => {
  staged = [];
  showStaged();
};

addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault();
  stage([...e.dataTransfer.files]);
});

addEventListener('paste', e => {
  const files = [...e.clipboardData.files];
  if (!files.length) return;
  e.preventDefault();
  stage(files.map((f, i) => new File([f], `tempel-${Date.now()}-${i}.${f.type.split('/')[1] || 'bin'}`, { type: f.type })));
});

$('sendFiles').onclick = async () => {
  const target = selected;
  let files = [...staged];
  if (!ready(target)) return;
  $('sendFiles').disabled = true;

  try {
    if (files.length > 1 && $('zip').checked) {
      if (files.reduce((s, f) => s + f.size, 0) > 500 << 20) {
        return toast('ZIP dibatasi 500 MB. Matikan opsi ZIP.');
      }
      const zip = new JSZip();
      const used = new Set();
      files.forEach(f => {
        let name = f.name;
        for (let n = 2; used.has(name); n++) name = `${n}-${f.name}`;
        used.add(name);
        zip.file(name, f);
      });
      toast('Membuat ZIP…');
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      files = [new File([blob], `kiriman-${Date.now()}.zip`, { type: 'application/zip' })];
    }
    if (sendFiles(target, files)) staged = [];
  } catch (err) {
    toast(`Gagal membuat ZIP: ${err.message}`);
  } finally {
    showStaged();
  }
};

/* PIN & QR Code */
$('pinForm').onsubmit = e => {
  e.preventDefault();
  findPin($('pinInput').value);
};

function openModal(title, note) {
  $('modalTitle').textContent = title;
  $('modalNote').textContent = note;
  $('qr').replaceChildren();
  $('modal').showModal();
}

$('close').onclick = () => $('modal').close();

$('modal').onclose = async () => {
  const active = scanner;
  scanner = null;
  if (active?.isScanning) await active.stop();
  active?.clear();
};

$('showQr').onclick = () => {
  if (!myPin) return toast('Belum terhubung ke jaringan PeerJS.');
  if (!window.QRCode) return toast('Pustaka QR gagal dimuat. Periksa internet.');
  const url = new URL(location.href);
  url.searchParams.set('pin', myPin);
  openModal('QR perangkat ini', url.href);
  new QRCode($('qr'), { text: url.href, width: 220, height: 220, correctLevel: QRCode.CorrectLevel.M });
};

$('scanQr').onclick = async () => {
  if (!isSecureContext) return toast('Kamera butuh HTTPS.');
  if (!window.Html5Qrcode) return toast('Pustaka scan gagal dimuat. Periksa internet.');
  openModal('Scan QR', 'Arahkan kamera ke QR perangkat tujuan.');
  const active = scanner = new Html5Qrcode('reader');
  try {
    await active.start({ facingMode: 'environment' }, { fps: 10, qrbox: 200 }, text => {
      let pin;
      try {
        pin = new URL(text).searchParams.get('pin');
      } catch {
        /* bukan URL */
      }
      if (!/^\d{4}$/.test(pin) || scanner !== active) return;
      $('modal').close();
      findPin(pin);
    });
    if (scanner !== active) await active.stop();
  } catch {
    $('modalNote').textContent = 'Kamera tidak bisa dibuka. Izinkan akses kamera atau pakai PIN.';
  }
};
