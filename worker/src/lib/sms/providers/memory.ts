import type { SmsMessage, SmsProvider, SmsSendResult } from '../types.ts';

/** Development and tests: nothing leaves the process. */
export class MemoryProvider implements SmsProvider {
  sent: SmsMessage[] = [];
  async send(msg: SmsMessage): Promise<SmsSendResult> {
    this.sent.push(msg);
    return { status: 'SENT', failedPhones: [], providerDescription: 'memory' };
  }
}
