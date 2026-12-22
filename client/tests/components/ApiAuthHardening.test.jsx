import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  COOKIE_SESSION_MARKER,
  getTransactions,
  getToken,
  getCsrfToken,
  logout,
  refreshSession,
  addMoneyToSavingsGoal,
  changeUserPassword,
  loginUser,
  payBill,
} from '../../src/api/api'

describe('Client API 401 Session Revocation, Timeout & Atomic Deposit Hardening', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.fetch = originalFetch
    localStorage.clear()
    sessionStorage.clear()
  })

  it('revokes localStorage token and dispatches paisaPath:unauthorized on non-JSON 401 proxy responses', async () => {
    localStorage.setItem('paisaPathToken', 'test-only-token')
    localStorage.setItem('paisaPathUser', JSON.stringify({ name: 'Alice' }))

    let unauthorizedEvents = 0
    const handler = () => {
      unauthorizedEvents += 1
    }
    window.addEventListener('paisaPath:unauthorized', handler)

    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 401,
      ok: false,
      json: () => Promise.reject(new SyntaxError('Unexpected token < in JSON')),
    })

    try {
      await expect(getTransactions()).rejects.toThrow(/session has expired/i)
      expect(getToken()).toBeNull()
      expect(unauthorizedEvents).toBe(1)
    } finally {
      window.removeEventListener('paisaPath:unauthorized', handler)
    }
  })

  it('aborts stalled requests after the bounded AbortController timeout', async () => {
    vi.useFakeTimers()
    localStorage.setItem('paisaPathToken', 'test-only-token')

    globalThis.fetch = vi.fn().mockImplementation((_url, opts) => {
      return new Promise((_resolve, reject) => {
        opts.signal.addEventListener('abort', () => {
          const err = new Error('The operation was aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    })

    const promise = getTransactions()
    const assertion = expect(promise).rejects.toThrow(/timed out/i)
    await vi.advanceTimersByTimeAsync(21_000)
    await assertion
  })

  it('calls the atomic savings goal add-money endpoint with URL-encoded ID', async () => {
    localStorage.setItem('paisaPathToken', 'test-only-token')

    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      json: async () => ({
        success: true,
        goal: { _id: 'goal-1', savedAmount: 1500 },
      }),
    })

    const updated = await addMoneyToSavingsGoal('goal/1', 500)
    expect(updated.savedAmount).toBe(1500)
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining('/api/savings-goals/goal%2F1/add-money'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ amount: 500 }),
      })
    )
  })

  it('preserves JWT and does not dispatch unauthorized event on INVALID_CURRENT_PASSWORD 401', async () => {
    localStorage.setItem('paisaPathToken', 'valid-active-token')
    localStorage.setItem('paisaPathUser', JSON.stringify({ name: 'Alice' }))

    let unauthorizedEvents = 0
    const handler = () => {
      unauthorizedEvents += 1
    }
    window.addEventListener('paisaPath:unauthorized', handler)

    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 401,
      ok: false,
      json: async () => ({
        success: false,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      }),
    })

    try {
      await expect(
        changeUserPassword({
          currentPassword: 'WrongPassword1',
          newPassword: 'NewPassword2',
        })
      ).rejects.toThrow('Current password is incorrect.')
      expect(getToken()).toBe('valid-active-token')
      expect(unauthorizedEvents).toBe(0)
    } finally {
      window.removeEventListener('paisaPath:unauthorized', handler)
    }
  })

  it('revokes JWT and dispatches unauthorized event on genuine revoked-session JSON 401', async () => {
    localStorage.setItem('paisaPathToken', 'revoked-token')
    localStorage.setItem('paisaPathUser', JSON.stringify({ name: 'Alice' }))

    let unauthorizedEvents = 0
    const handler = () => {
      unauthorizedEvents += 1
    }
    window.addEventListener('paisaPath:unauthorized', handler)

    globalThis.fetch = vi.fn().mockResolvedValue({
      status: 401,
      ok: false,
      json: async () => ({
        success: false,
        message: 'Session has been revoked. Please login again.',
      }),
    })

    try {
      await expect(getTransactions()).rejects.toThrow(/session has expired/i)
      expect(getToken()).toBeNull()
      expect(unauthorizedEvents).toBe(1)
    } finally {
      window.removeEventListener('paisaPath:unauthorized', handler)
    }
  })

  it('preserves HTTP status, duplicate, and Retry-After metadata and never revokes session on public login 401', async () => {
    localStorage.setItem('paisaPathToken', 'stale-token')

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      status: 401,
      ok: false,
      headers: new Headers(),
      json: async () => ({
        success: false,
        message: 'Invalid email or password.',
      }),
    })

    await expect(
      loginUser({ email: 'alice@example.com', password: 'WrongPassword1!' })
    ).rejects.toMatchObject({
      message: 'Invalid email or password.',
      status: 401,
    })
    expect(getToken()).toBe('stale-token')

    globalThis.fetch = vi.fn().mockResolvedValueOnce({
      status: 409,
      ok: false,
      headers: new Headers({ 'Retry-After': '30' }),
      json: async () => ({
        success: false,
        duplicate: true,
        message: 'This billing cycle has already been updated.',
      }),
    })

    await expect(
      payBill('bill-1', true, { expectedDueDate: '2026-12-20', idempotencyKey: 'k1' })
    ).rejects.toMatchObject({
      message: 'This billing cycle has already been updated.',
      status: 409,
      duplicate: true,
      retryAfter: '30',
    })
  })

  it('uses HttpOnly cookie session mode without storing raw JWT in localStorage and attaches X-CSRF-Token automatically', async () => {
    globalThis.fetch = vi
      .fn()
      // 1. Login returns cookieSession=true + csrfToken
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers({ 'X-CSRF-Token': 'csrf-token-initial' }),
        json: async () => ({
          success: true,
          cookieSession: true,
          token: 'raw-jwt-should-not-be-stored-in-localstorage',
          csrfToken: 'csrf-token-initial',
          user: { id: 'u-1', name: 'Kasun', email: 'kasun@example.com' },
        }),
      })
      // 2. State-changing deposit sends credentials: 'include' + X-CSRF-Token and NO Authorization header
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => ({
          success: true,
          goal: { _id: 'g-1', savedAmount: 2500 },
        }),
      })
      // 3. Refresh session rotates CSRF token
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers({ 'X-CSRF-Token': 'csrf-token-rotated' }),
        json: async () => ({
          success: true,
          cookieSession: true,
          csrfToken: 'csrf-token-rotated',
          user: { id: 'u-1', name: 'Kasun', email: 'kasun@example.com' },
        }),
      })
      // 4. Logout notifies /api/auth/logout to expire HttpOnly cookies
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: new Headers(),
        json: async () => ({ success: true }),
      })

    await loginUser({ email: 'kasun@example.com', password: 'Password123' })

    // Raw JWT MUST NOT be written to localStorage
    expect(localStorage.getItem('paisaPathToken')).toBeNull()
    expect(localStorage.getItem('paisaPathSession')).toBe('cookie')
    expect(getToken()).toBe(COOKIE_SESSION_MARKER)
    expect(getCsrfToken()).toBe('csrf-token-initial')

    await addMoneyToSavingsGoal('g-1', 500)
    const depositCallOpts = globalThis.fetch.mock.calls[1][1]
    expect(depositCallOpts.credentials).toBe('include')
    expect(depositCallOpts.headers['X-CSRF-Token']).toBe('csrf-token-initial')
    expect(depositCallOpts.headers.Authorization).toBeUndefined()

    await refreshSession()
    expect(getCsrfToken()).toBe('csrf-token-rotated')

    logout()
    expect(getToken()).toBeNull()
    expect(getCsrfToken()).toBeNull()
    expect(globalThis.fetch).toHaveBeenCalledTimes(4)
    expect(globalThis.fetch.mock.calls[3][0]).toContain('/api/auth/logout')
  })
})
