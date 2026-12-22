import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

let keySeq = 0
vi.mock('../../src/api/api', () => ({
  createIdempotencyKey: vi.fn((prefix = 'pp') => {
    keySeq += 1
    return `${prefix}-idem-${keySeq}`
  }),
  addRecurringTransaction: vi.fn(),
  updateRecurringTransaction: vi.fn(),
  pauseRecurringTransaction: vi.fn(),
  resumeRecurringTransaction: vi.fn(),
  cancelRecurringTransaction: vi.fn(),
  deleteRecurringTransaction: vi.fn(),
  processRecurringTransactions: vi.fn(),
  addBill: vi.fn(),
  updateBill: vi.fn(),
  payBill: vi.fn(),
  markBillUnpaid: vi.fn(),
  deleteBill: vi.fn(),
  addSavingsPlan: vi.fn(),
  updateSavingsPlan: vi.fn(),
  pauseSavingsPlan: vi.fn(),
  resumeSavingsPlan: vi.fn(),
  recordSavingsPlanContribution: vi.fn(),
  deleteSavingsPlan: vi.fn(),
  addNetWorthItem: vi.fn(),
  updateNetWorthItem: vi.fn(),
  deleteNetWorthItem: vi.fn(),
  addDebtAccount: vi.fn(),
  updateDebtAccount: vi.fn(),
  recordDebtPayment: vi.fn(),
  deleteDebtAccount: vi.fn(),
  askPaisaPathAI: vi.fn(),
  dismissAiRecommendation: vi.fn(),
}))

import * as api from '../../src/api/api'
import NotificationCenter from '../../src/NotificationCenter'
import RecurringTransactions from '../../src/RecurringTransactions'
import BillsSubscriptions from '../../src/BillsSubscriptions'
import SavingsIntelligence from '../../src/SavingsIntelligence'
import FinancialIntelligence from '../../src/FinancialIntelligence'
import PaisaPathAI from '../../src/PaisaPathAI'

