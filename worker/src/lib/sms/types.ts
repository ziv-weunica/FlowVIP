export type SmsStatus = 'SENT' | 'PARTIAL' | 'ACCOUNT' | 'REJECTED' | 'AUTH' | 'THROTTLED' | 'UNAVAILABLE';

export interface SmsMessage {
  message: string;
  recipients: { phone: string; firstName?: string }[];
  sender: string;
  customerMessageId?: string;
  campaignName?: string;
  maxSegments?: number;
  transactional?: boolean;
}

export interface SmsSendResult {
  status: SmsStatus;
  failedPhones: string[];
  providerStatusId?: number;
  providerDescription?: string;
  providerRequestId?: string;
  providerResponse?: unknown;
  httpStatus?: number;
}

export interface SmsProvider {
  send(msg: SmsMessage): Promise<SmsSendResult>;
}

export type Env = Record<string, string | undefined>;
