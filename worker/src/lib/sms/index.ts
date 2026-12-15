import { isDemoNumber } from './policy.ts';
import { normalizeMobile } from './phone.ts';
import { InforuProvider } from './providers/inforu.ts';
import { MemoryProvider } from './providers/memory.ts';
import { UnavailableProvider } from './providers/unavailable.ts';
import type { Env, SmsMessage, SmsProvider, SmsSendResult } from './types.ts';

export type { SmsMessage, SmsSendResult, SmsStatus, SmsProvider, Env } from './types.ts';

let override: SmsProvider | null = null;
const cache = new Map<string, SmsProvider>();

/** Lets tests plug in a provider. Pass null to go back to env selection. */
export function setSmsProvider(p: SmsProvider | null) {
  override = p;
}

function providerFor(env: Env): SmsProvider {
  if (override) return override;
  const name = (env.SMS_PROVIDER || 'memory').toLowerCase();
  if (name === 'memory') {
    if (!cache.has('memory')) cache.set('memory', new MemoryProvider());
    return cache.get('memory')!;
  }
  if (name === 'inforu') return new InforuProvider({ env });
  return new UnavailableProvider(name);
}

/** The only entry point. Never throws: an exception becomes UNAVAILABLE. */
export async function sendSms(msg: SmsMessage, env: Env = (globalThis as any).process?.env ?? {}): Promise<SmsSendResult> {
  const all = msg.recipients.map((r) => r.phone);
  try {
    const clean: SmsMessage = { ...msg, recipients: [] };
    for (const r of msg.recipients) {
      const phone = normalizeMobile(r.phone);
      if (!phone) return { status: 'REJECTED', failedPhones: all, providerDescription: 'Not an Israeli mobile number', httpStatus: 0 };
      if (isDemoNumber(phone)) return { status: 'REJECTED', failedPhones: all, providerDescription: 'Demo number', httpStatus: 0 };
      clean.recipients.push({ ...r, phone });
    }
    if (!clean.recipients.length) return { status: 'REJECTED', failedPhones: [], providerDescription: 'No recipients', httpStatus: 0 };
    return await providerFor(env).send(clean);
  } catch {
    return { status: 'UNAVAILABLE', failedPhones: all, providerDescription: 'Unexpected error', httpStatus: 0 };
  }
}
