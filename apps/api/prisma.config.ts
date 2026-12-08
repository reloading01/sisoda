import { defineConfig } from 'prisma/config';

// Plain process.env instead of env(): `prisma generate` runs at build time without a database URL.
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: { url: process.env.DATABASE_URL },
});
