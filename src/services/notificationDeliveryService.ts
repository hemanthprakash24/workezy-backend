import nodemailer from 'nodemailer';
import { getTargetEnvironment } from '../config/secrets.js';

export class DeliveryProviderError extends Error {
  public statusCode: number;
  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'DeliveryProviderError';
    this.statusCode = statusCode;
  }
}

export interface DeliveryResult {
  delivered: boolean;
  provider: 'resend' | 'sendgrid' | 'webhook' | 'smtp' | 'sms_webhook' | 'staging_sandbox' | 'dev_noop';
}

export class NotificationDeliveryService {
  private static isStagingRecipientAllowed(email?: string): boolean {
    const allowlistRaw = process.env.STAGING_EMAIL_ALLOWLIST?.trim();
    if (!allowlistRaw || !email) return false;
    const normalized = email.trim().toLowerCase();
    const entries = allowlistRaw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    return entries.some((entry) => (entry.startsWith('@') ? normalized.endsWith(entry) : normalized === entry));
  }

  /**
   * General transactional email sender reusing Workezzy's configured provider
   * (Resend, SendGrid, Email Webhook, or SMTP) with staging/sandbox isolation.
   */
  static async sendEmail(params: {
    to: string;
    subject: string;
    text: string;
    html?: string;
    purpose?: string;
  }): Promise<DeliveryResult> {
    const { to, subject, text, html, purpose = 'transactional' } = params;
    const env = getTargetEnvironment();
    const isProduction = env === 'production';
    const isStaging = env === 'staging';

    if (isStaging) {
      if (process.env.EMAIL_SANDBOX_MODE === 'true') {
        return { delivered: true, provider: 'staging_sandbox' };
      }
      if (!this.isStagingRecipientAllowed(to)) {
        throw new DeliveryProviderError(
          'Staging delivery blocked: recipient is not in STAGING_EMAIL_ALLOWLIST.',
          403
        );
      }
    }

    const fromAddress =
      process.env.EMAIL_FROM?.trim() ||
      process.env.SMTP_USER?.trim() ||
      'Workezzy Notifications <no-reply@workezzy.co.in>';
    const finalSubject = isStaging ? `[STAGING] ${subject}` : subject;

    const resendKey = process.env.RESEND_API_KEY?.trim();
    const sendgridKey = process.env.SENDGRID_API_KEY?.trim();
    const emailWebhook = process.env.EMAIL_WEBHOOK_URL?.trim();
    const smtpHost = process.env.SMTP_HOST?.trim();
    const smtpUser = process.env.SMTP_USER?.trim();
    const smtpPass = process.env.SMTP_PASS?.trim();

    if (resendKey) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromAddress,
          to: [to],
          subject: finalSubject,
          text,
          ...(html ? { html } : {}),
        }),
      });
      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        throw new DeliveryProviderError(`Email delivery provider (Resend) rejected the request: ${errBody.slice(0, 150)}`);
      }
      return { delivered: true, provider: 'resend' };
    }

    if (sendgridKey) {
      const content = [{ type: 'text/plain', value: text }];
      if (html) content.push({ type: 'text/html', value: html });
      const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${sendgridKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: {
            email: fromAddress.includes('<')
              ? fromAddress.match(/<([^>]+)>/)?.[1] || 'no-reply@workezzy.co.in'
              : fromAddress,
          },
          subject: finalSubject,
          content,
        }),
      });
      if (!res.ok) {
        throw new DeliveryProviderError('Email delivery provider (SendGrid) rejected the request.');
      }
      return { delivered: true, provider: 'sendgrid' };
    }

    if (emailWebhook) {
      const res = await fetch(emailWebhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to, subject: finalSubject, text, html, purpose }),
      });
      if (!res.ok) {
        throw new DeliveryProviderError('Email webhook delivery provider failed.');
      }
      return { delivered: true, provider: 'webhook' };
    }

    if (smtpHost && smtpUser && smtpPass) {
      const smtpPort = Number(process.env.SMTP_PORT || 465);
      const smtpSecure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : smtpPort === 465;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: { user: smtpUser, pass: smtpPass },
        connectionTimeout: 10_000,
        greetingTimeout: 10_000,
        socketTimeout: 15_000,
      });
      try {
        await transporter.sendMail({
          from: fromAddress,
          to,
          subject: finalSubject,
          text,
          ...(html ? { html } : {}),
        });
      } catch (smtpErr: any) {
        console.error('[Delivery] SMTP send failed:', smtpErr?.message);
        throw new DeliveryProviderError('Email delivery provider (SMTP) rejected the request.');
      }
      return { delivered: true, provider: 'smtp' };
    }

    if (isProduction) {
      throw new DeliveryProviderError(
        'No email delivery provider (RESEND_API_KEY, SENDGRID_API_KEY, EMAIL_WEBHOOK_URL, or SMTP_HOST/SMTP_USER/SMTP_PASS) is configured for production.'
      );
    }

    return { delivered: true, provider: 'dev_noop' };
  }

  /**
   * Sends a verification or password-reset OTP to the recipient via configured production provider.
   * Never logs OTP values in production. Fails safely with DeliveryProviderError when unavailable.
   */
  static async sendOtp(params: {
    email?: string;
    phone?: string;
    code: string;
    purpose: 'login' | 'password_reset' | 'mfa';
    expiresMinutes?: number;
  }): Promise<DeliveryResult> {
    const { email, phone, code, purpose, expiresMinutes = 10 } = params;
    const env = getTargetEnvironment();
    const isProduction = env === 'production';
    const isStaging = env === 'staging';

    if (isStaging) {
      if (process.env.EMAIL_SANDBOX_MODE === 'true') {
        return { delivered: true, provider: 'staging_sandbox' };
      }
      if (email && !this.isStagingRecipientAllowed(email)) {
        throw new DeliveryProviderError(
          'Staging delivery blocked: recipient is not in STAGING_EMAIL_ALLOWLIST.',
          403
        );
      }
    }

    const fromAddress = process.env.EMAIL_FROM?.trim() || process.env.SMTP_USER?.trim() || 'Workezzy <noreply@mail.workezzy.co.in>';
    const baseSubject =
      purpose === 'password_reset'
        ? 'Workezzy Password Reset Verification Code'
        : purpose === 'mfa'
        ? 'Workezzy Admin MFA Verification Code'
        : 'Workezzy One-Time Sign-In Code';
    const subject = isStaging ? `[STAGING] ${baseSubject}` : baseSubject;
    const textBody =
      purpose === 'password_reset'
        ? `Your Workezzy password reset verification code is ${code}. It expires in ${expiresMinutes} minutes. Never share this code with anyone. If you did not request this, ignore this email.`
        : `Your Workezzy verification code is ${code}. It expires in ${expiresMinutes} minutes. Do not share this code with anyone.`;
    const htmlBody = `
<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:24px;background:#0f172a;font-family:Arial,Helvetica,sans-serif;color:#e2e8f0;">
  <div style="max-width:480px;margin:0 auto;background:#020617;border:1px solid #1e293b;border-radius:16px;padding:28px;">
    <div style="font-size:18px;font-weight:700;color:#ffffff;margin-bottom:8px;">Workezzy Security</div>
    <p style="margin:0 0 16px;font-size:14px;color:#cbd5e1;">
      ${purpose === 'password_reset' ? 'Use the verification code below to verify your email and reset your password:' : 'Use the one-time verification code below to continue:'}
    </p>
    <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;padding:18px;text-align:center;margin:16px 0;">
      <span style="font-family:monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#2dd4bf;">${code}</span>
    </div>
    <p style="margin:0 0 12px;font-size:13px;color:#94a3b8;">
      This code expires in <strong>${expiresMinutes} minutes</strong>.
    </p>
    <p style="margin:0 0 12px;font-size:12px;color:#fbbf24;">
      Security warning: Workezzy will never ask for this code over phone or chat. Do not share this OTP with anyone.
    </p>
    <p style="margin:0;font-size:12px;color:#64748b;">
      If you did not request this verification, you can safely ignore this email or contact support.
    </p>
  </div>
</body>
</html>`.trim();

    if (email) {
      const resendKey = process.env.RESEND_API_KEY?.trim();
      const sendgridKey = process.env.SENDGRID_API_KEY?.trim();
      const emailWebhook = process.env.EMAIL_WEBHOOK_URL?.trim();
      const smtpHost = process.env.SMTP_HOST?.trim();
      const smtpUser = process.env.SMTP_USER?.trim();
      const smtpPass = process.env.SMTP_PASS?.trim();

      if (resendKey) {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${resendKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: fromAddress,
            to: [email],
            subject,
            text: textBody,
            html: htmlBody,
          }),
        });
        if (!res.ok) {
          throw new DeliveryProviderError('Email delivery provider (Resend) rejected the request.');
        }
        return { delivered: true, provider: 'resend' };
      }

      if (sendgridKey) {
        const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${sendgridKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            personalizations: [{ to: [{ email }] }],
            from: { email: fromAddress.includes('<') ? fromAddress.match(/<([^>]+)>/)?.[1] || 'no-reply@workezzy.com' : fromAddress },
            subject,
            content: [{ type: 'text/plain', value: textBody }],
          }),
        });
        if (!res.ok) {
          throw new DeliveryProviderError('Email delivery provider (SendGrid) rejected the request.');
        }
        return { delivered: true, provider: 'sendgrid' };
      }

      if (emailWebhook) {
        const res = await fetch(emailWebhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ to: email, subject, text: textBody, purpose }),
        });
        if (!res.ok) {
          throw new DeliveryProviderError('Email webhook delivery provider failed.');
        }
        return { delivered: true, provider: 'webhook' };
      }

      if (smtpHost && smtpUser && smtpPass) {
        const smtpPort = Number(process.env.SMTP_PORT || 465);
        const smtpSecure = process.env.SMTP_SECURE
          ? process.env.SMTP_SECURE === 'true'
          : smtpPort === 465;
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpSecure,
          auth: { user: smtpUser, pass: smtpPass },
          connectionTimeout: 10_000,
          greetingTimeout: 10_000,
          socketTimeout: 15_000,
        });
        try {
          await transporter.sendMail({
            from: fromAddress,
            to: email,
            subject,
            text: textBody,
          });
        } catch (smtpErr: any) {
          console.error('[Delivery] SMTP send failed:', smtpErr?.message);
          throw new DeliveryProviderError('Email delivery provider (SMTP) rejected the request.');
        }
        return { delivered: true, provider: 'smtp' };
      }
    }

    if (phone && process.env.SMS_WEBHOOK_URL?.trim()) {
      const res = await fetch(process.env.SMS_WEBHOOK_URL.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: phone, message: textBody, purpose }),
      });
      if (!res.ok) {
        throw new DeliveryProviderError('SMS delivery provider failed.');
      }
      return { delivered: true, provider: 'sms_webhook' };
    }

    if (isProduction) {
      throw new DeliveryProviderError(
        'No OTP delivery provider (RESEND_API_KEY, SENDGRID_API_KEY, EMAIL_WEBHOOK_URL, SMTP_HOST/SMTP_USER/SMTP_PASS, or SMS_WEBHOOK_URL) is configured for production.'
      );
    }

    // Non-production local/test fallback: never runs in NODE_ENV=production
    return { delivered: true, provider: 'dev_noop' };
  }
}
