import net from 'node:net';

const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ENTRIES = 10_000;

const parsePositiveInt = (raw, fallback) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

/**
 * Expands a valid IPv6 address into 8 canonical lowercase hex hextets.
 * Returns null if the input is not a valid IPv6 literal.
 */
const expandIpv6Hextets = (ip) => {
  const zoneStripped = ip.split('%')[0].toLowerCase();
  if (net.isIPv6(zoneStripped) === false) return null;

  const halves = zoneStripped.split('::');
  if (halves.length > 2) return null;

  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const out = [];
    for (const token of tokens) {
      if (token.includes('.')) {
        // Embedded IPv4 tail (e.g. ::ffff:192.0.2.128)
        const octets = token.split('.').map((n) => Number.parseInt(n, 10));
        if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
          return null;
        }
        out.push(((octets[0] << 8) | octets[1]).toString(16));
        out.push(((octets[2] << 8) | octets[3]).toString(16));
      } else {
        const val = Number.parseInt(token, 16);
        if (!Number.isInteger(val) || val < 0 || val > 0xffff) return null;
        out.push(val.toString(16));
      }
    }
    return out;
  };

  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;

  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array(missing).fill('0'), ...right];
};

/**
 * Normalizes client IP addresses so:
 * - IPv4-mapped IPv6 addresses (::ffff:1.2.3.4) map cleanly to IPv4 (1.2.3.4)
 * - Global IPv6 addresses collapse to their /64 network prefix so rotating
 *   host bits within a single /64 allocation cannot bypass rate limits.
 */
export const normalizeClientIp = (rawIp) => {
  if (typeof rawIp !== 'string') return 'unknown';
  let candidate = rawIp.trim();
  if (!candidate) return 'unknown';

  // Strip optional brackets around IPv6 literal ([::1])
  if (candidate.startsWith('[') && candidate.includes(']')) {
    candidate = candidate.slice(1, candidate.indexOf(']'));
  }

  // Strip IPv4-mapped IPv6 prefix (::ffff:a.b.c.d)
  const v4MappedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate);
  if (v4MappedMatch && net.isIPv4(v4MappedMatch[1])) {
    return v4MappedMatch[1];
  }

  if (net.isIPv4(candidate)) {
    return candidate;
  }

  const zoneStripped = candidate.split('%')[0].toLowerCase();
  if (zoneStripped === '::1') {
    return '::1';
  }

  const hextets = expandIpv6Hextets(zoneStripped);
  if (hextets) {
    // Handle hex-encoded IPv4-mapped IPv6 (0:0:0:0:0:ffff:xxxx:xxxx)
    if (
      hextets[0] === '0' &&
      hextets[1] === '0' &&
      hextets[2] === '0' &&
      hextets[3] === '0' &&
      hextets[4] === '0' &&
      hextets[5] === 'ffff'
    ) {
      const hi = Number.parseInt(hextets[6], 16);
      const lo = Number.parseInt(hextets[7], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
    return `${hextets.slice(0, 4).join(':')}::/64`;
  }

  return candidate;
};

const getClientIp = (req) => {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return normalizeClientIp(req.ip);
  }
  if (typeof req.socket?.remoteAddress === 'string' && req.socket.remoteAddress) {
    return normalizeClientIp(req.socket.remoteAddress);
  }
  return 'unknown';
};

