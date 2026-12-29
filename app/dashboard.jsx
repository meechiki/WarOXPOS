'use client';
import {useState,useEffect} from 'react';
import {dashboard} from '../src/domain/dashboard.mjs';
const menus=['Dashboard','ขายสินค้า','ลูกค้า','โต๊ะ','สมาชิก','สต็อก','การเงิน','ปิดยอด','รายงาน','ตั้งค่า','Audit Log'];
const colors={free:'#dcfce7',playing:'#fef08a',warning:'#fed7aa',checkout:'#fecaca'};
export default function Dashboard({user,onLogout}){
 const [now,N]=useState(Date.now),[selected,S]=useState(null),[count,C]=useState(40),[notice,M]=useState('');
 useEffect(()=>{const t=setInterval(()=>N(Date.now()),1000);return()=>clearInterval(t)},[]);
 useEffect(()=>{const handler=e=>{if(e.key==='F2'||e.key==='F3'){e.preventDefault();M(e.key==='F2'?'ระบบขายสินค้ายังไม่เปิดใช้งาน':'ระบบ Check-in ยังไม่เปิดใช้งาน')}};window.addEventListener('keydown',handler);return()=>window.removeEventListener('keydown',handler)},[]);
 const d=dashboard({tags:Array.from({length:count},(_,i)=>i+1),now});
 return <div style={{display:'grid',gridTemplateColumns:'200px minmax(0,1fr)',height:'100dvh',overflow:'hidden',background:'#f1f4f8'}}>
 <nav style={{background:'#152232',color:'white',padding:16,display:'flex',flexDirection:'column',overflow:'auto',gap:8}}><h2>WAROX POS</h2>{menus.map((m,i)=><button key={m} style={{background:i===0?'#2563eb':'transparent',textAlign:'left'}} onClick={()=>i===0?M(''):M(m+' — ยังไม่เปิดใช้งาน')}>{m}</button>)}<button style={{marginTop:'auto'}} onClick={onLogout}>ออกจากระบบ</button></nav>
 <div style={{display:'flex',flexDirection:'column',minHeight:0,padding:20,gap:14,overflow:'hidden'}}><header style={{display:'flex',justifyContent:'space-between'}}><h2>Dashboard</h2><span>{user?.username} · {user?.role} · {new Date(now).toLocaleTimeString('th-TH')}</span></header><small>Preview — ยังไม่เชื่อมข้อมูลร้านจริง</small>
 <div style={{display:'grid',gridTemplateColumns:'repeat(4,minmax(0,1fr))',gap:12}}>{[['ยอดบอร์ดเกม',d.boardgameSales],['ยอดอาหารและเครื่องดื่ม',d.foodSales],['ลูกค้าในร้าน',d.customerCount],['โต๊ะว่าง',d.freeTables+' / 8']].map(([label,value])=><div key={label} style={{background:'white',padding:16,borderRadius:10}}>{label}<h2>{value}</h2></div>)}</div>
 <div style={{display:'flex',gap:12}}><button onClick={()=>M('ระบบขายสินค้ายังไม่เปิดใช้งาน')}>F2 ขายสินค้า</button><button style={{background:'#15803d'}} onClick={()=>M('ระบบ Check-in ยังไม่เปิดใช้งาน')}>F3 Check-in</button></div>
 <div style={{display:'grid',gridTemplateColumns:'minmax(0,2fr) minmax(0,1fr)',gap:12,flex:1,minHeight:0}}><div style={{background:'white',padding:16,borderRadius:10,overflow:'auto'}}><h3>สถานะป้ายลูกค้า</h3><label>จำนวนป้ายทดลอง <input type="number" min="1" max="500" value={count} onChange={e=>C(Math.max(1,Math.min(500,Number(e.target.value)||1)))}/></label><div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(56px,1fr))',gap:8}}>{d.tags.map(t=><button key={t.tag} onClick={()=>S(t)} style={{background:colors[t.status],color:'#172334',aspectRatio:'1',padding:4}}>{String(t.tag).padStart(2,'0')}</button>)}</div><p>เขียว: ว่าง · เหลือง: เล่น · ส้ม: แจ้งเตือน · แดง: รอชำระ</p></div><div style={{background:'white',padding:16,borderRadius:10,overflow:'auto'}}><h3>ลูกค้าที่กำลังเล่น</h3>{d.sessions.length===0?<p>ไม่มีลูกค้าในข้อมูลทดลอง</p>:d.sessions.map(s=><p key={s.tag}>{s.tag} · ฿{s.amount}</p>)}</div></div>
 {notice&&<div role="status">{notice}<button onClick={()=>M('')}>ปิด</button></div>}
 {selected&&<div role="dialog" aria-label="รายละเอียดป้าย" style={{position:'fixed',inset:0,background:'#0006',display:'grid',placeItems:'center'}}><div style={{background:'white',padding:24,borderRadius:12,width:320}}><h2>ป้าย {selected.tag}</h2><p>{selected.status==='free'?'พร้อมใช้งาน':selected.status}</p><button onClick={()=>{S(null);M('ระบบ Check-in ยังไม่เปิดใช้งาน')}}>Check-in</button><button style={{marginTop:8,background:'#64748b'}} onClick={()=>S(null)}>ปิด</button></div></div>}
 </div></div>
}
