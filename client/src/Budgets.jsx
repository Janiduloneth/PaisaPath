import { useMemo, useState } from 'react'
import { addBudget, updateBudget, deleteBudget } from './api/api'
import {
  getMonthKey,
  getWeekRange,
  isWithinDateRange,
} from './utils/dateUtils'
import { roundMoney } from './utils/formatUtils'
import { ConfirmDialog } from './components/FinTechVisuals'

const DEFAULT_CATEGORIES = [
  'Food',
  'Groceries',
  'Transport',
  'Utilities',
  'Bills',
  'Entertainment',
  'Health',
  'Shopping',
  'Education',
  'Other',
]

const EMPTY_FORM = {
  period: 'monthly',
  scope: 'category',
  category: '',
  amount: '',
}

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

function Budgets({
  budgets = [],
  transactions = [],
  notifications = [],
  loading = false,
  loadError = '',
  onRefreshBudgets,
  onMarkNotificationRead,
  onDismissNotification,
}) {
  const [periodFilter, setPeriodFilter] = useState('all')
  const [showForm, setShowForm] = useState(false)
  const [editingBudgetId, setEditingBudgetId] = useState(null)
  const [formData, setFormData] = useState(EMPTY_FORM)
  const [formError, setFormError] = useState('')
  const [saving, setSaving] = useState(false)
  const [deletingId, setDeletingId] = useState(null)
  const [actionError, setActionError] = useState('')
  const [confirmBudget, setConfirmBudget] = useState(null)

  const categorySuggestions = useMemo(() => {
    const seen = new Map()

    transactions.forEach((tx) => {
      if (tx.type !== 'expense') return
      const trimmed = (tx.category || '').trim()
      if (!trimmed) return
      const key = trimmed.toLowerCase()
      if (!seen.has(key)) {
        seen.set(key, trimmed)
      }
    })

    DEFAULT_CATEGORIES.forEach((cat) => {
      const key = cat.toLowerCase()
      if (!seen.has(key)) {
        seen.set(key, cat)
      }
    })

    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b))
  }, [transactions])

  const filteredBudgets = useMemo(() => {
    if (periodFilter === 'all') return budgets
    return budgets.filter((budget) => budget.period === periodFilter)
  }, [budgets, periodFilter])

  const summary = useMemo(() => {
    const monthlyCount = budgets.filter((b) => b.period === 'monthly').length
    const weeklyCount = budgets.filter((b) => b.period === 'weekly').length
    const withinBudgetCount = filteredBudgets.filter((b) => !b.isOverBudget).length
    const overBudgetCount = filteredBudgets.filter((b) => b.isOverBudget).length

    const now = new Date()
    const isWeeklyFilter = periodFilter === 'weekly'
    const periodExpensesLabel = isWeeklyFilter
      ? 'This Week (Asia/Colombo)'
      : 'This Month (Asia/Colombo)'

    let periodExpenses
    if (isWeeklyFilter) {
      const week = getWeekRange(now)
      periodExpenses = transactions.reduce((total, tx) => {
        if (
          tx.type === 'expense' &&
          isWithinDateRange(tx.date, week.startDate, week.endDate)
        ) {
          return total + Number(tx.amount || 0)
        }
        return total
      }, 0)
    } else {
      const currentMonthKey = getMonthKey(now)
      periodExpenses = transactions.reduce((total, tx) => {
        if (
          tx.type === 'expense' &&
          getMonthKey(tx.date) === currentMonthKey
        ) {
          return total + Number(tx.amount || 0)
        }
        return total
      }, 0)
    }

    return {
      totalCount: filteredBudgets.length,
      monthlyCount,
      weeklyCount,
      withinBudgetCount,
      overBudgetCount,
      periodExpenses: roundMoney(periodExpenses, 2),
      periodExpensesLabel,
    }
  }, [budgets, filteredBudgets, periodFilter, transactions])

  const resetForm = () => {
    setFormData(EMPTY_FORM)
    setEditingBudgetId(null)
    setFormError('')
    setShowForm(false)
  }

  const handleToggleForm = () => {
    if (showForm) {
      resetForm()
    } else {
      setEditingBudgetId(null)
      setFormData({
        ...EMPTY_FORM,
        period: periodFilter === 'weekly' ? 'weekly' : 'monthly',
      })
      setFormError('')
      setShowForm(true)
    }
  }

  const handleFormChange = (event) => {
    const { name, value } = event.target

    setFormData((previous) => {
      if (name === 'scope' && value === 'overall') {
        return { ...previous, scope: value, category: '' }
      }
      return { ...previous, [name]: value }
    })
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setFormError('')

    const numericAmount = Number(formData.amount)
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setFormError('Budget amount must be greater than zero.')
      return
    }

    if (formData.scope === 'category' && !formData.category.trim()) {
      setFormError('Please enter a category for a category budget.')
      return
    }

    const payload = {
      period: formData.period,
      scope: formData.scope,
      amount: numericAmount,
      ...(formData.scope === 'category'
        ? { category: formData.category.trim() }
        : { category: '' }),
    }

    try {
      setSaving(true)

      if (editingBudgetId) {
        await updateBudget(editingBudgetId, payload)
      } else {
        await addBudget(payload)
      }

      if (onRefreshBudgets) {
        await onRefreshBudgets()
      }

      resetForm()
    } catch (error) {
      setFormError(error.message || 'Failed to save budget.')
    } finally {
      setSaving(false)
    }
  }

  const handleEdit = (budget) => {
    setEditingBudgetId(budget._id)
    setFormData({
      period: budget.period,
      scope: budget.scope,
      category: budget.scope === 'category' ? budget.category || '' : '',
      amount: String(budget.amount),
    })
    setFormError('')
    setShowForm(true)
  }

  const handleDelete = (budget) => {
    setActionError('')
    setConfirmBudget(budget)
  }

  const confirmDeleteBudget = async () => {
    if (!confirmBudget) return
    const budget = confirmBudget
    try {
      setDeletingId(budget._id)
      await deleteBudget(budget._id)

      if (editingBudgetId === budget._id) {
        resetForm()
      }

      if (onRefreshBudgets) {
        await onRefreshBudgets()
      }
    } catch (error) {
      setActionError(error.message || 'Failed to delete budget.')
    } finally {
      setDeletingId(null)
      setConfirmBudget(null)
    }
  }

  return (
    <section className="budgets-page">
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Smart Budget Management</h3>
            <p>
              Set monthly and weekly spending limits and track actual spending in real time.
            </p>
          </div>

          <div className="budgets-header-actions">
            <div className="budget-filter-group" role="tablist" aria-label="Filter budgets by period">
              {[
                { key: 'all', label: 'All' },
                { key: 'monthly', label: 'Monthly' },
                { key: 'weekly', label: 'Weekly' },
              ].map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  role="tab"
                  aria-selected={periodFilter === tab.key}
                  className={`budget-filter-tab ${
                    periodFilter === tab.key ? 'active' : ''
                  }`}
                  onClick={() => setPeriodFilter(tab.key)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="add-transaction-button"
              onClick={handleToggleForm}
            >
              {showForm ? '✕ Cancel' : '+ Create Budget'}
            </button>
          </div>
        </div>

        <div className="budgets-summary-grid">
          <div className="budget-summary-card">
            <span>Active Budgets</span>
            <h3>{summary.totalCount}</h3>
            <p>
              {summary.monthlyCount} monthly · {summary.weeklyCount} weekly
            </p>
          </div>

          <div className="budget-summary-card">
            <span>Within Budget</span>
            <h3>{summary.withinBudgetCount}</h3>
            <p>Budgets currently under limit</p>
          </div>

          <div className="budget-summary-card">
            <span>Over Budget</span>
            <h3 className={summary.overBudgetCount > 0 ? 'budget-value-over' : ''}>
              {summary.overBudgetCount}
            </h3>
            <p>Budgets exceeding target limit</p>
          </div>

          <div className="budget-summary-card">
            <span>Actual Expenses</span>
            <h3>Rs. {formatAmount(summary.periodExpenses)}</h3>
            <p>{summary.periodExpensesLabel}</p>
          </div>
        </div>

        {notifications.length > 0 && (
          <div className="budget-alerts-strip" aria-label="Active budget check-ins">
            <div className="budget-alerts-strip-header">
              <div>
                <h4>Budget Check-ins</h4>
                <p>Supportive updates based on your recorded spending.</p>
              </div>
              <span className="budget-alerts-count">
                {notifications.length} active
              </span>
            </div>

            <div className="budget-alerts-strip-list">
              {notifications.slice(0, 4).map((alert) => (
                <div
                  key={alert._id}
                  className={`budget-alert-banner severity-${
                    alert.severity || 'info'
                  } ${alert.isRead ? 'read' : 'unread'}`}
                >
                  <div className="budget-alert-banner-content">
                    <div className="budget-alert-banner-heading">
                      <strong>{alert.title}</strong>
                      <span
                        className={`notification-threshold-badge severity-${
                          alert.severity || 'info'
                        }`}
                      >
                        {alert.thresholdKey === 'exceeded' || alert.isOverBudget
                          ? 'Over 100%'
                          : `${alert.thresholdPercent || alert.thresholdKey}%`}
                      </span>
                    </div>
                    <p>{alert.message}</p>
                  </div>

                  <div className="budget-alert-banner-actions">
                    {!alert.isRead && onMarkNotificationRead && (
                      <button
                        type="button"
                        className="notification-action-btn"
                        onClick={() => onMarkNotificationRead(alert._id, true)}
                      >
                        Mark read
                      </button>
                    )}
                    {onDismissNotification && (
                      <button
                        type="button"
                        className="notification-action-btn dismiss"
                        onClick={() => onDismissNotification(alert._id)}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {showForm && (
          <form className="transaction-form budget-form" onSubmit={handleSubmit}>
            <h3>{editingBudgetId ? 'Edit Budget' : 'Create a New Budget'}</h3>

            <div className="form-grid">
              <div className="form-group">
                <label htmlFor="budget-period">Period *</label>
                <select
                  id="budget-period"
                  name="period"
                  value={formData.period}
                  onChange={handleFormChange}
                >
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="budget-scope">Budget Scope *</label>
                <select
                  id="budget-scope"
                  name="scope"
                  value={formData.scope}
                  onChange={handleFormChange}
                >
                  <option value="category">Category Budget</option>
                  <option value="overall">Overall Budget (All Expenses)</option>
                </select>
              </div>

              {formData.scope === 'category' && (
                <div className="form-group">
                  <label htmlFor="budget-category">Category *</label>
                  <input
                    id="budget-category"
                    type="text"
                    name="category"
                    list="budget-category-suggestions"
                    placeholder="e.g. Food, Transport, Utilities"
                    value={formData.category}
                    onChange={handleFormChange}
                    maxLength={80}
                    required
                  />
                  <datalist id="budget-category-suggestions">
                    {categorySuggestions.map((category) => (
                      <option key={category} value={category} />
                    ))}
                  </datalist>
                </div>
              )}

              <div className="form-group">
                <label htmlFor="budget-amount">Budget Amount (Rs.) *</label>
                <input
                  id="budget-amount"
                  type="number"
                  name="amount"
                  placeholder="Enter budget limit"
                  min="0.01"
                  step="0.01"
                  value={formData.amount}
                  onChange={handleFormChange}
                  required
                />
              </div>
            </div>

            {formError && <p className="form-error" role="alert">{formError}</p>}

            <div className="budget-form-actions">
              <button
                type="submit"
                className="save-transaction-button"
                disabled={saving}
              >
                {saving
                  ? editingBudgetId
                    ? 'Updating...'
                    : 'Creating...'
                  : editingBudgetId
                    ? 'Update Budget'
                    : 'Create Budget'}
              </button>

              <button
                type="button"
                className="budget-cancel-button"
                onClick={resetForm}
                disabled={saving}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {loadError && (
          <div className="budget-load-error">
            <p className="form-error" role="alert">{loadError}</p>
            {onRefreshBudgets && (
              <button
                type="button"
                className="text-button"
                onClick={onRefreshBudgets}
              >
                Retry
              </button>
            )}
          </div>
        )}

        {loading ? (
          <p className="muted-text">Loading your budgets...</p>
        ) : filteredBudgets.length === 0 ? (
          <div className="goal-empty-state">
            <h3>
              {budgets.length === 0
                ? 'No budgets created yet'
                : `No ${periodFilter} budgets found`}
            </h3>
            <p>
              {budgets.length === 0
                ? 'Create a monthly or weekly budget for all expenses or a specific category to track your spending.'
                : 'Switch the period filter or create a new budget for this timeframe.'}
            </p>
          </div>
        ) : (
          <div className="budget-cards-grid">
            {filteredBudgets.map((budget) => {
              const percentage = Number(budget.percentageUsed) || 0
              const clampedWidth = Math.min(100, Math.max(0, percentage))
              const remaining = Number(budget.remainingAmount) || 0
              const isOver = Boolean(budget.isOverBudget)
              const fillClass = isOver
                ? 'budget-fill-over'
                : percentage >= 80
                  ? 'budget-fill-near'
                  : 'budget-fill-healthy'

              const statusLabel = isOver
                ? 'Over Budget'
                : percentage >= 100
                  ? 'Limit Reached'
                  : 'Within Budget'

              const statusClass = isOver
                ? 'over'
                : percentage >= 80
                  ? 'near'
                  : 'healthy'

              const title =
                budget.scope === 'overall'
                  ? 'Overall Spending'
                  : budget.category

              return (
                <article className="budget-card" key={budget._id}>
                  <div className="budget-card-header">
                    <div className="budget-card-title-group">
                      <span className="budget-card-icon" aria-hidden="true">
                        {budget.scope === 'overall' ? '◈' : '◔'}
                      </span>
                      <div>
                        <h4>{title}</h4>
                        <span className="budget-card-subtitle">
                          {budget.scope === 'overall'
                            ? 'All expense categories'
                            : 'Category budget'}
                          {budget.periodRange?.label
                            ? ` · ${budget.periodRange.label}`
                            : ''}
                        </span>
                      </div>
                    </div>

                    <div className="budget-badges">
                      <span className={`budget-period-badge ${budget.period}`}>
                        {budget.period === 'weekly' ? 'Weekly' : 'Monthly'}
                      </span>
                      <span className={`budget-status-badge ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </div>
                  </div>

                  <div className="budget-progress-section">
                    <div className="budget-progress-header">
                      <span>Spending Progress</span>
                      <strong className={isOver ? 'budget-value-over' : ''}>
                        {percentage.toFixed(1)}% used
                      </strong>
                    </div>

                    <div
                      className="progress-track budget-progress-track"
                      role="progressbar"
                      aria-valuenow={Math.round(percentage)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${title} budget progress`}
                    >
                      <div
                        className={`progress-fill ${fillClass}`}
                        style={{ width: `${clampedWidth}%` }}
                      />
                    </div>
                  </div>

                  <div className="budget-metrics-grid">
                    <div className="budget-metric">
                      <span>Budget</span>
                      <strong>Rs. {formatAmount(budget.amount)}</strong>
                    </div>

                    <div className="budget-metric">
                      <span>Spent</span>
                      <strong>Rs. {formatAmount(budget.spentAmount)}</strong>
                    </div>

                    <div className="budget-metric">
                      <span>{isOver ? 'Over By' : 'Remaining'}</span>
                      <strong
                        className={
                          isOver ? 'budget-value-over' : 'budget-value-healthy'
                        }
                      >
                        Rs. {formatAmount(Math.abs(remaining))}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>Used</span>
                      <strong className={isOver ? 'budget-value-over' : ''}>
                        {percentage.toFixed(1)}%
                      </strong>
                    </div>
                  </div>

                  <div className="budget-card-footer">
                    <span className="budget-date-range">
                      {budget.periodRange?.startDate && budget.periodRange?.endDate
                        ? `${budget.periodRange.startDate} to ${budget.periodRange.endDate} (Asia/Colombo)`
                        : 'Asia/Colombo'}
                    </span>

                    <div className="transaction-actions">
                      <button
                        type="button"
                        className="edit-transaction-button"
                        onClick={() => handleEdit(budget)}
                      >
                        Edit
                      </button>

                      <button
                        type="button"
                        className="delete-transaction-button"
                        onClick={() => handleDelete(budget)}
                        disabled={deletingId === budget._id}
                      >
                        {deletingId === budget._id ? 'Deleting...' : 'Delete'}
                      </button>
                    </div>
                  </div>
                </article>
              )
            })}
          </div>
        )}
        {actionError && (
          <p className="form-error" role="alert" style={{ marginTop: '12px' }}>
            {actionError}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(confirmBudget)}
        title="Delete budget?"
        message={
          confirmBudget
            ? `Are you sure you want to delete "${
                confirmBudget.scope === 'overall'
                  ? `Overall ${confirmBudget.period === 'weekly' ? 'Weekly' : 'Monthly'} Budget`
                  : `${confirmBudget.category} (${confirmBudget.period === 'weekly' ? 'Weekly' : 'Monthly'})`
              }"? Your recorded transactions will not be affected.`
            : ''
        }
        confirmLabel="Delete Budget"
        danger
        busy={Boolean(deletingId)}
        onConfirm={confirmDeleteBudget}
        onCancel={() => !deletingId && setConfirmBudget(null)}
      />
    </section>
  )
}

export default Budgets