export const createRateLimiter = ({
  windowMs = DEFAULT_WINDOW_MS,
  maxRequests = 10,
  windowEnvVar = null,
  maxEnvVar = null,
  keyPrefix = 'rl',
  keyGenerator = null,
  skip = null,
  message = 'Too many requests. Please try again later.',
  maxEntries = DEFAULT_MAX_ENTRIES,
} = {}) => {
  const store = new Map();

  const pruneExpired = (now) => {
    for (const [key, entry] of store.entries()) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
  };

  // Periodically clear expired entries without keeping the Node event loop alive
  const cleanupTimer = setInterval(
    () => pruneExpired(Date.now()),
    Math.min(windowMs, 5 * 60 * 1000)
  );
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  const middleware = (req, res, next) => {
    if (typeof skip === 'function' && skip(req)) {
      return next();
    }

    const now = Date.now();
    const activeWindowMs = windowEnvVar
      ? parsePositiveInt(process.env[windowEnvVar], windowMs)
      : windowMs;
    const activeMax = maxEnvVar
      ? parsePositiveInt(process.env[maxEnvVar], maxRequests)
      : maxRequests;

    const generated =
      typeof keyGenerator === 'function' ? keyGenerator(req) : undefined;
    if (generated === false) {
      return next();
    }
    const subject =
      generated !== undefined && generated !== null && generated !== ''
        ? String(generated)
        : getClientIp(req);
    const key = `${keyPrefix}:${subject}`;
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      if (store.size >= maxEntries) {
        pruneExpired(now);
        if (store.size >= maxEntries) {
          // Prefer evicting an unblocked entry first to resist flood-based eviction of blocked keys
          let keyToEvict = null;
          for (const [k, existing] of store.entries()) {
            if (existing.count <= activeMax) {
              keyToEvict = k;
              break;
            }
          }
          if (keyToEvict === null) {
            keyToEvict = store.keys().next().value;
          }
          if (keyToEvict !== undefined && keyToEvict !== null) {
            store.delete(keyToEvict);
          }
        }
      }

      entry = {
        count: 0,
        resetAt: now + activeWindowMs,
      };
      store.set(key, entry);
    }

    entry.count += 1;

    const remaining = Math.max(0, activeMax - entry.count);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((entry.resetAt - now) / 1000)
    );

    const isBlocked = entry.count > activeMax;
    const existingRemainingRaw =
      typeof res.getHeader === 'function'
        ? res.getHeader('RateLimit-Remaining')
        : undefined;
    const existingRemaining =
      existingRemainingRaw !== undefined
        ? Number.parseInt(String(existingRemainingRaw), 10)
        : Number.NaN;

    if (
      isBlocked ||
      !Number.isFinite(existingRemaining) ||
      remaining < existingRemaining
    ) {
      res.setHeader('RateLimit-Limit', String(activeMax));
      res.setHeader('RateLimit-Remaining', String(remaining));
      res.setHeader('RateLimit-Reset', String(retryAfterSeconds));
    }

    if (isBlocked) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        message,
      });
    }

    return next();
  };

  middleware.reset = () => {
    store.clear();
  };

  return middleware;
};

export const loginRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 10,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'LOGIN_RATE_LIMIT_MAX',
  keyPrefix: 'auth-login',
  message: 'Too many login attempts. Please try again later.',
});

// Secondary per-email login throttle resists distributed multi-IP credential stuffing
// while returning the exact same generic message so account existence is never revealed.
export const loginEmailRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 15,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'LOGIN_EMAIL_RATE_LIMIT_MAX',
  keyPrefix: 'auth-login-email',
  keyGenerator: (req) => {
    const rawEmail = req.body && typeof req.body === 'object' ? req.body.email : null;
    if (typeof rawEmail !== 'string') return false;
    const normalized = rawEmail.trim().toLowerCase();
    if (!normalized || normalized.length > 254 || !normalized.includes('@')) {
      return false;
    }
    return `email:${normalized}`;
  },
  message: 'Too many login attempts. Please try again later.',
});

export const registerRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 5,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'REGISTER_RATE_LIMIT_MAX',
  keyPrefix: 'auth-register',
  message: 'Too many registration attempts. Please try again later.',
});

export const passwordChangeRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 10,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'PASSWORD_CHANGE_RATE_LIMIT_MAX',
  keyPrefix: 'auth-password-change',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many password change attempts. Please try again later.',
});

export const logoutAllRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 10,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'LOGOUT_ALL_RATE_LIMIT_MAX',
  keyPrefix: 'auth-logout-all',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many session revocation requests. Please try again later.',
});

export const sessionRefreshRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 30,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'SESSION_REFRESH_RATE_LIMIT_MAX',
  keyPrefix: 'auth-session-refresh',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many session refresh requests. Please try again later.',
});

export const logoutRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 30,
  windowEnvVar: 'AUTH_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'LOGOUT_RATE_LIMIT_MAX',
  keyPrefix: 'auth-logout',
  message: 'Too many logout requests. Please try again later.',
});

export const heavyAnalyticsRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 60,
  windowEnvVar: 'ANALYTICS_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'ANALYTICS_RATE_LIMIT_MAX',
  keyPrefix: 'api-analytics',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many analytics requests. Please slow down and try again shortly.',
});

export const financialMutationRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 60,
  windowEnvVar: 'FINANCIAL_MUTATION_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'FINANCIAL_MUTATION_RATE_LIMIT_MAX',
  keyPrefix: 'api-fin-mutation',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many financial action requests. Please try again shortly.',
});

export const aiQueryRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 60,
  windowEnvVar: 'AI_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'AI_RATE_LIMIT_MAX',
  keyPrefix: 'ai-query',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many AI queries. Please try again in a few minutes.',
});

export const apiRateLimiter = createRateLimiter({
  windowMs: DEFAULT_WINDOW_MS,
  maxRequests: 600,
  windowEnvVar: 'API_RATE_LIMIT_WINDOW_MS',
  maxEnvVar: 'API_RATE_LIMIT_MAX',
  keyPrefix: 'api-global',
  skip: (req) =>
    req.path === '/health' ||
    req.path === '/health/ready' ||
    req.path === '/auth/login' ||
    req.path === '/auth/register',
  message: 'Too many API requests. Please slow down and try again shortly.',
});
