import { createHmac } from 'node:crypto';

export function accountPassword(secret, email) {
  if (!secret || !email?.endsWith('@demo.invalid')) throw Error('Provide a demo account email');
  return createHmac('sha256', secret).update(email).digest('base64url').slice(0,32);
}
