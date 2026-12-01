import {json,sha,rand,clean} from '../_utils.js';
const WINDOW=300000; // 5 menit: masa berlaku OTP sekaligus jeda kirim ulang
export async function onRequestPost({request,env}){
  try{
    const b=await request.json(),email=clean(b.email,180).toLowerCase();
    if(!/^\S+@gmail\.com$/i.test(email))return json({error:'Gunakan alamat Gmail aktif.'},400);
    if(!env.BREVO_API_KEY||!env.OTP_FROM_EMAIL||!env.OTP_PEPPER)return json({error:'Konfigurasi email OTP belum lengkap.'},503);
    const now=Date.now(),last=await env.DB.prepare('SELECT created_at FROM otp_codes WHERE email=? ORDER BY created_at DESC LIMIT 1').bind(email).first();
    if(last&&now-last.created_at<WINDOW){const retryAfter=Math.ceil((WINDOW-(now-last.created_at))/1000);return json({error:'OTP sudah dikirim. Kirim ulang tersedia setelah hitung mundur selesai.',retryAfter},429)}
    await env.DB.prepare('DELETE FROM otp_codes WHERE expires_at<? OR email=?').bind(now,email).run();
    const code=String(crypto.getRandomValues(new Uint32Array(1))[0]%1000000).padStart(6,'0'),id=rand(12);
    await env.DB.prepare('INSERT INTO otp_codes(id,email,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)').bind(id,email,await sha(code+env.OTP_PEPPER),now+WINDOW,now).run();
    const resp=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'api-key':env.BREVO_API_KEY,'content-type':'application/json'},body:JSON.stringify({sender:{email:env.OTP_FROM_EMAIL,name:env.OTP_FROM_NAME||'KAU Scanner'},to:[{email}],subject:`${code} adalah kode OTP KAU Anda`,textContent:`Kode verifikasi KAU Anda: ${code}\n\nKode berlaku 5 menit. Jangan berikan kode ini kepada siapa pun.`,htmlContent:`<div style="font-family:Arial,sans-serif;max-width:420px"><p>Kode verifikasi KAU Anda:</p><p style="font-size:34px;font-weight:700;letter-spacing:8px;background:#ecfdf5;border:2px dashed #34d399;border-radius:10px;padding:14px;text-align:center;margin:8px 0">${code}</p><p style="color:#475569;font-size:13px">Salin kode di atas lalu tempel di aplikasi. Berlaku 5 menit. Jangan berikan kode ini kepada siapa pun.</p></div>`})});
    if(!resp.ok){await env.DB.prepare('DELETE FROM otp_codes WHERE id=?').bind(id).run();return json({error:'Brevo gagal mengirim email. Periksa konfigurasi sender.'},502)}
    return json({ok:true,message:'OTP dikirim ke Gmail dan berlaku 5 menit.',expiresIn:WINDOW/1000,retryAfter:WINDOW/1000});
  }catch(e){return json({error:'Terjadi kesalahan saat meminta OTP.'},500)}
}
