import {
  addMember, editMember, findMembers, packageDefinitions, passOptions, passStatus, shopDateTime,
  statusLabels, canManageMembers, canRestorePass, canRestoreUsage, restorePass,
  importFields, previewImport, importMembers
} from '../domain/membership.mjs';

const escapeChars = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const html = value => String(value ?? '').replace(/[&<>"']/g, char => escapeChars[char]);
const money = value => '฿' + value.toLocaleString('th-TH');
const day = value => value ? new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium'
}).format(new Date(value)) : '—';
const timestamp = value => new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short'
}).format(value);
const visits = pack => pack.remainingVisits === null ? 'ไม่จำกัด' : `${pack.remainingVisits} ครั้ง`;
const option = (value, label) => `<option value="${html(value)}">${html(label)}</option>`;
const statusClasses = { active: 'free', low: 'warning', expiring: 'warning', used: 'checkout', expired: 'checkout' };

function statusBadges(pack, date) {
  const { status, low, expiring } = passStatus(pack, date);
  const statuses = low && expiring ? ['low', 'expiring'] : [status];
  return statuses.map(key => `<span class="status-badge members-status ${statusClasses[key]}">${statusLabels[key]}</span>`).join('');
}

function parseCsv(text) {
  const delimiter = text.match(/^[^\r\n]*/)?.[0].includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === delimiter || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (char !== delimiter) {
        if (char === '\r' && text[index + 1] === '\n') index++;
        rows.push(row);
        row = [];
      }
    } else if (char === '"' && !field && !closed) {
      quoted = true;
    } else if (closed || char === '"') {
      throw new Error('เครื่องหมายคำพูดใน CSV ไม่ถูกต้อง');
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('เครื่องหมายคำพูดใน CSV ปิดไม่ครบ');
  if (field || row.length || closed) rows.push([...row, field]);
  return rows;
}

let excelLibrary;
function getExcelLibrary() {
  excelLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/xlsx.full.min.js', import.meta.url);
    script.onload = () => resolve(globalThis.XLSX);
    script.onerror = () => {
      excelLibrary = undefined;
      script.remove();
      reject(new Error('โหลดตัวอ่าน Excel ไม่สำเร็จ'));
    };
    document.head.append(script);
  });
  return excelLibrary;
}

async function readImport(file) {
  if (!file || file.size > 5 * 1024 * 1024) throw new Error('กรุณาเลือกไฟล์ขนาดไม่เกิน 5 MB');
  const data = await file.arrayBuffer();
  if (/\.(csv|tsv)$/i.test(file.name)) {
    let decoded;
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { decoded = new TextDecoder('windows-874').decode(data); }
    return parseCsv(decoded);
  }
  if (!/\.xlsx?$/i.test(file.name)) throw new Error('รองรับ CSV, TSV, XLSX และ XLS');
  const excel = await getExcelLibrary();
  const book = excel.read(data, { cellNF: true, sheets: 0, sheetRows: 5002 });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.['!ref']) return [];
  const range = excel.utils.decode_range(sheet['!ref']);
  if (range.e.c > 99) throw new Error('รองรับไม่เกิน 100 คอลัมน์');
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  const result = [];
  for (let row = range.s.r; row <= range.e.r; row++) {
    const values = [];
    for (let column = range.s.c; column <= range.e.c; column++) {
      const cell = sheet[excel.utils.encode_cell({ r: row, c: column })];
      if (cell?.t === 'n' && excel.SSF.is_date(cell.z ?? '')) {
        const parsed = excel.SSF.parse_date_code(cell.v, { date1904 });
        values.push(parsed ? `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}` : '');
      } else {
        values.push(cell?.v ?? '');
      }
    }
    result.push(values);
  }
  return result;
}

