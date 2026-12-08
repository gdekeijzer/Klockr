import type { MailTransport, OutgoingEmail } from '@klockr/application';
import nodemailer from 'nodemailer';
import type { WorkerConfig } from './config';

/** SMTP delivery via the operator's own mail server (OPEN_QUESTIONS #13). */
export function smtpTransport(config: WorkerConfig): MailTransport {
  const transporter = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    // Without implicit TLS, never send credentials or login links in clear text.
    requireTLS: !config.SMTP_SECURE,
    ...(config.SMTP_USER
      ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD ?? '' } }
      : {}),
  });
  return {
    async send(email: OutgoingEmail) {
      await transporter.sendMail({
        from: config.MAIL_FROM,
        to: email.to,
        subject: email.subject,
        text: email.text,
      });
    },
  };
}

/**
 * Local development only: write the message to the log instead of sending it. The body may
 * contain a login link, so this must never be enabled on ACC/PRD.
 */
export function logTransport(log: (obj: object, msg: string) => void): MailTransport {
  return {
    send(email: OutgoingEmail) {
      log({ to: email.to, subject: email.subject, body: email.text }, 'e-mail (log transport)');
      return Promise.resolve();
    },
  };
}
