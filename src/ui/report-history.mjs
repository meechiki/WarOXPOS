import { getExcelLibrary } from './tabular-files.mjs';
import { historyYear, parseReportHistory, prepareReportHistory } from '../domain/report-history.mjs';
import { html } from './membership.mjs';

const money = value => (value/100).toLocaleString('th-TH', {maximumFractionDigits:2})+' บาท';

export function openReportHistoryImport({getState,dateOf,isConnected,save,close,refresh,showToast}) {
  const $=id=>document.getElementById(id);
  $('modal-title').textContent='นำเข้าประวัติปี 2569';
  $('modal-status').className='status-badge playing';
  $('modal-status').textContent='รายงาน';
  $('modal-body').innerHTML=`<form id="report-history-form" class="finance-form">
    <label class="field-label">ไฟล์ Excel (.xlsx)<input type="file" name="file" accept=".xlsx" required></label>
    <p class="finance-note">จาก Google Sheets ให้เลือก ไฟล์ → ดาวน์โหลด → Microsoft Excel (.xlsx) แล้วเลือกไฟล์ที่นี่</p>
    <p class="finance-note">ระบบจะเก็บยอดขายเก่าเป็นประวัติในรายงาน ${isConnected()?'และบันทึกผ่าน Firebase':'ของเบราว์เซอร์นี้ ขณะนี้ยังไม่ได้เชื่อม Firebase'}</p>
    <label data-history-hold hidden><input type="checkbox" name="includeHeld"><span></span></label>
    <div data-history-status role="status"></div><p class="finance-error" role="alert" hidden></p>
    <div class="modal-actions"><button type="button" class="btn-ghost" data-history-close>ปิด</button>
      <button type="submit" class="btn-green" disabled>บันทึกเข้ารายงาน</button></div></form>`;
  $('tag-modal').hidden=false;
  const form=$('report-history-form');
  const status=form.querySelector('[data-history-status]');
  const input=form.elements.file;
  const include=form.elements.includeHeld;
  const hold=include.parentElement;
  const failure=form.querySelector('.finance-error');
  const submit=form.querySelector('[type=submit]');
  let batch;
  let preview;
  let request=0;
  const draw=()=>{
    preview=prepareReportHistory(batch.parsed,getState().salesHistory,dateOf,include.checked);
    submit.disabled=!preview.sales.length;
    status.innerHTML=`<p><strong>${preview.sales.length.toLocaleString('th-TH')} รายการพร้อมนำเข้า</strong></p>
      <div class="table-wrap"><table><thead><tr><th>หมวด</th><th>รายการ</th><th>เงินสด</th><th>โอน</th><th>ผสม</th><th>ไม่ระบุ</th><th>รวม</th></tr></thead><tbody>
      ${preview.breakdown.map(({count,channels},index)=>`<tr><td>${index===0?'บอร์ดเกม':'ขนม / เครื่องดื่ม'}</td>
        <td>${count.toLocaleString('th-TH')}</td>${channels.map(total=>`<td>${money(total)}</td>`).join('')}<td><strong>${money(preview.totals[index])}</strong></td></tr>`).join('')}
      </tbody></table></div>
      ${preview.firstPosDay?`<p>เก็บยอด Excel ก่อน ${html(preview.firstPosDay)} ซึ่งเป็นวันที่พบบิลแรกใน POS ข้าม ${preview.overlap} รายการตั้งแต่วันนั้น</p>`:''}
      ${batch.parsed.duplicated?`<p>พบรายการบอร์ดเกมซ้ำข้ามชีต ${batch.parsed.duplicated} รายการ นับแต่ละรายการครั้งเดียว</p>`:''}
      ${batch.parsed.held.length&&!include.checked?`<p>พัก ${batch.parsed.held.length} รายการที่ใช้ปี 1969 รวม ${money(batch.parsed.held.reduce((sum,row)=>sum+row[3],0))}</p>`:''}
      ${batch.parsed.issues.length?`<p>พัก ${batch.parsed.issues.length} รายการที่ต้องตรวจวันที่หรือชื่อสินค้า</p>`:''}
      ${batch.parsed.cash.length?`<p>เก็บบันทึกเงินสด ${batch.parsed.cash.length} รายการไว้ให้ตรวจสอบในรายงาน</p>`:''}
      ${getState().reportHistory2026?'<p>บันทึกใหม่จะใช้แทนประวัติ Excel ปี 2569 ชุดก่อนหน้า</p>':''}`;
  };
  form.querySelector('[data-history-close]').onclick=close;
  include.onchange=draw;
  input.onchange=async()=>{
    const current=++request;
    const file=input.files[0];
    batch=null;
    preview=null;
    hold.hidden=true;
    include.checked=false;
    submit.disabled=true;
    failure.hidden=true;
    status.textContent='';
    if (!file) return;
    try {
      if (!/\.xlsx$/i.test(file.name)||file.size>5*1024*1024) throw new Error('เลือกไฟล์ XLSX ขนาดไม่เกิน 5 MB');
      status.textContent='กำลังอ่านข้อมูลจากไฟล์ Excel';
      const [excel,bytes]=await Promise.all([getExcelLibrary(),file.arrayBuffer()]);
      if (request!==current||!form.isConnected) return;
      const book=excel.read(bytes,{cellNF:true,sheetRows:20002});
      batch={name:file.name,parsed:parseReportHistory(book,excel)};
      hold.hidden=!batch.parsed.held.length;
      if (!hold.hidden) hold.querySelector('span').textContent=` ยืนยันว่า ${batch.parsed.held.length} รายการของบอร์ดเกมเดือน ส.ค. ที่ใช้ปี 1969 เป็นยอดปี 2569`;
      draw();
    } catch(error) {
      status.textContent='';
      failure.textContent=error.message;
      failure.hidden=false;
    }
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    if (!batch||!preview?.sales.length||submit.disabled) return;
    submit.disabled=input.disabled=include.disabled=true;
    failure.hidden=true;
    try {
      const prepared=preview;
      const result=await save(state=>{
        if (!form.isConnected) throw new Error('ปิดหน้านำเข้าแล้ว');
        const current=prepareReportHistory(batch.parsed,state.salesHistory,dateOf,include.checked);
        if (current.firstPosDay!==prepared.firstPosDay) throw new Error('วันเริ่มใช้ POS เปลี่ยนแล้ว กรุณาตรวจยอดใหม่');
        const {names,sheets,cash,issues,held,duplicated}=batch.parsed;
        state.reportHistory2026={ year:historyYear, filename:batch.name, importedAt:Date.now(), names,sheets,cash,issues,
          sales:current.sales, firstPosDay:current.firstPosDay, overlap:current.overlap, duplicated,
          heldCount:include.checked?0:held.length };
        if (new TextEncoder().encode(JSON.stringify(state)).length>890000) throw new Error('ข้อมูลรวมเกินพื้นที่ที่ Firebase รองรับ กรุณาเก็บไฟล์ต้นฉบับไว้');
        return current.sales.length;
      });
      if (!form.isConnected) return;
      close();
      refresh();
      showToast(`บันทึกประวัติ ${result.toLocaleString('th-TH')} รายการ${isConnected()?'ผ่าน Firebase':'ในเบราว์เซอร์นี้'}แล้ว`);
    } catch(error) {
      failure.textContent=error.message;
      failure.hidden=false;
      draw();
    } finally {input.disabled=include.disabled=false;}
  };
}
