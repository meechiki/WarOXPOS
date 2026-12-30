const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, ...WEEKDAYS, 6];

export const packageDefinitions = Object.freeze(Object.fromEntries([
  ['A', 'Student Save Pass', 800, 10, 3, WEEKDAYS, true],
  ['B', 'General Save Pass', 1500, 10, 3, EVERY_DAY, false],
  ['C', 'Monthly Pass', 1500, null, 1, WEEKDAYS, false]
].map(([packageId, name, price, totalVisits, validityMonths, allowedDays, requiresStudentVerification]) =>
  [packageId, Object.freeze({
    packageId, name, price, totalVisits, validityMonths, allowedDays: Object.freeze(allowedDays),
    openingTime: '10:00', closingTime: '23:00', requiresStudentVerification, isUnlimited: totalVisits === null
  })]
)));

export const statusLabels = {
  active: 'ใช้งานได้',
  low: 'สิทธิ์ใกล้หมด',
  expiring: 'ใกล้หมดอายุ',
  used: 'ใช้สิทธิ์ครบแล้ว',
  expired: 'หมดอายุ', refunded: 'คืนเงินแล้ว'
};

const operators = ['mee', 'owner', 'manager', 'staff'];
const administrators = ['mee', 'owner', 'manager'];
export const canManageMembers = role => administrators.includes(role);
export const canRestorePass = role => role === 'manager' || canManageMembers(role);

export function initializeMembership(state) {
  state.members ??= [];
  state.memberPackages ??= [];
  state.passUsage ??= [];
  state.passAdjustments ??= [];
  return state;
}

const shopClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

