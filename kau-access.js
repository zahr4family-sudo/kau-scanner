/* KAU — akun, login Gmail, OTP, dan pembatasan akses.
 *
 * PROFIL: sekolah, nama guru, NIP guru, mapel = SATU set kolom (Data Identitas Ujian). Terkunci ke akun setelah daftar
 *         (hanya admin yang bisa mengubah). Nama & NIP Kepala Sekolah wajib dan boleh diedit pengguna.
 *
 * KEBIJAKAN AKSES
 *  Tamu (belum login)  : olah data, buat & cetak LJK, scan LJK, input jawaban, MELIHAT Hasil & Analisis.
 *                        TIDAK bisa: ekspor Excel dan cetak laporan.
 *  Terdaftar (login)   : semua fitur tamu + ekspor Excel + cetak laporan + multi-kelas sesuai kuota.
 *
 * Catatan: keputusan akses yang menyangkut kuota tetap diperiksa server (/api/access/*).
 * Cetak LJK tidak memerlukan server sama sekali agar tidak gagal ketika koneksi/API bermasalah.
 */
const KAU_API = '/api';
const KAU_LS = {
  user: 'kau_access_user_id',
  session: 'kau_access_session',
  profile: 'kau_profile_cache',
  fp: 'kau_device_fp',
  cooldown: 'kau_otp_cd',
  accessOk: 'kau_last_access_ok',
  jenjang: 'kau_jenjang'
};
const KAU_OTP_WINDOW_MS = 300000;      // OTP berlaku 5 menit = jeda kirim ulang
const KAU_ACCESS_TTL_MS = 10 * 60000;  // hasil cek akun dokumen disimpan 10 menit
let kauVerificationToken = '';
let kauOtpBusy = false;
let kauBootDone = false;

