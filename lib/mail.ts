import fs from 'node:fs/promises';
import path from 'node:path';

import nodemailer from 'nodemailer';

import { prisma } from '@/lib/prisma';
import { normalizeEmailTheme, renderEmailShell, type EmailTheme } from '@/lib/email-template';

/** The three options the admin console offers for 「加密方式」. */
export type SmtpEncryption = 'none' | 'ssl' | 'starttls';

export type SmtpConfig = {
  host?: string;
  port: number;
  user?: string;
  pass?: string;
  from?: string;
  siteTitle: string;
  /**
   * Explicit console choice. `undefined` means nobody ever touched the setting,
   * which keeps the historical "infer from the port" behaviour instead of
   * silently switching an existing install to plaintext.
   */
  encryption?: SmtpEncryption;
  /**
   * 「邮件模板风格」(`email_template_theme`)：modern / classic / dark。
   * sendEmail 用它把正文片段套进主题外壳，让真实邮件与后台预览一致。
   * 缺省回落 modern（normalizeEmailTheme 负责），永不为 undefined 之外的脏值。
   */
  emailTemplateTheme: EmailTheme;
};

export type SendEmailResult = { delivered: boolean; spooled?: boolean; path?: string };

/** Git-ignored directory where undelivered mail is retained for support. */
export const MAIL_SPOOL_DIR = process.env.MAIL_SPOOL_DIR
  ? path.resolve(process.env.MAIL_SPOOL_DIR)
  : path.join(process.cwd(), '.mail-spool');

/** SMTP settings come from the admin console first, then the environment. */
export async function readSmtpConfig(): Promise<SmtpConfig> {
  const settings = await prisma.systemSetting.findMany({
    where: {
      key: {
        in: [
          'smtp_host', 'smtp_port', 'smtp_user', 'smtp_pass', 'smtp_from', 'smtp_from_email',
          'smtp_encryption', 'site_title', 'site_name', 'email_template_theme',
        ],
      },
    },
  });

  const config = settings.reduce((acc, curr) => {
    acc[curr.key] = curr.value;
    return acc;
  }, {} as Record<string, string>);

  return {
    host: config.smtp_host || process.env.SMTP_HOST,
    port: parseInt(config.smtp_port || process.env.SMTP_PORT || '465'),
    user: config.smtp_user || process.env.SMTP_USER,
    pass: config.smtp_pass || process.env.SMTP_PASS,
    from: config.smtp_from_email || config.smtp_from || process.env.SMTP_FROM || config.smtp_user || process.env.SMTP_USER,
    siteTitle: config.site_name || config.site_title || '视屿影业',
    encryption: normalizeEncryption(config.smtp_encryption || process.env.SMTP_ENCRYPTION),
    emailTemplateTheme: normalizeEmailTheme(config.email_template_theme),
  };
}

/** Anything the console did not offer is ignored, so a typo cannot pick plaintext. */
function normalizeEncryption(value?: string): SmtpEncryption | undefined {
  const raw = String(value ?? '').trim().toLowerCase();
  return raw === 'none' || raw === 'ssl' || raw === 'starttls' ? raw : undefined;
}

/**
 * Nodemailer reads `secure` for implicit TLS (port 465), `requireTLS` to force
 * STARTTLS, and `ignoreTLS` to refuse an upgrade even when the relay offers one.
 * The console's choice is authoritative once made: 「无」 must really send in the
 * clear (without `ignoreTLS` nodemailer still upgrades opportunistically), and
 * 「STARTTLS」 must hard-fail instead of silently downgrading when the relay does
 * not support it.
 */
export function smtpTransportOptions(config: Pick<SmtpConfig, 'port' | 'encryption'>) {
  const mode = config.encryption ?? (config.port === 465 ? 'ssl' : undefined);
  if (mode === 'ssl') return { secure: true };
  if (mode === 'starttls') return { secure: false, requireTLS: true };
  if (mode === 'none') return { secure: false, ignoreTLS: true };
  // Nobody ever touched the setting: keep nodemailer's opportunistic default.
  return { secure: false };
}

export function isSmtpConfigured(config: SmtpConfig) {
  return Boolean(config.host && config.user && config.pass);
}

/** Spooling is opt-in outside production; a live relay must never be skipped. */
function spoolingAllowed() {
  if (process.env.MAIL_SPOOL === '1') return true;
  return process.env.NODE_ENV !== 'production';
}

/** Retain an undeliverable message so support can still read its code/notice. */
export async function spoolEmail(to: string, subject: string, html: string): Promise<string> {
  await fs.mkdir(MAIL_SPOOL_DIR, { recursive: true });
  const file = path.join(MAIL_SPOOL_DIR, `${Date.now()}-${sanitizeRecipient(to)}.json`);
  await fs.writeFile(
    file,
    JSON.stringify({ to, subject, html, createdAt: new Date().toISOString() }, null, 2),
    'utf8',
  );
  return file;
}

function sanitizeRecipient(value: string) {
  return value.replace(/[^a-zA-Z0-9._@-]/g, '_');
}

/** Newest spooled message for an address; used by local tooling and E2E. */
export async function readLatestSpooledEmail(to: string): Promise<{ subject: string; html: string } | null> {
  const entries = await fs.readdir(MAIL_SPOOL_DIR).catch(() => [] as string[]);
  const suffix = `-${sanitizeRecipient(to)}.json`;
  const matching = entries.filter((name) => name.endsWith(suffix)).sort();
  const last = matching[matching.length - 1];
  if (!last) return null;
  const raw = await fs.readFile(path.join(MAIL_SPOOL_DIR, last), 'utf8');
  return JSON.parse(raw) as { subject: string; html: string };
}

/**
 * Send a message. With no relay configured the mail is spooled locally in
 * development (and only when explicitly allowed in production), otherwise the
 * caller sees a hard error - misconfiguration must never fail silently.
 */
export async function sendEmail(to: string, subject: string, html: string): Promise<SendEmailResult> {
  const config = await readSmtpConfig();

  // 单一收口：所有调用方传的都是 body 片段，这里按所选主题套上外壳，
  // spool 与真实发送共用同一份 themed html —— 预览所见即用户所得。
  // 若调用方已经自带完整外壳（含 <html>/<body>），不重复包裹。
  const themed = /<html[\s>]/i.test(html)
    ? html
    : renderEmailShell(config.emailTemplateTheme, config.siteTitle, html);

  if (!isSmtpConfigured(config)) {
    if (spoolingAllowed()) {
      const file = await spoolEmail(to, subject, themed);
      console.warn(`SMTP configuration missing; message spooled to ${file}`);
      return { delivered: false, spooled: true, path: file };
    }
    console.error('SMTP configuration missing');
    throw new Error('SMTP configuration missing');
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    auth: { user: config.user, pass: config.pass },
    ...smtpTransportOptions(config),
  });

  await transporter.sendMail({
    from: `"${config.siteTitle}" <${config.from}>`,
    to,
    subject,
    html: themed,
  });

  return { delivered: true };
}
