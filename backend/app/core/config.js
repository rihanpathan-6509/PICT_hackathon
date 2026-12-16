import { z } from 'zod';
export function config(env = process.env) {
  const origin = z.url({ protocol: /^https?$/ }).parse(env.APP_ORIGIN);
  const secure = env.NODE_ENV === 'production' || origin.startsWith('https:');
  if (new URL(origin).origin !== origin || (secure && !origin.startsWith('https:')))
    throw Error('Check APP_ORIGIN and HTTPS');
  const mlUrl = env.ML_URL ? z.url({ protocol: /^https?$/ }).parse(env.ML_URL) : null;
  return {
    origin,
    secure,
    mlUrl,
    token: mlUrl ? z.string().min(24).parse(env.ML_TOKEN) : null,
    timeout: z.coerce
      .number()
      .int()
      .min(100)
      .max(120000)
      .parse(env.ML_TIMEOUT_MS || 15000),
    secret: z.string().min(32).parse(env.JWT_SECRET),
    port: z.coerce
      .number()
      .int()
      .positive()
      .parse(env.PORT || 4000),
  };
}
