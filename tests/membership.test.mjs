import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addMember, editMember, findMembers, initializeMembership, packageDefinitions, sellPass, expiryAfter,
  shopDateTime, passStatus, passOptions, reservePass, cancelPass, completePass,
  restorePass, previewImport, importMembers
} from '../src/domain/membership.mjs';

const monday = Date.parse('2026-07-13T10:00:00+07:00');
const saturday = Date.parse('2026-07-18T12:00:00+07:00');
const newStore = () => initializeMembership({ sessions: {}, salesHistory: [] });
const createMember = state => addMember(state, { name: 'สมาชิกทดสอบ', phone: '0800000001' }, 'staff', monday);
const payment = (packageId, id, at = monday) => ({
  id, at, account: 'boardgame', total: packageDefinitions[packageId].price
});
const sell = (state, member, packageId, id = packageId, at = monday) =>
  sellPass(state, member.memberId, packageId, payment(packageId, id, at), 'staff');
const session = (tag, startedAt = monday) => ({ sessionId: 'tag-' + tag, tag, startedAt });
const choice = (pack, checks = {}) => ({
  memberId: pack.memberId, memberPackageId: pack.memberPackageId, ownerVerified: true, ...checks
});

test('legacy state survives migration and all roles can register with unique IDs', () => {
  const state = { sessions: { 1: session(1) }, products: [{ stock: 15 }], salesHistory: [{ id: 'old' }] };
  initializeMembership(state);
  assert.deepEqual(state.sessions, { 1: session(1) });
  assert.equal(state.products[0].stock, 15);
  assert.equal(state.salesHistory[0].id, 'old');
  for (const [index, role] of ['staff', 'manager', 'owner', 'mee'].entries()) {
    const member = addMember(state, { name: 'สมาชิกทดสอบ ' + index, phone: '080000000' + index }, role, monday);
    assert.equal(member.memberId, 'MB000' + (index + 1));
    assert.equal(member.createdBy, role);
  }
  assert.throws(() => addMember(state, { name: 'ซ้ำ', phone: '+66 80-000-0000' }, 'staff', monday), /มีสมาชิกแล้ว/);
  assert.throws(() => addMember(state, { name: 'guest', phone: '0800000020' }, null, monday), /ไม่มีสิทธิ์/);
  assert.equal(findMembers(state, 'mb0002')[0].memberId, 'MB0002');
  assert.equal(findMembers(state, 'ทดสอบ 2')[0].memberId, 'MB0003');
  assert.equal(findMembers(state, '+66 80-000-0003')[0].memberId, 'MB0004');
});

test('only administrators edit members and a phone cannot be assigned to two members', () => {
  const state = newStore();
  const member = createMember(state);
  addMember(state, { name: 'อีกคน', phone: '0800000002' }, 'manager', monday);
  const update = { name: 'ชื่อใหม่', phone: '0800000003' };
  for (const role of ['staff', 'manager']) assert.throws(() => editMember(state, member.memberId, update, role), /ไม่มีสิทธิ์/);
  assert.throws(() => editMember(state, member.memberId, { ...update, phone: '0800000002' }, 'mee'), /มีสมาชิกแล้ว/);
  assert.equal(editMember(state, member.memberId, update, 'mee').phone, update.phone);
  assert.equal(editMember(state, member.memberId, update, 'owner').name, update.name);
});

test('packages require matching confirmed payment and maintain separate expiry, balance, and IDs', () => {
  const state = newStore();
  const member = createMember(state);
  assert.throws(() => sellPass(state, member.memberId, 'A', null, 'staff'), /ยืนยันชำระเงิน/);
  assert.throws(() => sellPass(state, member.memberId, 'A', payment('B', 'bad'), 'staff'), /ยืนยันชำระเงิน/);
  assert.throws(() => sellPass(state, member.memberId, 'A', { ...payment('A', 'bad'), account: 'food' }, 'staff'), /ยืนยันชำระเงิน/);
  assert.equal(state.memberPackages.length, 0);
  const packages = ['A', 'B', 'C'].map(id => sell(state, member, id));
  assert.deepEqual(packages.map(pack => pack.remainingVisits), [10, 10, null]);
  assert.deepEqual(packages.map(pack => pack.expiryDate), ['2026-10-13', '2026-10-13', '2026-08-13']);
  assert.throws(() => sell(state, member, 'A'), /เปิดใช้งานแพ็กเกจแล้ว/);
  const additional = sell(state, member, 'A', 'second', monday + 86400000);
  assert.equal(additional.expiryDate, '2026-10-14');
  assert.equal(expiryAfter('2026-01-31', 1), '2026-02-28');
  assert.equal(expiryAfter('2028-01-31', 1), '2028-02-29');
});

