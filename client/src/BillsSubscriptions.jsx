import { useMemo, useRef, useState } from 'react'
import {
  addBill,
  updateBill,
  payBill,
  markBillUnpaid,
  deleteBill,
  createIdempotencyKey,
} from './api/api'
import { formatDisplayDate, getDateKey } from './utils/dateUtils'
import { ConfirmDialog } from './components/FinTechVisuals'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

const FREQUENCY_LABELS = {
  one_time: 'One-Time',
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  yearly: 'Yearly',
}

const createEmptyForm = () => ({
  name: '',
  kind: 'bill',
  provider: '',
  amount: '',
  category: 'Bills',
  billingFrequency: 'monthly',
  dueDate: getDateKey(new Date()),
  reminderDaysBefore: '3',
  notes: '',
  linkRecurring: false,
})

function BillsSubscriptions({
  bills = [],
  summary = null,
  loading = false,
  loadError = '',
  onRefreshAll,
}) {
  const [activeTab, setActiveTab] = useState('all')
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [formData, setFormData] = useState(createEmptyForm)
  const [formError, setFormError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [busyId, setBusyId] = useState(null)
  const payIdemRef = useRef({ signature: '', key: '' })
  const [actionError, setActionError] = useState('')
  const [confirmDeleteItem, setConfirmDeleteItem] = useState(null)

  const filteredItems = useMemo(() => {
    if (activeTab === 'all') return bills
    if (activeTab === 'bill' || activeTab === 'subscription') {
      return bills.filter((item) => item.kind === activeTab)
    }
    if (activeTab === 'overdue') {
      return bills.filter((item) => item.isOverdue)
    }
    if (activeTab === 'paid') {
      return bills.filter((item) => item.effectiveStatus === 'paid')
    }
    return bills
  }, [bills, activeTab])

  const stats = summary || {
    monthlySubscriptionCost: 0,
    yearlySubscriptionCost: 0,
    monthlyBillsCost: 0,
    overdueCount: 0,
    dueSoonCount: 0,
    upcomingDueTotal: 0,
    upcomingReminders: [],
  }

  const resetForm = () => {
    setFormData(createEmptyForm())
    setEditingId(null)
    setFormError('')
    setShowForm(false)
  }

  const handleFormChange = (event) => {
    const { name, value, type, checked } = event.target
    setFormData((prev) => {
      if (name === 'kind') {
        const defaultCategory =
          value === 'subscription' ? 'Subscriptions' : 'Bills'
        return {
          ...prev,
          kind: value,
          category:
            prev.category === 'Bills' || prev.category === 'Subscriptions' || !prev.category
              ? defaultCategory
              : prev.category,
        }
      }
      return {
        ...prev,
        [name]: type === 'checkbox' ? checked : value,
      }
    })
  }

  const handleSubmit = async (event) => {
    event.preventDefault()
    setFormError('')
    setNotice('')

    const numericAmount = Number(formData.amount)
    if (!formData.name.trim()) {
      setFormError('Please enter a bill or subscription name.')
      return
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setFormError('Amount must be greater than zero.')
      return
    }
    if (!formData.dueDate) {
      setFormError('Please select a due date.')
      return
    }

    const payload = {
      name: formData.name.trim(),
      kind: formData.kind,
      provider: formData.provider.trim(),
      amount: numericAmount,
      category: formData.category.trim() || 'Bills',
      billingFrequency: formData.billingFrequency,
      dueDate: formData.dueDate,
      reminderDaysBefore: Number(formData.reminderDaysBefore || 3),
      notes: formData.notes.trim(),
      ...(!editingId ? { linkRecurring: Boolean(formData.linkRecurring) } : {}),
    }

    try {
      setSaving(true)

      if (editingId) {
        await updateBill(editingId, payload)
        setNotice('Updated successfully.')
      } else {
        await addBill(payload)
        setNotice(
          `${formData.kind === 'subscription' ? 'Subscription' : 'Bill'} added successfully.`
        )
      }

      if (onRefreshAll) {
        await onRefreshAll()
      }

      resetForm()
    } catch (error) {
      setFormError(error.message || 'Failed to save item.')
    } finally {
      setSaving(false)
    }
  }

  const handleEdit = (item) => {
    setEditingId(item._id)
    setFormData({
      name: item.name,
      kind: item.kind,
      provider: item.provider || '',
      amount: String(item.amount),
      category: item.category || 'Bills',
      billingFrequency: item.billingFrequency,
      dueDate: item.dueDate,
      reminderDaysBefore: String(item.reminderDaysBefore ?? 3),
      notes: item.notes || '',
      linkRecurring: false,
    })
    setFormError('')
    setShowForm(true)
  }

  const handlePay = async (item) => {
    setNotice('')
    setActionError('')
    const signature = `${item._id}:${item.dueDate}:${item.paidCount ?? 0}`
    if (
      payIdemRef.current.signature !== signature ||
      !payIdemRef.current.key
    ) {
      payIdemRef.current = {
        signature,
        key: createIdempotencyKey('billpay'),
      }
    }
    try {
      setBusyId(item._id)
      const res = await payBill(item._id, true, {
        expectedDueDate: item.dueDate,
        idempotencyKey: payIdemRef.current.key,
      })
      payIdemRef.current = { signature: '', key: '' }
      setNotice(res.message || 'Payment recorded.')
      if (onRefreshAll) {
        await onRefreshAll()
      }
    } catch (error) {
      if (error?.status === 409 || error?.duplicate) {
        payIdemRef.current = { signature: '', key: '' }
        if (onRefreshAll) {
          await onRefreshAll()
        }
      }
      setActionError(error.message || 'Failed to mark as paid.')
    } finally {
      setBusyId(null)
    }
  }

  const handleMarkUnpaid = async (item) => {
    setNotice('')
    setActionError('')
    try {
      setBusyId(item._id)
      await markBillUnpaid(item._id)
      setNotice(`"${item.name}" marked as unpaid.`)
      if (onRefreshAll) {
        await onRefreshAll()
      }
    } catch (error) {
      setActionError(error.message || 'Failed to mark as unpaid.')
    } finally {
      setBusyId(null)
    }
  }

  const handleDelete = (item) => {
    setActionError('')
    setConfirmDeleteItem(item)
  }

  const confirmDelete = async () => {
    if (!confirmDeleteItem) return
    const item = confirmDeleteItem
    try {
      setBusyId(item._id)
      await deleteBill(item._id)
      if (editingId === item._id) resetForm()
      setNotice(`"${item.name}" deleted.`)
      if (onRefreshAll) {
        await onRefreshAll()
      }
    } catch (error) {
      setActionError(error.message || 'Failed to delete item.')
    } finally {
      setBusyId(null)
      setConfirmDeleteItem(null)
    }
  }

  return (
    <section className="budgets-page">
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Bills & Subscription Management</h3>
            <p>
              Track due dates, upcoming reminders, paid/overdue bills, and recurring subscription costs.
            </p>
          </div>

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
            {showForm ? '✕ Cancel' : '+ Add Bill / Sub'}
          </button>
        </div>

        <div className="budgets-summary-grid">
          <div className="budget-summary-card">
            <span>Monthly Subscriptions</span>
            <h3>Rs. {formatAmount(stats.monthlySubscriptionCost)}</h3>
            <p>Rs. {formatAmount(stats.yearlySubscriptionCost)} / year est.</p>
          </div>

          <div className="budget-summary-card">
            <span>Monthly Recurring Bills</span>
            <h3>Rs. {formatAmount(stats.monthlyBillsCost)}</h3>
            <p>Estimated monthly bill commitment</p>
          </div>

          <div className="budget-summary-card">
            <span>Overdue & Due Soon</span>
            <h3 className={stats.overdueCount > 0 ? 'budget-value-over' : ''}>
              {stats.overdueCount} / {stats.dueSoonCount}
            </h3>
            <p>Overdue · due within reminder window</p>
          </div>

          <div className="budget-summary-card">
            <span>Upcoming Due Total</span>
            <h3>Rs. {formatAmount(stats.upcomingDueTotal)}</h3>
            <p>Overdue + upcoming reminders</p>
          </div>
        </div>

        {Array.isArray(stats.upcomingReminders) &&
          stats.upcomingReminders.length > 0 && (
            <div className="budget-alerts-strip" aria-label="Upcoming payment reminders">
              <div className="budget-alerts-strip-header">
                <div>
                  <h4>Upcoming Payment Reminders</h4>
                  <p>Stay ahead of due dates with one-click payment recording.</p>
                </div>
                <span className="budget-alerts-count">
                  {stats.upcomingReminders.length} reminder
                  {stats.upcomingReminders.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="budget-alerts-strip-list">
                {stats.upcomingReminders.slice(0, 5).map((reminder) => (
                  <div
                    key={reminder._id}
                    className={`budget-alert-banner ${
                      reminder.urgency === 'overdue' ? 'unread' : ''
                    }`}
                  >
                    <div className="budget-alert-banner-content">
                      <div className="budget-alert-banner-heading">
                        <strong>{reminder.name}</strong>
                        <span
                          className={`notification-threshold-badge ${
                            reminder.urgency === 'overdue'
                              ? 'severity-over'
                              : 'severity-attention'
                          }`}
                        >
                          {reminder.urgency === 'overdue'
                            ? 'Overdue'
                            : 'Due Soon'}
                        </span>
                      </div>
                      <p>
                        {reminder.message} · Rs. {formatAmount(reminder.amount)}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        {notice && (
          <div className="recurring-notice">
            <span>{notice}</span>
            <button
              type="button"
              className="text-button"
              onClick={() => setNotice('')}
            >
              Dismiss
            </button>
          </div>
        )}

        {showForm && (
          <form className="transaction-form budget-form" onSubmit={handleSubmit}>
            <h3>
              {editingId ? 'Edit Bill / Subscription' : 'Add Bill or Subscription'}
            </h3>

            <div className="form-grid">
              <div className="form-group">
                <label htmlFor="bill-kind">Type *</label>
                <select
                  id="bill-kind"
                  name="kind"
                  value={formData.kind}
                  onChange={handleFormChange}
                >
                  <option value="bill">Bill</option>
                  <option value="subscription">Subscription</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="bill-name">Name *</label>
                <input
                  id="bill-name"
                  type="text"
                  name="name"
                  placeholder="e.g. Electricity Bill, Spotify"
                  value={formData.name}
                  onChange={handleFormChange}
                  maxLength={120}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-provider">Provider</label>
                <input
                  id="bill-provider"
                  type="text"
                  name="provider"
                  placeholder="e.g. CEB, Dialog, Netflix"
                  value={formData.provider}
                  onChange={handleFormChange}
                  maxLength={120}
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-amount">Amount (Rs.) *</label>
                <input
                  id="bill-amount"
                  type="number"
                  name="amount"
                  min="0.01"
                  step="0.01"
                  placeholder="Enter amount"
                  value={formData.amount}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-category">Category *</label>
                <input
                  id="bill-category"
                  type="text"
                  name="category"
                  placeholder="e.g. Utilities, Subscriptions, Internet"
                  value={formData.category}
                  onChange={handleFormChange}
                  maxLength={80}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-frequency">Billing Frequency *</label>
                <select
                  id="bill-frequency"
                  name="billingFrequency"
                  value={formData.billingFrequency}
                  onChange={handleFormChange}
                >
                  <option value="monthly">Monthly</option>
                  <option value="weekly">Weekly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="yearly">Yearly</option>
                  <option value="one_time">One-Time</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="bill-due">Due Date *</label>
                <input
                  id="bill-due"
                  type="date"
                  name="dueDate"
                  value={formData.dueDate}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-reminder">Remind Days Before</label>
                <input
                  id="bill-reminder"
                  type="number"
                  name="reminderDaysBefore"
                  min="0"
                  max="30"
                  step="1"
                  value={formData.reminderDaysBefore}
                  onChange={handleFormChange}
                />
              </div>

              <div className="form-group">
                <label htmlFor="bill-notes">Notes</label>
                <input
                  id="bill-notes"
                  type="text"
                  name="notes"
                  placeholder="Optional account or plan note"
                  value={formData.notes}
                  onChange={handleFormChange}
                  maxLength={500}
                />
              </div>
            </div>

            {!editingId &&
              ['weekly', 'monthly', 'yearly'].includes(
                formData.billingFrequency
              ) && (
                <label className="bill-checkbox-row">
                  <input
                    type="checkbox"
                    name="linkRecurring"
                    checked={formData.linkRecurring}
                    onChange={handleFormChange}
                  />
                  Also link a Recurring Transaction schedule for automatic tracking
                </label>
              )}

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
                    : 'Saving...'
                  : editingId
                    ? 'Update'
                    : 'Save'}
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
          <div className="budget-filter-group" role="tablist" aria-label="Filter bills and subscriptions">
            {[
              { key: 'all', label: 'All' },
              { key: 'bill', label: 'Bills' },
              { key: 'subscription', label: 'Subscriptions' },
              { key: 'overdue', label: 'Overdue' },
              { key: 'paid', label: 'Paid' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={`budget-filter-tab ${
                  activeTab === tab.key ? 'active' : ''
                }`}
                onClick={() => setActiveTab(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loadError && <p className="form-error" role="alert">{loadError}</p>}

        {loading ? (
          <p className="muted-text">Loading bills and subscriptions...</p>
        ) : filteredItems.length === 0 ? (
          <div className="goal-empty-state">
            <h3>No bills or subscriptions found</h3>
            <p>
              Add utility bills, rent, or recurring subscriptions to keep track of due dates and monthly costs.
            </p>
          </div>
        ) : (
          <div className="budget-cards-grid">
            {filteredItems.map((item) => {
              const isBusy = busyId === item._id
              const statusClass =
                item.effectiveStatus === 'paid'
                  ? 'status-active'
                  : item.isOverdue
                    ? 'status-cancelled'
                    : item.isDueSoon
                      ? 'status-paused'
                      : 'status-completed'
              const statusText =
                item.effectiveStatus === 'paid'
                  ? 'Paid'
                  : item.isOverdue
                    ? 'Overdue'
                    : item.isDueSoon
                      ? 'Due Soon'
                      : 'Unpaid'

              return (
                <article className="budget-card" key={item._id}>
                  <div className="budget-card-header">
                    <div className="budget-card-title-group">
                      <span className="budget-card-icon" aria-hidden="true">
                        {item.kind === 'subscription' ? '◈' : '🧾'}
                      </span>
                      <div>
                        <h4>{item.name}</h4>
                        <span className="budget-card-subtitle">
                          {item.provider ? `${item.provider} · ` : ''}
                          {item.category} ·{' '}
                          {FREQUENCY_LABELS[item.billingFrequency] ||
                            item.billingFrequency}
                        </span>
                      </div>
                    </div>

                    <div className="budget-badges">
                      <span className={`recurring-status-badge ${statusClass}`}>
                        {statusText}
                      </span>
                      <strong className="amount-expense">
                        Rs. {formatAmount(item.amount)}
                      </strong>
                    </div>
                  </div>

                  <div className="budget-metrics-grid">
                    <div className="budget-metric">
                      <span>Due Date</span>
                      <strong>
                        {formatDisplayDate(item.dueDate) || item.dueDate}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>Monthly Est.</span>
                      <strong>
                        {item.monthlyEquivalent > 0
                          ? `Rs. ${formatAmount(item.monthlyEquivalent)}`
                          : 'One-Time'}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>Yearly Est.</span>
                      <strong>
                        {item.yearlyEquivalent > 0
                          ? `Rs. ${formatAmount(item.yearlyEquivalent)}`
                          : 'One-Time'}
                      </strong>
                    </div>

                    <div className="budget-metric">
                      <span>Payments</span>
                      <strong>{Number(item.paidCount) || 0}x</strong>
                    </div>
                  </div>

                  <div className="budget-card-footer">
                    <span className="budget-date-range">
                      {item.lastPaidDate
                        ? `Last paid: ${formatDisplayDate(item.lastPaidDate) || item.lastPaidDate}`
                        : `Reminder: ${item.reminderDaysBefore ?? 3} day(s) before`}
                      {item.recurringRule ? ' · Linked to Recurring' : ''}
                    </span>

                    <div className="recurring-card-actions">
                      {item.effectiveStatus !== 'paid' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handlePay(item)}
                          disabled={isBusy}
                        >
                          {isBusy ? 'Recording...' : '✓ Mark Paid'}
                        </button>
                      )}

                      {item.effectiveStatus === 'paid' &&
                        item.billingFrequency === 'one_time' && (
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => handleMarkUnpaid(item)}
                            disabled={isBusy}
                          >
                            Mark Unpaid
                          </button>
                        )}

                      <button
                        type="button"
                        className="notification-action-btn"
                        onClick={() => handleEdit(item)}
                        disabled={isBusy}
                      >
                        Edit
                      </button>

                      <button
                        type="button"
                        className="delete-transaction-button"
                        onClick={() => handleDelete(item)}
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
        open={Boolean(confirmDeleteItem)}
        title={`Delete "${confirmDeleteItem?.name || ''}"?`}
        message="Recorded payment transactions will remain untouched in your transaction history."
        confirmLabel="Delete Bill / Sub"
        danger
        busy={Boolean(busyId)}
        onConfirm={confirmDelete}
        onCancel={() => !busyId && setConfirmDeleteItem(null)}
      />
    </section>
  )
}

export default BillsSubscriptions
