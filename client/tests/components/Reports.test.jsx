import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import Reports from '../../src/Reports'
import { getDateKey } from '../../src/utils/dateUtils'

describe('Reports Component', () => {
  const todayKey = getDateKey(new Date())
  const todayDate = `${todayKey}T06:00:00.000Z`

  const sampleTransactions = [
    {
      _id: 't1',
      name: 'Salary',
      amount: 100000,
      category: 'Salary',
      type: 'income',
      date: todayDate,
    },
    {
      _id: 't2',
      name: 'Groceries',
      amount: 12000.5,
      category: 'Food',
      type: 'expense',
      date: todayDate,
    },
    {
      _id: 't3',
      name: 'Coffee',
      amount: 499.5,
      category: 'food',
      type: 'expense',
      date: todayDate,
    },
    {
      _id: 't4',
      name: 'Emergency Fund',
      amount: 20000,
      category: 'Savings',
      type: 'saving',
      date: todayDate,
    },
  ]

  it('renders loading, loadError, and empty states cleanly', () => {
    const { rerender } = render(<Reports loading={true} transactions={[]} />)
    expect(screen.getByText(/loading financial report data/i)).toBeInTheDocument()

    rerender(<Reports loading={false} loadError="Failed to load transactions." transactions={[]} />)
    expect(screen.getByText('Failed to load transactions.')).toBeInTheDocument()

    rerender(<Reports loading={false} transactions={[]} />)
    expect(
      screen.getByText(/no recorded transactions for this reporting period/i)
    ).toBeInTheDocument()
  })

  it('calculates exact totals, merges categories case-insensitively, and switches report modes', async () => {
    const user = userEvent.setup()
    render(<Reports transactions={sampleTransactions} />)

    // Income: 100,000.00 | Expenses: 12,500.00 | Savings: 20,000.00 | Net Balance: 67,500.00
    expect(screen.getAllByText('Rs. 100,000.00').length).toBeGreaterThanOrEqual(1)
    expect(screen.getAllByText('Rs. 20,000.00').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Rs. 67,500.00')).toBeInTheDocument()

    // Case-insensitive Food + food merged into Rs. 12,500.00 in both Expense KPI and Food category breakdown
    const expenseAndFoodTotals = screen.getAllByText('Rs. 12,500.00')
    expect(expenseAndFoodTotals.length).toBeGreaterThanOrEqual(2)

    // Switch to Yearly Report and Custom Range modes via Report Type selector
    await user.selectOptions(screen.getByLabelText(/report type/i), 'yearly')
    expect(screen.getByText('Rs. 67,500.00')).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText(/report type/i), 'custom')
    // Without start/end dates selected yet, custom range shows empty state safely
    expect(
      screen.getByText(/no recorded transactions for this reporting period/i)
    ).toBeInTheDocument()
  })
})
