// Pengguna HANYA boleh mengubah Nama & NIP Kepala Sekolah.
// Sekolah, nama guru, NIP guru, mapel, dll. terkunci pada akun dan hanya bisa diubah admin (/api/admin op "profile").
import {json,clean,userAuth,ensureUsersColumns,isSchemaError} from '../_utils.js';
export async function onRequestPost({request,env}){
  try{
    const userId=await userAuth(request,env);
    if(!userId)return json({error:'Sesi login tidak valid.'},401);
    const b=await request.json(),name=clean(b.headmasterName,120),nip=clean(b.headmasterNip,40);
    if(!name)return json({error:'Nama Kepala Sekolah wajib diisi.'},400);
    if(!nip)return json({error:'NIP Kepala Sekolah wajib diisi.'},400);
    const save=()=>env.DB.prepare('UPDATE users SET headmaster_name=?,headmaster_nip=?,updated_at=? WHERE id=?').bind(name,nip,Date.now(),userId).run();
    try{await save()}catch(err){if(isSchemaError(err)){await ensureUsersColumns(env);await save()}else throw err}
    return json({ok:true,headmasterName:name,headmasterNip:nip});
  }catch{return json({error:'Gagal menyimpan profil.'},500)}
}
