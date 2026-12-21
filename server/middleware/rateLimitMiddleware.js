const DEFAULT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const DEFAULT_MAX_ENTRIES = 10_000;

const parsePositiveInt = (raw, fallback) => {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const getClientIp = (req) => {
  if (typeof req.ip === 'string' && req.ip.trim()) {
    return req.ip.trim();
  }
  if (typeof req.socket?.remoteAddress === 'string' && req.socket.remoteAddress) {
    return req.socket.remoteAddress;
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

    const subject =
      typeof keyGenerator === 'function'
        ? String(keyGenerator(req) || getClientIp(req))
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

    res.setHeader('RateLimit-Limit', String(activeMax));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(retryAfterSeconds));

    if (entry.count > activeMax) {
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
  keyPrefix: 'auth-password-change',
  keyGenerator: (req) => (req.user?._id ? `user:${req.user._id}` : null),
  message: 'Too many password change attempts. Please try again later.',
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
