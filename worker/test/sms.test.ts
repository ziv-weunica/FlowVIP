import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInforuBody, classifyInforu, InforuProvider } from '../src/lib/sms/providers/inforu.ts';
import { cleanFirstName, isValidSender, maskPhone, maskPhonesDeep, normalizeMobile } from '../src/lib/sms/phone.ts';
import { DailyCounter, isDemoNumber, segmentsOf } from '../src/lib/sms/policy.ts';
import { sendSms, setSmsProvider } from '../src/lib/sms/index.ts';

const msg = { message: 'hi', recipients: [{ phone: '0541234567', firstName: 'Dana' }], sender: 'FlowVIP' };

test('buildInforuBody: transactional flags only when they apply', () => {
  const plain: any = buildInforuBody(msg, 'FlowVIP');
  assert.equal(plain.Data.Settings.IgnoreUnsubscribeCheck, undefined);
  assert.equal(plain.Data.Settings.Priority, undefined);
  const tx: any = buildInforuBody({ ...msg, transactional: true }, 'FlowVIP');
  assert.equal(tx.Data.Settings.IgnoreUnsubscribeCheck, true);
  assert.equal(tx.Data.Settings.Priority, -1);
  const many: any = buildInforuBody({ ...msg, transactional: true, recipients: [msg.recipients[0], { phone: '0521111111' }] }, 'FlowVIP');
  assert.equal(many.Data.Settings.Priority, undefined);
  const long: any = buildInforuBody({ ...msg, campaignName: 'x'.repeat(80) }, 'FlowVIP');
  assert.equal(long.Data.Settings.CampaignName.length, 50);
});

test('classifyInforu buckets', () => {
  const p = ['0541234567'];
  assert.equal(classifyInforu(200, { StatusId: 1, Data: { Errors: [] } }, p).status, 'SENT');
  assert.equal(classifyInforu(400, { StatusId: -291, StatusDescription: 'Unverified Account – KYC' }, p).status, 'ACCOUNT');
  assert.equal(classifyInforu(401, {}, p).status, 'AUTH');
  assert.equal(classifyInforu(403, {}, p).status, 'AUTH');
  assert.equal(classifyInforu(429, {}, p).status, 'THROTTLED');
  assert.equal(classifyInforu(503, {}, p).status, 'UNAVAILABLE');
  assert.equal(classifyInforu(0, null, p).status, 'UNAVAILABLE');
  assert.equal(classifyInforu(400, { StatusId: -5 }, p).status, 'REJECTED');
});

test('classifyInforu PARTIAL with Errors in different shapes', () => {
  const p = ['0541234567', '0521111111'];
  const a = classifyInforu(200, { StatusId: 1, Data: { Errors: [{ Phone: '972521111111', Reason: 'x' }] } }, p);
  assert.equal(a.status, 'PARTIAL');
  assert.deepEqual(a.failedPhones, ['0521111111']);
  const b = classifyInforu(200, { StatusId: 1, Data: { Errors: { n: [{ deep: '052-111-1111' }] } } }, p);
  assert.deepEqual(b.failedPhones, ['0521111111']);
  const c = classifyInforu(200, { StatusId: 1, Data: { Errors: ['unknown problem'] } }, p);
  assert.deepEqual(c.failedPhones, p);
  assert.ok(!JSON.stringify(a.providerResponse).includes('521111111'));
});

function fakeFetch(answers: any[]) {
  const calls: any[] = [];
  const f = async (url: string, init: any) => {
    calls.push({ url, init });
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return { status: a.status, json: async () => a.json, headers: { get: (k: string) => a.headers?.[k] ?? null } };
  };
  return { f, calls };
}
const ok = { status: 200, json: { StatusId: 1, Data: { Errors: [] } } };
const env = { INFORU_USERNAME: 'u', INFORU_TOKEN: 't' };

test('retry: THROTTLED waits Retry-After (max 5s) then retries once', async () => {
  const { f, calls } = fakeFetch([{ status: 429, json: {}, headers: { 'Retry-After': '30' } }, ok]);
  const waits: number[] = [];
  const r = await new InforuProvider({ env, fetchImpl: f, sleep: async (ms) => void waits.push(ms) }).send(msg);
  assert.equal(r.status, 'SENT');
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, [5000]);
});

test('retry: UNAVAILABLE retries once immediately, then gives up', async () => {
  const { f, calls } = fakeFetch([new Error('net'), { status: 503, json: {} }]);
  const waits: number[] = [];
  const r = await new InforuProvider({ env, fetchImpl: f, sleep: async (ms) => void waits.push(ms) }).send(msg);
  assert.equal(r.status, 'UNAVAILABLE');
  assert.equal(calls.length, 2);
  assert.deepEqual(waits, []);
});

test('no retry on REJECTED', async () => {
  const { f, calls } = fakeFetch([{ status: 400, json: { StatusId: -5 } }, ok]);
  const r = await new InforuProvider({ env, fetchImpl: f }).send(msg);
  assert.equal(r.status, 'REJECTED');
  assert.equal(calls.length, 1);
});