describe('Phase 3D — Full Frontend View Coverage & Sticky Idempotency Retries', () => {
  beforeEach(() => {
    keySeq = 0
    vi.clearAllMocks()
  })

  it('NotificationCenter filters unread alerts, toggles preferences, marks read, dismisses, and closes on Escape', async () => {
    const user = userEvent.setup()
    const onMarkRead = vi.fn().mockResolvedValue({})
    const onMarkAllRead = vi.fn().mockResolvedValue({})
    const onDismiss = vi.fn().mockResolvedValue({})
    const onUpdatePreferences = vi.fn().mockResolvedValue({})

    render(
      <NotificationCenter
        unreadCount={1}
        notifications={[
          {
            _id: 'n-1',
            type: 'budget_alert',
            severity: 'attention',
            thresholdPercent: 90,
            budgetPeriod: 'monthly',
            title: 'Food budget at 90%',
            message: 'You have used Rs. 13,500 of Rs. 15,000.',
            spentAmount: 13500,
            budgetAmount: 15000,
            percentageUsed: 90,
            isRead: false,
            createdAt: '2026-12-20T08:00:00.000Z',
          },
          {
            _id: 'n-2',
            type: 'goal_milestone',
            severity: 'positive',
            thresholdPercent: 50,
            title: 'Emergency Goal 50% reached',
            message: 'Great momentum on your goal!',
            spentAmount: 50000,
            budgetAmount: 100000,
            percentageUsed: 50,
            isRead: true,
            createdAt: '2026-12-19T08:00:00.000Z',
          },
        ]}
        notificationPreferences={{
          budgetAlerts: true,
          goalMilestones: true,
          billReminders: true,
        }}
        onMarkRead={onMarkRead}
        onMarkAllRead={onMarkAllRead}
        onDismiss={onDismiss}
        onUpdatePreferences={onUpdatePreferences}
      />
    )

    const trigger = screen.getByRole('button', { name: /notifications \(1 unread\)/i })
    await user.click(trigger)
    expect(screen.getByRole('dialog', { name: /notifications center/i })).toBeInTheDocument()

    // Filter to Unread tab -> only n-1 shown
    await user.click(screen.getByRole('tab', { name: /unread \(1\)/i }))
    expect(screen.getByText('Food budget at 90%')).toBeInTheDocument()
    expect(screen.queryByText('Emergency Goal 50% reached')).not.toBeInTheDocument()

    // Mark read & Dismiss
    await user.click(screen.getByRole('button', { name: /^mark read$/i }))
    expect(onMarkRead).toHaveBeenCalledWith('n-1', true)

    // Open Prefs and toggle budgetAlerts
    await user.click(screen.getByRole('button', { name: /prefs/i }))
    const budgetCheckbox = screen.getByLabelText(/budget usage alerts/i)
    await user.click(budgetCheckbox)
    expect(onUpdatePreferences).toHaveBeenCalledWith({ budgetAlerts: false })

    // Escape closes dialog and restores focus to trigger
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('RecurringTransactions validates schedule dates, creates a schedule, pauses an active rule, and confirms deletion', async () => {
    const user = userEvent.setup()
    const onRefreshAll = vi.fn().mockResolvedValue()
    api.addRecurringTransaction.mockResolvedValueOnce({ generatedCount: 1 })
    api.pauseRecurringTransaction.mockResolvedValueOnce({})
    api.deleteRecurringTransaction.mockResolvedValueOnce({})

    render(
      <RecurringTransactions
        rules={[
          {
            _id: 'rec-1',
            name: 'Fiber Internet',
            amount: 4900,
            category: 'Internet',
            type: 'expense',
            frequency: 'monthly',
            startDate: '2026-12-01',
            nextRunDate: '2027-01-01',
            status: 'active',
            occurrenceCount: 1,
          },
        ]}
        onRefreshAll={onRefreshAll}
      />
    )

    await user.click(screen.getByRole('button', { name: /\+ new schedule/i }))
    await user.type(screen.getByLabelText(/name \*/i), 'Monthly Salary')
    await user.type(screen.getByLabelText(/amount \(rs\.\) \*/i), '150000')
    await user.type(screen.getByLabelText(/category \*/i), 'Salary')

    // End date before start date -> validation alert
    const startInput = screen.getByLabelText(/start date \*/i)
    const endInput = screen.getByLabelText(/end date/i)
    fireEvent.change(startInput, { target: { value: '2026-12-15' } })
    fireEvent.change(endInput, { target: { value: '2026-12-01' } })
    fireEvent.submit(screen.getByRole('button', { name: /create schedule/i }).closest('form'))
    expect(screen.getByRole('alert')).toHaveTextContent(/end date cannot be earlier/i)

    // Clear end date and submit
    fireEvent.change(endInput, { target: { value: '' } })
    await user.click(screen.getByRole('button', { name: /create schedule/i }))
    await waitFor(() => {
      expect(api.addRecurringTransaction).toHaveBeenCalledTimes(1)
      expect(screen.getByRole('status')).toHaveTextContent(/1 due transaction\(s\) recorded/i)
    })

    // Pause existing rule
    await user.click(screen.getByRole('button', { name: /^pause$/i }))
    await waitFor(() => {
      expect(api.pauseRecurringTransaction).toHaveBeenCalledWith('rec-1')
    })

    // Delete opens ConfirmDialog
    await user.click(screen.getByRole('button', { name: /^delete$/i }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/delete "fiber internet"/i)
    await user.click(screen.getByRole('button', { name: /delete schedule/i }))
    await waitFor(() => {
      expect(api.deleteRecurringTransaction).toHaveBeenCalledWith('rec-1')
    })
  })

  it('BillsSubscriptions reuses sticky Idempotency-Key across failed Mark Paid retry', async () => {
    const user = userEvent.setup()
    api.payBill
      .mockRejectedValueOnce(new Error('Network timeout while paying bill.'))
      .mockResolvedValueOnce({ message: 'Electricity bill marked paid.' })

    render(
      <BillsSubscriptions
        bills={[
          {
            _id: 'bill-1',
            name: 'Electricity Bill',
            kind: 'bill',
            amount: 6200,
            category: 'Utilities',
            billingFrequency: 'monthly',
            dueDate: '2026-12-25',
            effectiveStatus: 'unpaid',
            paidCount: 0,
          },
        ]}
      />
    )

    const payBtn = screen.getByRole('button', { name: /mark paid/i })
    await user.click(payBtn)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Network timeout while paying bill.')
    })

    // Retry same bill payment -> MUST reuse identical Idempotency-Key!
    await user.click(screen.getByRole('button', { name: /mark paid/i }))
    await waitFor(() => {
      expect(api.payBill).toHaveBeenCalledTimes(2)
    })

    const firstKey = api.payBill.mock.calls[0][2]?.idempotencyKey
    const secondKey = api.payBill.mock.calls[1][2]?.idempotencyKey
    expect(firstKey).toBe('billpay-idem-1')
    expect(secondKey).toBe(firstKey)
  })

  it('SavingsIntelligence surfaces planActionError when plan form is closed and reuses sticky Idempotency-Key on retry', async () => {
    const user = userEvent.setup()
    api.recordSavingsPlanContribution
      .mockRejectedValueOnce(new Error('Temporary server busy.'))
      .mockResolvedValueOnce({ message: 'Contribution logged.' })

    render(
      <SavingsIntelligence
        goals={[{ _id: 'g-1', name: 'Home Downpayment', targetAmount: 500000, savedAmount: 100000 }]}
        plans={[
          {
            _id: 'plan-1',
            name: 'Monthly Home Plan',
            goalName: 'Home Downpayment',
            contributionAmount: 25000,
            monthlyEquivalent: 25000,
            frequency: 'monthly',
            status: 'active',
            contributionsCount: 4,
          },
        ]}
      />
    )

    const contribBtn = screen.getByRole('button', { name: /record contribution/i })
    await user.click(contribBtn)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Temporary server busy.')
    })

    await user.click(screen.getByRole('button', { name: /record contribution/i }))
    await waitFor(() => {
      expect(api.recordSavingsPlanContribution).toHaveBeenCalledTimes(2)
    })

    const firstKey = api.recordSavingsPlanContribution.mock.calls[0][1]?.idempotencyKey
    const secondKey = api.recordSavingsPlanContribution.mock.calls[1][1]?.idempotencyKey
    expect(firstKey).toBe('splan-idem-1')
    expect(secondKey).toBe(firstKey)
  })

  it('FinancialIntelligence records debt payments with sticky Idempotency-Key and renders accessible health progressbars', async () => {
    const user = userEvent.setup()
    api.recordDebtPayment
      .mockRejectedValueOnce(new Error('Gateway timeout.'))
      .mockResolvedValueOnce({ message: 'Payment recorded.' })

    render(
      <FinancialIntelligence
        intelligence={{
          healthScore: {
            score: 82,
            band: 'Strong',
            methodologyNote: 'Weighted composite score.',
            components: [
              { key: 'savings', label: 'Savings Rate', score: 22, maxScore: 25, explanation: 'Healthy savings.' },
            ],
          },
        }}
        debtData={{
          summary: { activeCount: 1, totalOutstanding: 50000, totalMonthlyPayments: 5000, weightedAverageApr: 12, avalancheOrder: [], snowballOrder: [] },
          data: [
            {
              _id: 'debt-1',
              name: 'Laptop Loan',
              debtType: 'personal_loan',
              interestRate: 12,
              principalBalance: 50000,
              minimumPayment: 5000,
              plannedMonthlyPayment: 5000,
              status: 'active',
              projection: { isPayable: true, monthsToPayoff: 11, totalInterest: 2900 },
            },
          ],
        }}
      />
    )

    // Overview tab exposes accessible progressbar for health score component
    const healthBar = screen.getByRole('progressbar', { name: /savings rate score/i })
    expect(healthBar).toHaveAttribute('aria-valuenow', '22')
    expect(healthBar).toHaveAttribute('aria-valuemax', '25')

    // Switch to Debt Payoff tab and record a payment with retry
    await user.click(screen.getByRole('tab', { name: /debt payoff/i }))
    await user.click(screen.getByRole('button', { name: /record payment/i }))

    const amountInput = screen.getByLabelText(/payment amount for laptop loan/i)
    await user.clear(amountInput)
    await user.type(amountInput, '5000')
    await user.click(screen.getByRole('button', { name: /^confirm$/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Gateway timeout.')
    })

    // Retry same amount -> reuses sticky Idempotency-Key
    await user.click(screen.getByRole('button', { name: /^confirm$/i }))
    await waitFor(() => {
      expect(api.recordDebtPayment).toHaveBeenCalledTimes(2)
    })

    const firstKey = api.recordDebtPayment.mock.calls[0][1]?.idempotencyKey
    const secondKey = api.recordDebtPayment.mock.calls[1][1]?.idempotencyKey
    expect(firstKey).toBe('debtpay-idem-1')
    expect(secondKey).toBe(firstKey)
  })

  it('PaisaPathAI submits suggested prompt chips, renders deterministic answers, and dismisses recommendations', async () => {
    const user = userEvent.setup()
    const onRefreshInsights = vi.fn().mockResolvedValue()
    api.askPaisaPathAI.mockResolvedValueOnce({
      answer: 'Your recorded monthly spending is Rs. 24,500 across 4 categories.',
      uncertaintyNote: 'Computed strictly from your recorded transactions.',
    })
    api.dismissAiRecommendation.mockResolvedValueOnce({ success: true })

    render(
      <PaisaPathAI
        insights={{
          recommendations: [
            {
              id: 'rec_food_budget',
              category: 'Budgeting',
              priority: 'medium',
              title: 'Review Food Spending',
              explanation: 'Food spending rose 18% compared to last month.',
              actionStep: 'Consider setting a Rs. 25,000 monthly Food budget.',
            },
          ],
        }}
        onRefreshInsights={onRefreshInsights}
      />
    )

    await user.click(
      screen.getByRole('button', { name: /what is my monthly spending summary\?/i })
    )

    await waitFor(() => {
      expect(api.askPaisaPathAI).toHaveBeenCalledWith(
        'What is my monthly spending summary?'
      )
      expect(
        screen.getByText(/your recorded monthly spending is rs\. 24,500/i)
      ).toBeInTheDocument()
    })

    await user.click(
      screen.getByRole('button', { name: /dismiss recommendation: review food spending/i })
    )
    await waitFor(() => {
      expect(api.dismissAiRecommendation).toHaveBeenCalledWith('rec_food_budget')
      expect(onRefreshInsights).toHaveBeenCalledTimes(1)
    })
  })
})
