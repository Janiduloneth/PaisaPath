import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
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
  addBudget: vi.fn(),
  updateBudget: vi.fn(),
  deleteBudget: vi.fn(),
  getNotifications: vi.fn(),
  refreshNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
  dismissNotification: vi.fn(),
  dismissAllNotifications: vi.fn(),
  getRecurringTransactions: vi.fn(),
  addRecurringTransaction: vi.fn(),
  updateRecurringTransaction: vi.fn(),
  pauseRecurringTransaction: vi.fn(),
  resumeRecurringTransaction: vi.fn(),
  cancelRecurringTransaction: vi.fn(),
  deleteRecurringTransaction: vi.fn(),
  processRecurringTransactions: vi.fn(),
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
import {
  CashFlowTrendChart,
  NetWorthHistoryChart,
  ConfirmDialog,
} from '../../src/components/FinTechVisuals'

describe('Phase 3C — Frontend Performance & Accessibility', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.getToken.mockReturnValue('fake-jwt-token')
    api.getCurrentUser.mockReturnValue({
      _id: 'user-3c',
      name: 'Nimal Perera',
      email: 'nimal@example.com',
    })
    api.checkServer.mockResolvedValue({ success: true })
    api.getTransactions.mockResolvedValue([
      {
        _id: 'tx-1',
        name: 'Groceries',
        amount: 4500,
        category: 'Food',
        type: 'expense',
        date: new Date().toISOString(),
      },
    ])
    api.getSavingsGoals.mockResolvedValue([
      {
        _id: 'goal-1',
        name: 'Emergency Reserve',
        targetAmount: 100000,
        savedAmount: 35000,
        category: 'Emergency',
      },
    ])
    api.getBudgets.mockResolvedValue([])
    api.getNotifications.mockResolvedValue({ notifications: [], unreadCount: 0 })
    api.refreshNotifications.mockResolvedValue({ notifications: [], unreadCount: 0 })
    api.getRecurringTransactions.mockResolvedValue({ rules: [], summary: null })
    api.getBills.mockResolvedValue({ bills: [], summary: { upcomingReminders: [] } })
    api.getSavingsPlans.mockResolvedValue({ plans: [] })
    api.getSavingsIntelligence.mockResolvedValue(null)
    api.getUserPreferences.mockResolvedValue({
      preferredCurrency: 'LKR',
      dashboardSections: [],
      notificationPreferences: { budgetAlerts: true, goalMilestones: true, billReminders: true },
    })
  })

  it('defers Budgets and Recurring API calls until their tabs are visited', async () => {
    const user = userEvent.setup()
    render(<App />)

    await waitFor(() => {
      expect(api.getTransactions).toHaveBeenCalledTimes(1)
      expect(api.getSavingsGoals).toHaveBeenCalledTimes(1)
      expect(api.getBills).toHaveBeenCalledTimes(1)
      expect(api.getNotifications).toHaveBeenCalledTimes(1)
      expect(api.getUserPreferences).toHaveBeenCalledTimes(1)
    })

    // Lazy-loaded tabs must NOT fire on initial Overview mount
    expect(api.getBudgets).not.toHaveBeenCalled()
    expect(api.getRecurringTransactions).not.toHaveBeenCalled()

    // Visiting Budgets triggers getBudgets
    await user.click(screen.getByRole('button', { name: /^budgets$/i }))
    await waitFor(() => {
      expect(api.getBudgets).toHaveBeenCalledTimes(1)
    })
    expect(api.getRecurringTransactions).not.toHaveBeenCalled()

    // Visiting Recurring triggers getRecurringTransactions
    await user.click(screen.getByRole('button', { name: /^recurring$/i }))
    await waitFor(() => {
      expect(api.getRecurringTransactions).toHaveBeenCalledTimes(1)
    })
  })

  it('exposes accessible progressbars, labeled filter/add-money inputs, and profile menu click-outside + Escape handling', async () => {
    const user = userEvent.setup()
    render(<App />)

    // Overview renders accessible progressbar for savings goal
    const overviewProgress = await screen.findByRole('progressbar', {
      name: /emergency reserve savings progress/i,
    })
    expect(overviewProgress).toHaveAttribute('aria-valuenow', '35')
    expect(overviewProgress).toHaveAttribute('aria-valuemin', '0')
    expect(overviewProgress).toHaveAttribute('aria-valuemax', '100')

    // Profile menu closes on click-outside and returns focus on Escape
    const profileTrigger = screen.getByRole('button', { name: /open profile menu/i })
    await user.click(profileTrigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()

    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await user.click(profileTrigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(profileTrigger).toHaveFocus()

    // Navigate to Transactions and verify search + type filter accessible names
    await user.click(screen.getByRole('button', { name: /^transactions$/i }))
    expect(
      screen.getByRole('textbox', { name: /search transactions by name/i })
    ).toBeInTheDocument()
    expect(
      screen.getByRole('combobox', { name: /filter transactions by type/i })
    ).toBeInTheDocument()

    // Navigate to Savings Goals and verify inline Add Money label association
    await user.click(screen.getByRole('button', { name: /^savings goals$/i }))
    await user.click(await screen.findByRole('button', { name: /\+ add money/i }))
    const addMoneyInput = screen.getByLabelText(/amount to add \(rs\.\)/i)
    expect(addMoneyInput).toHaveAttribute('id', 'add-money-goal-1')
  })

  it('generates unique SVG gradient/dialog IDs and rich screen-reader chart summaries', () => {
    const sampleHistory = [
      { snapshotDate: '2026-11-01', netWorth: 250000 },
      { snapshotDate: '2026-12-01', netWorth: 310000 },
    ]
    const { container } = render(
      <div>
        <CashFlowTrendChart
          months={[
            { key: '2026-11', label: 'Nov 26', income: 120000, expenses: 75000 },
            { key: '2026-12', label: 'Dec 26', income: 135000, expenses: 80000 },
          ]}
          currency="LKR"
          title="6-Month Cash Flow Pulse"
        />
        <NetWorthHistoryChart history={sampleHistory} currency="LKR" />
        <NetWorthHistoryChart history={sampleHistory} currency="LKR" />
        <ConfirmDialog
          open
          title="Confirm Test"
          message="Verify unique dialog IDs"
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      </div>
    )

    const gradients = container.querySelectorAll('linearGradient')
    expect(gradients.length).toBe(2)
    expect(gradients[0].getAttribute('id')).not.toBe(gradients[1].getAttribute('id'))

    expect(
      screen.getByRole('img', {
        name: /6-Month Cash Flow Pulse\. Latest period \(Dec 26\): income/i,
      })
    ).toBeInTheDocument()

    const nwCharts = screen.getAllByRole('img', {
      name: /Historical net worth trend from 2026-11-01.*to 2026-12-01/i,
    })
    expect(nwCharts.length).toBe(2)
  })
})