test('request shape: URL, basic auth, JSON body', async () => {
  const { f, calls } = fakeFetch([ok]);
  await new InforuProvider({ env, fetchImpl: f }).send(msg);
  assert.equal(calls[0].url, 'https://capi.inforu.co.il/api/v2/SMS/SendSms');
  assert.equal(calls[0].init.headers.Authorization, 'Basic ' + Buffer.from('u:t').toString('base64'));
  assert.equal(JSON.parse(calls[0].init.body).Data.Recipients[0].Phone, '0541234567');
});

test('missing credentials -> AUTH, no network call, miss not cached', async () => {
  const { f, calls } = fakeFetch([ok]);
  const e: Record<string, string> = {};
  const p = new InforuProvider({ env: e, fetchImpl: f });
  const r = await p.send(msg);
  assert.equal(r.status, 'AUTH');
  assert.equal(r.providerDescription, 'INFORU_USERNAME / INFORU_TOKEN not set');
  assert.equal(calls.length, 0);
  e.INFORU_USERNAME = 'u'; e.INFORU_TOKEN = 't';
  assert.equal((await p.send(msg)).status, 'SENT');
});

test('secrets store fallback', async () => {
  const { f } = fakeFetch([ok]);
  const r = await new InforuProvider({ env: {}, getSecret: async (n) => (n === 'INFORU_USERNAME' ? 'u' : 't'), fetchImpl: f }).send(msg);
  assert.equal(r.status, 'SENT');
});

test('sender: invalid -> fallback, fallback switch, none -> REJECTED', async () => {
  const bodies: any[] = [];
  const f = async (_u: string, init: any) => { bodies.push(JSON.parse(init.body)); return { status: 200, json: async () => ok.json, headers: { get: () => null } }; };
  await new InforuProvider({ env: { ...env, SMS_FALLBACK_SENDER: 'Fallback' }, fetchImpl: f }).send({ ...msg, sender: 'שם' });
  assert.equal(bodies[0].Data.Settings.Sender, 'Fallback');
  await new InforuProvider({ env: { ...env, SMS_FALLBACK_SENDER: 'Fallback', SMS_USE_FALLBACK_SENDER: 'true' }, fetchImpl: f }).send(msg);
  assert.equal(bodies[1].Data.Settings.Sender, 'Fallback');
  const r = await new InforuProvider({ env, fetchImpl: f }).send({ ...msg, sender: 'שם' });
  assert.equal(r.status, 'REJECTED');
  assert.equal(bodies.length, 2);
});

test('sendSms: default memory provider, unknown provider fails, never throws', async () => {
  setSmsProvider(null);
  assert.equal((await sendSms(msg, {})).status, 'SENT');
  assert.equal((await sendSms(msg, { SMS_PROVIDER: 'nope' })).status, 'UNAVAILABLE');
  setSmsProvider({ send: async () => { throw new Error('boom'); } });
  assert.equal((await sendSms(msg, {})).status, 'UNAVAILABLE');
  setSmsProvider(null);
});

test('sendSms refuses bad and demo numbers', async () => {
  setSmsProvider(null);
  assert.equal((await sendSms({ ...msg, recipients: [{ phone: '123' }] }, {})).status, 'REJECTED');
  assert.equal((await sendSms({ ...msg, recipients: [{ phone: '0500000123' }] }, {})).status, 'REJECTED');
});

test('phone helpers', () => {
  assert.equal(normalizeMobile('+972 54-123-4567'), '0541234567');
  assert.equal(normalizeMobile('972541234567'), '0541234567');
  assert.equal(normalizeMobile('0541234567'), '0541234567');
  assert.equal(normalizeMobile('021234567'), '');
  assert.equal(normalizeMobile('abc'), '');
  assert.equal(maskPhone('0541234567'), '054-***-4567');
  const m: any = maskPhonesDeep({ a: ['972541234567', { b: '054-123-4567 failed' }], n: 972541234567 });
  assert.ok(!JSON.stringify(m).includes('1234567'));
  assert.equal(cleanFirstName('  Da[na]#\nCohen-Levi-Something-Long '), 'Da na Cohen-Levi-Som');
  assert.ok(isValidSender('FlowVIP') && isValidSender('0501234567') && !isValidSender('שם') && !isValidSender('Flow VIP') && !isValidSender('1234'+'x'.repeat(10)));
});

test('segmentsOf: GSM-7 vs UCS-2', () => {
  assert.equal(segmentsOf('a'.repeat(160)), 1);
  assert.equal(segmentsOf('a'.repeat(161)), 2);
  assert.equal(segmentsOf('a'.repeat(306)), 2);
  assert.equal(segmentsOf('א'.repeat(70)), 1);
  assert.equal(segmentsOf('א'.repeat(71)), 2);
  assert.equal(segmentsOf('א'.repeat(134)), 2);
  assert.equal(segmentsOf('א'.repeat(135)), 3);
  assert.equal(segmentsOf('hello 😀'), 1);
});

test('demo numbers and daily counter', () => {
  assert.ok(isDemoNumber('0500000123'));
  assert.ok(!isDemoNumber('0541234567'));
  const c = new DailyCounter();
  const d = new Date('2026-01-10T10:00:00Z');
  assert.ok(c.take('a', 2, d) && c.take('a', 2, d) && !c.take('a', 2, d));
  assert.ok(c.take('a', 2, new Date('2026-01-11T10:00:00Z')));
});
