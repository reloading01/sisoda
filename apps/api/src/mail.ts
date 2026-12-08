import { resolveMx } from 'node:dns/promises';
import { createTransport } from 'nodemailer';
import { env } from './env.ts';
import { ApiError } from './errors.ts';
import type { Language } from './i18n.ts';

export const mailEnabled = env.SMTP_HOST !== '';

// Refuses only when DNS says the domain takes no mail (no MX, or a null MX); a lookup that fails
// for other reasons lets the address through, and verification still has the last word.
export async function requireMailDomain(email: string) {
  if (!mailEnabled || !env.EMAIL_DOMAIN_CHECK) return;
  let takesMail: boolean;
  try {
    const records = await resolveMx(email.slice(email.lastIndexOf('@') + 1));
    takesMail = records.some((r) => r.exchange !== '' && r.exchange !== '.');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    takesMail = code !== 'ENOTFOUND' && code !== 'ENODATA';
  }
  if (!takesMail) {
    throw new ApiError(400, 'VALIDATION', 'Gönderilen bilgiler geçersiz.', { email: 'Bu adrese e-posta gönderilemiyor. Adresi kontrol et.' });
  }
}

const transport = mailEnabled
  ? createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    })
  : null;

export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

const notRequested: Record<Language, string> = {
  tr: 'Bu isteği sen yapmadıysan bu e-postayı yok sayabilirsin.',
  en: "If you didn't ask for this, you can ignore this email.",
};

const linkFallback: Record<Language, string> = {
  tr: 'Bağlantı çalışmazsa bu adresi tarayıcına yapıştır:',
  en: "If the link doesn't work, paste this address into your browser:",
};

async function send(
  to: string,
  subject: string,
  lines: string[],
  link: { url: string; label: string },
  language: Language,
  footer = notRequested[language],
) {
  if (!transport) throw new Error('mail is not configured');
  const text = [...lines, '', `${link.label}: ${link.url}`, '', footer].join('\n');
  const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.5;color:#1d2330">
${lines.map((line) => `<p>${escapeHtml(line)}</p>`).join('\n')}
<p><a href="${escapeHtml(link.url)}" style="color:#b0602f">${escapeHtml(link.label)}</a></p>
<p style="color:#6b7280;font-size:13px">${linkFallback[language]}<br>${escapeHtml(link.url)}</p>
<p style="color:#6b7280;font-size:13px">${escapeHtml(footer)}</p>
</div>`;
  await transport.sendMail({ from: env.SMTP_FROM, to, subject, text, html });
}

export function sendVerificationMail(to: string, username: string, token: string, language: Language) {
  const url = `${env.PUBLIC_URL}/verify-email?token=${token}`;
  if (language === 'en') {
    return send(
      to,
      'Sisoda: verify your email address',
      [`Hi ${username},`, 'Verify your email address to start using your Sisoda account. The link is valid for 24 hours.'],
      { url, label: 'Verify my email address' },
      language,
    );
  }
  return send(
    to,
    'Sisoda: e-posta adresini doğrula',
    [`Merhaba ${username},`, 'Sisoda hesabını kullanmaya başlamak için e-posta adresini doğrula. Bağlantı 24 saat geçerli.'],
    { url, label: 'E-posta adresimi doğrula' },
    language,
  );
}

export function sendPasswordResetMail(to: string, username: string, token: string, language: Language) {
  const url = `${env.PUBLIC_URL}/reset-password?token=${token}`;
  if (language === 'en') {
    return send(
      to,
      'Sisoda: password reset',
      [`Hi ${username},`, 'Use the link below to reset your password. The link is valid for 1 hour and works only once.'],
      { url, label: 'Set a new password' },
      language,
    );
  }
  return send(
    to,
    'Sisoda: şifre sıfırlama',
    [`Merhaba ${username},`, 'Şifreni sıfırlamak için aşağıdaki bağlantıyı kullan. Bağlantı 1 saat geçerli ve yalnızca bir kez kullanılabilir.'],
    { url, label: 'Yeni şifre belirle' },
    language,
  );
}

// Locative suffix for a clock time as it is read aloud ("05:40'ta", "21:00'de", "09:30'da").
function timeSuffix(hours: number, minutes: number) {
  const units = ['da', 'de', 'de', 'te', 'te', 'te', 'da', 'de', 'de', 'da'];
  const tens = ['da', 'da', 'de', 'da', 'ta', 'de'];
  const spoken = minutes === 0 ? hours : minutes;
  return spoken % 10 !== 0 ? units[spoken % 10] : tens[Math.floor(spoken / 10)];
}

export function sendEventReminderMail(to: string, username: string, event: { title: string; startsAt: Date }, serverName: string) {
  const time = event.startsAt.toLocaleTimeString('tr-TR', { timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit' });
  const [hours, minutes] = time.split(':').map(Number);
  return send(
    to,
    `Sisoda: ${event.title} birazdan başlıyor`,
    [
      `Merhaba ${username},`,
      `Katılacağını söylediğin "${event.title}" etkinliği (${serverName}) saat ${time}'${timeSuffix(hours ?? 0, minutes ?? 0)} başlıyor.`,
    ],
    { url: `${env.PUBLIC_URL}/app`, label: "Sisoda'yı aç" },
    'tr',
    'Bu e-postayı etkinliğe katılacağını işaretlediğin için aldın.',
  );
}

