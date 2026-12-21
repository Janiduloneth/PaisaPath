import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/api/api', () => ({
  addBudget: vi.fn(),
  updateBudget: vi.fn(),
  deleteBudget: vi.fn(),
}))

import { addBudget, updateBudget, deleteBudget } from '../../src/api/api'
import Budgets from '../../src/Budgets'

const sampleBudget = {
  _id: 'b-1',
  period: 'monthly',
  scope: 'category',
  category: 'Food',
  amount: 25000,
  spentAmount: 12000,
  remainingAmount: 13000,
  percentageUsed: 48,
  isOverBudget: false,
  periodLabel: 'Dec 2026',
}

describe('Budgets Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders loading, loadError, and empty states cleanly', () => {
    const { rerender } = render(<Budgets loading={true} budgets={[]} />)
    expect(screen.getByText(/loading your budgets/i)).toBeInTheDocument()

    rerender(<Budgets loading={false} loadError="Network error loading budgets." budgets={[]} />)
    expect(screen.getByRole('alert')).toHaveTextContent('Network error loading budgets.')

    rerender(<Budgets loading={false} budgets={[]} />)
    expect(screen.getByText(/no budgets created yet/i)).toBeInTheDocument()
  })

  it('validates required category and invalid amounts with accessible alerts, then creates a budget', async () => {
    const user = userEvent.setup()
    const onRefreshBudgets = vi.fn().mockResolvedValue()
    addBudget.mockResolvedValueOnce({ ...sampleBudget, _id: 'b-new' })

    render(<Budgets budgets={[]} onRefreshBudgets={onRefreshBudgets} />)

    await user.click(screen.getByRole('button', { name: /\+ create budget/i }))

    const form = screen.getByRole('button', { name: /^create budget$/i }).closest('form')
    // Submit invalid negative amount via fireEvent.submit to exercise custom React validation
    await user.type(screen.getByLabelText(/budget amount/i), '-500')
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/greater than zero/i)
    expect(addBudget).not.toHaveBeenCalled()

    // Enter valid amount with blank category -> requires category
    await user.clear(screen.getByLabelText(/budget amount/i))
    await user.type(screen.getByLabelText(/budget amount/i), '30000')
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/enter a category/i)
    expect(addBudget).not.toHaveBeenCalled()

    // Enter category -> calls addBudget and refreshes
    await user.type(screen.getByLabelText(/category \*/i), 'Groceries')
    await user.click(screen.getByRole('button', { name: /^create budget$/i }))

    await waitFor(() => {
      expect(addBudget).toHaveBeenCalledWith({
        period: 'monthly',
        scope: 'category',
        category: 'Groceries',
        amount: 30000,
      })
      expect(onRefreshBudgets).toHaveBeenCalledTimes(1)
    })
  })

  it('handles editing, API errors, and accessible delete confirmation dialog', async () => {
    const user = userEvent.setup()
    const onRefreshBudgets = vi.fn().mockResolvedValue()
    updateBudget.mockRejectedValueOnce(new Error('Duplicate budget already exists.'))
    deleteBudget.mockResolvedValueOnce({ success: true })

    render(<Budgets budgets={[sampleBudget]} onRefreshBudgets={onRefreshBudgets} />)

    // Edit existing budget & verify API error displays in role="alert"
    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    expect(screen.getByText(/edit budget/i)).toBeInTheDocument()
    await user.clear(screen.getByLabelText(/budget amount/i))
    await user.type(screen.getByLabelText(/budget amount/i), '28000')
    await user.click(screen.getByRole('button', { name: /update budget/i }))

    await waitFor(() => {
      expect(updateBudget).toHaveBeenCalledWith('b-1', {
        period: 'monthly',
        scope: 'category',
        category: 'Food',
        amount: 28000,
      })
      expect(screen.getByRole('alert')).toHaveTextContent(/duplicate budget already exists/i)
    })

    // Delete budget via accessible alertdialog
    await user.click(screen.getByRole('button', { name: /^delete$/i }))
    const dialog = screen.getByRole('alertdialog')
    expect(dialog).toHaveTextContent(/delete budget/i)

    await user.click(screen.getByRole('button', { name: /delete budget/i }))
    await waitFor(() => {
      expect(deleteBudget).toHaveBeenCalledWith('b-1')
      expect(onRefreshBudgets).toHaveBeenCalled()
    })
  })
})