export function shopDateTime(now) {
  const parts = Object.fromEntries(shopClock.formatToParts(now).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

function utcDate(date) {
  return new Date(date + 'T00:00:00Z');
}

function isDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(+utcDate(value)) &&
    utcDate(value).toISOString().slice(0, 10) === value;
}

export function expiryAfter(date, months) {
  const day = utcDate(date).getUTCDate();
  const expiry = utcDate(date);
  expiry.setUTCDate(1);
  expiry.setUTCMonth(expiry.getUTCMonth() + months + 1);
  expiry.setUTCDate(0);
  expiry.setUTCDate(Math.min(day, expiry.getUTCDate()));
  return expiry.toISOString().slice(0, 10);
}

export function passStatus(pass, date) {
  if (pass.refundedAt) return { active: false, low: false, expiring: false, status: 'refunded' };
  const daysLeft = (+utcDate(pass.expiryDate) - +utcDate(date)) / 86400000;
  const expired = daysLeft < 0;
  const used = pass.remainingVisits === 0;
  const low = !expired && !used && pass.remainingVisits !== null && pass.remainingVisits <= 2;
  const expiring = !expired && !used && daysLeft <= 7;
  const active = !expired && !used && pass.purchaseDate <= date;
  return { active, low, expiring, status: expired ? 'expired' : used ? 'used' : expiring ? 'expiring' : low ? 'low' : 'active' };
}

export function normalizePhone(phone) {
  return String(phone ?? '').trim().replace(/[\s().-]/g, '').replace(/^\+66/, '0');
}

export function findMembers(state, input) {
  const query = input.trim().toLocaleLowerCase('th');
  const phone = normalizePhone(query);
  return state.members.filter(member => !query ||
    member.memberId.toLowerCase().includes(query) ||
    member.name.toLocaleLowerCase('th').includes(query) ||
    (/^\d+$/.test(phone) && member.phone.includes(phone)));
}

function validateMember(state, input, exceptId) {
  const name = String(input.name ?? '').trim();
  const phone = normalizePhone(input.phone);
  if (!name || name.length > 120) throw new Error('กรุณากรอกชื่อสมาชิก (ไม่เกิน 120 ตัวอักษร)');
  if (!/^0\d{8,9}$/.test(phone)) throw new Error('กรุณากรอกเบอร์โทรศัพท์ไทย 9–10 หลัก');
  if (state.members.some(member => member.memberId !== exceptId && member.phone === phone)) {
    throw new Error('เบอร์โทรศัพท์นี้มีสมาชิกแล้ว');
  }
  return { name, phone };
}

function nextMemberId(members) {
  const next = members.reduce((max, member) => Math.max(max, Number(member.memberId.slice(2))), 0) + 1;
  if (next > 999999999) throw new Error('เลขสมาชิกเต็ม');
  return `MB${String(next).padStart(4, '0')}`;
}

function requireRole(allowed) {
  if (!allowed) throw new Error('บัญชีนี้ไม่มีสิทธิ์ทำรายการ');
}

export function addMember(state, input, role, now) {
  requireRole(operators.includes(role));
  const details = validateMember(state, input);
  const member = { memberId: nextMemberId(state.members), ...details, createdAt: now, createdBy: role };
  state.members.push(member);
  return member;
}

export function editMember(state, memberId, input, role) {
  requireRole(canManageMembers(role));
  const member = state.members.find(item => item.memberId === memberId);
  if (!member) throw new Error('ไม่พบสมาชิก');
  Object.assign(member, validateMember(state, input, memberId));
  return member;
}

export function sellPass(state, memberId, packageId, payment, role) {
  requireRole(operators.includes(role));
  const definition = packageDefinitions[packageId];
  if (!Object.hasOwn(packageDefinitions, packageId) || !state.members.some(item => item.memberId === memberId)) {
    throw new Error('ไม่พบสมาชิกหรือแพ็กเกจ');
  }
  if (!payment?.id || !Number.isFinite(payment.at) || payment.account !== 'boardgame' || payment.total !== definition.price) {
    throw new Error('กรุณายืนยันชำระเงินตามยอดของแพ็กเกจ');
  }
  if (state.memberPackages.some(pass => pass.paymentId === payment.id)) throw new Error('บิลนี้เปิดใช้งานแพ็กเกจแล้ว');
  const purchaseDate = shopDateTime(payment.at).date;
  const pass = {
    memberPackageId: 'MP-' + payment.id, memberId, packageId, purchaseDate, purchasedAt: payment.at,
    expiryDate: expiryAfter(purchaseDate, definition.validityMonths),
    remainingVisits: definition.totalVisits, paymentId: payment.id
  };
  state.memberPackages.push(pass);
  return pass;
}

function restored(state, usageId) {
  return state.passAdjustments.some(adjustment => adjustment.usageId === usageId);
}

export function passOptions(state, memberId, now) {
  if (!state.members.some(member => member.memberId === memberId)) return { options: [], reason: 'ไม่พบสมาชิก' };
  if (state.passUsage.some(use => use.memberId === memberId && use.status === 'reserved')) {
    return { options: [], reason: 'สมาชิกมีป้ายที่กำลังใช้งานอยู่' };
  }
  const { date, time } = shopDateTime(now);
  const weekday = utcDate(date).getUTCDay();
  const credit = state.passUsage.find(use => use.memberId === memberId && use.serviceDate === date &&
    use.status === 'completed' && !use.reusedFrom && !restored(state, use.usageId));
  const options = state.memberPackages.filter(pass => pass.memberId === memberId && !pass.refundedAt).flatMap(pass => {
    const definition = packageDefinitions[pass.packageId];
    const eligibility = credit?.memberPackageId === pass.memberPackageId;
    const withinHours = time >= definition.openingTime + ':00' && time <= definition.closingTime + ':00';
    if ((!eligibility && !passStatus(pass, date).active) || !definition.allowedDays.includes(weekday) || !withinHours) return [];
    return [{ ...pass, definition, reusedFrom: eligibility ? credit.usageId : null }];
  }).sort((first, second) => Number(Boolean(second.reusedFrom)) - Number(Boolean(first.reusedFrom)) ||
    first.purchasedAt - second.purchasedAt);
  return { options, reason: options.length ? '' : 'ไม่มีแพ็กเกจที่ใช้ได้ในวันและเวลานี้ คิดค่าบริการปกติได้' };
}

export function reservePass(state, session, selection, role) {
  requireRole(operators.includes(role));
  const { options, reason } = passOptions(state, selection.memberId, session.startedAt);
  const credit = options.find(option => option.reusedFrom);
  const pass = options.find(option => option.memberPackageId === selection.memberPackageId);
  if (!pass || (credit && credit.memberPackageId !== pass.memberPackageId)) {
    throw new Error(reason || 'สิทธิ์ที่เลือกเปลี่ยนแล้ว กรุณาค้นหาสมาชิกอีกครั้ง');
  }
  if (pass.definition.requiresStudentVerification && !selection.studentVerified) {
    throw new Error('กรุณาตรวจบัตรนักเรียนก่อนเริ่มใช้สิทธิ์');
  }
  if (!selection.ownerVerified) throw new Error('กรุณาตรวจสอบว่าเป็นเจ้าของแพ็กเกจ');
  const usageId = 'USE-' + session.sessionId;
  if (state.passUsage.some(use => use.usageId === usageId)) throw new Error('ป้ายนี้สำรองสิทธิ์แล้ว');
  const use = {
    usageId, sessionId: session.sessionId, tag: session.tag, memberId: pass.memberId,
    memberPackageId: pass.memberPackageId, serviceDate: shopDateTime(session.startedAt).date,
    checkInAt: session.startedAt, checkOutAt: null, status: 'reserved',
    processedBy: role, checkedInBy: role, studentVerified: Boolean(selection.studentVerified),
    reusedFrom: pass.reusedFrom, visitsCharged: 0
  };
  state.passUsage.push(use);
  session.passUsageId = usageId;
  return use;
}

function reservedUsage(state, session) {
  const use = state.passUsage.find(item => item.usageId === session.passUsageId);
  if (use?.status !== 'reserved' || use.sessionId !== session.sessionId) {
    throw new Error('รายการสำรองสิทธิ์ถูกดำเนินการแล้วหรือไม่ตรงกับป้าย');
  }
  return use;
}

export function cancelPass(state, session, role, now) {
  requireRole(operators.includes(role));
  const use = reservedUsage(state, session);
  Object.assign(use, { status: 'cancelled', cancelledAt: now, processedBy: role });
}

export function completePass(state, session, role, now) {
  requireRole(operators.includes(role));
  const use = reservedUsage(state, session);
  const pass = state.memberPackages.find(item => item.memberPackageId === use.memberPackageId);
  const charge = !use.reusedFrom && pass?.remainingVisits !== null;
  if (!pass || (charge && pass.remainingVisits < 1)) throw new Error('ตรวจสอบสิทธิ์ที่สำรองไว้ไม่ได้');
  if (charge) pass.remainingVisits--;
  Object.assign(use, { status: 'completed', checkOutAt: now, processedBy: role, visitsCharged: charge ? 1 : 0 });
  return use;
}

export function canRestoreUsage(state, use) {
  return use.status === 'completed' && use.visitsCharged > 0 && !restored(state, use.usageId) &&
    !state.passUsage.some(entry => entry.status === 'reserved' && entry.reusedFrom === use.usageId);
}

export function restorePass(state, usageId, reason, role, now) {
  requireRole(canRestorePass(role));
  const use = state.passUsage.find(item => item.usageId === usageId);
  const explanation = reason.trim();
  if (!explanation || explanation.length > 500) throw new Error('กรุณาระบุเหตุผล (ไม่เกิน 500 ตัวอักษร)');
  if (!use || !canRestoreUsage(state, use)) throw new Error('คืนสิทธิ์รายการนี้ไม่ได้ หรือคืนไปแล้ว');
  const pass = state.memberPackages.find(item => item.memberPackageId === use.memberPackageId);
  if (!pass) throw new Error('ไม่พบแพ็กเกจเดิม');
  if (use.visitsCharged) pass.remainingVisits++;
  const adjustment = {
    adjustmentId: 'ADJ-' + usageId, usageId, memberPackageId: pass.memberPackageId,
    reason: explanation, adjustedBy: role, adjustedAt: now, visitsRestored: use.visitsCharged
  };
  state.passAdjustments.push(adjustment);
  return adjustment;
}

export const importFields = {
  memberId: { label: 'รหัสสมาชิก', aliases: ['member id', 'memberid', 'รหัสสมาชิก'] },
  name: { label: 'ชื่อสมาชิก', aliases: ['name', 'member name', 'ชื่อสมาชิก', 'ชื่อ'] },
  phone: { label: 'เบอร์โทรศัพท์', aliases: ['phone', 'telephone', 'เบอร์โทรศัพท์', 'เบอร์โทร'] },
  createdDate: { label: 'วันที่สมัคร', aliases: ['created date', 'createddate', 'createdat', 'วันที่สมัคร'] },
  packageId: { label: 'แพ็กเกจ', aliases: ['package id', 'packageid', 'package', 'แพ็กเกจ'] },
  purchaseDate: { label: 'วันที่ซื้อ', aliases: ['purchase date', 'purchasedate', 'วันที่ซื้อ'] },
  expiryDate: { label: 'วันหมดอายุ', aliases: ['expiry date', 'expirydate', 'วันหมดอายุ'] },
  remainingVisits: { label: 'สิทธิ์คงเหลือ', aliases: ['remaining visits', 'remainingvisits', 'สิทธิ์คงเหลือ'] }
};

export function previewImport(state, rows, mapping, now) {
  const date = shopDateTime(now).date;
  const staged = { members: state.members.slice() };
  const columns = Object.values(mapping).filter(index => Number.isInteger(index) && index >= 0);
  if (new Set(columns).size !== columns.length) throw new Error('แต่ละช่องต้องเลือกคนละคอลัมน์');
  if (!(mapping.name >= 0 && mapping.phone >= 0)) throw new Error('กรุณาระบุคอลัมน์ชื่อสมาชิกและเบอร์โทรศัพท์');
  const read = (row, field) => String(row[mapping[field]] ?? '').trim();
  // Reserve provided IDs before assigning new IDs so their row order does not affect validation.
  const supplied = rows.map(row => read(row, 'memberId').toUpperCase());
  const usableId = id => /^MB\d{4,9}$/.test(id) && id !== 'MB0000' && id === 'MB' + String(Number(id.slice(2))).padStart(4, '0');
  const reservedIds = supplied.filter(usableId).map(memberId => ({ memberId }));
  return rows.flatMap((row, index) => {
    if (!row.some(cell => String(cell ?? '').trim())) return [];
    try {
      const details = validateMember(staged, { name: read(row, 'name'), phone: read(row, 'phone') });
      const rawId = supplied[index];
      if (rawId && !usableId(rawId)) throw new Error('รหัสสมาชิกต้องอยู่ในรูปแบบ MB0001');
      const memberId = rawId || nextMemberId([...staged.members, ...reservedIds]);
      if (staged.members.some(member => member.memberId === memberId)) throw new Error('รหัสสมาชิกซ้ำ');
      const createdDate = read(row, 'createdDate');
      if (createdDate && (!isDate(createdDate) || createdDate > date)) throw new Error('วันที่สมัครไม่ถูกต้อง (YYYY-MM-DD)');
      const member = { memberId, ...details, ...(createdDate ? { createdAt: Date.parse(createdDate + 'T00:00:00+07:00') } : {}) };
      const rawPackage = read(row, 'packageId').toLowerCase();
      const definition = Object.values(packageDefinitions).find(pack =>
        pack.packageId.toLowerCase() === rawPackage || pack.name.toLowerCase() === rawPackage);
      const purchaseDate = read(row, 'purchaseDate');
      const expiryDate = read(row, 'expiryDate');
      const rawVisits = read(row, 'remainingVisits');
      let pass = null;
      if (rawPackage) {
        if (!definition) throw new Error('ไม่รู้จักแพ็กเกจ (เลือก A, B หรือ C)');
        if (!isDate(expiryDate) || (purchaseDate && (!isDate(purchaseDate) || purchaseDate > date || purchaseDate > expiryDate))) {
          throw new Error('วันที่ซื้อหรือวันหมดอายุไม่ถูกต้อง (YYYY-MM-DD)');
        }
        const remainingVisits = definition.isUnlimited ? null : Number(rawVisits);
        if ((definition.isUnlimited && rawVisits && !['ไม่จำกัด', 'unlimited', '∞'].includes(rawVisits.toLowerCase())) ||
            (!definition.isUnlimited && (!/^\d+$/.test(rawVisits) || remainingVisits > definition.totalVisits))) {
          throw new Error('จำนวนสิทธิ์คงเหลือไม่ถูกต้อง');
        }
        const start = purchaseDate || expiryAfter(expiryDate, -definition.validityMonths);
        if (start > date) throw new Error('วันที่เริ่มแพ็กเกจอยู่ในอนาคต');
        pass = { memberId, packageId: definition.packageId, purchaseDate: start, expiryDate, remainingVisits,
          purchasedAt: +utcDate(start), paymentId: null };
      } else if (purchaseDate || expiryDate || rawVisits) {
        throw new Error('มีข้อมูลสิทธิ์แต่ไม่ได้ระบุแพ็กเกจ');
      }
      staged.members.push(member);
      return { row: index + 2, member, pass };
    } catch (error) {
      return { row: index + 2, error: error.message };
    }
  });
}

export function importMembers(state, rows, mapping, role, now) {
  requireRole(canManageMembers(role));
  const preview = previewImport(state, rows, mapping, now);
  for (const { member, pass, error } of preview) {
    if (error) continue;
    state.members.push({ ...member, createdAt: member.createdAt ?? now, createdBy: role });
    if (pass) state.memberPackages.push({ ...pass, memberPackageId: 'MP-IMPORT-' + member.memberId });
  }
  return preview;
}
