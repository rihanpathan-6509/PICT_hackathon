import jwt from 'jsonwebtoken';
import bcrypt from 'bcrypt';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import db from '../models/index.js';
import { check, hash, id, pick } from '../core/utils.js';
import { transaction } from '../db/connect.js';
import { login } from '../validators/public.js';
const accessMs = 900000,
  refreshMs = 7 * 86400000;
const claims = { issuer: 'epiwatch', audience: 'epiwatch-web' };
const dto = (u, csrf_token) => ({
  ...pick(u, 'user_id role district_ids facility_ids'),
  email: u.email_normalized,
  csrf_token,
});
export function authentication({ origin, allowedOrigins, secure, secret }) {
  const permitted = new Set([origin, ...(allowedOrigins || [])]);
  const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
  const csrf = (sid) =>
    createHmac('sha256', secret)
      .update('csrf:' + sid)
      .digest('hex');
  function verifyMutation(req, sid) {
    check(permitted.has(req.get('origin')), 403, 'Origin required');
    const token = Buffer.from(req.get('x-csrf-token') || '');
    check(
      token.length === 64 && timingSafeEqual(token, Buffer.from(csrf(sid))),
      403,
      'Invalid CSRF token',
    );
  }
  async function userFor(user_id) {
    return check(await db.users.findOne({ user_id, active: true }).lean(), 401, 'Inactive session');
  }
  async function authorize(req, res, next) {
    let payload;
    try {
      payload = jwt.verify(req.cookies.access, secret, { ...claims, algorithms: ['HS256'] });
    } catch {
      check(false, 401, 'Access token required');
    }
    const { sid, sub } = payload;
    check(
      await db.sessions.exists({
        session_id: sid,
        user_id: sub,
        revoked_at: null,
        expires_at: { $gt: new Date() },
      }),
      401,
      'Session expired',
    );
    if (req.method === 'POST') verifyMutation(req, sid);
    req.user = await userFor(sub);
    req.identity = dto(req.user, csrf(sid));
    next();
  }
  async function issue(res, user, previous) {
    const sid = id('session'),
      refresh = sid + '.' + randomBytes(32).toString('hex');
    await transaction(async () => {
      if (previous) await revoke(previous);
      await db.sessions.create({
        user_id: user.user_id,
        session_id: sid,
        token_hash: hash(refresh),
        expires_at: new Date(Date.now() + refreshMs),
      });
    });
    const access = jwt.sign({ sid, sub: user.user_id }, secret, {
      ...claims,
      algorithm: 'HS256',
      expiresIn: accessMs / 1000,
    });
    res.cookie('access', access, { ...cookie, maxAge: accessMs });
    res.cookie('refresh', refresh, { ...cookie, maxAge: refreshMs });
    return dto(user, csrf(sid));
  }
  async function revoke(token_hash) {
    const result = await db.sessions.updateOne(
      { token_hash, revoked_at: null, expires_at: { $gt: new Date() } },
      { $set: { revoked_at: new Date() } },
    );
    check(result.modifiedCount === 1, 401, 'Invalid refresh session');
  }
  async function signIn(req, res) {
    check(!req.get('origin') || req.get('origin') === origin, 403, 'Origin denied');
    const { email, password } = login.parse(req.body);
    const user = await db.users
      .findOne({ email_normalized: email.toLowerCase(), active: true })
      .select('+password_hash')
      .lean();
    const valid = user
      ? await bcrypt.compare(password, user.password_hash)
      : await bcrypt.hash(password, 12).then(() => false);
    check(valid, 401, 'Invalid credentials');
    return issue(res, user);
  }
  async function updateSession(req, res, action) {
    const token_hash = hash(check(req.cookies.refresh, 401, 'Refresh token required'));
    const session = check(
      await db.sessions
        .findOne({ token_hash, revoked_at: null, expires_at: { $gt: new Date() } })
        .lean(),
      401,
      'Invalid refresh session',
    );
    verifyMutation(req, session.session_id);
    if (action === 'logout') {
      await revoke(token_hash);
      for (const name of ['access', 'refresh']) res.clearCookie(name, cookie);
      return { status: 'ok' };
    }
    return issue(res, await userFor(session.user_id), token_hash);
  }
  return { authorize, signIn, updateSession };
}
