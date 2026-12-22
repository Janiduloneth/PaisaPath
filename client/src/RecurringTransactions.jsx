import { useMemo, useState } from 'react'
import {
  addRecurringTransaction,
  updateRecurringTransaction,
  pauseRecurringTransaction,
  resumeRecurringTransaction,
  cancelRecurringTransaction,
  deleteRecurringTransaction,
  processRecurringTransactions,
} from './api/api'
import { formatDisplayDate, getDateKey } from './utils/dateUtils'
import { ConfirmDialog } from './components/FinTechVisuals'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

const FREQUENCY_LABELS = {
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
}

const createEmptyForm = () => ({
  name: '',
  amount: '',
  category: '',
  type: 'expense',
  frequency: 'monthly',
  startDate: getDateKey(new Date()),
  endDate: '',
  description: '',
})

function RecurringTransactions({
  rules = [],
  summary = null,
  transactions = [],
  loading = false,
  loadError = '',
  onRefreshAll,
}) {
  const [statusFilter, setStatusFilter] = useState('all')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [formData, setFormData] = useState(createEmptyForm)
  const [formError, setFormError] = useState('')
  const [statusNotice, setStatusNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const [actionError, setActionError] = useState('')
  const [confirmAction, setConfirmAction] = useState(null)

  const categorySuggestions = useMemo(() => {
    const seen = new Map()
    transactions.forEach((tx) => {
      const trimmed = (tx.category || '').trim()
      if (!trimmed) return
      const key = trimmed.toLowerCase()
      if (!seen.has(key)) seen.set(key, trimmed)
    })
    ;[
      'Salary',
      'Freelance',
      'Rent',
      'Utilities',
      'Internet',
      'Groceries',
      'Transport',
      'Insurance',
      'Subscriptions',
      'Other',
    ].forEach((cat) => {
      const key = cat.toLowerCase()
      if (!seen.has(key)) seen.set(key, cat)
    })
    return Array.from(seen.values()).sort((a, b) => a.localeCompare(b))
  }, [transactions])

  const filteredRules = useMemo(() => {
    if (statusFilter === 'all') return rules
    return rules.filter((rule) => rule.status === statusFilter)
  }, [rules, statusFilter])

  const computedSummary = useMemo(() => {
    if (summary) return summary
    return {
      activeCount: rules.filter((r) => r.status === 'active').length,
      pausedCount: rules.filter((r) => r.status === 'paused').length,
      monthlyRecurringIncome: 0,
      monthlyRecurringExpenses: 0,
      totalGeneratedCount: rules.reduce(
        (sum, r) => sum + (Number(r.occurrenceCount) || 0),
        0
      ),
    }
  }, [rules, summary])

  const resetForm = () => {
    setFormData(createEmptyForm())
    setEditingId(null)
    setFormError('')
    setShowForm(false)
  }

  const handleFormChange = (event) => {
    const { name, value } = event.target
    setFormData((prev) => ({ ...prev, [name]: value }))
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setFormError('')
    setStatusNotice('')

    const numericAmount = Number(formData.amount)
    if (!formData.name.trim() || !formData.category.trim()) {
      setFormError('Please enter both a name and a category.')
      return
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setFormError('Amount must be greater than zero.')
      return
    }
    if (!formData.startDate) {
      setFormError('Please select a start date.')
      return
    }
    if (formData.endDate && formData.endDate < formData.startDate) {
      setFormError('End date cannot be earlier than start date.')
      return
    }

    const payload = {
      name: formData.name.trim(),
      amount: numericAmount,
      category: formData.category.trim(),
      type: formData.type,
      frequency: formData.frequency,
      startDate: formData.startDate,
      endDate: formData.endDate || null,
      description: formData.description.trim(),
    }

    try {
      setSaving(true)

      if (editingId) {
        await updateRecurringTransaction(editingId, payload)
        setStatusNotice('Recurring schedule updated.')
      } else {
        const res = await addRecurringTransaction(payload)
        setStatusNotice(
          res.generatedCount > 0
            ? `Schedule created and ${res.generatedCount} due transaction(s) recorded.`
            : 'Recurring schedule created.'
        )
      }

      if (onRefreshAll) {
        await onRefreshAll()
      }

      resetForm()
    } catch (error) {
      setFormError(error.message || 'Failed to save recurring schedule.')
    } finally {
      setSaving(false)
    }
  }

  const handleEdit = (rule) => {
    setEditingId(rule._id)
    setFormData({
      name: rule.name,
      amount: String(rule.amount),
      category: rule.category,
      type: rule.type,
      frequency: rule.frequency,
      startDate: rule.startDate,
      endDate: rule.endDate || '',
      description: rule.description || '',
    })
    setFormError('')
    setShowForm(true)
  }

  const handleRunDueNow = async () => {
    setStatusNotice('')
    setActionError('')
    try {
      setSyncing(true)
      const res = await processRecurringTransactions()
      setStatusNotice(res.message || 'Recurring schedules checked.')
      if (onRefreshAll) {
        await onRefreshAll()
      }
    } catch (error) {
      setActionError(error.message || 'Failed to process due transactions.')
    } finally {
      setSyncing(false)
    }
  }

  const executeRuleAction = async (rule, action) => {
    setStatusNotice('')
    setActionError('')
    try {
      setBusyId(rule._id)
      if (action === 'pause') {
        await pauseRecurringTransaction(rule._id)
        setStatusNotice(`"${rule.name}" paused.`)
      } else if (action === 'resume') {
        const res = await resumeRecurringTransaction(rule._id)
        setStatusNotice(res.message || `"${rule.name}" resumed.`)
      } else if (action === 'cancel') {
        await cancelRecurringTransaction(rule._id)
        setStatusNotice(`"${rule.name}" cancelled.`)
      } else if (action === 'delete') {
        await deleteRecurringTransaction(rule._id)
        if (editingId === rule._id) resetForm()
        setStatusNotice(`"${rule.name}" deleted.`)
      }

      if (onRefreshAll) {
        await onRefreshAll()
      }
    } catch (error) {
      setActionError(error.message || 'Action failed.')
    } finally {
      setBusyId(null)
      setConfirmAction(null)
    }
  }

  const handleAction = (rule, action) => {
    if (action === 'cancel' || action === 'delete') {
      setConfirmAction({ rule, action })
      return
    }
    executeRuleAction(rule, action)
  }

  return (
    <section className="budgets-page">
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Recurring Transactions</h3>
            <p>
              Automate daily, weekly, monthly, and yearly income and expenses in Asia/Colombo time.
            </p>
          </div>

          <div className="budgets-header-actions">
            <button
              type="button"
              className="budget-cancel-button"
              onClick={handleRunDueNow}
              disabled={syncing}
            >
              {syncing ? 'Checking...' : '↻ Sync Due Now'}
            </button>

            <button
              type="button"
              className="add-transaction-button"
              onClick={() => {
                if (showForm) {
                  resetForm()
                } else {
                  setEditingId(null)
                  setFormData(createEmptyForm())
                  setFormError('')
                  setShowForm(true)
                }
              }}
            >
              {showForm ? '✕ Cancel' : '+ New Schedule'}
            </button>
          </div>
        </div>

        <div className="budgets-summary-grid">
          <div className="budget-summary-card">
            <span>Active Schedules</span>
            <h3>{computedSummary.activeCount}</h3>
            <p>{computedSummary.pausedCount} paused</p>
          </div>

          <div className="budget-summary-card">
            <span>Est. Monthly Income</span>
            <h3>Rs. {formatAmount(computedSummary.monthlyRecurringIncome)}</h3>
            <p>Active recurring income</p>
          </div>

          <div className="budget-summary-card">
            <span>Est. Monthly Expenses</span>
            <h3>Rs. {formatAmount(computedSummary.monthlyRecurringExpenses)}</h3>
            <p>Active recurring expenses</p>
          </div>

          <div className="budget-summary-card">
            <span>Generated Entries</span>
            <h3>{computedSummary.totalGeneratedCount}</h3>
            <p>Auto-recorded transactions</p>
          </div>
        </div>

        {statusNotice && (
          <div className="recurring-notice" role="status">
            <span>{statusNotice}</span>
            <button
              type="button"
              className="text-button"
              onClick={() => setStatusNotice('')}
            >
              Dismiss
            </button>
          </div>
        )}

        {showForm && (
          <form className="transaction-form budget-form" onSubmit={handleSubmit}>
            <h3>
              {editingId ? 'Edit Recurring Schedule' : 'Create Recurring Schedule'}
            </h3>

            <div className="form-grid">
              <div className="form-group">
                <label htmlFor="rec-name">Name *</label>
                <input
                  id="rec-name"
                  type="text"
                  name="name"
                  placeholder="e.g. Monthly Salary, Apartment Rent"
                  value={formData.name}
                  onChange={handleFormChange}
                  maxLength={120}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="rec-amount">Amount (Rs.) *</label>
                <input
                  id="rec-amount"
                  type="number"
                  name="amount"
                  placeholder="Enter amount"
                  min="0.01"
                  step="0.01"
                  value={formData.amount}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="rec-type">Type *</label>
                <select
                  id="rec-type"
                  name="type"
                  value={formData.type}
                  onChange={handleFormChange}
                >
                  <option value="expense">Expense</option>
                  <option value="income">Income</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="rec-category">Category *</label>
                <input
                  id="rec-category"
                  type="text"
                  name="category"
                  list="recurring-category-suggestions"
                  placeholder="e.g. Salary, Rent, Utilities"
                  value={formData.category}
                  onChange={handleFormChange}
                  maxLength={80}
                  required
                />
                <datalist id="recurring-category-suggestions">
                  {categorySuggestions.map((cat) => (
                    <option key={cat} value={cat} />
                  ))}
                </datalist>
              </div>

              <div className="form-group">
                <label htmlFor="rec-frequency">Frequency *</label>
                <select
                  id="rec-frequency"
                  name="frequency"
                  value={formData.frequency}
                  onChange={handleFormChange}
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="rec-start">Start Date *</label>
                <input
                  id="rec-start"
                  type="date"
                  name="startDate"
                  value={formData.startDate}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="rec-end">End Date (Optional)</label>
                <input
                  id="rec-end"
                  type="date"
                  name="endDate"
                  value={formData.endDate}
                  min={formData.startDate || undefined}
                  onChange={handleFormChange}
                />
              </div>

              <div className="form-group">
                <label htmlFor="rec-desc">Description</label>
                <input
                  id="rec-desc"
                  type="text"
                  name="description"
                  placeholder="Optional note"
                  value={formData.description}
                  onChange={handleFormChange}
                  maxLength={500}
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
                  ? editingId
                    ? 'Updating...'
                    : 'Creating...'
                  : editingId
                    ? 'Update Schedule'
                    : 'Create Schedule'}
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

        <div className="recurring-filter-row">
          <div className="budget-filter-group" role="tablist" aria-label="Filter recurring schedules by status">
            {[
              { key: 'all', label: 'All' },
              { key: 'active', label: 'Active' },
              { key: 'paused', label: 'Paused' },
              { key: 'completed', label: 'Completed' },
              { key: 'cancelled', label: 'Cancelled' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={statusFilter === tab.key}
                className={`budget-filter-tab ${
                  statusFilter === tab.key ? 'active' : ''
                }`}
                onClick={() => setStatusFilter(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loadError && <p className="form-error" role="alert">{loadError}</p>}

        {loading ? (
          <p className="muted-text">Loading recurring schedules...</p>
        ) : filteredRules.length === 0 ? (
          <div className="goal-empty-state">
            <h3>
              {rules.length === 0
                ? 'No recurring transactions yet'
                : `No ${statusFilter} schedules`}
            </h3>
            <p>
              Set up recurring salary, rent, or regular expenses so PaisaPath records them automatically without duplicates.
            </p>
          </div>
        ) : (
          <div className="budget-cards-grid">
            {filteredRules.map((rule) => {
              const isBusy = busyId === rule._id
              return (
                <article className="budget-card" key={rule._id}>
                  <div className="budget-card-header">
                    <div className="budget-card-title-group">
                      <span className="budget-card-icon" aria-hidden="true">
                        {rule.type === 'income' ? '↙' : '↗'}
                      </span>
                      <div>
                        <h4>{rule.name}</h4>
                        <span className="budget-card-subtitle">
                          {rule.category} ·{' '}
                          {FREQUENCY_LABELS[rule.frequency] || rule.frequency}
                        </span>
                      </div>
                    </div>

                    <div className="budget-badges">
                      <span
                        className={`recurring-status-badge status-${rule.status}`}
                      >
                        {rule.status}
                      </span>
                      <span
                        className={
                          rule.type === 'income'
                            ? 'amount-income'
                            : 'amount-expense'
                        }
                      >
                        {rule.type === 'income' ? '+' : '-'}Rs.{' '}
                        {formatAmount(rule.amount)}
                      </span>
                    </div>
                  </div>

                  <div className="budget-metrics-grid">
                    <div className="budget-metric">
                      <span>Start Date</span>
                      <strong>{formatDisplayDate(rule.startDate) || rule.startDate}</strong>
                    </div>

                    <div className="budget-metric">
                      <span>Next Run</span>
                      <strong>
                        {rule.nextRunDate
                          ? formatDisplayDate(rule.nextRunDate) || rule.nextRunDate
                          : '—'}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>End Date</span>
                      <strong>
                        {rule.endDate
                          ? formatDisplayDate(rule.endDate) || rule.endDate
                          : 'Ongoing'}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>Recorded</span>
                      <strong>{Number(rule.occurrenceCount) || 0}x</strong>
                    </div>
                  </div>

                  {rule.description && (
                    <p className="muted-text">{rule.description}</p>
                  )}

                  <div className="budget-card-footer">
                    <span className="budget-date-range">
                      {rule.lastGeneratedDate
                        ? `Last recorded: ${formatDisplayDate(rule.lastGeneratedDate) || rule.lastGeneratedDate}`
                        : 'Not yet generated'}
                    </span>

                    <div className="recurring-card-actions">
                      {rule.status !== 'cancelled' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handleEdit(rule)}
                          disabled={isBusy}
                        >
                          Edit
                        </button>
                      )}

                      {rule.status === 'active' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handleAction(rule, 'pause')}
                          disabled={isBusy}
                        >
                          Pause
                        </button>
                      )}

                      {rule.status === 'paused' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handleAction(rule, 'resume')}
                          disabled={isBusy}
                        >
                          Resume
                        </button>
                      )}

                      {(rule.status === 'active' || rule.status === 'paused') && (
                        <button
                          type="button"
                          className="notification-action-btn dismiss"
                          onClick={() => handleAction(rule, 'cancel')}
                          disabled={isBusy}
                        >
                          Cancel
                        </button>
                      )}

                      <button
                        type="button"
                        className="delete-transaction-button"
                        onClick={() => handleAction(rule, 'delete')}
                        disabled={isBusy}
                      >
                        Delete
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
        open={Boolean(confirmAction)}
        title={
          confirmAction?.action === 'cancel'
            ? `Cancel "${confirmAction.rule.name}"?`
            : `Delete "${confirmAction?.rule?.name || ''}"?`
        }
        message="Already-recorded transactions will remain untouched in your transaction history."
        confirmLabel={confirmAction?.action === 'cancel' ? 'Cancel Schedule' : 'Delete Schedule'}
        danger
        busy={Boolean(busyId)}
        onConfirm={() =>
          confirmAction && executeRuleAction(confirmAction.rule, confirmAction.action)
        }
        onCancel={() => !busyId && setConfirmAction(null)}
      />
    </section>
  )
}

export default RecurringTransactions
