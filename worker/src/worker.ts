import { maskPhone, normalizeMobile } from './lib/sms/phone.ts';
import { DailyCounter, isDemoNumber, israelDay, segmentsOf } from './lib/sms/policy.ts';
import { sendSms } from './lib/sms/index.ts';
import type { Env } from './lib/sms/types.ts';

// Best-effort counters (in memory, reset when the isolate is recycled).
const perPhone = new DailyCounter();
const global = new DailyCounter();
const refusals = { n: 0 };

function cors(env: Env, origin: string | null) {
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = !!origin && allowed.includes(origin);
  return {
    ok,
    headers: {
      'Access-Control-Allow-Origin': ok ? origin! : 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      Vary: 'Origin',
    } as Record<string, string>,
  };
}

function json(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

const DEMO_FLIGHTS: Record<string, { code: string; airline: string; from: string; to: string; dep: string; arr: string }> = {
  LY315: { code: 'LY315', airline: 'אל על', from: 'תל אביב', to: 'לונדון', dep: '07:10', arr: '11:05' },
  LY001: { code: 'LY001', airline: 'אל על', from: 'תל אביב', to: 'ניו יורק', dep: '23:45', arr: '04:50' },
  LY323: { code: 'LY323', airline: 'אל על', from: 'תל אביב', to: 'פריז', dep: '06:30', arr: '10:35' },
  BA165: { code: 'BA165', airline: 'בריטיש איירווייז', from: 'לונדון', to: 'תל אביב', dep: '14:05', arr: '20:20' },
  LY008: { code: 'LY008', airline: 'אל על', from: 'ניו יורק', to: 'תל אביב', dep: '17:30', arr: '11:10' },
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const c = cors(env, req.headers.get('Origin'));
    if (req.method === 'OPTIONS') return new Response(null, { status: c.ok ? 204 : 403, headers: c.headers });
    if (req.method !== 'POST') return json({ error: 'method' }, 405, c.headers);
    if (!c.ok) return json({ error: 'origin' }, 403, c.headers);

    let b: any;
    try {
      b = await req.json();
    } catch {
      return json({ error: 'json' }, 400, c.headers);
    }
    const phone = normalizeMobile(String(b?.phone ?? ''));
    const ref = String(b?.ref ?? '');
    const terminal = String(b?.terminal ?? '');
    const meet = String(b?.meet ?? '');
    const flight = DEMO_FLIGHTS[String(b?.flight ?? '').toUpperCase()];
    // The name is shown as typed, limited to letters, spaces, apostrophe and hyphen.
    const name = String(b?.name ?? '').replace(/[^\p{L}\s'\-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 30);
    if (!phone || isDemoNumber(phone) || !flight || !name || !/^FL-\d{5}$/.test(ref) || !/^[13]$/.test(terminal) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(meet)) {
      return json({ status: 'REJECTED' }, 400, c.headers);
    }

    // The text is built here, so the page cannot send arbitrary content.
    const message =
      `שלום ${name}, ההזמנה ${ref} ל-Flow VIP אושרה. ` +
      `טיסה ${flight.code} (${flight.airline}) ${flight.from} ← ${flight.to}, המראה ${flight.dep}, נחיתה ${flight.arr}. ` +
      `מפגש בטרמינל ${terminal} בשעה ${meet}. (הדגמה)`;

    const perPhoneLimit = Number(env.SMS_PER_PHONE_DAILY || 3);
    const globalLimit = Number(env.SMS_GLOBAL_DAILY_CAP || 200);
    if (!global.take('all', globalLimit)) {
      console.error('SMS daily cap reached', israelDay());
      return json({ status: 'THROTTLED' }, 429, c.headers);
    }
    if (!perPhone.take(phone, perPhoneLimit)) {
      global.refund('all');
      return json({ status: 'THROTTLED' }, 429, c.headers);
    }

    const result = await sendSms(
      {
        message,
        recipients: [{ phone }],
        sender: env.SMS_SENDER || 'FlowVIP',
        customerMessageId: `flowvip-${Date.now()}`,
        campaignName: 'flowvip-demo',
        maxSegments: Math.max(1, Math.min(4, segmentsOf(message))),
        transactional: true,
      },
      env,
    );

    // Never log the text or a full number.
    console.log(JSON.stringify({ kind: 'DEMO', phone: maskPhone(phone), status: result.status, id: result.providerStatusId, req: result.providerRequestId }));
    if (result.status === 'AUTH' || result.status === 'ACCOUNT') console.error(`ALERT ${result.status}: ${result.providerDescription ?? ''}`);
    if (result.status === 'AUTH' || result.status === 'REJECTED') {
      if (++refusals.n === 3) console.error('ALERT: 3 refusals in a row');
    } else refusals.n = 0;
    if (result.status !== 'SENT') {
      global.refund('all');
      perPhone.refund(phone);
    }
    return json({ status: result.status }, result.status === 'SENT' ? 200 : 502, c.headers);
  },
};
