# Flow VIP SMS worker

Cloudflare Worker that sends the demo's confirmation SMS through inforU.
The page sends only phone, order ref, terminal and meeting time. The text is built on the server.

## Deploy
```bash
cd worker
npm install
npx wrangler secret put INFORU_USERNAME
npx wrangler secret put INFORU_TOKEN
npm run deploy        # deploys with SMS_PROVIDER=inforu
```
Then put the worker URL in `SMS_ENDPOINT` inside `index.html` and make sure `ALLOWED_ORIGINS` in `wrangler.toml` matches the page origin.

Local development: copy the same names into `worker/.dev.vars` (ignored by git). The default provider is `memory`, which sends nothing.

## Checks
```bash
npm test
node scripts/sms-smoke.ts --phone 05XXXXXXXX --sender FlowVIP --dry-run
node scripts/sms-smoke.ts --phone 05XXXXXXXX --sender FlowVIP      # real message
```
Before the first real send the inforU account must pass KYC (`StatusId -291`), and the sender name must be approved, or set `SMS_FALLBACK_SENDER`.
