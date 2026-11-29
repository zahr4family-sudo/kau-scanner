// Mengembalikan profil akun yang sedang login (dipakai untuk mengisi data otomatis saat aplikasi dibuka).
import {json,settings,quotas,userAuth,profileOf} from '../_utils.js';
async function handle({request,env}){
  try{
    const id=await userAuth(request,env);
    if(!id)return json({error:'Sesi login tidak valid atau kedaluwarsa. Masuk kembali.'},401);
    const u=await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
    if(!u)return json({error:'Akun tidak ditemukan.'},401);
    if(u.status!=='ACTIVE')return json({error:'Akun dinonaktifkan admin. Hubungi admin KAU.'},403);
    return json({ok:true,userId:u.id,profile:profileOf(u),quotas:quotas(u),promotionMode:await settings(env,'promotion_mode')==='true'});
  }catch{return json({error:'Gagal memuat profil.'},500)}
}
export const onRequestGet=handle;
export const onRequestPost=handle;
