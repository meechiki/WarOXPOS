import {createHmac,randomBytes,scryptSync,timingSafeEqual} from 'node:crypto';
export const normalize = v => typeof v==='string'?v.trim().toLowerCase():'';
export const validUsername = v => /^[a-z][a-z0-9._-]{1,39}$/.test(v);
export const validPin = v => typeof v==='string' && /^[0-9]{4}$/.test(v);
function secret(){const s=process.env.AUTH_PEPPER;if(!s||s.length<32)throw Error('AUTH_PEPPER missing');return s}
export function hashPin(pin,salt=randomBytes(16).toString('hex')){if(!validPin(pin))throw Error('Invalid PIN');return salt+':'+scryptSync(createHmac('sha256',secret()).update(pin).digest(),salt,32).toString('hex')}
export function verifyPin(pin,stored){if(!validPin(pin)||typeof stored!=='string'||!/^[a-f0-9]{32}:[a-f0-9]{64}$/.test(stored))return false;const [salt,hash]=stored.split(':');return timingSafeEqual(Buffer.from(hash,'hex'),Buffer.from(hashPin(pin,salt).split(':')[1],'hex'))}
export const token=()=>randomBytes(32).toString('hex');
export const tokenKey=t=>createHmac('sha256',secret()).update(t).digest('hex');
export const canManage=(actor,target)=>['owner','it_admin'].includes(actor)&&['owner','it_admin','manager','staff'].includes(target)||actor==='manager'&&target==='staff';
export const lockMs=15*60*1000;
