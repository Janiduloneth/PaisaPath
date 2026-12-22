import crypto from 'node:crypto';

export const SESSION_COOKIE_NAME = 'paisapath_token';
export const CSRF_COOKIE_NAME = 'paisapath_csrf';
export const CSRF_HEADER_NAME = 'X-CSRF-Token';
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const VALID_SAME_SITE = new Set(['lax', 'strict', 'none']);
const CSRF_NONCE_PATTERN = /^[a-f0-9]{32}$/;
const CSRF_MAC_PATTERN = /^[a-f0-9]{64}$/;

const normalizeOrigin = (origin) =>
  typeof origin === 'string' ? origin.trim().replace(/\/+$/, '') : '';

/**
 * Parse an incoming RFC 6265 Cookie header into a null-prototype object
 * without third-party dependencies or prototype-pollution risk.
 */
export const parseCookies = (cookieHeader) => {
  const cookies = Object.create(null);
  if (typeof cookieHeader !== 'string' || !cookieHeader.trim()) {
    return cookies;
  }

  const pairs = cookieHeader.split(';');
  for (const rawPair of pairs) {
    const eqIdx = rawPair.indexOf('=');
    if (eqIdx <= 0) continue;

    const name = rawPair.slice(0, eqIdx).trim();
    if (!name || name === '__proto__' || name === 'constructor' || name === 'prototype') {
      continue;
    }

    let val = rawPair.slice(eqIdx + 1).trim();
    if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
      val = val.slice(1, -1);
    }

    try {
      cookies[name] = decodeURIComponent(val);
    } catch {
      cookies[name] = val;
    }
  }

  return cookies;
};

/**
 * Resolve cookie security attributes (`SameSite`, `Secure`) from environment
 * and request transport.
 */
export const resolveCookiePolicy = (req) => {
  const rawSameSite = String(process.env.COOKIE_SAME_SITE || 'lax')
    .trim()
    .toLowerCase();
  const sameSiteKey = VALID_SAME_SITE.has(rawSameSite) ? rawSameSite : 'lax';
  const sameSiteAttr =
    sameSiteKey === 'strict'
      ? 'Strict'
      : sameSiteKey === 'none'
        ? 'None'
        : 'Lax';

  const forwardedProto =
    typeof req?.headers?.['x-forwarded-proto'] === 'string'
      ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
      : '';

  const isProduction = process.env.NODE_ENV === 'production';
  const explicitSecure = process.env.COOKIE_SECURE;
  const secure =
    sameSiteKey === 'none' ||
    explicitSecure === 'true' ||
    (explicitSecure !== 'false' &&
      (isProduction || Boolean(req?.secure) || forwardedProto === 'https'));

  return {
    sameSite: sameSiteAttr,
    secure,
  };
};

/**
 * Serialize a single Set-Cookie header value safely.
 */
export const serializeCookie = (
  name,
  value,
  {
    httpOnly = false,
    secure = false,
    sameSite = 'Lax',
    path = '/',
    maxAge = null,
    expires = null,
  } = {}
) => {
  const segments = [`${name}=${encodeURIComponent(String(value ?? ''))}`];

  if (path) {
    segments.push(`Path=${path}`);
  }
  if (typeof maxAge === 'number' && Number.isFinite(maxAge)) {
    segments.push(`Max-Age=${Math.floor(maxAge)}`);
  }
  if (expires instanceof Date && !Number.isNaN(expires.getTime())) {
    segments.push(`Expires=${expires.toUTCString()}`);
  }
  if (httpOnly) {
    segments.push('HttpOnly');
  }
  if (secure) {
    segments.push('Secure');
  }
  if (sameSite) {
    segments.push(`SameSite=${sameSite}`);
  }

  return segments.join('; ');
};

const appendSetCookies = (res, cookieStrings) => {
  const existing = res.getHeader('Set-Cookie');
  const current = Array.isArray(existing)
    ? existing.map(String)
    : existing
      ? [String(existing)]
      : [];
  res.setHeader('Set-Cookie', [...current, ...cookieStrings]);
};

const computeCsrfMac = (secret, userId, tokenVersion, nonce) =>
  crypto
    .createHmac('sha256', secret)
    .update(`csrf:${String(userId)}:${Number(tokenVersion) || 0}:${nonce}`)
    .digest('hex');

/**
 * Issue a stateless HMAC-SHA256 CSRF token cryptographically bound to
 * the authenticated user's ID and active tokenVersion.
 */
export const generateCsrfToken = (userId, tokenVersion = 0, nonce = null) => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured.');
  }

  const activeNonce =
    typeof nonce === 'string' && CSRF_NONCE_PATTERN.test(nonce)
      ? nonce
      : crypto.randomBytes(16).toString('hex');
  const mac = computeCsrfMac(secret, userId, tokenVersion, activeNonce);
  return `${activeNonce}.${mac}`;
};

const timingSafeEqualAscii = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

/**
 * Verify an HMAC-bound CSRF token for a specific user and tokenVersion.
 */