export function sendEmailChangeMail(to: string, username: string, token: string, language: Language) {
  const url = `${env.PUBLIC_URL}/confirm-email?token=${token}`;
  if (language === 'en') {
    return send(
      to,
      'Sisoda: confirm your new email address',
      [`Hi ${username},`, 'Confirm this address to make it the email of your Sisoda account. The link is valid for 24 hours.'],
      { url, label: 'Confirm my new address' },
      language,
    );
  }
  return send(
    to,
    'Sisoda: yeni e-posta adresini onayla',
    [`Merhaba ${username},`, 'Bu adresi Sisoda hesabının e-postası yapmak için onayla. Bağlantı 24 saat geçerli.'],
    { url, label: 'Yeni adresimi onayla' },
    language,
  );
}

const securityFooter: Record<Language, string> = {
  tr: 'Bu e-postayı hesabının güvenliği için aldın.',
  en: 'You got this email to keep your account safe.',
};

export function sendEmailChangeNotice(to: string, username: string, newEmail: string, language: Language) {
  const url = `${env.PUBLIC_URL}/app/settings/devices`;
  if (language === 'en') {
    return send(
      to,
      'Sisoda: email change requested',
      [
        `Hi ${username},`,
        `Someone asked to change your account's email to ${newEmail}. It changes only after the link sent to that address is followed.`,
        "If this wasn't you, change your password and log out of your other devices.",
      ],
      { url, label: 'Review my devices' },
      language,
      securityFooter.en,
    );
  }
  return send(
    to,
    'Sisoda: e-posta değişikliği istendi',
    [
      `Merhaba ${username},`,
      `Hesabının e-posta adresini ${newEmail} olarak değiştirme isteği geldi. Değişiklik ancak o adrese giden bağlantı açılınca geçerli olur.`,
      'Bunu sen yapmadıysan şifreni değiştir ve diğer cihazlardan çıkış yap.',
    ],
    { url, label: 'Cihazlarımı gör' },
    language,
    securityFooter.tr,
  );
}

const clientNames: Record<Language, Record<string, string>> = {
  tr: { web: 'Tarayıcı', desktop: 'Masaüstü uygulaması', android: 'Android uygulaması', ios: 'iOS uygulaması' },
  en: { web: 'Browser', desktop: 'Desktop app', android: 'Android app', ios: 'iOS app' },
};

export function sendNewLoginMail(
  to: string,
  username: string,
  device: { client: string; browser: string | null; os: string | null },
  at: Date,
  language: Language,
) {
  const url = `${env.PUBLIC_URL}/app/settings/devices`;
  const app = device.client === 'web' ? device.browser : clientNames[language][device.client];
  const name = [app ?? clientNames[language].web, device.os].filter(Boolean).join(', ');
  if (language === 'en') {
    const time = at.toLocaleString('en-GB', { timeZone: 'UTC', dateStyle: 'long', timeStyle: 'short' });
    return send(
      to,
      'Sisoda: new login to your account',
      [`Hi ${username},`, `Your account was just signed in to from a new device: ${name}, ${time} UTC.`, "If this wasn't you, change your password and log that device out."],
      { url, label: 'Review my devices' },
      language,
      securityFooter.en,
    );
  }
  const time = at.toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'long', timeStyle: 'short' });
  return send(
    to,
    'Sisoda: hesabına yeni bir cihazdan giriş yapıldı',
    [`Merhaba ${username},`, `Hesabına yeni bir cihazdan giriş yapıldı: ${name}, ${time} (Türkiye saati).`, 'Bu sen değilsen şifreni değiştir ve o cihazdan çıkış yap.'],
    { url, label: 'Cihazlarımı gör' },
    language,
    securityFooter.tr,
  );
}

// Only a link: the reported content stays inside Sisoda, behind the admin login.
export function sendReportMail(to: string, username: string, childSafety: boolean) {
  return send(
    to,
    childSafety ? 'Sisoda: yeni çocuk güvenliği şikayeti' : 'Sisoda: yeni şikayet',
    [
      `Merhaba ${username},`,
      `${childSafety ? 'Çocuk güvenliğiyle ilgili yeni bir şikayet' : 'Yeni bir şikayet'} geldi. Şikayetlere 24 saat içinde bakılması gerekiyor; ayrıntılar yönetici şikayet listesinde.`,
    ],
    { url: `${env.PUBLIC_URL}/app/settings/reports`, label: 'Şikayetleri aç' },
    'tr',
    'Bu e-postayı Sisoda yöneticisi olduğun için aldın.',
  );
}

export function sendServerExportReadyMail(to: string, username: string, serverName: string, url: string) {
  return send(
    to,
    `Sisoda: ${serverName} dışa aktarımı hazır`,
    [`Merhaba ${username},`, `"${serverName}" sunucusunun dışa aktarımı hazır. Dosya 7 gün boyunca indirilebilir, sonra silinir.`],
    { url, label: 'Dışa aktarımı aç' },
    'tr',
    'Bu e-postayı sunucunun dışa aktarımını istediğin için aldın.',
  );
}
