import { normalizeMobile } from './phone.ts';

const GSM_BASIC =
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';

/** GSM-7: 160 / 153. Anything else (Hebrew, Arabic, emoji) is UCS-2: 70 / 67. */
export function segmentsOf(text: string): number {
  let gsmLen = 0;
  let gsm = true;
  for (const ch of text) {
    if (GSM_BASIC.includes(ch)) gsmLen += 1;
    else if (GSM_EXT.includes(ch)) gsmLen += 2;
    else {
      gsm = false;
      break;
    }
  }
  if (gsm) return gsmLen === 0 ? 1 : gsmLen <= 160 ? 1 : Math.ceil(gsmLen / 153);
  const len = text.length; // UTF-16 code units
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

/** Demo numbers 0500000NNN are never sent to. */
export function isDemoNumber(phone: string): boolean {
  return /^0500000\d{3}$/.test(normalizeMobile(phone));
}

export function israelDay(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
}

/** Per-key daily counters (Asia/Jerusalem day). In-memory, so best effort. */
export class DailyCounter {
  private day = '';
  private counts = new Map<string, number>();
  private roll(now: Date) {
    const d = israelDay(now);
    if (d !== this.day) {
      this.day = d;
      this.counts.clear();
    }
  }
  /** Returns true and counts the use when below the limit. */
  take(key: string, limit: number, now: Date = new Date()): boolean {
    this.roll(now);
    const n = this.counts.get(key) ?? 0;
    if (n >= limit) return false;
    this.counts.set(key, n + 1);
    return true;
  }
  refund(key: string) {
    const n = this.counts.get(key) ?? 0;
    if (n > 0) this.counts.set(key, n - 1);
  }
  peek(key: string, now: Date = new Date()): number {
    this.roll(now);
    return this.counts.get(key) ?? 0;
  }
}
