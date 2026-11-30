// Ringkasan hak akses pengguna (dipakai UI untuk membatasi daftar Tambah Kelas / Tambah Sesi).
import {json,settings,quotas,userAuth,baseClassCount,GRADES_BY_LEVEL,ALL_GRADES} from '../_utils.js';
async function handle({request,env}){
  try{
    const id=await userAuth(request,env);
    if(!id)return json({error:'Sesi login tidak valid.'},401);
    const u=await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(id).first();
    if(!u||u.status!=='ACTIVE')return json({error:'Akun tidak aktif.'},403);
    const promo=await settings(env,'promotion_mode')==='true',q=quotas(u),unlimited=promo||!!u.vip;
    const rows=(await env.DB.prepare('SELECT kind,resource FROM quota_events WHERE user_id=?').bind(id).all()).results||[];
    const grades=rows.filter(r=>r.kind==='class'&&r.resource.startsWith('G:')).map(r=>r.resource.slice(2));
    const subjects=rows.filter(r=>r.kind==='subject'&&r.resource.startsWith('S:')).map(r=>r.resource.slice(2));
    const base=GRADES_BY_LEVEL[u.level]||GRADES_BY_LEVEL.SMP;
    return json({ok:true,mode:promo?'PROMOTION':u.vip?'VIP':'NORMAL',unlimited,teacherType:u.teacher_type,level:u.level,
      baseGrades:unlimited?ALL_GRADES:base,
      classes:{limit:q.classes,used:grades.length,list:grades,extended:unlimited||u.class_quota!=null},
      subjects:{limit:q.subjects,used:subjects.length,list:subjects,base:u.subject||(u.teacher_type==='PAI'?'PAI':''),extended:unlimited||u.subject_quota!=null}});
  }catch{return json({error:'Gagal memuat hak akses.'},500)}
}
export const onRequestGet=handle;
export const onRequestPost=handle;
