import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/api/api', () => ({
  addAccount: vi.fn(),
  updateAccount: vi.fn(),
  deleteAccount: vi.fn(),
  transferAccounts: vi.fn(),
  addInvestment: vi.fn(),
  updateInvestment: vi.fn(),
  deleteInvestment: vi.fn(),
  updateSavingsGoal: vi.fn(),
  createIdempotencyKey: (prefix = 'req') => `${prefix}_test_key`,
}))

import {
  addAccount,
  deleteAccount,
  transferAccounts,
} from '../../src/api/api'
import AdvancedFinance from '../../src/AdvancedFinance'

const twoAccountsData = {
  summary: {
    accountsCount: 2,
    transfersCount: 0,
    balancesByCurrency: { USD: 500, LKR: 100000 },
  },
  data: [
    {
      _id: 'acc-usd',
      name: 'USD Wallet',
      accountType: 'wallet',
      currency: 'USD',
      balance: 500,
      institution: 'Wise',
    },
    {
      _id: 'acc-lkr',
      name: 'Main Bank',
      accountType: 'bank',
      currency: 'LKR',
      balance: 100000,
      institution: 'Commercial Bank',
    },
  ],
  transfers: [],
}

describe('AdvancedFinance — Accounts & Transfers Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders loading, loadError with Retry, and empty account states', async () => {
    const user = userEvent.setup()
    const onRefreshAll = vi.fn().mockResolvedValue()

    const { rerender } = render(
      <AdvancedFinance loading={true} accountsData={null} onRefreshAll={onRefreshAll} />
    )
    expect(screen.getByText(/loading advanced finance data/i)).toBeInTheDocument()

    rerender(
      <AdvancedFinance
        loading={false}
        loadError="Unable to load accounts."
        accountsData={null}
        onRefreshAll={onRefreshAll}
      />
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Unable to load accounts.')
    await user.click(screen.getByRole('button', { name: /retry/i }))
    expect(onRefreshAll).toHaveBeenCalledTimes(1)

    rerender(
      <AdvancedFinance
        loading={false}
        accountsData={{ summary: { accountsCount: 0, transfersCount: 0, balancesByCurrency: {} }, data: [], transfers: [] }}
        onRefreshAll={onRefreshAll}
      />
    )
    expect(screen.getByText(/no accounts created yet/i)).toBeInTheDocument()
  })

  it('validates and creates a new account cleanly', async () => {
    const user = userEvent.setup()
    const onRefreshAll = vi.fn().mockResolvedValue()
    addAccount.mockResolvedValueOnce({ data: { _id: 'acc-new' } })

    render(
      <AdvancedFinance
        accountsData={{ summary: { accountsCount: 0, transfersCount: 0, balancesByCurrency: {} }, data: [], transfers: [] }}
        onRefreshAll={onRefreshAll}
      />
    )

    await user.click(screen.getByRole('button', { name: /\+ add account/i }))
    await user.type(screen.getByLabelText(/account name/i), 'Emergency Savings')
    await user.selectOptions(screen.getByLabelText(/currency/i), 'USD')
    await user.clear(screen.getByLabelText(/current balance/i))
    await user.type(screen.getByLabelText(/current balance/i), '1250.5')
    await user.click(screen.getByRole('button', { name: /save account/i }))

    await waitFor(() => {
      expect(addAccount).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Emergency Savings',
          currency: 'USD',
          balance: 1250.5,
        })
      )
      expect(onRefreshAll).toHaveBeenCalled()
    })
  })

  it('validates invalid cross-currency transfers, submits with idempotencyKey, and handles API errors & delete confirmation', async () => {
    const user = userEvent.setup()
    const onRefreshAll = vi.fn().mockResolvedValue()
    transferAccounts.mockResolvedValueOnce({ message: 'Transfer recorded cleanly.' })
    deleteAccount.mockRejectedValueOnce(
      new Error('This account has recorded transfer history and cannot be deleted.')
    )

    render(
      <AdvancedFinance
        accountsData={twoAccountsData}
        onRefreshAll={onRefreshAll}
      />
    )

    // Open transfer form (defaults From = acc-usd, To = acc-lkr)
    await user.click(screen.getByRole('button', { name: /transfer/i }))

    const transferForm = screen.getByRole('button', { name: /record transfer/i }).closest('form')

    // Invalid transfer amount <= 0 triggers role="alert"
    await user.type(screen.getByLabelText(/amount \(usd\)/i), '0')
    fireEvent.submit(transferForm)
    expect(screen.getByRole('alert')).toHaveTextContent(/valid transfer amount greater than 0/i)
    expect(transferAccounts).not.toHaveBeenCalled()

    // Same account selection triggers role="alert"
    await user.clear(screen.getByLabelText(/amount \(usd\)/i))
    await user.type(screen.getByLabelText(/amount \(usd\)/i), '50')
    await user.selectOptions(screen.getByLabelText(/to account/i), 'acc-usd')
    fireEvent.submit(transferForm)
    expect(screen.getByRole('alert')).toHaveTextContent(/must be different/i)
    expect(transferAccounts).not.toHaveBeenCalled()

    // Switch back to cross-currency LKR, omit exchange rate -> triggers role="alert"
    await user.selectOptions(screen.getByLabelText(/to account/i), 'acc-lkr')
    fireEvent.submit(transferForm)
    expect(screen.getByRole('alert')).toHaveTextContent(/valid positive exchange rate/i)

    // Enter valid exchange rate -> submits with generated idempotencyKey
    await user.type(screen.getByLabelText(/exchange rate/i), '300')
    await user.click(screen.getByRole('button', { name: /record transfer/i }))

    await waitFor(() => {
      expect(transferAccounts).toHaveBeenCalledTimes(1)
      const payload = transferAccounts.mock.calls[0][0]
      expect(payload.fromAccountId).toBe('acc-usd')
      expect(payload.toAccountId).toBe('acc-lkr')
      expect(payload.amount).toBe(50)
      expect(payload.exchangeRate).toBe(300)
      expect(payload.idempotencyKey).toMatch(/^trf_/)
      expect(onRefreshAll).toHaveBeenCalled()
    })

    // Delete account opens accessible alertdialog and surfaces 409 API error cleanly
    const deleteButtons = screen.getAllByRole('button', { name: /^delete$/i })
    await user.click(deleteButtons[0])
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/delete account/i)
    await user.click(screen.getByRole('button', { name: /delete account/i }))

    await waitFor(() => {
      expect(deleteAccount).toHaveBeenCalledWith('acc-usd')
      expect(screen.getByRole('alert')).toHaveTextContent(/recorded transfer history/i)
    })
  })
})
