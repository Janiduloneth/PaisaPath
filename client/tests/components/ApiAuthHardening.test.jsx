import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  getTransactions,
  getToken,
  addMoneyToSavingsGoal,
  changeUserPassword,
} from '../../src/api/api'

describe('Client API 401 Session Revocation, Timeout & Atomic Deposit Hardening', () => {
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    localStorage.clear()
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.fetch = originalFetch
    localStorage.clear()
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
})