export function createMembershipUI({ getState, getRole, transact, showToast, buyPass, closeModal, roles }) {
  const $ = id => document.getElementById(id);
  const view = $('members-view');
  const body = $('modal-body');
  const actor = id => roles[id]?.name || id;

  function openModal(title, status, content, wide = false) {
    $('modal-title').textContent = title;
    $('modal-status').className = 'status-badge playing';
    $('modal-status').textContent = status;
    body.innerHTML = content;
    body.closest('.modal').classList.toggle('members-dialog', wide);
    $('tag-modal').hidden = false;
    body.querySelector('[data-close]').onclick = closeModal;
  }

  function redrawList() {
    const state = getState();
    const date = shopDateTime(Date.now()).date;
    const filter = $('members-filter').value;
    const grouped = new Map();
    for (const pack of state.memberPackages) {
      if (!grouped.has(pack.memberId)) grouped.set(pack.memberId, []);
      grouped.get(pack.memberId).push(pack);
    }
    const matching = findMembers(state, $('members-query').value).filter(member => {
      const packs = grouped.get(member.memberId) ?? [];
      if (filter === 'none') return !packs.length;
      return !filter || packs.some(pack => {
        const status = passStatus(pack, date);
        return status.status === filter || status[filter] === true;
      });
    });
    const sort = $('members-sort').value;
    matching.sort((first, second) => sort === 'name' ? first.name.localeCompare(second.name, 'th') :
      sort === 'new' ? second.createdAt - first.createdAt :
      Number(first.memberId.slice(2)) - Number(second.memberId.slice(2)));

    $('members-rows').innerHTML = matching.map(member => {
      const packs = grouped.get(member.memberId) ?? [];
      const lines = format => packs.length ? packs.map(pack => `<span class="members-package-line">${format(pack)}</span>`).join('') : '—';
      return `<tr><td><strong>${member.memberId}</strong></td><td>${html(member.name)}</td><td>${html(member.phone)}</td>
        <td>${lines(pack => packageDefinitions[pack.packageId].name)}</td><td>${lines(visits)}</td>
        <td>${lines(pack => day(pack.expiryDate))}</td><td>${lines(pack => statusBadges(pack, date))}</td>
        <td><button type="button" class="row-btn" data-member="${member.memberId}" aria-label="ดูรายละเอียด ${member.memberId}">ดูรายละเอียด</button></td></tr>`;
    }).join('');
    $('members-empty').hidden = matching.length > 0;
    $('members-table-wrap').hidden = !matching.length;
    $('members-count').textContent = `${matching.length.toLocaleString('th-TH')} คน`;
  }

  function render() {
    const state = getState();
    const date = shopDateTime(Date.now()).date;
    const packs = state.memberPackages.map(pack => ({ ...passStatus(pack, date), memberId: pack.memberId }));
    $('members-kpi-total').textContent = state.members.length.toLocaleString('th-TH');
    $('members-kpi-active').textContent = new Set(packs.filter(pack => pack.active).map(pack => pack.memberId)).size.toLocaleString('th-TH');
    $('members-kpi-expiring').textContent = packs.filter(pack => pack.expiring).length.toLocaleString('th-TH');
    $('members-kpi-low').textContent = packs.filter(pack => pack.low).length.toLocaleString('th-TH');
    $('members-import').hidden = !canManageMembers(getRole());
    redrawList();
  }

  function detail(memberId) {
    const state = getState();
    const member = state.members.find(item => item.memberId === memberId);
    if (!member) return;
    const date = shopDateTime(Date.now()).date;
    const packs = state.memberPackages.filter(pack => pack.memberId === memberId);
    openModal(member.name, memberId, `
      <div class="modal-info">
        <div><span>เบอร์โทรศัพท์</span><strong>${html(member.phone)}</strong></div>
        <div><span>วันที่สมัคร</span><strong>${day(member.createdAt)}</strong></div>
      </div>
      <h4 class="members-section">แพ็กเกจของสมาชิก</h4>
      <div class="members-data">${packs.map(pack => `
        <div class="members-record"><strong>${packageDefinitions[pack.packageId].name}</strong>
          <p>ซื้อ ${day(pack.purchaseDate)} · หมดอายุ ${day(pack.expiryDate)} · คงเหลือ ${visits(pack)}</p>
          ${statusBadges(pack, date)}${pack.paymentId ? ` <small>${html(pack.paymentId)}</small>` : ' <small>นำเข้าข้อมูล</small>'}
        </div>`).join('') || '<p class="members-pass-hint">ยังไม่มีแพ็กเกจ</p>'}</div>
      <div class="modal-actions">
        <button class="btn-primary" id="member-buy">ซื้อแพ็กเกจ</button>
        <button class="btn-ghost" id="member-history">ดูประวัติการใช้สิทธิ์</button>
        ${canManageMembers(getRole()) ? '<button class="btn-ghost" id="member-edit">แก้ไขข้อมูล</button>' : ''}
        <button class="btn-ghost" data-close>ปิด</button>
      </div>`, true);
    $('member-buy').onclick = () => startSale(member);
    $('member-history').onclick = () => history(member);
    if ($('member-edit')) $('member-edit').onclick = () => edit(member);
  }

  function edit(member) {
    if (member && !canManageMembers(getRole())) return;
    openModal(member ? 'แก้ไขข้อมูลสมาชิก' : 'สมัครสมาชิกใหม่', member?.memberId ?? 'สมาชิก', `
      <form id="member-form" class="members-form">
        <label class="field-label">ชื่อสมาชิก<input name="memberName" maxlength="120" value="${html(member?.name)}" required></label>
        <label class="field-label">เบอร์โทรศัพท์<input name="memberPhone" type="tel" maxlength="25" value="${html(member?.phone)}" required></label>
        <p class="members-error" role="alert" hidden></p>
        <div class="modal-actions">
          <button type="submit" class="btn-green">บันทึก</button>
          <button type="button" class="btn-ghost" data-close>ยกเลิก</button>
        </div>
      </form>`);
    const form = $('member-form');
    form.memberName.focus();
    form.onsubmit = async event => {
      event.preventDefault();
      const input = { name: form.memberName.value, phone: form.memberPhone.value };
      const submit = form.querySelector('[type=submit]');
      submit.disabled = true;
      try {
        const saved = await transact(state => member ? editMember(state, member.memberId, input, getRole()) :
          addMember(state, input, getRole(), Date.now()));
        render();
        if (form.isConnected) detail(saved.memberId);
        showToast(`บันทึกสมาชิก ${saved.memberId} แล้ว`);
      } catch (error) {
        const message = form.querySelector('[role=alert]');
        message.textContent = error.message;
        message.hidden = false;
      } finally {
        submit.disabled = false;
      }
    };
  }

  function startSale(member) {
    openModal('ซื้อแพ็กเกจ', member.memberId, `
      <div class="members-data">${Object.values(packageDefinitions).map(pack => `
        <div class="members-record">
          <strong>${pack.name} · ${money(pack.price)}</strong>
          <p>${pack.isUnlimited ? 'ไม่จำกัดครั้ง' : pack.totalVisits + ' ครั้ง'} · ${pack.validityMonths} เดือน ·
            ${pack.allowedDays.length === 7 ? 'ทุกวัน' : 'จันทร์–ศุกร์ รวมวันหยุดนักขัตฤกษ์'} · ${pack.openingTime}–${pack.closingTime} น.</p>
          ${pack.requiresStudentVerification ? '<p>สำหรับนักเรียนระดับโรงเรียน ตรวจบัตรนักเรียนทุกครั้งที่ใช้</p>' : ''}
          <button type="button" class="row-btn pay" data-buy="${pack.packageId}">เลือก ${pack.name}</button>
        </div>`).join('')}</div>
      <div class="modal-actions"><button class="btn-ghost" id="member-buy-back">กลับรายละเอียด</button><button class="btn-ghost" data-close>ปิด</button></div>`, true);
    body.querySelectorAll('[data-buy]').forEach(button => {
      button.onclick = () => buyPass(member.memberId, button.dataset.buy);
    });
    $('member-buy-back').onclick = () => detail(member.memberId);
  }

  function history(member) {
    const state = getState();
    const uses = state.passUsage.filter(use => use.memberId === member.memberId).sort((a, b) => b.checkInAt - a.checkInAt);
    openModal('ประวัติการใช้ Save Pass', member.memberId, `
      <div class="members-data">${uses.map(use => {
        const adjustment = state.passAdjustments.find(item => item.usageId === use.usageId);
        const pack = state.memberPackages.find(item => item.memberPackageId === use.memberPackageId);
        const status = { reserved: 'สำรองสิทธิ์', completed: 'เช็กเอาต์แล้ว', cancelled: 'ยกเลิกเช็กอิน' }[use.status];
        return `<div class="members-record"><strong>${packageDefinitions[pack.packageId].name} · ป้าย ${String(use.tag).padStart(2, '0')}</strong>
          <p>${timestamp(use.checkInAt)} · ${status} · ${html(actor(use.processedBy))}${use.studentVerified ? ' · ตรวจบัตรนักเรียนแล้ว' : ''}</p>
          <p>${html(use.usageId)}${use.checkOutAt ? ` · ออก ${timestamp(use.checkOutAt)} · ${use.reusedFrom ? 'กลับเข้าวันเดิม' : `ตัด ${use.visitsCharged} สิทธิ์`}` : ''}</p>
          ${use.cancelledAt ? `<p>ยกเลิกเมื่อ ${timestamp(use.cancelledAt)}</p>` : ''}
          ${adjustment ? `<p>คืนสิทธิ์โดย ${html(actor(adjustment.adjustedBy))} · ${timestamp(adjustment.adjustedAt)} · ${html(adjustment.reason)}</p>` : ''}
          ${canRestorePass(getRole()) && canRestoreUsage(state, use) ? `<button class="row-btn" data-restore="${html(use.usageId)}">คืนสิทธิ์</button>` : ''}
        </div>`;
      }).join('') || '<p class="members-pass-hint">ยังไม่มีประวัติการใช้สิทธิ์</p>'}</div>
      <div class="modal-actions"><button class="btn-ghost" id="member-history-back">กลับรายละเอียด</button><button class="btn-ghost" data-close>ปิด</button></div>`, true);
    $('member-history-back').onclick = () => detail(member.memberId);
    body.querySelectorAll('[data-restore]').forEach(button => {
      button.onclick = () => adjust(member, button.dataset.restore);
    });
  }

  function adjust(member, usageId) {
    openModal('คืนสิทธิ์ Save Pass', member.memberId, `
      <form id="pass-adjust" class="members-form">
        <p class="members-pass-hint">รายการ ${html(usageId)}</p>
        <label class="field-label">เหตุผล<input name="reason" maxlength="500" required></label>
        <div class="modal-actions"><button class="btn-green" type="submit">ยืนยันคืนสิทธิ์</button><button class="btn-ghost" type="button" data-close>ปิด</button></div>
      </form>`);
    const form = $('pass-adjust');
    form.onsubmit = async event => {
      event.preventDefault();
      try {
        await transact(state => restorePass(state, usageId, form.reason.value, getRole(), Date.now()));
        render();
        if (form.isConnected) history(member);
        showToast('บันทึกการคืนสิทธิ์แล้ว');
      } catch (error) { showToast(error.message); }
    };
  }

  function openImport() {
    if (!canManageMembers(getRole())) return;
    openModal('นำเข้าข้อมูลสมาชิก', 'CSV / Excel', `
      <label class="field-label">เลือกไฟล์<input type="file" id="member-import-file" accept=".csv,.tsv,.xlsx,.xls"></label>
      <p class="members-pass-hint">ใช้แถวแรกเป็นชื่อคอลัมน์และใช้ชีตแรกของ Excel หากมาจาก Google Sheets ให้ดาวน์โหลดเป็น CSV หรือ XLSX ก่อน
        กรอกวันที่แบบ YYYY-MM-DD และตั้งเบอร์โทรศัพท์เป็นข้อความเพื่อเก็บเลข 0 นำหน้า</p>
      <div id="member-import-content"></div>
      <div class="modal-actions"><button class="btn-ghost" data-close>ปิด</button></div>`, true);
    const input = $('member-import-file');
    const content = $('member-import-content');
    let reading = 0;
    input.onchange = async () => {
      const request = ++reading;
      content.textContent = 'กำลังอ่านไฟล์…';
      try {
        const [headers, ...rows] = await readImport(input.files[0]);
        if (request !== reading || !input.isConnected) return;
        if (!headers?.length || !rows.some(row => row.some(Boolean))) throw new Error('ไฟล์ไม่มีหัวคอลัมน์หรือข้อมูลสมาชิก');
        if (rows.length > 5000 || headers.length > 100) throw new Error('รองรับไม่เกิน 5,000 แถวและ 100 คอลัมน์');
        content.innerHTML = `<h4 class="members-section">จับคู่คอลัมน์</h4>
          <div class="members-import-map">${Object.entries(importFields).map(([key, field]) => `
            <label class="field-label">${field.label}<select data-field="${key}">
              ${option(-1, 'ไม่ระบุ')}${headers.map((header, i) => option(i, `${i + 1}. ${header}`)).join('')}
            </select></label>`).join('')}</div><div id="member-import-preview"></div>`;
        const selectors = [...content.querySelectorAll('[data-field]')];
        for (const select of selectors) {
          select.value = headers.findIndex(header =>
            importFields[select.dataset.field].aliases.includes(String(header).trim().toLowerCase()));
        }
        const preview = $('member-import-preview');
        const draw = () => {
          const mapping = Object.fromEntries(selectors.map(select => [select.dataset.field, Number(select.value)]));
          try {
            const entries = previewImport(getState(), rows, mapping, Date.now());
            drawPreview(preview, entries);
            const button = preview.querySelector('button');
            button.onclick = async () => {
              button.disabled = true;
              try {
                const result = await transact(state => {
                  if (request !== reading || !preview.isConnected) throw new Error('ยกเลิกการนำเข้าแล้ว');
                  const updated = previewImport(state, rows, mapping, Date.now());
                  if (JSON.stringify(updated) !== JSON.stringify(entries)) throw new Error('ข้อมูลเปลี่ยนแล้ว กรุณาตรวจตัวอย่างอีกครั้ง');
                  return importMembers(state, rows, mapping, getRole(), Date.now());
                });
                const count = result.filter(entry => !entry.error).length;
                render();
                if (preview.isConnected) drawPreview(preview, result, true);
                showToast(`นำเข้าสมาชิก ${count} รายการแล้ว`);
              } catch (error) {
                showToast(error.message);
                if (preview.isConnected) draw();
              }
            };
          } catch (error) {
            preview.textContent = error.message;
          }
        };
        selectors.forEach(select => { select.onchange = draw; });
        draw();
      } catch (error) {
        if (request === reading && input.isConnected) content.textContent = error.message;
      }
    };
  }

  function drawPreview(preview, entries, imported = false) {
    const accepted = entries.filter(entry => !entry.error).length;
    preview.innerHTML = `<h4 class="members-section">${imported ? 'ผลการนำเข้า' : 'ตรวจสอบก่อนนำเข้า'}</h4>
      <p class="members-pass-hint">${imported ? 'นำเข้าแล้ว' : 'นำเข้าได้'} ${accepted} รายการ · มีข้อผิดพลาด ${entries.length - accepted} รายการ</p>
      <div class="members-import-preview"><table>
      <thead><tr><th>แถว</th><th>สมาชิก</th><th>แพ็กเกจ / วันหมดอายุ / สิทธิ์</th><th>ผลตรวจสอบ</th></tr></thead>
      <tbody>${entries.map(({ row, member, pass, error }) => `<tr><td>${row}</td>
        <td>${member ? `${member.memberId} · ${html(member.name)} · ${html(member.phone)}` : '—'}</td>
        <td>${pass ? `${pass.packageId} · ${day(pass.expiryDate)} · ${visits(pass)}` : '—'}</td>
        <td>${error ? `<span class="members-error">${html(error)}</span>` : imported ? 'นำเข้าแล้ว' : 'ผ่าน'}</td></tr>`).join('')}</tbody>
      </table></div>
      ${imported ? '' : `<div class="modal-actions"><button class="btn-green"${accepted ? '' : ' disabled'}>นำเข้ารายการที่ผ่าน</button></div>`}`;
  }

  $('members-query').oninput = redrawList;
  $('members-filter').onchange = redrawList;
  $('members-sort').onchange = redrawList;
  $('members-new').onclick = () => edit();
  $('members-import').onclick = openImport;
  view.onclick = event => {
    const button = event.target.closest('[data-member]');
    if (button) detail(button.dataset.member);
  };
  return { render, detail };
}