/* ---------- util dasar ---------- */
const kauEl = id => document.getElementById(id);
function kauIsRegistered() { return !!(localStorage.getItem(KAU_LS.user) && localStorage.getItem(KAU_LS.session)); }
function kauDeviceFingerprint() {
  let id = localStorage.getItem(KAU_LS.fp);
  if (!id) {
    const rnd = (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    id = 'web-' + rnd;
    localStorage.setItem(KAU_LS.fp, id);
  }
  return id;
}
function kauStatus(text, isError = false) {
  ['kauAuthStatus', 'kauRegStatus'].forEach(id => {
    const e = kauEl(id);
    if (e) { e.textContent = text; e.style.color = isError ? '#b91c1c' : '#166534'; }
  });
}
async function kauPost(path, body, withAuth = false) {
  const headers = { 'content-type': 'application/json' };
  if (withAuth) headers.authorization = 'Bearer ' + (localStorage.getItem(KAU_LS.session) || '');
  try {
    const r = await fetch(KAU_API + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
    const data = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: 'Tidak dapat terhubung ke server. Periksa koneksi internet.' } };
  }
}
function kauFmt(sec) { return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0'); }
function kauValidGmail(v) { return /^\S+@gmail\.com$/i.test(v); }

/* ---------- navigasi ke kartu akun / formulir daftar ---------- */
function kauOpenAuthCard(which) {
  try { const b = document.querySelector('.nav-bottom .nav-btn'); if (typeof switchTab === 'function') switchTab('data', b); } catch {}
  const target = which === 'register' ? 'kauRegisterBlock' : 'kauAuthCard';
  setTimeout(() => kauEl(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}

/* ---------- Validasi profil (harus lengkap SEBELUM kirim OTP) ---------- */
function kauProfileValues() {
  const v = id => (kauEl(id)?.value || '').trim();
  return {
    teacherName: v('inGuru'), school: v('inSekolah'), nip: v('inNipGuru'), subject: v('inMapel'),
    headmasterName: v('inKepsek'), headmasterNip: v('inNipKepsek'),
    whatsapp: v('kauWhatsapp').replace(/[\s\-()]/g, '').replace(/^\+/, '').replace(/^0/, '62'), level: v('kauLevel') || 'SD', teacherType: v('kauTeacherRole') || 'MAPEL', className: v('kauClassName')
  };
}
function kauProfileProblem(p) {
  if (!p.school) return 'Isi Nama Sekolah terlebih dahulu (bagian Profil Guru & Sekolah).';
  if (!p.teacherName) return 'Isi Nama Guru terlebih dahulu.';
  if (p.teacherType === 'MAPEL' && !p.subject) return 'Isi Mata Pelajaran terlebih dahulu.';
  if (!p.headmasterName) return 'Isi Nama Kepala Sekolah terlebih dahulu.';
  if (!p.headmasterNip) return 'Isi NIP Kepala Sekolah terlebih dahulu.';
  if (p.teacherType === 'KELAS' && !p.className) return 'Isi Kelas yang diampu terlebih dahulu.';
  if (!/^\+?[0-9]{9,15}$/.test(p.whatsapp)) return 'Isi nomor WhatsApp (angka 9–15 digit, contoh 628123456789).';
  return '';
}

/* ---------- OTP + hitung mundur (per Gmail, tersimpan walau halaman dimuat ulang) ---------- */
const KAU_OTP_CTX = {
  register: { email: 'kauEmail', code: 'kauOtp', btn: 'kauOtpSendBtn', note: 'kauOtpNote' },
  login: { email: 'kauLoginEmail', code: 'kauLoginOtp', btn: 'kauLoginOtpBtn', note: 'kauLoginOtpNote' }
};
function kauCdMap() { try { return JSON.parse(localStorage.getItem(KAU_LS.cooldown) || '{}') || {}; } catch { return {}; } }
function kauCdUntil(email) { return Number(kauCdMap()[email] || 0); }
function kauSetCd(email, until) {
  const m = kauCdMap(), now = Date.now();
  Object.keys(m).forEach(k => { if (m[k] <= now) delete m[k]; });
  m[email] = until;
  localStorage.setItem(KAU_LS.cooldown, JSON.stringify(m));
}
function kauOtpTick() {
  Object.values(KAU_OTP_CTX).forEach(c => {
    const btn = kauEl(c.btn); if (!btn) return;
    const email = (kauEl(c.email)?.value || '').trim().toLowerCase();
    const until = email ? kauCdUntil(email) : 0;
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    btn.disabled = left > 0 || kauOtpBusy;
    btn.textContent = left > 0 ? `Kirim ulang OTP (${kauFmt(left)})` : (kauOtpBusy ? 'Mengirim…' : 'Kirim OTP ke Gmail');
    const note = kauEl(c.note);
    if (note) {
      if (left > 0) { note.textContent = `⏳ Kode OTP berlaku 5 menit — sisa ${kauFmt(left)}. Cek Inbox/Spam Gmail. Tombol kirim aktif lagi setelah hitung mundur selesai.`; note.style.color = '#166534'; }
      else if (until > 0) { note.textContent = 'Kode OTP sudah kedaluwarsa. Silakan kirim OTP baru.'; note.style.color = '#b45309'; }
      else note.textContent = '';
    }
  });
}
async function kauRequestOtp(ctxName = 'register') {
  const c = KAU_OTP_CTX[ctxName] || KAU_OTP_CTX.register;
  const email = (kauEl(c.email)?.value || '').trim().toLowerCase();
  if (ctxName === 'register') {
    const problem = kauProfileProblem(kauProfileValues());
    if (problem) { kauStatus(problem, true); return; }     // data profil wajib lengkap dulu, baru OTP
  }
  if (!kauValidGmail(email)) { kauStatus('Masukkan alamat Gmail yang valid (nama@gmail.com).', true); return; }
  if (kauCdUntil(email) > Date.now() || kauOtpBusy) return;   // tombol terkunci selama hitung mundur
  kauOtpBusy = true; kauOtpTick();
  const r = await kauPost('/otp/request', { email });
  kauOtpBusy = false;
  if (r.ok) {
    kauSetCd(email, Date.now() + KAU_OTP_WINDOW_MS);
    kauStatus('OTP terkirim ke ' + email + '. Berlaku 5 menit — masukkan kode 6 digit di bawah.');
    kauEl(c.code)?.focus();
  } else {
    if (r.status === 429 && r.data.retryAfter) kauSetCd(email, Date.now() + r.data.retryAfter * 1000);
    kauStatus(r.data.error || 'OTP gagal dikirim.', true);
  }
  kauOtpTick();
}
async function kauVerifyOtp(ctxName = 'register') {
  const c = KAU_OTP_CTX[ctxName] || KAU_OTP_CTX.register;
  const email = (kauEl(c.email)?.value || '').trim().toLowerCase();
  const code = (kauEl(c.code)?.value || '').trim();
  if (ctxName === 'register' && kauVerificationToken) { await kauRegister(); return; }   // OTP sudah terverifikasi, ulangi pendaftaran
  if (ctxName === 'register') {
    const problem = kauProfileProblem(kauProfileValues());
    if (problem) { kauStatus(problem, true); return; }
  }
  if (!kauValidGmail(email)) { kauStatus('Masukkan Gmail yang valid.', true); return; }
  if (!/^\d{6}$/.test(code)) { kauStatus('Masukkan 6 digit kode OTP dari Gmail.', true); return; }
  const r = await kauPost('/otp/verify', { email, code, deviceFingerprint: kauDeviceFingerprint(), deviceLabel: navigator.userAgent.slice(0, 70) });
  if (!r.ok) { kauStatus(r.data.error || 'Verifikasi gagal.', true); return; }
  if (r.data.registered) { kauCompleteLogin(r.data, 'Login berhasil. Data profil dimuat otomatis dan perangkat ini terdaftar.'); return; }
  kauVerificationToken = r.data.verificationToken;
  const e = kauEl('kauEmail'); if (e) e.readOnly = true;
  kauStatus('✅ Gmail terverifikasi. Mendaftarkan akun…');
  await kauRegister();            // data profil sudah lengkap -> langsung daftar
}

/* ---------- Kenyamanan input OTP: tempel, ambil 6 digit otomatis ---------- */
const kauOtpDigits = t => ((String(t || '').match(/\d{6}/) || [''])[0]) || String(t || '').replace(/\D/g, '').slice(0, 6);
function kauSetOtp(ctxName, raw) {
  const c = KAU_OTP_CTX[ctxName] || KAU_OTP_CTX.register, e = kauEl(c.code); if (!e) return '';
  const d = kauOtpDigits(raw); e.value = d;
  if (d.length === 6) {
    if (ctxName === 'login') kauVerifyOtp('login');            // login: langsung masuk
    else { kauStatus('Kode terisi. Tekan "Verifikasi & Daftar".'); kauEl('kauRegisterBtn')?.focus(); }
  }
  return d;
}
async function kauPasteOtp(ctxName = 'register') {
  try {
    const d = kauSetOtp(ctxName, await navigator.clipboard.readText());
    if (d.length !== 6) kauStatus('Tidak ada kode 6 digit di clipboard. Salin kode dari email dulu.', true);
  } catch {
    kauStatus('Izin tempel ditolak. Tekan lama pada kolom kode lalu pilih "Tempel".', true);
  }
}
function kauInitOtpInputs() {
  Object.entries(KAU_OTP_CTX).forEach(([name, c]) => {
    const e = kauEl(c.code); if (!e) return;
    e.addEventListener('paste', ev => { ev.preventDefault(); kauSetOtp(name, (ev.clipboardData || window.clipboardData)?.getData('text')); });
    e.addEventListener('input', () => { const d = e.value.replace(/\D/g, ''); if (d !== e.value || d.length > 6) kauSetOtp(name, e.value); else if (d.length === 6) kauSetOtp(name, d); });
  });
}

/* ---------- Login Gmail ---------- */
async function kauLogin() {
  const email = (kauEl('kauLoginEmail')?.value || '').trim().toLowerCase();
  if (!kauValidGmail(email)) { kauStatus('Masukkan Gmail terdaftar (nama@gmail.com).', true); return; }
  const btn = kauEl('kauLoginBtn'); if (btn) btn.disabled = true;
  kauStatus('Memeriksa akun…');
  const r = await kauPost('/login', { email, deviceFingerprint: kauDeviceFingerprint(), deviceLabel: navigator.userAgent.slice(0, 70) });
  if (btn) btn.disabled = false;
  if (r.ok) { kauCompleteLogin(r.data, 'Login berhasil. Data profil terisi otomatis.'); return; }
  if (r.data.requiresOtp) {                       // perangkat baru: OTP cukup sekali
    const box = kauEl('kauLoginOtpBox'); if (box) box.style.display = '';
    kauStatus('Perangkat baru terdeteksi. Kami kirim kode OTP ke Gmail Anda (cukup sekali untuk perangkat ini).');
    await kauRequestOtp('login');
    return;
  }
  if (r.data.notRegistered) {
    const e = kauEl('kauEmail'); if (e && !e.readOnly) e.value = email;
    kauStatus('Gmail ini belum terdaftar. Lengkapi Profil Guru & Sekolah lalu daftar di kotak hijau pada bagian 1.', true);
    kauOpenAuthCard('register');
    return;
  }
  kauStatus(r.data.error || 'Login gagal.', true);
}
function kauCacheProfile(p) { try { localStorage.setItem(KAU_LS.profile, JSON.stringify(p || {})); } catch {} }
function kauCompleteLogin(d, message, fromRegister = false) {
  localStorage.setItem(KAU_LS.user, d.userId);
  localStorage.setItem(KAU_LS.session, d.sessionToken);
  localStorage.setItem(KAU_LS.accessOk, String(Date.now()));
  kauVerificationToken = '';
  if (d.profile) { kauCacheProfile(d.profile); kauApplyAccountProfile(d.profile, true); }
  kauUpdateGuestUI();
  kauStatus(message || 'Berhasil masuk.');
  kauLoadEntitlement();
  try { if (typeof persistNow === 'function') persistNow(); } catch {}
}
function kauClearSession() {
  [KAU_LS.user, KAU_LS.session, KAU_LS.profile, KAU_LS.accessOk, 'kau_ent_cache'].forEach(k => localStorage.removeItem(k)); kauEnt = null;
}
function kauLogout() {
  if (!confirm('Keluar dari akun KAU di perangkat ini? Data kelas di perangkat tetap tersimpan; profil akun tetap aman online.')) return;
  kauClearSession();
  location.reload();
}

/* ---------- Registrasi (dipanggil otomatis setelah OTP terverifikasi) ---------- */
async function kauRegister() {
  const pv = kauProfileValues();
  const problem = kauProfileProblem(pv);
  if (problem) { kauStatus(problem, true); return; }
  if (!kauVerificationToken) { kauStatus('Verifikasi OTP Gmail terlebih dahulu.', true); return; }
  const btn = kauEl('kauRegisterBtn'); if (btn) btn.disabled = true;
  const r = await kauPost('/register', {
    verificationToken: kauVerificationToken,
    email: (kauEl('kauEmail')?.value || '').trim().toLowerCase(),
    whatsapp: pv.whatsapp, teacherName: pv.teacherName, school: pv.school, nip: pv.nip,
    headmasterName: pv.headmasterName, headmasterNip: pv.headmasterNip,
    teacherType: pv.teacherType, subject: pv.subject, className: pv.className, level: pv.level,
    deviceFingerprint: kauDeviceFingerprint(), deviceLabel: navigator.userAgent.slice(0, 70)
  });
  if (btn) btn.disabled = false;
  if (!r.ok) {
    if (r.status === 400 && /verifikasi|token|kedaluwarsa/i.test(r.data.error || '')) { kauVerificationToken = ''; const e = kauEl('kauEmail'); if (e) e.readOnly = false; }
    kauStatus(r.data.error || 'Registrasi gagal.', true); return;
  }
  if (pv.level !== 'SD') localStorage.setItem(KAU_LS.jenjang, pv.level);
  kauCompleteLogin(r.data, 'Akun terdaftar. Data sekolah & guru kini terkunci pada akun dan terisi otomatis di perangkat mana pun.', true);
}

/* ---------- Profil: isi otomatis ---------- */
function kauToggleLevel() {}
function kauToggleProfileFields() {
  const role = kauEl('kauTeacherRole')?.value;
  const cw = kauEl('kauClassWrap');
  if (cw) cw.style.display = role === 'KELAS' ? '' : 'none';
}
function kauApplyAccountProfile(p, forceSubject = false) {
  if (!p) return;
  const map = {
    inGuru: p.teacher_name, inSekolah: p.school, inNipGuru: p.nip || '',
    inKepsek: p.headmaster_name, inNipKepsek: p.headmaster_nip,
    kauEmail: p.email, kauWhatsapp: p.whatsapp, kauClassName: p.class_name
  };
  for (const [id, v] of Object.entries(map)) { const e = kauEl(id); if (e && v != null) e.value = v; }
  const role = kauEl('kauTeacherRole'); if (role && p.teacher_role) role.value = p.teacher_role;
  kauToggleProfileFields();
  const l = kauEl('kauLevel');
  if (l && p.level) {
    if (['SD', 'SMP', 'SMA'].includes(p.level)) l.value = p.level;
    else if (p.level === 'LANJUTAN' && l.value === 'SD') l.value = localStorage.getItem(KAU_LS.jenjang) || 'SMP';
  }
  // mapel sesi aktif hanya diisi dari profil saat login/kosong, agar sesi multi-mapel tidak tertimpa
  const m = kauEl('inMapel'); if (m && p.subject && (forceSubject || !m.value.trim())) m.value = p.subject;
  const nm = kauEl('kauAccountName'); if (nm) nm.textContent = p.teacher_name || '';
  const mt = kauEl('kauAccountMeta'); if (mt) mt.textContent = [p.email, p.school].filter(Boolean).join(' • ');
  try {
    if (typeof saveState === 'function') saveState();
    // terapkan identitas profil ke semua sesi kelas/mapel tanpa dialog
    if (typeof workspace !== 'undefined' && workspace?.sessions) {
      workspace.sessions.forEach(s => {
        if (!s.meta) return;
        if (p.school) s.meta.sekolah = p.school;
        if (p.teacher_name) s.meta.guru = p.teacher_name;
        if (p.nip != null) s.meta.nipGuru = p.nip;
        if (p.headmaster_name) s.meta.kepsek = p.headmaster_name;
        if (p.headmaster_nip != null) s.meta.nipKepsek = p.headmaster_nip;
      });
      if (typeof persistNow === 'function') persistNow();
    }
  } catch {}
}
async function kauRestoreProfile() {
  if (!kauIsRegistered()) return;
  try { const c = JSON.parse(localStorage.getItem(KAU_LS.profile) || 'null'); if (c) kauApplyAccountProfile(c); kauEnt = JSON.parse(localStorage.getItem('kau_ent_cache') || 'null'); } catch {}  // tampil instan / offline
  const r = await kauPost('/profile/me', {}, true);
  if (r.ok && r.data.profile) { kauCacheProfile(r.data.profile); kauApplyAccountProfile(r.data.profile); await kauLoadEntitlement(); return; }
  if (r.status === 401) {
    kauClearSession(); kauUpdateGuestUI();
    kauStatus('Sesi login berakhir. Silakan masuk kembali dengan Gmail Anda.', true);
  } else if (r.status === 403) {
    kauStatus(r.data.error || 'Akun dinonaktifkan.', true);
  }
  // gangguan jaringan: tetap pakai profil tersimpan
}
function kauProfileMsg(text, isError = false) {
  const e = kauEl('kauProfileMsg'); if (e) { e.textContent = text; e.style.color = isError ? '#b91c1c' : '#166534'; }
}
let kauHeadmasterTimer = null;
// Nama & NIP Kepala Sekolah: wajib terisi, boleh diedit pengguna, tersimpan ke akun (muncul lagi di perangkat lain).
function kauSaveHeadmaster() {
  if (!kauIsRegistered()) return;
  clearTimeout(kauHeadmasterTimer);
  kauHeadmasterTimer = setTimeout(async () => {
    const name = (kauEl('inKepsek')?.value || '').trim(), nip = (kauEl('inNipKepsek')?.value || '').trim();
    if (!name || !nip) {
      try { const c = JSON.parse(localStorage.getItem(KAU_LS.profile) || 'null'); if (c) { kauEl('inKepsek').value = c.headmaster_name || ''; kauEl('inNipKepsek').value = c.headmaster_nip || ''; saveState(); } } catch {}
      kauProfileMsg('Nama & NIP Kepala Sekolah wajib diisi. Nilai sebelumnya dikembalikan.', true); return;
    }
    const r = await kauPost('/profile/update', { headmasterName: name, headmasterNip: nip }, true);
    if (!r.ok) { kauProfileMsg(r.data.error || 'Gagal menyimpan data kepala sekolah.', true); return; }
    try { const c = JSON.parse(localStorage.getItem(KAU_LS.profile) || '{}'); c.headmaster_name = name; c.headmaster_nip = nip; kauCacheProfile(c); } catch {}
    kauProfileMsg('✅ Data Kepala Sekolah tersimpan ke akun.');
  }, 900);
}

/* ---------- Pembatasan tamu ---------- */
function kauGuestDialog(what) {
  let d = kauEl('kauGuestDialog');
  if (!d) {
    d = document.createElement('div'); d.id = 'kauGuestDialog';
    d.style.cssText = 'position:fixed;inset:0;background:#0008;z-index:99999;display:none;align-items:center;justify-content:center;padding:16px';
    d.innerHTML = '<div style="background:#fff;border-radius:14px;padding:20px;max-width:420px;width:100%;box-shadow:0 20px 60px #0003">' +
      '<h3 style="margin:0 0 8px">🔒 Khusus pengguna terdaftar</h3><p id="kauGuestMsg" style="margin:0 0 8px"></p>' +
      '<p style="font-size:.85rem;color:#475569;margin:0 0 12px">Mode tamu tetap bisa: olah data, cetak LJK, scan LJK, dan melihat Hasil &amp; Analisis.</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-primary" id="kauGuestLogin">Masuk / Daftar dengan Gmail</button><button class="btn btn-outline" id="kauGuestClose">Tutup</button></div></div>';
    document.body.appendChild(d);
    kauEl('kauGuestClose').onclick = () => { d.style.display = 'none'; };
    kauEl('kauGuestLogin').onclick = () => { d.style.display = 'none'; kauOpenAuthCard('login'); };
  }
  kauEl('kauGuestMsg').textContent = `Fitur ${what} hanya tersedia setelah Anda masuk dengan Gmail terdaftar.`;
  d.style.display = 'flex';
}
// Dipanggil sebelum ekspor Excel / cetak laporan. LJK TIDAK memakai fungsi ini.
async function kauRequireRegistered(what = 'ekspor & cetak laporan') {
  if (!kauIsRegistered()) { kauGuestDialog(what); return false; }
  if (Date.now() - Number(localStorage.getItem(KAU_LS.accessOk) || 0) < KAU_ACCESS_TTL_MS) return true;
  const r = await kauPost('/access/check', { userId: localStorage.getItem(KAU_LS.user), kind: 'document' }, true);
  if (r.status === 401) {
    kauClearSession(); kauUpdateGuestUI();
    kauStatus('Sesi login berakhir. Silakan masuk kembali dengan Gmail Anda.', true);
    kauOpenAuthCard('login');
    return false;
  }
  if (r.status === 403) { alert(r.data.error || 'Akun tidak aktif. Hubungi admin.'); return false; }
  localStorage.setItem(KAU_LS.accessOk, String(Date.now()));   // sukses atau server sedang bermasalah: akun login tidak dihalangi
  return true;
}
const kauRequireLoginForDocument = () => kauRequireRegistered('ekspor & cetak laporan');   // alias kompatibilitas

function kauUpdateGuestUI() {
  const reg = kauIsRegistered();
  document.body.classList.toggle('kau-guest', !reg);
  document.body.classList.toggle('kau-registered', reg);
  document.querySelectorAll('.nav-bottom .nav-btn').forEach(b => { b.style.display = ''; });   // semua tab terbuka untuk tamu
  const multi = kauEl('kauMultiClassCard'); if (multi) multi.style.display = reg ? '' : 'none';
  document.querySelectorAll('[data-reg-only]').forEach(el => {
    el.classList.toggle('kau-locked', !reg);
    el.title = reg ? '' : '🔒 Hanya untuk pengguna terdaftar (Masuk dengan Gmail)';
  });
  const show = (id, on) => { const e = kauEl(id); if (e) e.style.display = on ? '' : 'none'; };
  show('kauAccountBox', reg); show('kauAuthForms', !reg); show('kauGuestNotice', !reg);
  // Profil terkunci pada akun (hanya admin yang bisa mengubah); Kepala Sekolah tetap editable
  ['inSekolah', 'inGuru', 'inNipGuru', 'inMapel'].forEach(id => {
    const e = kauEl(id); if (!e) return;
    e.readOnly = reg; e.classList.toggle('kau-locked-field', reg);
    if (!reg) e.removeAttribute('readonly');
    e.title = reg ? '🔒 Terkunci pada akun. Perubahan hanya lewat persetujuan admin.' : '';
  });
  show('kauProfileLockNote', reg);
  const rl = kauEl('kauReportReadonlyNote'); if (rl) rl.style.display = reg ? 'none' : '';
}

/* ---------- Hubungi Admin (WhatsApp) ---------- */
const KAU_WA_ICON = '<svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style="flex:none"><path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2zm0 18.15h-.01a8.2 8.2 0 0 1-4.19-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24 2.2 0 4.27.86 5.82 2.42a8.18 8.18 0 0 1 2.41 5.83c0 4.54-3.7 8.23-8.23 8.23zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.16.25-.64.81-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.16-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07s.89 2.4 1.01 2.56c.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.22-.16-.47-.28z"/></svg>';
let kauAdminInfoCache = null;
async function kauLoadAdminInfo() {
  if (kauAdminInfoCache) return kauAdminInfoCache;
  let info = null;
  try { const r = await fetch(KAU_API + '/access/promotion'); if (r.ok) info = await r.json(); } catch {}
  if (info && info.adminWhatsapp) localStorage.setItem('kau_admin_info', JSON.stringify(info));
  else { try { info = JSON.parse(localStorage.getItem('kau_admin_info') || 'null') || info || {}; } catch { info = info || {}; } }
  let wa = String(info.adminWhatsapp || window.KAU_ADMIN_WA || '').replace(/\D/g, '');
  if (wa.startsWith('0')) wa = '62' + wa.slice(1);
  if (/^8\d{8,}$/.test(wa)) wa = '62' + wa;
  kauAdminInfoCache = { wa: wa.length >= 9 ? wa : '', template: info.adminMessageTemplate || 'Permohonan akses KAU' };
  return kauAdminInfoCache;
}
async function kauOpenWhatsApp(message) {
  const a = await kauLoadAdminInfo();
  if (!a.wa) { alert('Nomor WhatsApp admin belum diatur. Silakan coba lagi nanti.'); return; }
  window.open(`https://wa.me/${a.wa}?text=${encodeURIComponent(message)}`, '_blank', 'noopener');
}
async function kauWaText(topic) {
  const a = await kauLoadAdminInfo();
  let p = {}; try { p = JSON.parse(localStorage.getItem(KAU_LS.profile) || '{}'); } catch {}
  return `${a.template}: Mohon bantuan ${topic}.\nNama: ${p.teacher_name || '-'}\nGmail: ${p.email || '-'}\nSekolah: ${p.school || '-'}\nKeterangan: `;
}
function kauAdminContactDialog({ title, message, topic }) {
  let d = kauEl('kauAdminDialog');
  if (!d) {
    d = document.createElement('div'); d.id = 'kauAdminDialog';
    d.style.cssText = 'position:fixed;inset:0;background:#0008;z-index:99999;display:none;align-items:center;justify-content:center;padding:16px';
    d.innerHTML = '<div style="background:#fff;border-radius:14px;padding:20px;max-width:420px;width:100%;box-shadow:0 20px 60px #0003">' +
      '<h3 id="kauAdminTitle" style="margin:0 0 8px"></h3>' +
      '<p id="kauAdminMsg" style="margin:0 0 14px;line-height:1.45"></p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
      '<button id="kauAdminWa" class="btn" style="display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;border:0;font-weight:700">' + KAU_WA_ICON + ' Hubungi Admin</button>' +
      '<button id="kauAdminClose" class="btn btn-outline">Tutup</button></div></div>';
    document.body.appendChild(d);
    kauEl('kauAdminClose').onclick = () => { d.style.display = 'none'; };
    d.addEventListener('click', e => { if (e.target === d) d.style.display = 'none'; });
  }
  kauEl('kauAdminTitle').textContent = title;
  kauEl('kauAdminMsg').textContent = message;
  kauEl('kauAdminWa').onclick = async () => kauOpenWhatsApp(await kauWaText(topic));
  d.style.display = 'flex';
  kauLoadAdminInfo();   // siapkan nomor lebih awal
}
function kauLockedFieldDialog(label) {
  kauAdminContactDialog({
    title: '🔒 Perubahan perlu persetujuan admin',
    message: `Data ${label} terkunci pada akun Anda dan tidak dapat diubah sendiri. Untuk mengubahnya, silakan hubungi admin lewat WhatsApp dan sampaikan data yang ingin diperbarui.`,
    topic: `mengubah data ${label}`
  });
}
const KAU_LOCKED_LABELS = { inSekolah: 'nama sekolah', inGuru: 'nama guru', inNipGuru: 'NIP guru', inMapel: 'mata pelajaran' };
function kauGuardLockedFields() {
  Object.entries(KAU_LOCKED_LABELS).forEach(([id, label]) => {
    const e = kauEl(id); if (!e) return;
    const handler = ev => {
      if (!kauIsRegistered()) return;
      if (kauEl('kauAdminDialog')?.style.display === 'flex') return;
      ev.preventDefault?.(); e.blur?.();
      kauLockedFieldDialog(label);
    };
    ['click', 'focus', 'keydown', 'paste'].forEach(t => e.addEventListener(t, handler));
  });
}

/* ---------- HAK AKSES KELAS & MAPEL ----------
 * Guru PAI    : GRATIS semua kelas pada jenjangnya (Ganjil & Genap) + mapel PAI. Kelas/mapel lain = izin admin.
 * Guru non-PAI: GRATIS 1 kelas (Ganjil & Genap) + 1 mapel (mapel profil). Tambahan = izin admin.
 * Kuota kelas dihitung per TINGKAT (semester tidak dihitung). Penegakan final ada di server (/api/access/consume). */
const KAU_ALL_GRADES = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
const KAU_GRADES_BY_LEVEL = { SD: KAU_ALL_GRADES.slice(0, 6), SMP: ['VII', 'VIII', 'IX'], SMA: ['X', 'XI', 'XII'] };
const KAU_SEMESTERS = ['Ganjil', 'Genap'];
let kauEnt = null;

function kauGradeOf(kelas) {
  const t = String(kelas || '').split('/')[0].replace(/\(.*?\)/g, '').trim().toUpperCase();
  const m = /^(XII|XI|X|IX|VIII|VII|VI|IV|V|III|II|I)\b/.exec(t);
  if (m) return m[1];
  const n = /^(\d{1,2})\b/.exec(t);
  return n && +n[1] >= 1 && +n[1] <= 12 ? KAU_ALL_GRADES[+n[1] - 1] : '';
}
function kauSemesterOf(kelas) {
  const part = String(kelas || '').split('/').slice(1).join('/').trim();
  return /genap/i.test(part) ? 'Genap' : 'Ganjil';
}
function kauClassKey(kelas) { return kauGradeOf(kelas) + '|' + kauSemesterOf(kelas); }
function kauJenjang() { const v = kauEl('kauLevel')?.value; return KAU_GRADES_BY_LEVEL[v] ? v : 'SD'; }
function kauCacheEnt() { try { localStorage.setItem('kau_ent_cache', JSON.stringify(kauEnt)); } catch {} }
async function kauLoadEntitlement() {
  if (!kauIsRegistered()) { kauEnt = null; return null; }
  const r = await kauPost('/access/entitlement', {}, true);
  if (r.ok && r.data.ok) { kauEnt = r.data; kauCacheEnt(); }
  else if (!kauEnt) { try { kauEnt = JSON.parse(localStorage.getItem('kau_ent_cache') || 'null'); } catch {} }
  kauApplyEntitlementToWorkspace();
  return kauEnt;
}
function kauAllowedGrades() {   // null = belum diketahui
  if (!kauIsRegistered() || !kauEnt) return null;
  if (kauEnt.unlimited || kauEnt.classes.extended) return KAU_ALL_GRADES.slice();
  if (kauEnt.classes.used >= kauEnt.classes.limit) return kauEnt.classes.list.slice();      // jatah penuh: hanya yang sudah terpakai
  const lv = KAU_GRADES_BY_LEVEL[kauEnt.level] ? kauEnt.level : kauJenjang();
  return KAU_GRADES_BY_LEVEL[lv].slice();
}
function kauDisplaySubject(lc) {
  const hit = (typeof workspace !== 'undefined' ? workspace.sessions : []).map(s => (s.meta.mapel || '').trim()).find(m => m.toLowerCase() === lc);
  return hit || (lc === 'pai' ? 'PAI' : lc.charAt(0).toUpperCase() + lc.slice(1));
}
function kauAllowedSubjects() {  // {list, canType} atau null
  if (!kauIsRegistered() || !kauEnt) return null;
  const e = kauEnt.subjects, base = kauEnt.teacherType === 'PAI' ? 'PAI' : (e.base || '');
  const set = new Map(); if (base) set.set(base.toLowerCase(), base);
  e.list.forEach(lc => { if (!set.has(lc)) set.set(lc, kauDisplaySubject(lc)); });
  // guru non-PAI tanpa mapel di profil (mis. wali kelas) boleh mengetik SATU mapel gratis; selebihnya perlu izin admin
  const canType = kauEnt.unlimited || ((e.extended || (!base && kauEnt.teacherType !== 'PAI')) && e.used < e.limit);
  return { list: [...set.values()], canType };
}
function kauSessionExists(kelas, mapel) {
  const k = kauClassKey(kelas), m = String(mapel || '').trim().toLowerCase();
  return workspace.sessions.some(s => kauClassKey(s.meta.kelas) === k && (s.meta.mapel || '').trim().toLowerCase() === m);
}
function kauHasAddableClass() {
  const g = kauAllowedGrades(); if (!g) return true;
  const m = (state.meta.mapel || '').trim();
  return g.some(x => KAU_SEMESTERS.some(sm => !kauSessionExists(`${x} / ${sm}`, m)));
}
function kauHasAddableSubject() {
  const s = kauAllowedSubjects(); if (!s) return true;
  return s.canType || s.list.some(m => !kauSessionExists(state.meta.kelas, m));
}
function kauAccessSummary() {
  if (!kauEnt) return '';
  if (kauEnt.unlimited) return 'Hak akses Anda: tanpa batas (mode promosi/VIP).';
  if (kauEnt.teacherType === 'PAI' && !kauEnt.classes.extended && !kauEnt.subjects.extended) return `Hak akses gratis Guru PAI: semua kelas ${kauJenjang() === 'SD' ? 'SD' : kauJenjang() === 'SMP' ? 'SLTP' : 'SLTA'} (Ganjil & Genap) untuk mapel PAI.`;
  return `Hak akses Anda: ${kauEnt.classes.limit} kelas (Ganjil & Genap) dan ${kauEnt.subjects.limit} mata pelajaran. Terpakai: ${kauEnt.classes.used}/${kauEnt.classes.limit} kelas, ${kauEnt.subjects.used}/${kauEnt.subjects.limit} mapel.`;
}
// Sesi default yang belum berisi jawaban dipindahkan ke kelas/mapel yang diizinkan (mis. perangkat baru).
function kauApplyEntitlementToWorkspace() {
  try {
    const g = kauAllowedGrades(), s = kauAllowedSubjects();
    if (!g || !s || typeof workspace === 'undefined') return;
    let changed = false;
    workspace.sessions.slice().forEach(ses => {
      const pristine = ses.students.every(st => !(st.pg || st.bs || (st.ur && st.ur.length)));
      // sesi contoh bawaan (id default) disesuaikan labelnya ke kelas/mapel yang diizinkan; datanya tidak disentuh
      const isDefault = ses.id === 'ses_default_1';
      if (!pristine && !isDefault) return;
      let kelas = ses.meta.kelas, mapel = ses.meta.mapel;
      if (g.length && !g.includes(kauGradeOf(kelas))) kelas = `${g[0]} / ${kauSemesterOf(kelas)}`;
      if (s.list.length && !s.list.some(x => x.toLowerCase() === (mapel || '').trim().toLowerCase())) mapel = s.list[0];
      if (kelas === ses.meta.kelas && mapel === ses.meta.mapel) return;
      const clash = (k, m) => workspace.sessions.find(o => o !== ses && kauClassKey(o.meta.kelas) === kauClassKey(k) && (o.meta.mapel || '').trim().toLowerCase() === (m || '').trim().toLowerCase());
      const dup = clash(kelas, mapel);
      if (dup) {
        if (pristine && workspace.sessions.length > 1) {          // sesi kosong yang kembar dibuang
          workspace.sessions.splice(workspace.sessions.indexOf(ses), 1);
          if (workspace.activeSessionId === ses.id) switchActiveSession(dup.id);
          changed = true;
        } else {                                                  // coba semester lain pada kelas yang sama
          const alt = `${kauGradeOf(kelas)} / ${kauSemesterOf(kelas) === 'Ganjil' ? 'Genap' : 'Ganjil'}`;
          if (!clash(alt, mapel)) { ses.meta.kelas = alt; ses.meta.mapel = mapel; changed = true; }
        }
        return;
      }
      ses.meta.kelas = kelas; ses.meta.mapel = mapel; changed = true;
    });
    if (changed) { persistNow(); syncInputsFromState(); }
    renderMultiContextUI();
  } catch (e) { console.warn(e); }
}

function kauPick({ title, intro, options, topic }) {
  return new Promise(resolve => {
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;inset:0;background:#0008;z-index:99998;display:flex;align-items:center;justify-content:center;padding:16px';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:14px;padding:18px;max-width:440px;width:100%;max-height:88vh;display:flex;flex-direction:column;box-shadow:0 20px 60px #0003';
    const h = document.createElement('h3'); h.style.margin = '0 0 6px'; h.textContent = title; box.appendChild(h);
    if (intro) { const p = document.createElement('p'); p.style.cssText = 'margin:0 0 10px;font-size:.84rem;color:#475569'; p.textContent = intro; box.appendChild(p); }
    const list = document.createElement('div'); list.style.cssText = 'overflow:auto;display:flex;flex-direction:column;gap:6px;margin-bottom:12px';
    const done = v => { d.remove(); resolve(v); };
    if (!options.length) { const e = document.createElement('p'); e.style.cssText = 'margin:0;color:#b45309'; e.textContent = 'Tidak ada pilihan lagi pada hak akses Anda.'; list.appendChild(e); }
    options.forEach(o => { const b = document.createElement('button'); b.className = 'btn btn-outline'; b.style.textAlign = 'left'; b.textContent = o.label; b.onclick = () => done(o.value); list.appendChild(b); });
    box.appendChild(list);
    const foot = document.createElement('div'); foot.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;align-items:center;border-top:1px solid #e2e8f0;padding-top:10px';
    const note = document.createElement('span'); note.style.cssText = 'flex:1 1 100%;font-size:.78rem;color:#64748b'; note.textContent = 'Perlu kelas/mapel lain di luar hak akses gratis? Perlu izin admin.'; foot.appendChild(note);
    const wa = document.createElement('button'); wa.className = 'btn'; wa.style.cssText = 'display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;border:0;font-weight:700'; wa.innerHTML = KAU_WA_ICON + ' Hubungi Admin';
    wa.onclick = async () => kauOpenWhatsApp(await kauWaText(topic || 'menambah kelas/mapel'));
    const cancel = document.createElement('button'); cancel.className = 'btn btn-outline'; cancel.textContent = 'Batal'; cancel.onclick = () => done(null);
    foot.appendChild(wa); foot.appendChild(cancel); box.appendChild(foot);
    d.appendChild(box); d.addEventListener('click', e => { if (e.target === d) done(null); });
    document.body.appendChild(d);
  });
}
async function kauEnsureEnt() { if (!kauEnt) await kauLoadEntitlement(); return !!kauEnt; }
function kauGuestOnlyOne() { alert('Pengguna tamu hanya dapat menggunakan satu kelas. Masuk/daftar dengan Gmail untuk hak akses kelas & mapel.'); }

// Tambah kelas (untuk mapel aktif): hanya kelas yang diizinkan & belum ada
async function kauAddClassFlow() {
  if (!kauIsRegistered()) return kauGuestOnlyOne();
  await kauEnsureEnt();
  const g = kauAllowedGrades() || KAU_GRADES_BY_LEVEL[kauJenjang()];
  const mapel = (state.meta.mapel || '').trim() || 'PAI';
  const options = [];
  g.forEach(x => KAU_SEMESTERS.forEach(sm => { const k = `${x} / ${sm}`; if (!kauSessionExists(k, mapel)) options.push({ value: k, label: `Kelas ${x} — Semester ${sm}` }); }));
  const v = await kauPick({ title: 'Tambah Kelas', intro: `Mapel ${mapel}. ${kauAccessSummary()}`, options, topic: 'menambah kelas' });
  if (v) await createSessionForClassAndSubject(v, mapel, state);
}
// Tambah mapel (untuk kelas aktif)
async function kauAddSubjectFlow() {
  if (!kauIsRegistered()) return kauGuestOnlyOne();
  await kauEnsureEnt();
  const s = kauAllowedSubjects() || { list: [], canType: true };
  const kelas = (state.meta.kelas || '').trim();
  const options = s.list.filter(m => !kauSessionExists(kelas, m)).map(m => ({ value: m, label: m }));
  if (s.canType) options.push({ value: '__TYPE__', label: '✏️ Ketik mata pelajaran lain…' });
  let v = await kauPick({ title: 'Tambah Mata Pelajaran', intro: `Kelas ${kelas}. ${kauAccessSummary()}`, options, topic: 'menambah mata pelajaran' });
  if (v === '__TYPE__') { v = (prompt('Nama mata pelajaran baru:') || '').trim(); if (!v) return; }
  if (v) await createSessionForClassAndSubject(kelas, v, state);
}
// Sesi Baru: kombinasi kelas x semester x mapel yang diizinkan & belum ada
async function kauAddSessionFlow() {
  if (!kauIsRegistered()) return kauGuestOnlyOne();
  await kauEnsureEnt();
  const g = kauAllowedGrades() || KAU_GRADES_BY_LEVEL[kauJenjang()];
  const s = kauAllowedSubjects() || { list: [(state.meta.mapel || 'PAI')], canType: false };
  const options = [];
  g.forEach(x => KAU_SEMESTERS.forEach(sm => s.list.forEach(m => { const k = `${x} / ${sm}`; if (!kauSessionExists(k, m)) options.push({ value: JSON.stringify([k, m]), label: `Kelas ${x} — Semester ${sm} — ${m}` }); })));
  const v = await kauPick({ title: 'Tambah Sesi Baru', intro: kauAccessSummary(), options, topic: 'menambah sesi kelas/mapel' });
  if (v) { const [k, m] = JSON.parse(v); await createSessionForClassAndSubject(k, m, state); }
}
// Sesi yang SUDAH berisi data (jawaban siswa) dihitung sebagai pemakaian hak akses, agar jatah gratis tidak bisa ditambah lewat sesi bawaan.
async function kauSyncExistingUsage() {
  if (!kauEnt || kauEnt.unlimited || typeof workspace === 'undefined') return;
  for (const ses of workspace.sessions) {
    if (ses.students.every(st => !(st.pg || st.bs || (st.ur && st.ur.length)))) continue;   // sesi kosong tidak dihitung
    const g = kauGradeOf(ses.meta.kelas), lc = (ses.meta.mapel || '').trim().toLowerCase();
    if (g && !kauEnt.classes.list.includes(g)) {
      const r = await kauConsumeAccess('class', g);
      if (r.ok && !r.unlimited) { kauEnt.classes.list.push(g); kauEnt.classes.used = r.used ?? kauEnt.classes.list.length; }
    }
    if (lc && !kauEnt.subjects.list.includes(lc)) {
      const r = await kauConsumeAccess('subject', lc);
      if (r.ok && !r.unlimited) { kauEnt.subjects.list.push(lc); kauEnt.subjects.used = r.used ?? kauEnt.subjects.list.length; }
    }
  }
  kauCacheEnt();
}
// Pilihan target Duplikat: hanya kombinasi kelas/semester/mapel yang diizinkan dan belum punya sesi.
async function kauPickDuplicateTarget(src) {
  await kauEnsureEnt();
  const g = kauAllowedGrades() || KAU_GRADES_BY_LEVEL[kauJenjang()];
  const s = kauAllowedSubjects() || { list: [(src.meta.mapel || 'PAI')], canType: false };
  const options = [];
  g.forEach(x => KAU_SEMESTERS.forEach(sm => s.list.forEach(m => {
    const kelas = `${x} / ${sm}`;
    if (!kauSessionExists(kelas, m)) options.push({ value: JSON.stringify([kelas, m]), label: `Kelas ${x} — Semester ${sm} — ${m}` });
  })));
  if (!options.length) {      // tidak ada tujuan yang sesuai hak akses -> Duplikat tidak berlaku
    kauAdminContactDialog({ title: '🔒 Duplikat tidak tersedia', message: `Semua kelas, semester, dan mapel pada hak akses Anda sudah memiliki sesi. ${kauAccessSummary()} Untuk menambah kelas/mapel lain diperlukan izin admin.`, topic: 'duplikat ke kelas/mapel lain' });
    return null;
  }
  const v = await kauPick({
    title: 'Duplikat ke…',
    intro: `Salin dari ${src.meta.kelas} — ${src.meta.mapel}. Hanya tujuan sesuai hak akses Anda yang ditampilkan. ${kauAccessSummary()}`,
    options, topic: 'duplikat ke kelas/mapel lain'
  });
  return v ? JSON.parse(v) : null;
}
// Pemeriksaan terpusat sebelum sesi dibuat / kelas diubah / sesi diduplikasi
async function kauAuthorizeTarget(kelas, mapel) {
  if (!kauIsRegistered()) { kauGuestOnlyOne(); return false; }
  await kauEnsureEnt();
  await kauSyncExistingUsage();
  const grade = kauGradeOf(kelas), mpl = String(mapel || '').trim(), lc = mpl.toLowerCase();
  if (!grade) { alert('Nama kelas harus diawali tingkat kelas, contoh: IV / Ganjil.'); return false; }
  if (!mpl) { alert('Mata pelajaran wajib diisi.'); return false; }
  const g = kauAllowedGrades(), s = kauAllowedSubjects();
  const denied = (label, topic) => kauAdminContactDialog({ title: '🔒 Di luar hak akses', message: `${label} berada di luar hak akses gratis Anda. ${kauAccessSummary()} Untuk menambahnya diperlukan izin admin.`, topic });
  if (g && !g.includes(grade)) { denied(`Kelas ${grade}`, `menambah akses kelas ${grade}`); return false; }
  if (s && !s.list.some(x => x.toLowerCase() === lc) && !s.canType) { denied(`Mata pelajaran ${mpl}`, `menambah akses mata pelajaran ${mpl}`); return false; }
  const record = async (kind, resource, listKey, store) => {
    if (kauEnt?.unlimited || kauEnt?.[listKey]?.list.includes(store)) return true;
    const r = await kauConsumeAccess(kind, resource);
    if (!r.ok) {
      if (r.needsAdmin || r.error) kauAdminContactDialog({ title: '🔒 Di luar hak akses', message: (r.error || 'Hak akses penuh.') + ' Hubungi admin untuk izin.', topic: kind === 'class' ? 'menambah akses kelas' : 'menambah akses mata pelajaran' });
      return false;
    }
    if (kauEnt && !r.unlimited) { kauEnt[listKey].list.push(store); kauEnt[listKey].used = r.used ?? kauEnt[listKey].list.length; kauCacheEnt(); }
    return true;
  };
  if (!(await record('class', grade, 'classes', grade))) return false;
  if (!(await record('subject', mpl, 'subjects', lc))) return false;
  return true;
}
// Dipakai saat teks Kelas pada Data Identitas diedit
async function kauGuardIdentityEdit() {
  const kelas = (kauEl('inKelas')?.value || '').trim(), mapel = (kauEl('inMapel')?.value || '').trim();
  if (kelas === (state.meta.kelas || '').trim() && mapel === (state.meta.mapel || '').trim()) return true;
  return kauAuthorizeTarget(kelas, mapel);
}

/* ---------- Kuota kelas/mapel (lama, untuk perangkat) ---------- */
async function kauCheckAccess(kind) {
  const userId = localStorage.getItem(KAU_LS.user);
  if (!userId) return { allowed: false, unregistered: true, error: 'Login akun KAU diperlukan.' };
  const r = await kauPost('/access/check', { userId, kind }, true);
  if (!r.ok) return { allowed: false, unauthorized: r.status === 401, error: r.data.error || 'Sesi tidak valid' };
  return r.data;
}
function kauQuotaModal(kind, result) {
  if (result?.unauthorized || result?.unregistered) { kauStatus('Silakan registrasi atau login akun KAU terlebih dahulu.', true); kauOpenAuthCard('login'); return; }
  const labels = { class: 'kelas', subject: 'mata pelajaran', device: 'perangkat' };
  const name = kauEl('inGuru')?.value || 'Guru', email = kauEl('kauEmail')?.value || 'Gmail belum tercatat', wa = kauEl('kauWhatsapp')?.value || '-';
  const message = `Permohonan tambah akses ${labels[kind] || kind}. Nama: ${name}; Gmail: ${email}; WA: ${wa}.`;
  const dialog = kauEl('kauQuotaDialog');
  if (!dialog) { alert('Batas akses tercapai. Hubungi admin WhatsApp.'); return; }
  kauEl('kauQuotaTitle').textContent = `Batas ${labels[kind] || kind} tercapai`;
  kauEl('kauQuotaInfo').textContent = `Penggunaan: ${result.used}/${result.limit ?? 'UNLIMITED'}. Mode: ${result.mode || 'Normal'}.`;
  const wb = kauEl('kauQuotaWhatsapp'); wb.innerHTML = KAU_WA_ICON + ' Hubungi Admin';
  wb.style.cssText += ';display:inline-flex;align-items:center;gap:8px;background:#25D366;color:#fff;border:0';
  wb.onclick = () => kauOpenWhatsApp(message);
  dialog.style.display = 'flex';
}
async function kauConsumeAccess(kind, resource) {
  const userId = localStorage.getItem(KAU_LS.user);
  if (!userId) return { ok: false, unregistered: true, error: 'Login akun KAU diperlukan.' };
  const r = await kauPost('/access/consume', { userId, kind, resource }, true);
  if (r.status === 0) return { ok: false, error: 'Koneksi kuota gagal. Coba lagi.' };
  return r.ok ? r.data : { ok: false, ...r.data };
}
async function kauIsPromotionMode() {
  try { const r = await fetch(KAU_API + '/access/promotion'); return !!(await r.json()).enabled; } catch { return false; }
}

/* ---------- Boot ---------- */
async function kauAfterInit() {
  if (kauBootDone) return;
  kauBootDone = true;
  kauUpdateGuestUI();
  kauToggleProfileFields();
  await kauRestoreProfile();     // pengguna terdaftar: profil terisi otomatis di perangkat pertama maupun baru
  kauUpdateGuestUI();
}
window.addEventListener('DOMContentLoaded', () => {
  kauUpdateGuestUI();
  kauOtpTick();
  kauGuardLockedFields();
  kauInitOtpInputs();
  const nb = kauEl('kauLockNoteWa'); if (nb) nb.innerHTML = KAU_WA_ICON + ' Hubungi Admin';
  setInterval(kauOtpTick, 1000);
  ['kauEmail', 'kauLoginEmail'].forEach(id => kauEl(id)?.addEventListener('input', kauOtpTick));
  kauEl('kauLoginEmail')?.addEventListener('keydown', e => { if (e.key === 'Enter') kauLogin(); });
  setTimeout(kauAfterInit, 900);   // cadangan bila initApp belum memanggil kauAfterInit
});
