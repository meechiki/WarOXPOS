// Pure billing engine. Times are integer milliseconds; money is integer baht.
export const HOURLY_RATE = 50;
export const DAILY_CAP = 200;
export function quote({kind, elapsedMs, promoEndMs, nowMs}) {
  if (!['general','student','student-promo'].includes(kind)) throw new Error('Invalid customer type');
  if (!Number.isSafeInteger(elapsedMs) || elapsedMs < 0) throw new Error('Invalid elapsed time');
  const grace = (kind === 'general' ? 10 : 15) * 60000;
  let amount;
  if (kind === 'student-promo') {
    if (!Number.isSafeInteger(promoEndMs) || !Number.isSafeInteger(nowMs)) throw new Error('Missing promotion timestamps');
    amount = 100 + 50 * Math.max(0, Math.ceil((nowMs-promoEndMs-grace)/3600000));
  } else {
    amount = 50 * Math.max(1, Math.ceil((elapsedMs-grace)/3600000));
  }
  amount = Math.min(DAILY_CAP, amount);
  return {amount, allDay: amount === DAILY_CAP, graceMinutes: grace/60000};
}
// Bangkok local time, fixed UTC+7. Eligibility must be checked server-side.
export function studentPromoEnd(entryMs) {
  if (!Number.isSafeInteger(entryMs)) throw new Error('Invalid entry time');
  const local = new Date(entryMs+7*3600000);
  const day = local.getUTCDay();
  const hour = local.getUTCHours();
  if (day < 1 || day > 5 || hour < 14 || hour >= 19) return null;
  local.setUTCHours(19,0,0,0);
  return local.getTime()-7*3600000;
}
