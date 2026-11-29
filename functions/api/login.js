import {json,clean} from './_utils.js';
export async function onRequestPost({request}){try{const b=await request.json();if(!clean(b.email,180))return json({error:'Masukkan Gmail akun KAU.'},400);return json({error:'Login wajib menggunakan OTP. Masukkan Gmail, kirim OTP, lalu verifikasi OTP untuk login.'},401)}catch{return json({error:'Permintaan login tidak valid.'},400)}}
