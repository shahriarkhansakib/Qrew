import nodemailer, { type Transporter } from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import type { AppEnv } from './env.js';

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string;
}

export interface EmailOutboundPort {
  sendEmail(message: EmailMessage): Promise<void>;
}

export interface SmtpConfig {
  readonly host: string;
  readonly port: number;
  readonly from: string;
  readonly auth?: { readonly user: string; readonly pass: string };
  /** Off only for the local mail catcher, which has no certificate. */
  readonly verifyTls: boolean;
}

export function smtpConfigFromEnv(env: AppEnv): SmtpConfig {
  return {
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    from: env.SMTP_FROM,
    auth:
      env.SMTP_USER && env.SMTP_PASSWORD
        ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
        : undefined,
    verifyTls: env.NODE_ENV === 'production' || Boolean(env.SMTP_USER),
  };
}

export function smtpTransportOptions(config: SmtpConfig): SMTPTransport.Options {
  // Port 465 speaks TLS from the first byte; other ports upgrade with STARTTLS.
  const secure = config.port === 465;
  return {
    host: config.host,
    port: config.port,
    secure,
    auth: config.auth,
    requireTLS: config.verifyTls && !secure,
    tls: { rejectUnauthorized: config.verifyTls },
  };
}

export class SmtpEmailAdapter implements EmailOutboundPort {
  private readonly transporter: Transporter;

  constructor(private readonly config: SmtpConfig) {
    this.transporter = nodemailer.createTransport(smtpTransportOptions(config));
  }

  async sendEmail(message: EmailMessage): Promise<void> {
    await this.transporter.sendMail({
      from: this.config.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
  }
}

export class InMemoryEmailSpy implements EmailOutboundPort {
  public readonly sent: EmailMessage[] = [];

  async sendEmail(message: EmailMessage): Promise<void> {
    this.sent.push(message);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
