/** Israeli mobile in local form 05XXXXXXXX, or '' when the input is not one. */
export function normalizeMobile(input: string): string {
  let d = String(input ?? '').replace(/[^\d]/g, '');
  if (d.startsWith('00972')) d = d.slice(5);
  else if (d.startsWith('972')) d = d.slice(3);
  if (d.length === 9 && d.startsWith('5')) d = '0' + d;
  return /^05\d{8}$/.test(d) ? d : '';
}

/** 0541234567 -> 054-***-4567 */
export function maskPhone(input: string): string {
  const n = normalizeMobile(input);
  return n ? `${n.slice(0, 3)}-***-${n.slice(6)}` : '***';
}

const PHONE_IN_TEXT = /(?:\+?972|0)[-\s]?5\d[-\s]?\d{3}[-\s]?\d{4}/g;

/** Masks every phone-like value (strings and numbers) inside any structure. */
export function maskPhonesDeep(value: unknown, depth = 0): unknown {
  if (depth > 12) return value;
  if (typeof value === 'string') return value.replace(PHONE_IN_TEXT, (m) => maskPhone(m));
  if (typeof value === 'number') {
    const n = normalizeMobile(String(value));
    return n ? maskPhone(n) : value;
  }
  if (Array.isArray(value)) return value.map((v) => maskPhonesDeep(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = maskPhonesDeep(v, depth + 1);
    return out;
  }
  return value;
}

const SENDER_NAME = /^(?=.*[A-Za-z])[A-Za-z0-9.\-]{2,11}$/;
const SENDER_NUMBER = /^\d{1,14}$/;
export function isValidSender(s: string): boolean {
  return SENDER_NAME.test(s) || SENDER_NUMBER.test(s);
}

/** One line, at most 20 characters, no [ ] or #. */
export function cleanFirstName(s: string | undefined): string {
  return String(s ?? '').replace(/[\[\]#\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20).trim();
}