export function passPickerHtml(tag) {
  return `<details class="members-pass-picker" data-pass-tag="${tag}">
    <summary>ใช้ Save Pass · ป้าย ${String(tag).padStart(2, '0')}</summary>
    <label class="field-label">ค้นหาด้วยรหัส ชื่อ หรือเบอร์โทร<input type="search" data-pass-query autocomplete="off"></label>
    <label class="field-label" data-member-select hidden>สมาชิก<select data-pass-member></select></label>
    <div data-pass-options></div>
  </details>`;
}

export function wirePassPickers(container, getState, remembered = new Map()) {
  const read = picker => {
    const selection = picker.querySelector('[data-pass-package]');
    if (!selection?.value) return null;
    return {
      memberId: picker.querySelector('[data-pass-member]').value,
      memberPackageId: selection.value,
      ownerVerified: picker.querySelector('[data-owner-verified]').checked,
      studentVerified: picker.querySelector('[data-student-verified]')?.checked ?? false
    };
  };
  container.querySelectorAll('[data-pass-tag]').forEach(picker => {
    const tag = Number(picker.dataset.passTag);
    const search = picker.querySelector('[data-pass-query]');
    const member = picker.querySelector('[data-pass-member]');
    const pane = picker.querySelector('[data-pass-options]');
    const prior = remembered.get(tag);
    const displaySelection = () => {
      const pass = read(picker);
      picker.querySelector('summary').textContent = `ใช้ Save Pass · ป้าย ${String(tag).padStart(2, '0')}` +
        (pass ? ` · ${pass.memberId}` : '');
    };
    const remember = () => {
      displaySelection();
      remembered.set(tag, { open: picker.open, query: search.value, memberId: member.value, selection: read(picker) });
    };
    function fillOptions(previous) {
      if (!member.value) { pane.innerHTML = ''; return; }
      const { options, reason } = passOptions(getState(), member.value, Date.now());
      if (!options.length) {
        pane.innerHTML = `<p class="members-pass-hint">${html(reason)}</p>`;
        return;
      }
      const credit = options.find(pack => pack.reusedFrom);
      const eligible = credit ? [credit] : options;
      pane.innerHTML = `<label class="field-label">แพ็กเกจ<select data-pass-package>
        ${eligible.map(pack => option(pack.memberPackageId, pack.definition.name + (pack.reusedFrom ? ' · เข้าซ้ำวันนี้' : ` · ${visits(pack)}`))).join('')}
        ${option('', 'คิดค่าบริการปกติ')}
        </select></label><div data-verify></div>`;
      const select = pane.querySelector('select');
      if (previous && [...select.options].some(item => item.value === previous.memberPackageId)) select.value = previous.memberPackageId;
      const checks = () => {
        const pass = eligible.find(pack => pack.memberPackageId === select.value);
        pane.querySelector('[data-verify]').innerHTML = pass ? `
          <label class="check-row"><input type="checkbox" data-owner-verified> ตรวจสอบว่าเป็นเจ้าของแพ็กเกจแล้ว</label>
          ${pass.definition.requiresStudentVerification ?
            '<label class="check-row"><input type="checkbox" data-student-verified> ตรวจบัตรนักเรียนแล้ว</label>' : ''}` : '';
      };
      checks();
      if (previous?.ownerVerified && pane.querySelector('[data-owner-verified]')) pane.querySelector('[data-owner-verified]').checked = true;
      if (previous?.studentVerified && pane.querySelector('[data-student-verified]')) pane.querySelector('[data-student-verified]').checked = true;
      select.onchange = () => { checks(); remember(); };
    }

    function fillMembers(previousId, previousSelection) {
      const query = search.value.trim();
      const matches = query ? findMembers(getState(), query) : [];
      const exact = matches.find(item => item.memberId.toLowerCase() === query.toLowerCase());
      const displayed = exact ? [exact] : matches.slice(0, 30);
      member.closest('label').hidden = !displayed.length;
      member.innerHTML = option('', 'เลือกสมาชิก') + displayed.map(item =>
        option(item.memberId, `${item.memberId} · ${item.name} · ${item.phone}`)).join('');
      if (displayed.some(item => item.memberId === previousId)) member.value = previousId;
      else if (displayed.length === 1) member.value = displayed[0].memberId;
      fillOptions(previousSelection);
      if (query && !displayed.length) pane.textContent = 'ไม่พบสมาชิก คิดค่าบริการปกติได้';
    }
    picker.open = prior?.open ?? false;
    search.value = prior?.query ?? '';
    fillMembers(prior?.memberId, prior?.selection);
    displaySelection();
    search.oninput = () => { fillMembers(); remember(); };
    member.onchange = () => { fillOptions(); remember(); };
    picker.addEventListener('change', remember);
    picker.addEventListener('toggle', remember);
  });

  return tag => {
    const picker = container.querySelector(`[data-pass-tag="${tag}"]`);
    return picker ? read(picker) : null;
  };
}