test('Thai time boundaries, weekday public holidays, weekends, and first-purchase default', () => {
  const state = newStore();
  const member = createMember(state);
  const purchased = Date.parse('2026-07-01T12:00:00+07:00');
  const general = sell(state, member, 'B', 'general', purchased);
  const student = sell(state, member, 'A', 'student', purchased + 1000);
  const monthly = sell(state, member, 'C', 'monthly', purchased + 2000);
  const optionsAt = now => passOptions(state, member.memberId, now).options.map(pack => pack.memberPackageId);
  assert.deepEqual(optionsAt(monday), [general, student, monthly].map(pack => pack.memberPackageId));
  assert.deepEqual(optionsAt(saturday), [general.memberPackageId]);
  assert.deepEqual(optionsAt(saturday + 86400000), [general.memberPackageId]);
  assert.deepEqual(optionsAt(monday - 1000), []);
  assert.equal(optionsAt(monday + 13 * 3600000).length, 3);
  assert.deepEqual(optionsAt(monday + 13 * 3600000 + 1000), []);
  assert.equal(optionsAt(Date.parse('2026-07-28T12:00:00+07:00')).length, 3);
  assert.deepEqual(shopDateTime(Date.parse('2026-07-12T17:00:00Z')), { date: '2026-07-13', time: '00:00:00' });
});

test('reservation checks owner and student card, blocks concurrent tags, and can be cancelled', () => {
  const state = newStore();
  const member = createMember(state);
  const student = sell(state, member, 'A');
  assert.throws(() => reservePass(state, session(1), choice(student), 'staff'), /ตรวจบัตรนักเรียน/);
  assert.throws(() => reservePass(state, session(1), choice(student, { studentVerified: true, ownerVerified: false }), 'staff'), /เจ้าของแพ็กเกจ/);
  const first = session(1);
  const verified = choice(student, { studentVerified: true });
  reservePass(state, first, verified, 'staff');
  assert.equal(student.remainingVisits, 10);
  assert.throws(() => reservePass(state, session(2), verified, 'staff'), /ป้ายที่กำลังใช้งาน/);
  cancelPass(state, first, 'staff', monday + 1000);
  assert.equal(state.passUsage[0].status, 'cancelled');
  reservePass(state, session(2), verified, 'staff');
  assert.equal(student.remainingVisits, 10);
});

test('checkout consumes one visit and same-day reentry reuses it even when balance is zero', () => {
  let state = newStore();
  const member = createMember(state);
  const student = sell(state, member, 'A');
  sell(state, member, 'B');
  student.remainingVisits = 1;
  const first = session(1);
  reservePass(state, first, choice(student, { studentVerified: true }), 'staff');
  state = JSON.parse(JSON.stringify(state));
  completePass(state, first, 'staff', monday + 2000);
  assert.throws(() => completePass(state, first, 'staff', monday + 2001), /ดำเนินการแล้ว/);
  assert.equal(state.memberPackages[0].remainingVisits, 0);
  const second = session(2, monday + 3000);
  assert.equal(passOptions(state, member.memberId, second.startedAt).options[0].reusedFrom, first.passUsageId);
  assert.throws(() => reservePass(state, second, choice(student), 'staff'), /ตรวจบัตรนักเรียน/);
  reservePass(state, second, choice(student, { studentVerified: true }), 'staff');
  assert.throws(() => restorePass(state, first.passUsageId, 'ลองคืนขณะที่ยังใช้งาน', 'manager', monday + 3500), /คืนสิทธิ์รายการนี้ไม่ได้/);
  completePass(state, second, 'staff', monday + 4000);
  assert.equal(state.passUsage[1].visitsCharged, 0);
  assert.equal(state.memberPackages[0].remainingVisits, 0);
  assert.deepEqual(passOptions(state, member.memberId, monday + 86400000).options.map(pack => pack.packageId), ['B']);
});

test('monthly use records every session without deducting visits', () => {
  const state = newStore();
  const member = createMember(state);
  const monthly = sell(state, member, 'C');
  const first = session(1);
  const second = session(2, monday + 86400000);
  reservePass(state, first, choice(monthly), 'staff');
  completePass(state, first, 'staff', monday + 2000);
  reservePass(state, second, choice(monthly), 'staff');
  completePass(state, second, 'staff', second.startedAt + 2000);
  assert.equal(state.passUsage.length, 2);
  assert.equal(monthly.remainingVisits, null);
  assert.ok(state.passUsage.every(use => use.status === 'completed' && use.visitsCharged === 0));
});

