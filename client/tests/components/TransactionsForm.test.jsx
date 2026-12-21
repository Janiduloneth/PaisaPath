import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/api/api', () => ({
  logout: vi.fn(),
  logoutAllDevices: vi.fn(),
  getCurrentUser: vi.fn(),
  getToken: vi.fn(),
  checkServer: vi.fn(),
  getTransactions: vi.fn(),
  addTransaction: vi.fn(),
  updateTransaction: vi.fn(),
  deleteTransaction: vi.fn(),
  getSavingsGoals: vi.fn(),
  addSavingsGoal: vi.fn(),
  updateSavingsGoal: vi.fn(),
  addMoneyToSavingsGoal: vi.fn(),
  deleteSavingsGoal: vi.fn(),
  getBudgets: vi.fn(),
  getNotifications: vi.fn(),
  refreshNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  dismissNotification: vi.fn(),
  dismissAllNotifications: vi.fn(),
  getRecurringTransactions: vi.fn(),
  getBills: vi.fn(),
  getSavingsPlans: vi.fn(),
  getSavingsIntelligence: vi.fn(),
  getNetWorthOverview: vi.fn(),
  getDebtAccounts: vi.fn(),
  getFinancialIntelligence: vi.fn(),
  getAiInsights: vi.fn(),
  getUserPreferences: vi.fn(),
  updateUserPreferences: vi.fn(),
  getAccounts: vi.fn(),
  getPortfolio: vi.fn(),
}))

import * as api from '../../src/api/api'
import App from '../../src/App'
import { getDateKey } from '../../src/utils/dateUtils'

describe('Transactions Form & Workflow inside App', () => {
  const todayKey = getDateKey(new Date())

  beforeEach(() => {
    vi.clearAllMocks()
    api.getToken.mockReturnValue('fake-jwt-token')
    api.getCurrentUser.mockReturnValue({
      _id: 'user-1',
      name: 'QA User',
      email: 'qa@example.com',
    })
    api.checkServer.mockResolvedValue({ status: 'ok' })
    api.getTransactions.mockResolvedValue([])
    api.getSavingsGoals.mockResolvedValue([])
    api.getBudgets.mockResolvedValue([])
    api.getNotifications.mockResolvedValue({ notifications: [], unreadCount: 0 })
    api.refreshNotifications.mockResolvedValue({ notifications: [], unreadCount: 0 })
    api.getRecurringTransactions.mockResolvedValue({ rules: [], summary: {} })
    api.getBills.mockResolvedValue({ bills: [], summary: {} })
    api.getSavingsPlans.mockResolvedValue([])
    api.getSavingsIntelligence.mockResolvedValue(null)
    api.getUserPreferences.mockResolvedValue({
      preferredCurrency: 'LKR',
      dashboardSections: [],
      notificationPreferences: { budgetAlerts: true, goalMilestones: true, billReminders: true },
    })
  })

  it('validates invalid financial amounts, submits a valid transaction, handles API errors, and confirms deletion', async () => {
    const user = userEvent.setup()
    let txList = []
    api.getTransactions.mockImplementation(async () => [...txList])
    api.addTransaction
      .mockRejectedValueOnce(new Error('Server temporarily unavailable.'))
      .mockImplementationOnce(async (payload) => {
        const created = {
          _id: 'tx-100',
          ...payload,
          date: `${todayKey}T06:00:00.000Z`,
        }
        txList = [created, ...txList]
        return created
      })
    api.deleteTransaction.mockImplementationOnce(async (id) => {
      txList = txList.filter((t) => t._id !== id)
      return { success: true }
    })

    render(<App />)

    // Navigate to Transactions from the sidebar
    const txNavBtn = await screen.findByRole('button', { name: /transactions/i })
    await user.click(txNavBtn)

    // Empty state shown initially
    expect(await screen.findByText(/no transactions found/i)).toBeInTheDocument()

    // Open Add Transaction form
    await user.click(screen.getByRole('button', { name: /\+ add transaction/i }))
    expect(screen.getByText('New Transaction')).toBeInTheDocument()

    const form = screen.getByRole('button', { name: /save transaction/i }).closest('form')

    // Missing required fields -> role="alert"
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/fill in all required fields/i)
    expect(api.addTransaction).not.toHaveBeenCalled()

    // Fill name, category, and invalid amount (0) -> role="alert"
    await user.type(screen.getByPlaceholderText(/monthly salary/i), 'Office Lunch')
    await user.type(screen.getByPlaceholderText(/enter amount/i), '0')
    await user.type(screen.getByPlaceholderText(/salary, food, transport/i), 'Food')
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/greater than zero/i)
    expect(api.addTransaction).not.toHaveBeenCalled()

    // Enter valid amount -> first submit hits API error displayed in role="alert"
    await user.clear(screen.getByPlaceholderText(/enter amount/i))
    await user.type(screen.getByPlaceholderText(/enter amount/i), '1450.5')
    await user.click(screen.getByRole('button', { name: /save transaction/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Server temporarily unavailable.')
    })

    // Second submit succeeds and renders the created transaction in the list
    await user.click(screen.getByRole('button', { name: /save transaction/i }))
    await waitFor(() => {
      expect(api.addTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Office Lunch',
          amount: 1450.5,
          category: 'Food',
          type: 'expense',
        })
      )
      expect(screen.getByText('Office Lunch')).toBeInTheDocument()
    })

    // Delete opens accessible ConfirmDialog and removes transaction on confirm
    await user.click(screen.getByRole('button', { name: /^delete$/i }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/delete transaction/i)
    await user.click(screen.getByRole('button', { name: /delete transaction/i }))

    await waitFor(() => {
      expect(api.deleteTransaction).toHaveBeenCalledWith('tx-100')
      expect(screen.queryByText('Office Lunch')).not.toBeInTheDocument()
    })
  })

  it('keeps the user signed in and shows an error toast when Sign Out All Devices fails', async () => {
    const user = userEvent.setup()
    api.logoutAllDevices.mockRejectedValueOnce(
      new Error('Unable to reach server to revoke sessions.')
    )

    render(<App />)

    const profileBtn = await screen.findByRole('button', { name: /open profile menu/i })
    await user.click(profileBtn)

    const signOutAllBtn = await screen.findByRole('menuitem', {
      name: /sign out all devices/i,
    })
    await user.click(signOutAllBtn)

    await waitFor(() => {
      expect(api.logoutAllDevices).toHaveBeenCalledTimes(1)
      expect(
        screen.getByText('Unable to reach server to revoke sessions.')
      ).toBeInTheDocument()
    })

    // User remains signed in (sidebar navigation is still rendered, profile menu closed)
    expect(screen.getByRole('button', { name: /transactions/i })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})
