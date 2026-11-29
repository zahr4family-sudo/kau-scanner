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
    whatsapp: v('kauWhatsapp'), level: v('kauLevel') || 'SD', teacherType: v('kauTeacherRole') || 'MAPEL', className: v('kauClassName')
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
  try { if (typeof persistNow === 'function') persistNow(); } catch {}
}
function kauClearSession() {
  [KAU_LS.user, KAU_LS.session, KAU_LS.profile, KAU_LS.accessOk].forEach(k => localStorage.removeItem(k));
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
  try { const c = JSON.parse(localStorage.getItem(KAU_LS.profile) || 'null'); if (c) kauApplyAccountProfile(c); } catch {}  // tampil instan / offline
  const r = await kauPost('/profile/me', {}, true);
  if (r.ok && r.data.profile) { kauCacheProfile(r.data.profile); kauApplyAccountProfile(r.data.profile); return; }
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

/* ---------- Kuota kelas/mapel (tidak berubah) ---------- */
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
  const admin = window.KAU_ADMIN_WA || '628xxxxxxxxxx', dialog = kauEl('kauQuotaDialog');
  if (!dialog) { alert('Batas akses tercapai. Hubungi admin WhatsApp.'); return; }
  kauEl('kauQuotaTitle').textContent = `Batas ${labels[kind] || kind} tercapai`;
  kauEl('kauQuotaInfo').textContent = `Penggunaan: ${result.used}/${result.limit ?? 'UNLIMITED'}. Mode: ${result.mode || 'Normal'}.`;
  kauEl('kauQuotaWhatsapp').onclick = () => window.open(`https://wa.me/${admin}?text=${encodeURIComponent(message)}`, '_blank');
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
  setInterval(kauOtpTick, 1000);
  ['kauEmail', 'kauLoginEmail'].forEach(id => kauEl(id)?.addEventListener('input', kauOtpTick));
  kauEl('kauLoginEmail')?.addEventListener('keydown', e => { if (e.key === 'Enter') kauLogin(); });
  setTimeout(kauAfterInit, 900);   // cadangan bila initApp belum memanggil kauAfterInit
});
