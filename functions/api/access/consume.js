// Mencatat pemakaian hak akses. Kelas dihitung per TINGKAT (I..XII; Ganjil/Genap tidak dihitung), mapel per nama.
import {json,clean,settings,quotas,userAuth,GRADES_BY_LEVEL,ALL_GRADES} from '../_utils.js';
export async function onRequestPost({request,env}){
  try{
    const authUser=await userAuth(request,env);
    if(!authUser)return json({error:'Sesi pengguna tidak valid atau kedaluwarsa. Login kembali.'},401);
    const b=await request.json(),id=clean(b.userId,80),kind=b.kind,raw=clean(b.resource,100);
    if(!id||id!==authUser||!['class','subject'].includes(kind)||!raw)return json({error:'Parameter tidak valid.'},400);
    const u=await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
    if(!u||u.status!=='ACTIVE')return json({error:'Akun tidak aktif.'},403);
    const promo=await settings(env,'promotion_mode')==='true',q=quotas(u);
    if(promo||u.vip)return json({ok:true,limit:null,unlimited:true,tracked:false});
    const isClass=kind==='class',limit=isClass?q.classes:q.subjects;
    let resource;
    if(isClass){
      const grade=raw.toUpperCase();
      if(!ALL_GRADES.includes(grade))return json({error:'Tingkat kelas tidak valid.'},400);
      const base=GRADES_BY_LEVEL[u.level]||GRADES_BY_LEVEL.SMP;
      if(!base.includes(grade)&&u.class_quota==null)return json({error:'Kelas di luar jenjang Anda memerlukan izin admin.',needsAdmin:true},403);
      resource='G:'+grade;
    }else{
      const name=raw.toLowerCase();
      if(u.teacher_type==='PAI'&&name!=='pai'&&u.subject_quota==null)return json({error:'Mata pelajaran selain PAI memerlukan izin admin.',needsAdmin:true},403);
      if(u.teacher_type!=='PAI'&&u.subject&&u.subject_quota==null&&name!==String(u.subject).trim().toLowerCase())return json({error:'Hak akses gratis Anda hanya untuk mapel '+u.subject+'. Mapel lain memerlukan izin admin.',needsAdmin:true},403);
      resource='S:'+name;
    }
    const prefix=isClass?'G:%':'S:%';
    const count=async()=>(await env.DB.prepare('SELECT COUNT(*) n FROM quota_events WHERE user_id=? AND kind=? AND resource LIKE ?').bind(id,kind,prefix).first()).n;
    const prior=await env.DB.prepare('SELECT id FROM quota_events WHERE user_id=? AND kind=? AND resource=?').bind(id,kind,resource).first();
    const used=await count();
    if(prior)return json({ok:true,used,limit,reused:true});
    if(used>=limit)return json({error:isClass?'Hak akses kelas Anda sudah penuh. Tambah kelas memerlukan izin admin.':'Hak akses mata pelajaran Anda sudah penuh. Tambah mapel memerlukan izin admin.',used,limit,needsAdmin:true},403);
    const col=isClass?'classes_used':'subjects_used';
    await env.DB.batch([
      env.DB.prepare('INSERT INTO quota_events(id,user_id,kind,resource,created_at) VALUES(?,?,?,?,?)').bind(crypto.randomUUID(),id,kind,resource,Date.now()),
      env.DB.prepare(`UPDATE users SET ${col}=?,updated_at=? WHERE id=?`).bind(used+1,Date.now(),id)
    ]);
    return json({ok:true,used:used+1,limit,unlimited:false});
  }catch(e){return json({error:'Tidak dapat mencatat penggunaan akses.'},500)}
}
