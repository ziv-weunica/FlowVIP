import type { SmsMessage, SmsProvider, SmsSendResult } from '../types.ts';

/** Unknown SMS_PROVIDER value: fail loudly on every send. */
export class UnavailableProvider implements SmsProvider {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
  async send(msg: SmsMessage): Promise<SmsSendResult> {
    return {
      status: 'UNAVAILABLE',
      failedPhones: msg.recipients.map((r) => r.phone),
      providerDescription: `SMS provider "${this.name}" is not available`,
      httpStatus: 0,
    };
  }
}