export const verifyCsrfTokenValue = (tokenValue, userId, tokenVersion = 0) => {
  const secret = process.env.JWT_SECRET;
  if (!secret || typeof tokenValue !== 'string') return false;

  const trimmed = tokenValue.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0) return false;

  const nonce = trimmed.slice(0, dotIdx);
  const providedMac = trimmed.slice(dotIdx + 1);
  if (!CSRF_NONCE_PATTERN.test(nonce) || !CSRF_MAC_PATTERN.test(providedMac)) {
    return false;
  }

  const expectedMac = computeCsrfMac(secret, userId, tokenVersion, nonce);
  return timingSafeEqualAscii(providedMac, expectedMac);
};

/**
 * Attach HttpOnly session cookie + readable CSRF cookie + X-CSRF-Token header.
 */
export const setSessionCookies = (req, res, jwtToken, userId, tokenVersion = 0) => {
  const policy = resolveCookiePolicy(req);
  const csrfToken = generateCsrfToken(userId, tokenVersion);

  const sessionCookie = serializeCookie(SESSION_COOKIE_NAME, jwtToken, {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: '/api',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  const csrfCookie = serializeCookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: '/',
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  appendSetCookies(res, [sessionCookie, csrfCookie]);
  res.setHeader(CSRF_HEADER_NAME, csrfToken);

  return csrfToken;
};

/**
 * Clear session and CSRF cookies on logout or global session revocation.
 */
export const clearSessionCookies = (req, res) => {
  const policy = resolveCookiePolicy(req);
  const epoch = new Date(0);

  const clearSession = serializeCookie(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: '/api',
    maxAge: 0,
    expires: epoch,
  });

  const clearCsrf = serializeCookie(CSRF_COOKIE_NAME, '', {
    httpOnly: false,
    secure: policy.secure,
    sameSite: policy.sameSite,
    path: '/',
    maxAge: 0,
    expires: epoch,
  });

  appendSetCookies(res, [clearSession, clearCsrf]);
};

/**
 * Validate request Origin (or Referer fallback) against allowedOrigins when present.
 * Returns { ok: true } or { ok: false, message, code }.
 */
export const validateRequestOrigin = (req, allowedOrigins = []) => {
  const rawOrigin = req.headers?.origin;
  const rawReferer = req.headers?.referer;

  if (typeof rawOrigin === 'string' && rawOrigin.trim()) {
    const normalized = normalizeOrigin(rawOrigin);
    if (!allowedOrigins.includes(normalized)) {
      return {
        ok: false,
        code: 'CSRF_ORIGIN_DENIED',
        message: 'Cross-origin state-changing request denied.',
      };
    }
    return { ok: true };
  }

  if (typeof rawReferer === 'string' && rawReferer.trim()) {
    try {
      const refererOrigin = normalizeOrigin(new URL(rawReferer).origin);
      if (!allowedOrigins.includes(refererOrigin)) {
        return {
          ok: false,
          code: 'CSRF_ORIGIN_DENIED',
          message: 'Cross-origin state-changing request denied.',
        };
      }
      return { ok: true };
    } catch {
      return {
        ok: false,
        code: 'CSRF_ORIGIN_DENIED',
        message: 'Malformed Referer header on state-changing request.',
      };
    }
  }

  return { ok: true };
};

/**
 * Enforce CSRF protection for state-changing requests authenticated via cookies.
 * Requests authenticated via explicit Authorization: Bearer header are unaffected.
 */
export const verifyCookieRequestCsrf = (
  req,
  user,
  { allowedOrigins = [], cookies = null } = {}
) => {
  const method = String(req.method || 'GET').toUpperCase();
  if (SAFE_HTTP_METHODS.has(method)) {
    return { ok: true };
  }

  const originCheck = validateRequestOrigin(req, allowedOrigins);
  if (!originCheck.ok) {
    return originCheck;
  }

  const rawHeaderToken = req.headers?.['x-csrf-token'];
  if (typeof rawHeaderToken !== 'string' || !rawHeaderToken.trim()) {
    return {
      ok: false,
      code: 'CSRF_TOKEN_MISSING',
      message: 'CSRF token is required for cookie-authenticated state-changing requests.',
    };
  }

  const headerToken = rawHeaderToken.trim();
  const activeVersion = Number(user?.tokenVersion) || 0;
  if (!verifyCsrfTokenValue(headerToken, user?._id, activeVersion)) {
    return {
      ok: false,
      code: 'CSRF_TOKEN_INVALID',
      message: 'Invalid or expired CSRF token.',
    };
  }

  const parsedCookies = cookies || parseCookies(req.headers?.cookie);
  const csrfCookieVal = parsedCookies[CSRF_COOKIE_NAME];
  if (
    typeof csrfCookieVal === 'string' &&
    csrfCookieVal.length > 0 &&
    !timingSafeEqualAscii(csrfCookieVal, headerToken)
  ) {
    return {
      ok: false,
      code: 'CSRF_TOKEN_MISMATCH',
      message: 'CSRF token does not match active session cookie.',
    };
  }

  return { ok: true };
};
