import {json,settings} from '../_utils.js';
// Publik (tidak berisi data sensitif): status promosi + kontak WhatsApp admin untuk tombol "Hubungi Admin".
export async function onRequestGet({env}){
  try{
    const [promo,wa,tpl]=await Promise.all([settings(env,'promotion_mode'),settings(env,'admin_whatsapp'),settings(env,'admin_message_template')]);
    return json({enabled:promo==='true',adminWhatsapp:wa||'',adminMessageTemplate:tpl||''});
  }catch{return json({enabled:false,adminWhatsapp:'',adminMessageTemplate:''})}
}
