import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import {
  CashFlowTrendChart,
  ConfirmDialog,
  HealthScoreGauge,
  NetWorthHistoryChart,
  SpendingDonutChart,
  ToastBanner,
} from '../../src/components/FinTechVisuals'
import SpendingInsights from '../../src/SpendingInsights'
import { getDateKey } from '../../src/utils/dateUtils'

describe('Financial Summary & Visualization Components', () => {
  it('renders HealthScoreGauge, CashFlowTrendChart, SpendingDonutChart, and NetWorthHistoryChart accurately', () => {
    const { rerender } = render(<HealthScoreGauge score={null} band="Insufficient Data" />)
    expect(screen.getByRole('img', { name: /insufficient data/i })).toBeInTheDocument()

    rerender(<HealthScoreGauge score={84} band="Strong" />)
    expect(screen.getByRole('img', { name: /84 out of 100, strong/i })).toBeInTheDocument()

    render(
      <>
        <CashFlowTrendChart
          months={[
            { key: '2026-11', label: 'Nov 2026', income: 0, expenses: 0 },
            { key: '2026-12', label: 'Dec 2026', income: 100000, expenses: 35000 },
          ]}
        />
        <SpendingDonutChart
          categories={[
            { name: 'Food', amount: 15000 },
            { name: 'Utilities', amount: 5000 },
          ]}
        />
        <NetWorthHistoryChart
          history={[
            { snapshotDate: '2026-11-01', netWorth: 250000 },
            { snapshotDate: '2026-12-01', netWorth: 310000 },
          ]}
        />
      </>
    )

    expect(screen.getByText(/6-month income vs\. expenses/i)).toBeInTheDocument()
    expect(screen.getByText('Food')).toBeInTheDocument()
    expect(screen.getByText('Utilities')).toBeInTheDocument()
    expect(screen.getByText(/net worth snapshot history/i)).toBeInTheDocument()
  })

  it('supports ConfirmDialog Escape-key cancellation and ToastBanner dismissal', async () => {
    const user = userEvent.setup()
    const onCancel = vi.fn()
    const onConfirm = vi.fn()
    const onDismiss = vi.fn()

    render(
      <>
        <ConfirmDialog
          open={true}
          title="Delete Item?"
          message="This action cannot be undone."
          confirmLabel="Confirm Delete"
          onConfirm={onConfirm}
          onCancel={onCancel}
        />
        <ToastBanner
          toast={{ type: 'success', message: 'Saved cleanly.' }}
          onClose={onDismiss}
        />
      </>
    )

    expect(screen.getByRole('alertdialog')).toHaveTextContent('Delete Item?')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)

    await user.click(screen.getByRole('button', { name: /confirm delete/i }))
    expect(onConfirm).toHaveBeenCalledTimes(1)

    expect(screen.getByRole('status')).toHaveTextContent('Saved cleanly.')
    await user.click(screen.getByRole('button', { name: /dismiss notification/i }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('renders SpendingInsights loading, empty, and reconciled current-month totals', () => {
    const todayKey = getDateKey(new Date())
    const txDate = `${todayKey}T06:00:00.000Z`

    const { rerender } = render(<SpendingInsights loading={true} transactions={[]} />)
    expect(screen.getByText(/loading spending analytics/i)).toBeInTheDocument()

    rerender(<SpendingInsights loading={false} transactions={[]} />)
    expect(screen.getByText(/no spending data yet/i)).toBeInTheDocument()

    rerender(
      <SpendingInsights
        loading={false}
        transactions={[
          { _id: '1', name: 'Paycheck', amount: 80000, category: 'Salary', type: 'income', date: txDate },
          { _id: '2', name: 'Groceries', amount: 10000, category: 'Food', type: 'expense', date: txDate },
          { _id: '3', name: 'Snacks', amount: 2500, category: 'food', type: 'expense', date: txDate },
          { _id: '4', name: 'Reserve', amount: 16000, category: 'Savings', type: 'saving', date: txDate },
        ]}
      />
    )

    // 16000 / 80000 = 20.0% savings rate, merged Food = Rs. 12,500
    expect(screen.getByText('20.0%')).toBeInTheDocument()
    expect(screen.getAllByText(/Rs\. 12,500/).length).toBeGreaterThanOrEqual(1)
  })
})
