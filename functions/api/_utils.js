export const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
export const sha=async s=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))).map(x=>x.toString(16).padStart(2,'0')).join('');
export const rand=n=>{const a=new Uint8Array(n);crypto.getRandomValues(a);return [...a].map(v=>v.toString(16).padStart(2,'0')).join('')};
export const clean=(v,n=180)=>String(v??'').trim().slice(0,n);
export async function settings(env,key,def='false'){const r=await env.DB.prepare('SELECT value FROM app_settings WHERE key=?').bind(key).first();return r?.value??def}
export const GRADES_BY_LEVEL={SD:['I','II','III','IV','V','VI'],SMP:['VII','VIII','IX'],SMA:['X','XI','XII'],LANJUTAN:['VII','VIII','IX','X','XI','XII']};
export const ALL_GRADES=['I','II','III','IV','V','VI','VII','VIII','IX','X','XI','XII'];
// Hak akses gratis: PAI = semua kelas pada jenjangnya (ganjil & genap) + 1 mapel (PAI); selain PAI = 1 kelas + 1 mapel.
// Tambahan hanya lewat admin (class_quota / subject_quota / VIP). Kuota kelas dihitung per TINGKAT (semester tidak dihitung), mapel per nama.
export function baseClassCount(u){return u.teacher_type==='PAI'?(GRADES_BY_LEVEL[u.level]||GRADES_BY_LEVEL.SMP).length:1}
export function quotas(u){if(u.vip)return {classes:null,subjects:null,devices:null};return {classes:u.class_quota??baseClassCount(u),subjects:u.subject_quota??1,devices:u.device_quota??2}}
export async function adminAuth(request,env){const token=request.headers.get('authorization')?.replace(/^Bearer\s+/i,'');if(!token||!env.ADMIN_SESSION_SECRET)return false;const [payload,sig]=token.split('.');if(!payload||!sig)return false;const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.ADMIN_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);try{const bytes=Uint8Array.from(atob(sig.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));return await crypto.subtle.verify('HMAC',key,bytes,new TextEncoder().encode(payload))&&JSON.parse(atob(payload)).exp>Date.now()}catch{return false}}
export async function signAdmin(env){const payload=btoa(JSON.stringify({exp:Date.now()+8*60*60*1000})).replace(/=+$/,'');const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.ADMIN_SESSION_SECRET),{name:'HMAC',hash:'SHA-256'},false,['sign']);const sig=await crypto.subtle.sign('HMAC',key,new TextEncoder().encode(payload));const s=btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');return payload+'.'+s}

export async function createUserSession(env,userId){const token=rand(32),now=Date.now();await env.DB.prepare('INSERT INTO user_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)').bind(await sha(token),userId,now+30*24*60*60*1000,now).run();return token}
export async function userAuth(request,env){const token=request.headers.get('authorization')?.replace(/^Bearer\s+/i,'');if(!token)return null;const row=await env.DB.prepare('SELECT user_id FROM user_sessions WHERE token_hash=? AND expires_at>?').bind(await sha(token),Date.now()).first();return row?.user_id||null}

export async function promo(env){return await settings(env,'promotion_mode')==='true'}
export async function deviceBlocked(env,hash){return await env.DB.prepare('SELECT blocked_until FROM device_blocks WHERE fingerprint_hash=? AND blocked_until>?').bind(hash,Date.now()).first()}
export async function globalSettings(env){const rows=await env.DB.prepare('SELECT key,value FROM app_settings').all();return Object.fromEntries(rows.results.map(r=>[r.key,r.value]))}

/* ---- Helper bersama login / OTP / profil ---- */
export function profileOf(u){return {teacher_name:u.teacher_name,school:u.school,nip:u.nip,email:u.email,whatsapp:u.whatsapp,teacher_type:u.teacher_type,teacher_role:u.teacher_role,subject:u.subject,class_name:u.class_name,headmaster_name:u.headmaster_name,headmaster_nip:u.headmaster_nip,level:u.level}}
// Status perangkat terhadap akun: KNOWN (sudah terikat ke akun ini), OTHER (terikat ke akun lain), NEW (belum dikenal)
export async function deviceStatus(env,userId,fingerprint){
  const fp=clean(fingerprint,240);if(!fp)return {state:'NEW',hash:null};
  const hash=await sha(fp);
  const mine=await env.DB.prepare('SELECT id,status FROM user_devices WHERE user_id=? AND fingerprint_hash=?').bind(userId,hash).first();
  if(mine&&mine.status==='ACTIVE')return {state:'KNOWN',hash,deviceId:mine.id};
  const other=await env.DB.prepare('SELECT user_id FROM user_devices WHERE fingerprint_hash=? AND user_id<>? AND status=\'ACTIVE\'').bind(hash,userId).first();
  if(other)return {state:'OTHER',hash};
  return {state:'NEW',hash};
}

// Perbaikan otomatis skema D1 lama: menambahkan kolom/tabel yang belum ada (aman dijalankan berulang).
export async function ensureUsersColumns(env){
  const have=new Set(((await env.DB.prepare('PRAGMA table_info(users)').all()).results||[]).map(r=>r.name));
  const cols={nip:'TEXT',level:'TEXT',vip:'INTEGER NOT NULL DEFAULT 0',class_quota:'INTEGER',subject_quota:'INTEGER',device_quota:'INTEGER',classes_used:'INTEGER NOT NULL DEFAULT 0',subjects_used:'INTEGER NOT NULL DEFAULT 0',headmaster_name:'TEXT',headmaster_nip:'TEXT',teacher_role:'TEXT',subject:'TEXT',class_name:'TEXT'};
  for(const [c,t] of Object.entries(cols))if(!have.has(c))await env.DB.prepare(`ALTER TABLE users ADD COLUMN ${c} ${t}`).run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS quota_events (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK(kind IN ('class','subject')), resource TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(user_id,kind,resource))").run();
}
export const isSchemaError=e=>/no column named|no such column|no such table|has no column/i.test(String((e&&e.message)||e));
