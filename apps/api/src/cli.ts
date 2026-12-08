import { randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import { emailSchema } from '@sisoda/shared';
import { prisma } from './db.ts';
import { twoFactorOff } from './twoFactor.ts';

const usage = 'Kullanım: node dist/cli.js reset-password <e-posta>\n          node dist/cli.js reset-two-factor <e-posta>';

async function findUser(rawEmail: string | undefined) {
  const parsed = emailSchema.safeParse(rawEmail ?? '');
  if (!parsed.success) {
    console.error(`Geçerli bir e-posta adresi gir.\n${usage}`);
    return null;
  }
  const user = await prisma.user.findUnique({ where: { email: parsed.data } });
  if (!user) console.error(`${parsed.data} adresiyle kayıtlı kullanıcı yok.`);
  return user;
}

async function resetPassword(rawEmail: string | undefined): Promise<number> {
  const user = await findUser(rawEmail);
  if (!user) return 1;
  const password = randomBytes(18).toString('base64url');
  const passwordHash = await argon2.hash(password);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: user.id } }),
  ]);
  console.log(`${user.username} (${user.email}) için yeni şifre:\n\n  ${password}\n`);
  console.log('Bu şifre bir daha gösterilmeyecek. Kullanıcının tüm oturumları kapatıldı.');
  return 0;
}

// For when the only admin lost their authenticator and backup codes, so nobody can reset it from the app.
async function resetTwoFactor(rawEmail: string | undefined): Promise<number> {
  const user = await findUser(rawEmail);
  if (!user) return 1;
  await prisma.user.update({ where: { id: user.id }, data: twoFactorOff });
  console.log(`${user.username} (${user.email}) için iki adımlı doğrulama kapatıldı. Artık yalnızca şifresiyle giriş yapar.`);
  return 0;
}

const [command, arg] = process.argv.slice(2);
let exitCode = 1;
try {
  if (command === 'reset-password') exitCode = await resetPassword(arg);
  else if (command === 'reset-two-factor') exitCode = await resetTwoFactor(arg);
  else console.error(usage);
} finally {
  await prisma.$disconnect();
}
process.exit(exitCode);
