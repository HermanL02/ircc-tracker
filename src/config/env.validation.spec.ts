import { envSchema } from './env.validation.js';

const base = { DATABASE_URL: 'postgres://u:p@localhost:5432/db', API_KEYS: 'k'.repeat(32) };

describe('PR portal environment', () => {
  it('is off by default, with an hourly schedule ready', () => {
    const env = envSchema.parse(base);
    expect(env.PR_PORTAL_EMAIL).toBe('');
    expect(env.PR_PORTAL_PASSWORD).toBe('');
    expect(env.PR_PORTAL_NOTIFY_TO).toBe('');
    expect(env.PR_PORTAL_CRON).toBe('7 * * * *');
  });

  it('accepts an email with a password', () => {
    expect(envSchema.safeParse({ ...base, PR_PORTAL_EMAIL: 'someone@example.com', PR_PORTAL_PASSWORD: 'pw' }).success).toBe(true);
  });

  it('requires the password once the email is set', () => {
    const result = envSchema.safeParse({ ...base, PR_PORTAL_EMAIL: 'someone@example.com' });
    expect(result.success).toBe(false);
    expect(result.error!.issues.map((i) => i.path.join('.'))).toEqual(['PR_PORTAL_PASSWORD']);
  });

  it('rejects something that is not an email address', () => {
    const result = envSchema.safeParse({ ...base, PR_PORTAL_EMAIL: 'not-an-email', PR_PORTAL_PASSWORD: 'pw' });
    expect(result.error!.issues.map((i) => i.path.join('.'))).toEqual(['PR_PORTAL_EMAIL']);
  });
});
