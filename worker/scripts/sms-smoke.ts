// Usage: node scripts/sms-smoke.ts --phone 05XXXXXXXX --sender FlowVIP [--message "..."] [--dry-run]
// Reads INFORU_USERNAME / INFORU_TOKEN from env, then .dev.vars / .env.local. Never prints them.
import { readFileSync, existsSync } from 'node:fs';
import { InforuProvider } from '../src/lib/sms/providers/inforu.ts';
import { normalizeMobile, isValidSender } from '../src/lib/sms/phone.ts';
import { segmentsOf } from '../src/lib/sms/policy.ts';

const args = process.argv.slice(2);
const arg = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const dry = args.includes('--dry-run');

function fileVars(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}
const sources: Record<string, string> = {};
const env: Record<string, string> = {};
for (const name of ['INFORU_USERNAME', 'INFORU_TOKEN', 'SMS_FALLBACK_SENDER', 'SMS_USE_FALLBACK_SENDER']) {
  const fromFile = [['.dev.vars', fileVars('.dev.vars')], ['.env.local', fileVars('.env.local')]] as const;
  if (process.env[name]) { env[name] = process.env[name]!; sources[name] = 'env'; continue; }
  for (const [f, vars] of fromFile) if (vars[name]) { env[name] = vars[name]; sources[name] = f; break; }
}

const phone = normalizeMobile(arg('phone') ?? '');
const sender = arg('sender') ?? '';
const message = arg('message') ?? 'Flow VIP (הדגמה): בדיקת שליחה.';
const problems: string[] = [];
if (!env.INFORU_USERNAME) problems.push('INFORU_USERNAME missing');
if (!env.INFORU_TOKEN) problems.push('INFORU_TOKEN missing');
if (!phone) problems.push('--phone is not an Israeli mobile');
if (!isValidSender(sender) && !isValidSender(env.SMS_FALLBACK_SENDER ?? '')) problems.push('no valid --sender or SMS_FALLBACK_SENDER');

console.log('username from:', sources.INFORU_USERNAME ?? 'not found');
console.log('token from:', sources.INFORU_TOKEN ?? 'not found', env.INFORU_TOKEN ? `(length ${env.INFORU_TOKEN.length})` : '');
console.log('segments:', segmentsOf(message));
if (problems.length) { console.error('Problems:', problems.join('; ')); process.exit(1); }
if (dry) { console.log('Dry run OK. Nothing was sent.'); process.exit(0); }

const t0 = Date.now();
const res = await new InforuProvider({ env }).send({
  message, recipients: [{ phone }], sender, campaignName: 'flowvip-smoke', maxSegments: segmentsOf(message), transactional: true,
});
console.log('HTTP', res.httpStatus, `${Date.now() - t0}ms`);
console.log(JSON.stringify({ providerStatusId: res.providerStatusId, description: res.providerDescription, requestId: res.providerRequestId, response: res.providerResponse }, null, 2));
console.log('status:', res.status);
process.exit(res.status === 'SENT' ? 0 : 1);
