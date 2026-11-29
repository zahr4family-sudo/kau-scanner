// Login akun terdaftar cukup dengan Gmail.
// - Perangkat yang sudah terikat ke akun  -> langsung masuk (tanpa OTP), profil dikirim otomatis.
// - Perangkat baru                        -> server meminta OTP Gmail satu kali (requiresOtp); setelah
//                                            OTP benar perangkat tersebut terikat dan seterusnya cukup Gmail.
import {json,clean,settings,quotas,createUserSession,profileOf,deviceStatus,deviceBlocked} from './_utils.js';
export async function onRequestPost({request,env}){
  try{
    const b=await request.json(),email=clean(b.email,180).toLowerCase();
    if(!/^\S+@gmail\.com$/i.test(email))return json({error:'Masukkan alamat Gmail yang valid.'},400);
    const u=await env.DB.prepare('SELECT * FROM users WHERE email=?').bind(email).first();
    if(!u)return json({error:'Gmail ini belum terdaftar. Silakan daftar akun baru terlebih dahulu.',notRegistered:true},404);
    if(u.status!=='ACTIVE')return json({error:'Akun dinonaktifkan admin. Hubungi admin KAU.'},403);
    const dev=await deviceStatus(env,u.id,b.deviceFingerprint);
    if(dev.hash&&await deviceBlocked(env,dev.hash))return json({error:'Perangkat ini diblokir sementara. Hubungi admin KAU.'},403);
    const promo=await settings(env,'promotion_mode')==='true';
    if(dev.state==='OTHER'&&!promo)return json({error:'Perangkat ini sudah terhubung dengan akun Gmail lain. Hubungi admin untuk izin.'},403);
    if(dev.state!=='KNOWN')return json({error:'Perangkat baru terdeteksi. Verifikasi OTP Gmail diperlukan satu kali.',requiresOtp:true},401);
    await env.DB.prepare('UPDATE user_devices SET last_seen=? WHERE id=?').bind(Date.now(),dev.deviceId).run();
    const sessionToken=await createUserSession(env,u.id);
    return json({ok:true,registered:true,userId:u.id,sessionToken,profile:profileOf(u),quotas:quotas(u),promotionMode:promo});
  }catch(e){return json({error:'Login gagal. Coba lagi.'},500)}
}
