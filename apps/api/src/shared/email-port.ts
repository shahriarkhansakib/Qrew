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

/** Upper bound for one email send, for every transport. */
export const SEND_TIMEOUT_MS = 10_000;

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
    // Fail in seconds, not nodemailer's 2-minute default: a blocked SMTP port must not hold
    // a request (sign-up waits for the verification email) open for minutes.
    connectionTimeout: SEND_TIMEOUT_MS,
    greetingTimeout: SEND_TIMEOUT_MS,
    socketTimeout: SEND_TIMEOUT_MS,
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

export interface BrevoConfig {
  readonly apiKey: string;
  readonly fromEmail: string;
  readonly fromName: string;
  /** Overridable for tests. */
  readonly endpoint?: string;
}

export const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

/**
 * Sends through Brevo's transactional email API over HTTPS (port 443), for hosts that block
 * outbound SMTP. Errors carry only the HTTP status and Brevo's error code, never the API key,
 * the recipient or the message.
 */
export class BrevoEmailAdapter implements EmailOutboundPort {
  constructor(
    private readonly config: BrevoConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendEmail(message: EmailMessage): Promise<void> {
    const response = await this.fetchImpl(this.config.endpoint ?? BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': this.config.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        sender: { email: this.config.fromEmail, name: this.config.fromName },
        to: [{ email: message.to }],
        subject: message.subject,
        textContent: message.text,
        ...(message.html ? { htmlContent: message.html } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      let code = 'unknown';
      try {
        const body = (await response.json()) as { code?: unknown };
        if (typeof body.code === 'string') code = body.code;
      } catch {
        // Non-JSON error body: keep the status only.
      }
      // `code` is what gets logged where the message is left out.
      throw Object.assign(new Error(`Brevo email send failed: HTTP ${response.status} (${code})`), {
        code: `HTTP_${response.status}_${code.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`,
      });
    }
  }
}

/** Picks the email transport from configuration (`EMAIL_TRANSPORT`). */
export function createEmailPort(env: AppEnv): EmailOutboundPort {
  if (env.EMAIL_TRANSPORT === 'brevo') {
    if (!env.BREVO_API_KEY) throw new Error('BREVO_API_KEY is required for EMAIL_TRANSPORT=brevo');
    return new BrevoEmailAdapter({
      apiKey: env.BREVO_API_KEY,
      fromEmail: env.SMTP_FROM,
      fromName: env.EMAIL_FROM_NAME,
    });
  }
  return new SmtpEmailAdapter(smtpConfigFromEnv(env));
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