test('expiry and low-balance alerts can coexist and expired or used-up passes cannot start a new day', () => {
  const state = newStore();
  const member = createMember(state);
  const pass = sell(state, member, 'B');
  pass.remainingVisits = 2;
  assert.deepEqual(passStatus(pass, '2026-10-06'), { active: true, low: true, expiring: true, status: 'expiring' });
  assert.equal(passStatus(pass, '2026-10-05').status, 'low');
  assert.equal(passStatus(pass, '2026-10-13').active, true);
  assert.equal(passOptions(state, member.memberId, Date.parse('2026-10-14T10:00:00+07:00')).options.length, 0);
  assert.equal(passStatus(pass, '2026-10-14').status, 'expired');
  pass.remainingVisits = 0;
  assert.equal(passStatus(pass, '2026-10-12').status, 'used');
  assert.equal(passOptions(state, member.memberId, monday).options.length, 0);
});

test('restoration records the reason, original usage, operator, timestamp and rejects repeats', () => {
  const state = newStore();
  const member = createMember(state);
  const pass = sell(state, member, 'B');
  const prior = session(1);
  reservePass(state, prior, choice(pass), 'staff');
  completePass(state, prior, 'staff', monday + 1000);
  assert.throws(() => restorePass(state, prior.passUsageId, 'ตัดผิด', 'staff', monday), /ไม่มีสิทธิ์/);
  assert.throws(() => restorePass(state, prior.passUsageId, ' ', 'manager', monday), /ระบุเหตุผล/);
  const adjustment = restorePass(state, prior.passUsageId, 'ตัดผิด', 'manager', monday + 2000);
  assert.equal(adjustment.adjustedAt, monday + 2000);
  assert.equal(adjustment.adjustedBy, 'manager');
  assert.equal(adjustment.usageId, prior.passUsageId);
  assert.equal(adjustment.reason, 'ตัดผิด');
  assert.equal(pass.remainingVisits, 10);
  assert.equal(state.passUsage[0].status, 'completed');
  assert.throws(() => restorePass(state, prior.passUsageId, 'ตัดผิด', 'owner', monday), /คืนสิทธิ์รายการนี้ไม่ได้/);
  assert.equal(passOptions(state, member.memberId, monday + 3000).options[0].reusedFrom, null);
});

test('import validates mappings, member IDs, duplicates, allowance, dates and roles without overwriting records', () => {
  const state = newStore();
  createMember(state);
  const mapping = { memberId: 0, name: 1, phone: 2, packageId: 3, purchaseDate: 4, expiryDate: 5, remainingVisits: 6 };
  const rows = [
    ['', 'ใหม่', '0800000002', 'B', '2026-06-30', '2026-09-30', '2'],
    ['MB0005', 'รายเดือน', '0800000003', 'C', '2026-07-10', '2026-08-10', ''],
    ['MB0001', 'ซ้ำ', '0800000004'],
    ['MB7', 'รหัสผิด', '0800000005'],
    ['', 'โทรศัพท์ซ้ำ', '0800000001'],
    ['', 'แพ็คผิด', '0800000006', 'D', '2026-06-30', '2026-09-30', '2'],
    ['', 'วันผิด', '0800000007', 'B', '', '2026-02-30', '2'],
    ['', 'จำนวนผิด', '0800000008', 'B', '', '2026-09-30', '11'],
    []
  ];
  const entries = previewImport(state, rows, mapping, monday);
  assert.equal(entries.length, 8);
  assert.deepEqual(entries.filter(entry => !entry.error).map(entry => entry.member.memberId), ['MB0006', 'MB0005']);
  assert.throws(() => previewImport(state, rows, { ...mapping, phone: 1 }, monday), /คนละคอลัมน์/);
  assert.equal(state.members.length, 1);
  assert.throws(() => importMembers(state, rows, mapping, 'manager', monday), /ไม่มีสิทธิ์/);
  importMembers(state, rows, mapping, 'owner', monday);
  assert.equal(state.members.length, 3);
  assert.equal(state.members[0].phone, '0800000001');
  assert.deepEqual(state.memberPackages.map(pass => pass.remainingVisits), [2, null]);
  assert.ok(state.memberPackages.every(pass => pass.paymentId === null));
  assert.equal(state.salesHistory.length, 0);
});
