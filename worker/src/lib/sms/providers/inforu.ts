import { cleanFirstName, isValidSender, maskPhonesDeep, normalizeMobile } from '../phone.ts';
import type { Env, SmsMessage, SmsProvider, SmsSendResult } from '../types.ts';

const URL_SEND = 'https://capi.inforu.co.il/api/v2/SMS/SendSms';
const ACCOUNT_STATUS_IDS = new Set([-291]); // Unverified Account – KYC

type FetchLike = (url: string, init: any) => Promise<any>;
type GetSecret = (name: string) => Promise<string | undefined>;

export interface InforuOptions {
  env?: Env;
  getSecret?: GetSecret;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

export function buildInforuBody(msg: SmsMessage, sender: string) {
  const Settings: Record<string, unknown> = { Sender: sender };
  if (msg.customerMessageId) Settings.CustomerMessageID = msg.customerMessageId;
  if (msg.campaignName) Settings.CampaignName = msg.campaignName.slice(0, 50);
  if (msg.maxSegments) Settings.MaxSegments = msg.maxSegments;
  if (msg.transactional) {
    Settings.IgnoreUnsubscribeCheck = true;
    if (msg.recipients.length === 1) Settings.Priority = -1;
  }
  const Recipients = msg.recipients.map((r) => {
    const out: Record<string, string> = { Phone: normalizeMobile(r.phone) };
    const fn = cleanFirstName(r.firstName);
    if (fn) out.FirstName = fn;
    return out;
  });
  return { Data: { Message: msg.message, Recipients, Settings } };
}

function collectStrings(v: unknown, depth: number, out: string[]) {
  if (depth > 4 || v == null) return;
  if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, depth + 1, out));
  else if (typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, depth + 1, out));
}

function failedFromErrors(errors: unknown, sentPhones: string[]): string[] {
  const strings: string[] = [];
  collectStrings(errors, 0, strings);
  const digitsList = strings.map((s) => s.replace(/\D/g, '')).filter(Boolean);
  const failed = sentPhones.filter((p) => {
    const intl = '972' + p.slice(1);
    return digitsList.some((d) => d.includes(p) || d.includes(intl) || d.includes(p.slice(1)));
  });
  return failed.length ? failed : [...sentPhones]; // cannot tie error to a phone: all failed
}

export function classifyInforu(httpStatus: number, json: any, sentPhones: string[]): SmsSendResult {
  const statusId: number | undefined = typeof json?.StatusId === 'number' ? json.StatusId : undefined;
  const description = typeof json?.StatusDescription === 'string' ? json.StatusDescription.slice(0, 200) : undefined;
  const requestId = json?.RequestId != null ? String(json.RequestId).slice(0, 100) : undefined;
  const base = {
    providerStatusId: statusId,
    providerDescription: description,
    providerRequestId: requestId,
    httpStatus,
  };
  const all = [...sentPhones];
  if (statusId === 1 && httpStatus >= 200 && httpStatus < 300) {
    const errors = json?.Data?.Errors;
    const hasErrors = Array.isArray(errors) ? errors.length > 0 : errors && typeof errors === 'object' ? Object.keys(errors).length > 0 : !!errors;
    if (!hasErrors) return { status: 'SENT', failedPhones: [], ...base };
    return { status: 'PARTIAL', failedPhones: failedFromErrors(errors, sentPhones), ...base, providerResponse: maskPhonesDeep(json) };
  }
  const withBody = { ...base, providerResponse: maskPhonesDeep(json) };
  if (statusId !== undefined && ACCOUNT_STATUS_IDS.has(statusId)) return { status: 'ACCOUNT', failedPhones: all, ...withBody };
  if (httpStatus === 401 || httpStatus === 403) return { status: 'AUTH', failedPhones: all, ...withBody };
  if (httpStatus === 429) return { status: 'THROTTLED', failedPhones: all, ...withBody };
  if (httpStatus >= 500 || httpStatus === 0) return { status: 'UNAVAILABLE', failedPhones: all, ...withBody };
  return { status: 'REJECTED', failedPhones: all, ...withBody };
}

function utf8Base64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export class InforuProvider implements SmsProvider {
  private env: Env;
  private getSecret?: GetSecret;
  private fetchImpl: FetchLike;
  private sleep: (ms: number) => Promise<void>;
  private creds: { u: string; t: string } | null = null;

  constructor(opts: InforuOptions = {}) {
    this.env = opts.env ?? {};
    this.getSecret = opts.getSecret;
    this.fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Env first, then the secrets store. Cached once found; a miss is not cached. */
  private async loadCreds() {
    if (this.creds) return this.creds;
    let u = this.env.INFORU_USERNAME;
    let t = this.env.INFORU_TOKEN;
    if ((!u || !t) && this.getSecret) {
      u = u || (await this.getSecret('INFORU_USERNAME'));
      t = t || (await this.getSecret('INFORU_TOKEN'));
    }
    if (!u || !t) return null;
    this.creds = { u, t };
    return this.creds;
  }

  /** The only place the username and token are combined. */
  private authHeader(c: { u: string; t: string }) {
    return 'Basic ' + utf8Base64(`${c.u}:${c.t}`);
  }

  private resolveSender(sender: string): string {
    const fallback = this.env.SMS_FALLBACK_SENDER ?? '';
    if (this.env.SMS_USE_FALLBACK_SENDER === 'true') return isValidSender(fallback) ? fallback : '';
    if (isValidSender(sender)) return sender;
    return isValidSender(fallback) ? fallback : '';
  }

  private async once(body: unknown, auth: string, phones: string[]): Promise<{ result: SmsSendResult; retryAfterSec?: number }> {
    try {
      const res = await this.fetchImpl(URL_SEND, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: auth },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
      let json: any = null;
      try {
        json = await res.json();
      } catch {
        json = null;
      }
      const ra = Number(res.headers?.get?.('Retry-After'));
      return { result: classifyInforu(res.status, json, phones), retryAfterSec: Number.isFinite(ra) && ra > 0 ? ra : undefined };
    } catch {
      return { result: classifyInforu(0, null, phones) };
    }
  }

  async send(msg: SmsMessage): Promise<SmsSendResult> {
    const phones = msg.recipients.map((r) => normalizeMobile(r.phone));
    const creds = await this.loadCreds();
    if (!creds) {
      return { status: 'AUTH', failedPhones: phones, providerDescription: 'INFORU_USERNAME / INFORU_TOKEN not set', httpStatus: 0 };
    }
    const sender = this.resolveSender(msg.sender);
    if (!sender) {
      return { status: 'REJECTED', failedPhones: phones, providerDescription: 'No valid sender and no valid fallback sender', httpStatus: 0 };
    }
    const body = buildInforuBody(msg, sender);
    const auth = this.authHeader(creds);
    let { result, retryAfterSec } = await this.once(body, auth, phones);
    if (result.status === 'THROTTLED') {
      await this.sleep(Math.min(retryAfterSec ?? 2, 5) * 1000);
      ({ result } = await this.once(body, auth, phones));
    } else if (result.status === 'UNAVAILABLE') {
      ({ result } = await this.once(body, auth, phones));
    }
    return result;
  }
}
