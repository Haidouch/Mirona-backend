import nodemailer, { type Transporter } from 'nodemailer';
import twilio from 'twilio';
import type { Logger } from 'pino';
import { AppError } from './errors';

export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
}

// `available` is false when nothing can be sent (production without a provider): callers can refuse early
export interface EmailSender {
  readonly available: boolean;
  send(message: EmailMessage): Promise<void>;
}

export interface SmsSender {
  readonly available: boolean;
  send(to: string, body: string): Promise<void>;
}

export interface NotifyConfig {
  NODE_ENV?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: number;
  SMTP_USER?: string;
  SMTP_PASS?: string;
  SMTP_FROM?: string;
  TWILIO_ACCOUNT_SID?: string;
  TWILIO_AUTH_TOKEN?: string;
  TWILIO_FROM?: string;
}

class SmtpEmailSender implements EmailSender {
  readonly available = true;
  private readonly transporter: Transporter;

  constructor(
    config: Required<Pick<NotifyConfig, 'SMTP_HOST' | 'SMTP_FROM'>> & NotifyConfig,
    private readonly from = config.SMTP_FROM,
  ) {
    this.transporter = nodemailer.createTransport({
      host: config.SMTP_HOST,
      port: config.SMTP_PORT ?? 587,
      secure: config.SMTP_PORT === 465,
      auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASS } : undefined,
    });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({ from: this.from, ...message });
  }
}

class TwilioSmsSender implements SmsSender {
  readonly available = true;
  private readonly client: ReturnType<typeof twilio>;

  constructor(
    sid: string,
    token: string,
    private readonly from: string,
  ) {
    this.client = twilio(sid, token);
  }

  async send(to: string, body: string): Promise<void> {
    await this.client.messages.create({ to, from: this.from, body });
  }
}

// development only: the message goes to the log instead of a real inbox or phone
class LogEmailSender implements EmailSender {
  readonly available = true;
  constructor(private readonly logger: Logger) {}
  async send(message: EmailMessage): Promise<void> {
    this.logger.info(
      { to: message.to, subject: message.subject, text: message.text },
      'email (not sent: no SMTP)',
    );
  }
}

class LogSmsSender implements SmsSender {
  readonly available = true;
  constructor(private readonly logger: Logger) {}
  async send(to: string, body: string): Promise<void> {
    this.logger.info({ to, body }, 'sms (not sent: no Twilio)');
  }
}

// production without a provider: messages may hold one-time codes, so they are refused, never logged
class UnavailableSender implements EmailSender, SmsSender {
  readonly available = false;
  constructor(private readonly code: string) {}
  async send(): Promise<void> {
    throw new AppError(503, this.code, 'This channel is not configured');
  }
}

export function createEmailSender(config: NotifyConfig, logger: Logger): EmailSender {
  if (config.SMTP_HOST && config.SMTP_FROM) {
    return new SmtpEmailSender({ ...config, SMTP_HOST: config.SMTP_HOST, SMTP_FROM: config.SMTP_FROM });
  }
  return config.NODE_ENV === 'production'
    ? new UnavailableSender('EMAIL_UNAVAILABLE')
    : new LogEmailSender(logger);
}

export function createSmsSender(config: NotifyConfig, logger: Logger): SmsSender {
  if (config.TWILIO_ACCOUNT_SID && config.TWILIO_AUTH_TOKEN && config.TWILIO_FROM) {
    return new TwilioSmsSender(config.TWILIO_ACCOUNT_SID, config.TWILIO_AUTH_TOKEN, config.TWILIO_FROM);
  }
  return config.NODE_ENV === 'production'
    ? new UnavailableSender('SMS_UNAVAILABLE')
    : new LogSmsSender(logger);
}

// Collects messages instead of sending them (tests).
export class RecordingNotifier implements EmailSender, SmsSender {
  readonly available = true;
  readonly emails: EmailMessage[] = [];
  readonly sms: { to: string; body: string }[] = [];

  async send(messageOrTo: EmailMessage | string, body?: string): Promise<void> {
    if (typeof messageOrTo === 'string') this.sms.push({ to: messageOrTo, body: body ?? '' });
    else this.emails.push(messageOrTo);
  }
}
