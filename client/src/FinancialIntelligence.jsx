import { useRef, useState } from 'react'
import {
  addNetWorthItem,
  updateNetWorthItem,
  deleteNetWorthItem,
  addDebtAccount,
  updateDebtAccount,
  recordDebtPayment,
  deleteDebtAccount,
  createIdempotencyKey,
} from './api/api'
import { formatDisplayDate } from './utils/dateUtils'
import {
  ConfirmDialog,
  HealthScoreGauge,
  NetWorthHistoryChart,
} from './components/FinTechVisuals'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

const DEBT_TYPE_LABELS = {
  credit_card: 'Credit Card',
  personal_loan: 'Personal Loan',
  student_loan: 'Student Loan',
  mortgage: 'Mortgage',
  auto_loan: 'Auto Loan',
  other: 'Other',
}

function FinancialIntelligence({
  intelligence = null,
  netWorthData = null,
  debtData = null,
  loading = false,
  loadError = '',
  onRefreshAll,
}) {
  const [section, setSection] = useState('overview')

  // Net Worth Item Form
  const [showNwForm, setShowNwForm] = useState(false)
  const [editingNwId, setEditingNwId] = useState(null)
  const [nwForm, setNwForm] = useState({
    name: '',
    itemType: 'asset',
    category: 'Cash & Bank',
    value: '',
    valuationType: 'verified',
    notes: '',
  })
  const [nwError, setNwError] = useState('')
  const [nwSaving, setNwSaving] = useState(false)
  const [payingDebtBusy, setPayingDebtBusy] = useState(false)
  const debtPayIdemRef = useRef({ signature: '', key: '' })

  // Debt Account Form
  const [showDebtForm, setShowDebtForm] = useState(false)
  const [editingDebtId, setEditingDebtId] = useState(null)
  const [debtForm, setDebtForm] = useState({
    name: '',
    lender: '',
    debtType: 'personal_loan',
    principalBalance: '',
    interestRate: '12',
    minimumPayment: '',
    extraPayment: '0',
    notes: '',
  })
  const [debtError, setDebtError] = useState('')
  const [debtSaving, setDebtSaving] = useState(false)
  const [payingDebtId, setPayingDebtId] = useState(null)
  const [paymentAmount, setPaymentAmount] = useState('')
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [confirmState, setConfirmState] = useState(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const health = intelligence?.healthScore || null
  const cashFlow = intelligence?.cashFlowForecast || null
  const categoryTrends = intelligence?.categoryTrends || []
  const behavior = intelligence?.spendingBehavior || null

  const nwSummary = netWorthData?.summary || {
    totalAssets: 0,
    verifiedAssets: 0,
    estimatedAssets: 0,
    totalLiabilities: 0,
    netWorth: 0,
  }
  const nwItems = netWorthData?.items || []
  const nwHistory = netWorthData?.history || []

  const debtSummary = debtData?.summary || {
    activeCount: 0,
    totalOutstanding: 0,
    totalMonthlyPayments: 0,
    weightedAverageApr: 0,
    avalancheOrder: [],
    snowballOrder: [],
  }
  const debts = debtData?.data || []

  const handleSaveNwItem = async (event) => {
    event.preventDefault()
    setNwError('')
    setNotice('')

    if (!nwForm.name.trim() || nwForm.value === '') {
      setNwError('Please enter a name and valuation amount.')
      return
    }

    try {
      setNwSaving(true)
      const payload = {
        name: nwForm.name.trim(),
        itemType: nwForm.itemType,
        category: nwForm.category.trim() || 'Other',
        value: Number(nwForm.value),
        valuationType: nwForm.valuationType,
        notes: nwForm.notes.trim(),
      }

      if (editingNwId) {
        await updateNetWorthItem(editingNwId, payload)
        setNotice('Valuation updated and net worth snapshot saved.')
      } else {
        await addNetWorthItem(payload)
        setNotice('Net worth item added and snapshot recorded.')
      }

      setShowNwForm(false)
      setEditingNwId(null)
      setNwForm({
        name: '',
        itemType: 'asset',
        category: 'Cash & Bank',
        value: '',
        valuationType: 'verified',
        notes: '',
      })

      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      setNwError(error.message || 'Failed to save net worth item.')
    } finally {
      setNwSaving(false)
    }
  }

  const handleDeleteNwItem = (item) => {
    setActionError('')
    setConfirmState({
      title: `Delete "${item.name}"?`,
      message:
        'Removing this asset or liability recalculates your net worth and records an updated snapshot.',
      confirmLabel: 'Delete Item',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteNetWorthItem(item._id)
          setNotice(`"${item.name}" removed.`)
          if (onRefreshAll) await onRefreshAll()
        } catch (error) {
          setActionError(error.message || 'Failed to delete item.')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  const resetDebtForm = () => {
    setEditingDebtId(null)
    setShowDebtForm(false)
    setDebtError('')
    setDebtForm({
      name: '',
      lender: '',
      debtType: 'personal_loan',
      principalBalance: '',
      interestRate: '12',
      minimumPayment: '',
      extraPayment: '0',
      notes: '',
    })
  }

  const handleStartEditDebt = (debt) => {
    setEditingDebtId(debt._id)
    setDebtForm({
      name: debt.name || '',
      lender: debt.lender || '',
      debtType: debt.debtType || 'personal_loan',
      principalBalance: String(debt.principalBalance ?? ''),
      interestRate: String(debt.interestRate ?? '0'),
      minimumPayment: String(debt.minimumPayment ?? '0'),
      extraPayment: String(debt.extraPayment ?? '0'),
      notes: debt.notes || '',
    })
    setShowDebtForm(true)
    setDebtError('')
  }

  const handleCreateDebt = async (event) => {
    event.preventDefault()
    setDebtError('')
    setNotice('')

    if (!debtForm.name.trim() || debtForm.principalBalance === '') {
      setDebtError('Please enter debt name and principal balance.')
      return
    }

    const payload = {
      name: debtForm.name.trim(),
      lender: debtForm.lender.trim(),
      debtType: debtForm.debtType,
      principalBalance: Number(debtForm.principalBalance),
      interestRate: Number(debtForm.interestRate || 0),
      minimumPayment: Number(debtForm.minimumPayment || 0),
      extraPayment: Number(debtForm.extraPayment || 0),
      notes: debtForm.notes.trim(),
    }

    try {
      setDebtSaving(true)
      if (editingDebtId) {
        await updateDebtAccount(editingDebtId, payload)
        setNotice('Debt account updated with recalculated payoff projection.')
      } else {
        await addDebtAccount(payload)
        setNotice('Debt account added with payoff projection.')
      }
      resetDebtForm()
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      setDebtError(error.message || 'Failed to save debt account.')
    } finally {
      setDebtSaving(false)
    }
  }

  const handleRecordDebtPayment = async (debt) => {
    if (payingDebtBusy) return
    setActionError('')
    const amount = Number(paymentAmount)
    if (!Number.isFinite(amount) || amount < 0.01) {
      setActionError('Enter a valid positive payment amount (at least 0.01).')
      return
    }
    const signature = `${debt._id}:${amount}`
    if (debtPayIdemRef.current.signature !== signature || !debtPayIdemRef.current.key) {
      debtPayIdemRef.current = {
        signature,
        key: createIdempotencyKey('debtpay'),
      }
    }
    try {
      setPayingDebtBusy(true)
      const res = await recordDebtPayment(debt._id, {
        amount,
        recordTransaction: true,
        idempotencyKey: debtPayIdemRef.current.key,
      })
      debtPayIdemRef.current = { signature: '', key: '' }
      setNotice(res.message || 'Payment recorded.')
      setPayingDebtId(null)
      setPaymentAmount('')
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      if (error?.status === 409 && error?.duplicate) {
        debtPayIdemRef.current = { signature: '', key: '' }
        if (onRefreshAll) await onRefreshAll()
      }
      setActionError(error.message || 'Failed to record payment.')
    } finally {
      setPayingDebtBusy(false)
    }
  }

  const handleDeleteDebt = (debt) => {
    setActionError('')
    setConfirmState({
      title: `Delete debt account "${debt.name}"?`,
      message:
        'This permanently deletes this debt account from your debt payoff tracker. Past recorded expense transactions remain untouched.',
      confirmLabel: 'Delete Debt Account',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteDebtAccount(debt._id)
          setNotice(`"${debt.name}" deleted.`)
          if (onRefreshAll) await onRefreshAll()
        } catch (error) {
          setActionError(error.message || 'Failed to delete debt account.')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  return (
    <section className="budgets-page">
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Financial Intelligence & Wealth</h3>
            <p>
              Transparent financial health scoring, 6-month cash flow scenarios, net worth tracking, and debt payoff planning.
            </p>
          </div>

          <div className="budget-filter-group" role="tablist" aria-label="Financial intelligence sections">
            {[
              { key: 'overview', label: 'Health & Forecast' },
              { key: 'networth', label: 'Net Worth' },
              { key: 'debt', label: 'Debt Payoff' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={section === tab.key}
                className={`budget-filter-tab ${section === tab.key ? 'active' : ''}`}
                onClick={() => setSection(tab.key)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {loadError && (
          <div className="budget-load-error" role="alert">
            <p className="form-error">{loadError}</p>
            {onRefreshAll && (
              <button
                type="button"
                className="notification-action-btn"
                onClick={onRefreshAll}
              >
                Retry
              </button>
            )}
          </div>
        )}

        {actionError && (
          <p className="form-error" role="alert" style={{ marginBottom: '14px' }}>
            {actionError}
          </p>
        )}

        {notice && (
          <div className="recurring-notice" role="status">
            <span>{notice}</span>
            <button type="button" className="text-button" onClick={() => setNotice('')}>
              Dismiss
            </button>
          </div>
        )}

        {loading && <p className="muted-text">Calculating financial intelligence...</p>}

        {/* SECTION 1: FINANCIAL HEALTH SCORE + CASH FLOW FORECAST + ADVANCED SPENDING */}
        {section === 'overview' && (
          <div className="fi-section-stack">
            {health && (
              <div className="fi-subpanel">
                <div className="panel-heading fi-health-hero">
                  <div>
                    <h3>Financial Health Score</h3>
                    <p>{health.methodologyNote}</p>
                  </div>
                  <HealthScoreGauge score={health.score} band={health.band} />
                </div>

                <div className="budget-cards-grid">
                  {health.components.map((comp) => (
                    <div className="budget-card" key={comp.key}>
                      <div className="budget-card-header">
                        <h4>{comp.label}</h4>
                        <strong className="amount-income">
                          {comp.score} / {comp.maxScore}
                        </strong>
                      </div>
                      <div
                        className="progress-track"
                        role="progressbar"
                        aria-valuenow={Math.round(comp.score)}
                        aria-valuemin={0}
                        aria-valuemax={comp.maxScore}
                        aria-label={`${comp.label} score`}
                      >
                        <div
                          className="progress-fill budget-fill-healthy"
                          style={{
                            width: `${(comp.score / comp.maxScore) * 100}%`,
                          }}
                        />
                      </div>
                      <p className="notification-message">{comp.explanation}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {cashFlow && (
              <div className="fi-subpanel">
                <div className="panel-heading">
                  <div>
                    <h3>6-Month Cash Flow Forecast</h3>
                    <p>
                      Projected balance combining active recurring schedules, bills, and recent averages.
                    </p>
                  </div>
                  <span className="period-label">
                    Informational Estimate · Current Balance:{' '}
                    {cashFlow.currentBalance < 0 ? '-' : ''}Rs.{' '}
                    {formatAmount(Math.abs(cashFlow.currentBalance))}
                  </span>
                </div>

                <div className="report-table-wrapper" tabIndex={0}>
                  <table className="report-table">
                    <thead>
                      <tr>
                        <th>Month</th>
                        <th>Expected Income</th>
                        <th>Expected Expenses</th>
                        <th>Conservative</th>
                        <th>Baseline Balance</th>
                        <th>Best-Case</th>
                      </tr>
                    </thead>
                    <tbody>
                      {cashFlow.projections.map((row) => (
                        <tr key={row.label}>
                          <td><strong>{row.label}</strong></td>
                          <td>Rs. {formatAmount(row.expectedIncome)}</td>
                          <td>Rs. {formatAmount(row.expectedExpenses)}</td>
                          <td className={row.conservativeBalance < 0 ? 'amount-expense' : ''}>
                            {row.conservativeBalance < 0 ? '-' : ''}Rs. {formatAmount(Math.abs(row.conservativeBalance))}
                          </td>
                          <td className={row.baselineBalance < 0 ? 'amount-expense' : 'amount-income'}>
                            {row.baselineBalance < 0 ? '-' : ''}Rs. {formatAmount(Math.abs(row.baselineBalance))}
                          </td>
                          <td className={row.bestCaseBalance < 0 ? 'amount-expense' : ''}>
                            {row.bestCaseBalance < 0 ? '-' : ''}Rs. {formatAmount(Math.abs(row.bestCaseBalance))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="forecast-assumptions" style={{ marginTop: '14px' }}>
                  {cashFlow.assumptions.map((a, idx) => (
                    <p key={idx}>• {a}</p>
                  ))}
                </div>
              </div>
            )}

            {behavior && (
              <div className="fi-subpanel">
                <div className="panel-heading">
                  <div>
                    <h3>Advanced Spending Behavior & Category Trends</h3>
                    <p>
                      Month-over-month category shifts and weekday vs. weekend spending patterns.
                    </p>
                  </div>
                </div>

                <div className="budgets-summary-grid">
                  <div className="budget-summary-card">
                    <span>Weekday Spending</span>
                    <h3>Rs. {formatAmount(behavior.weekdaySpending)}</h3>
                    <p>Last 6 months Mon–Fri</p>
                  </div>
                  <div className="budget-summary-card">
                    <span>Weekend Spending</span>
                    <h3>Rs. {formatAmount(behavior.weekendSpending)}</h3>
                    <p>Last 6 months Sat–Sun</p>
                  </div>
                  <div className="budget-summary-card">
                    <span>Avg. Expense Size</span>
                    <h3>Rs. {formatAmount(behavior.averageExpenseSize)}</h3>
                    <p>Per recorded expense</p>
                  </div>
                  <div className="budget-summary-card">
                    <span>MoM Expense Change</span>
                    <h3>
                      {behavior.monthlyComparison.expenseDelta < 0
                        ? '-'
                        : behavior.monthlyComparison.expenseDelta > 0
                          ? '+'
                          : ''}
                      Rs. {formatAmount(Math.abs(behavior.monthlyComparison.expenseDelta))}
                    </h3>
                    <p>
                      {behavior.monthlyComparison.currentMonthLabel} vs{' '}
                      {behavior.monthlyComparison.previousMonthLabel}
                    </p>
                  </div>
                </div>

                {categoryTrends.length > 0 && (
                  <div className="budget-cards-grid">
                    {categoryTrends.slice(0, 6).map((cat) => (
                      <div className="budget-card" key={cat.category}>
                        <div className="budget-card-header">
                          <h4>{cat.category}</h4>
                          <span
                            className={`recurring-status-badge ${
                              cat.delta > 0 ? 'status-paused' : 'status-active'
                            }`}
                          >
                            {cat.delta >= 0 ? '+' : ''}
                            {cat.changePercent}%
                          </span>
                        </div>
                        <div className="budget-metrics-grid">
                          <div className="budget-metric">
                            <span>This Month</span>
                            <strong>Rs. {formatAmount(cat.currentAmount)}</strong>
                          </div>
                          <div className="budget-metric">
                            <span>Last Month</span>
                            <strong>Rs. {formatAmount(cat.previousAmount)}</strong>
                          </div>
                          <div className="budget-metric">
                            <span>Change</span>
                            <strong>
                              {cat.delta < 0 ? '-' : cat.delta > 0 ? '+' : ''}Rs. {formatAmount(Math.abs(cat.delta))}
                            </strong>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* SECTION 2: NET WORTH TRACKING */}
        {section === 'networth' && (
          <div className="fi-section-stack">
            <div className="budgets-summary-grid">
              <div className="budget-summary-card">
                <span>Net Worth</span>
                <h3 className={nwSummary.netWorth < 0 ? 'budget-value-over' : ''}>
                  {nwSummary.netWorth < 0 ? '-' : ''}Rs. {formatAmount(Math.abs(nwSummary.netWorth))}
                </h3>
                <p>
                  {nwSummary.hasEstimatedValues
                    ? 'Includes manual estimates (clearly marked below)'
                    : 'All recorded valuations verified'}
                </p>
              </div>
              <div className="budget-summary-card">
                <span>Total Assets</span>
                <h3>Rs. {formatAmount(nwSummary.totalAssets)}</h3>
                <p>
                  Verified: Rs. {formatAmount(nwSummary.verifiedAssets)} · Est: Rs.{' '}
                  {formatAmount(nwSummary.estimatedAssets)}
                </p>
              </div>
              <div className="budget-summary-card">
                <span>Total Liabilities</span>
                <h3 className={nwSummary.totalLiabilities > 0 ? 'budget-value-over' : ''}>
                  Rs. {formatAmount(nwSummary.totalLiabilities)}
                </h3>
                <p>
                  Verified: Rs. {formatAmount(nwSummary.verifiedLiabilities ?? nwSummary.totalLiabilities)} · Est: Rs.{' '}
                  {formatAmount(nwSummary.estimatedLiabilities ?? 0)}
                </p>
              </div>
              <div className="budget-summary-card">
                <span>Snapshots Recorded</span>
                <h3>{nwHistory.length}</h3>
                <p>Historical Asia/Colombo valuations</p>
              </div>
            </div>

            <NetWorthHistoryChart history={nwHistory} />

            <div className="panel-heading">
              <div>
                <h3>Assets & Liabilities</h3>
                <p>
                  Clearly distinguish verified balances from manual property or market estimates.
                </p>
              </div>
              <button
                type="button"
                className="add-transaction-button"
                onClick={() => {
                  if (showNwForm) {
                    setShowNwForm(false)
                    setEditingNwId(null)
                    setNwForm({
                      name: '',
                      itemType: 'asset',
                      category: 'Cash & Bank',
                      value: '',
                      valuationType: 'verified',
                      notes: '',
                    })
                    setNwError('')
                  } else {
                    setEditingNwId(null)
                    setNwForm({
                      name: '',
                      itemType: 'asset',
                      category: 'Cash & Bank',
                      value: '',
                      valuationType: 'verified',
                      notes: '',
                    })
                    setShowNwForm(true)
                    setNwError('')
                  }
                }}
              >
                {showNwForm ? '✕ Cancel' : '+ Add Asset / Liability'}
              </button>
            </div>

            {showNwForm && (
              <form className="transaction-form budget-form" onSubmit={handleSaveNwItem}>
                <h3>{editingNwId ? 'Update Valuation' : 'Add Net Worth Item'}</h3>
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="nw-item-type">Type *</label>
                    <select
                      id="nw-item-type"
                      value={nwForm.itemType}
                      onChange={(e) => setNwForm((p) => ({ ...p, itemType: e.target.value }))}
                    >
                      <option value="asset">Asset</option>
                      <option value="liability">Liability</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="nw-item-name">Name *</label>
                    <input
                      id="nw-item-name"
                      type="text"
                      value={nwForm.name}
                      onChange={(e) => setNwForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Savings Account, Vehicle, Gold"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="nw-item-category">Category *</label>
                    <input
                      id="nw-item-category"
                      type="text"
                      value={nwForm.category}
                      onChange={(e) => setNwForm((p) => ({ ...p, category: e.target.value }))}
                      placeholder="e.g. Cash & Bank, Property, Investments"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="nw-item-value">Current Value (Rs.) *</label>
                    <input
                      id="nw-item-value"
                      type="number"
                      min="0"
                      step="0.01"
                      value={nwForm.value}
                      onChange={(e) => setNwForm((p) => ({ ...p, value: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="nw-valuation-source">Valuation Source *</label>
                    <select
                      id="nw-valuation-source"
                      value={nwForm.valuationType}
                      onChange={(e) =>
                        setNwForm((p) => ({ ...p, valuationType: e.target.value }))
                      }
                    >
                      <option value="verified">Verified Balance</option>
                      <option value="estimate">Manual Estimate</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="nw-item-notes">Notes</label>
                    <input
                      id="nw-item-notes"
                      type="text"
                      value={nwForm.notes}
                      onChange={(e) => setNwForm((p) => ({ ...p, notes: e.target.value }))}
                      placeholder="Optional valuation note"
                    />
                  </div>
                </div>
                {nwError && <p className="form-error" role="alert">{nwError}</p>}
                <button
                  type="submit"
                  className="save-transaction-button"
                  disabled={nwSaving}
                >
                  {nwSaving ? 'Saving...' : editingNwId ? 'Update Valuation' : 'Save Item'}
                </button>
              </form>
            )}

            {nwItems.length === 0 ? (
              <p className="muted-text">
                No assets or manual liabilities recorded yet. Add your accounts or property estimates to track historical net worth.
              </p>
            ) : (
              <div className="budget-cards-grid">
                {nwItems.map((item) => (
                  <article className="budget-card" key={item._id}>
                    <div className="budget-card-header">
                      <div>
                        <h4>{item.name}</h4>
                        <span className="budget-card-subtitle">
                          {item.category} · Updated {formatDisplayDate(item.lastValuedDate)}
                        </span>
                      </div>
                      <div className="budget-badges">
                        <span
                          className={`recurring-status-badge ${
                            item.valuationType === 'verified'
                              ? 'status-active'
                              : 'status-paused'
                          }`}
                        >
                          {item.valuationType === 'verified' ? 'Verified' : 'Estimate'}
                        </span>
                        <strong
                          className={
                            item.itemType === 'asset' ? 'amount-income' : 'amount-expense'
                          }
                        >
                          Rs. {formatAmount(item.value)}
                        </strong>
                      </div>
                    </div>

                    <div className="budget-card-footer">
                      <span className="budget-date-range">
                        {item.itemType === 'asset' ? 'Asset' : 'Liability'}
                      </span>
                      <div className="recurring-card-actions">
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => {
                            setEditingNwId(item._id)
                            setNwForm({
                              name: item.name,
                              itemType: item.itemType,
                              category: item.category,
                              value: String(item.value),
                              valuationType: item.valuationType,
                              notes: item.notes || '',
                            })
                            setShowNwForm(true)
                          }}
                        >
                          Update Value
                        </button>
                        <button
                          type="button"
                          className="delete-transaction-button"
                          onClick={() => handleDeleteNwItem(item)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}

        {/* SECTION 3: DEBT MANAGEMENT */}
        {section === 'debt' && (
          <div className="fi-section-stack">
            <div className="budgets-summary-grid">
              <div className="budget-summary-card">
                <span>Total Outstanding Debt</span>
                <h3 className={debtSummary.totalOutstanding > 0 ? 'budget-value-over' : ''}>
                  Rs. {formatAmount(debtSummary.totalOutstanding)}
                </h3>
                <p>{debtSummary.activeCount} active account(s)</p>
              </div>
              <div className="budget-summary-card">
                <span>Planned Monthly Payments</span>
                <h3>Rs. {formatAmount(debtSummary.totalMonthlyPayments)}</h3>
                <p>Minimum + extra payments</p>
              </div>
              <div className="budget-summary-card">
                <span>Weighted Avg. APR</span>
                <h3>{Number(debtSummary.weightedAverageApr || 0).toFixed(2)}%</h3>
                <p>Across active balances</p>
              </div>
              <div className="budget-summary-card">
                <span>Avalanche Priority</span>
                <h3>{debtSummary.avalancheOrder[0]?.name || 'None'}</h3>
                <p>Highest APR first saves most interest</p>
              </div>
            </div>

            <div className="panel-heading">
              <div>
                <h3>Debt Accounts & Payoff Projections</h3>
                <p>Track balances, APR, repayment plans, and record payments.</p>
              </div>
              <button
                type="button"
                className="add-transaction-button"
                onClick={() => {
                  if (showDebtForm) {
                    resetDebtForm()
                  } else {
                    setEditingDebtId(null)
                    setShowDebtForm(true)
                    setDebtError('')
                  }
                }}
              >
                {showDebtForm ? '✕ Cancel' : '+ Add Debt Account'}
              </button>
            </div>

            {showDebtForm && (
              <form className="transaction-form budget-form" onSubmit={handleCreateDebt}>
                <h3>{editingDebtId ? 'Edit Debt Account' : 'Add Debt Account'}</h3>
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="debt-name">Debt Name *</label>
                    <input
                      id="debt-name"
                      type="text"
                      value={debtForm.name}
                      onChange={(e) => setDebtForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Visa Credit Card, Auto Loan"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-lender">Lender</label>
                    <input
                      id="debt-lender"
                      type="text"
                      value={debtForm.lender}
                      onChange={(e) => setDebtForm((p) => ({ ...p, lender: e.target.value }))}
                      placeholder="e.g. Sampath Bank"
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-type">Debt Type *</label>
                    <select
                      id="debt-type"
                      value={debtForm.debtType}
                      onChange={(e) => setDebtForm((p) => ({ ...p, debtType: e.target.value }))}
                    >
                      {Object.entries(DEBT_TYPE_LABELS).map(([k, label]) => (
                        <option key={k} value={k}>{label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-balance">Outstanding Balance (Rs.) *</label>
                    <input
                      id="debt-balance"
                      type="number"
                      min="0.01"
                      step="0.01"
                      value={debtForm.principalBalance}
                      onChange={(e) =>
                        setDebtForm((p) => ({ ...p, principalBalance: e.target.value }))
                      }
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-apr">Annual Interest Rate (APR %) *</label>
                    <input
                      id="debt-apr"
                      type="number"
                      min="0"
                      max="100"
                      step="0.01"
                      value={debtForm.interestRate}
                      onChange={(e) =>
                        setDebtForm((p) => ({ ...p, interestRate: e.target.value }))
                      }
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-min-payment">Minimum Monthly Payment (Rs.)</label>
                    <input
                      id="debt-min-payment"
                      type="number"
                      min="0"
                      step="0.01"
                      value={debtForm.minimumPayment}
                      onChange={(e) =>
                        setDebtForm((p) => ({ ...p, minimumPayment: e.target.value }))
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="debt-extra-payment">Extra Monthly Payment (Rs.)</label>
                    <input
                      id="debt-extra-payment"
                      type="number"
                      min="0"
                      step="0.01"
                      value={debtForm.extraPayment}
                      onChange={(e) =>
                        setDebtForm((p) => ({ ...p, extraPayment: e.target.value }))
                      }
                    />
                  </div>
                </div>
                {debtError && <p className="form-error" role="alert">{debtError}</p>}
                <button
                  type="submit"
                  className="save-transaction-button"
                  disabled={debtSaving}
                >
                  {debtSaving ? 'Saving...' : 'Save Debt Account'}
                </button>
              </form>
            )}

            {debts.length === 0 ? (
              <p className="muted-text">
                No debt accounts tracked. Add loans or credit balances to view payoff timelines and interest projections.
              </p>
            ) : (
              <div className="budget-cards-grid">
                {debts.map((debt) => (
                  <article className="budget-card" key={debt._id}>
                    <div className="budget-card-header">
                      <div>
                        <h4>{debt.name}</h4>
                        <span className="budget-card-subtitle">
                          {DEBT_TYPE_LABELS[debt.debtType] || debt.debtType}
                          {debt.lender ? ` · ${debt.lender}` : ''} · {debt.interestRate}% APR
                        </span>
                      </div>
                      <span
                        className={`recurring-status-badge ${
                          debt.status === 'paid_off' ? 'status-active' : 'status-paused'
                        }`}
                      >
                        {debt.status === 'paid_off' ? 'Paid Off' : 'Active'}
                      </span>
                    </div>

                    <div className="budget-metrics-grid">
                      <div className="budget-metric">
                        <span>Balance</span>
                        <strong>Rs. {formatAmount(debt.principalBalance)}</strong>
                      </div>
                      <div className="budget-metric">
                        <span>Planned / Mo</span>
                        <strong>Rs. {formatAmount(debt.plannedMonthlyPayment)}</strong>
                      </div>
                      <div className="budget-metric">
                        <span>Est. Payoff</span>
                        <strong>
                          {debt.projection?.isPayable
                            ? debt.projection.monthsToPayoff === 0
                              ? 'Paid'
                              : `${debt.projection.monthsToPayoff} mo`
                            : 'Check plan'}
                        </strong>
                      </div>
                      <div className="budget-metric">
                        <span>Est. Interest</span>
                        <strong>
                          {debt.projection?.totalInterest !== null &&
                          debt.projection?.totalInterest !== undefined
                            ? `Rs. ${formatAmount(debt.projection.totalInterest)}`
                            : '—'}
                        </strong>
                      </div>
                    </div>

                    {debt.projection?.warning && (
                      <p className="form-error">{debt.projection.warning}</p>
                    )}

                    <div className="forecast-assumptions">
                      <small>{debt.projection?.assumption}</small>
                    </div>

                    {payingDebtId === debt._id && (
                      <div className="debt-payment-row">
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          aria-label={`Payment amount for ${debt.name}`}
                          placeholder="Payment amount (Rs.)"
                          value={paymentAmount}
                          disabled={payingDebtBusy}
                          onChange={(e) => {
                            debtPayIdemRef.current = { signature: '', key: '' }
                            setPaymentAmount(e.target.value)
                          }}
                        />
                        <button
                          type="button"
                          className="notification-action-btn"
                          disabled={payingDebtBusy}
                          onClick={() => handleRecordDebtPayment(debt)}
                        >
                          {payingDebtBusy ? 'Recording...' : 'Confirm'}
                        </button>
                        <button
                          type="button"
                          className="notification-action-btn dismiss"
                          disabled={payingDebtBusy}
                          onClick={() => {
                            debtPayIdemRef.current = { signature: '', key: '' }
                            setPayingDebtId(null)
                            setPaymentAmount('')
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    <div className="budget-card-footer">
                      <span className="budget-date-range">
                        {debt.projection?.estimatedPayoffDate
                          ? `Projected payoff: ${formatDisplayDate(debt.projection.estimatedPayoffDate)}`
                          : 'Adjust monthly payment for projection'}
                      </span>
                      <div className="recurring-card-actions">
                        {debt.status === 'active' && (
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => {
                              setPayingDebtId(debt._id)
                              setPaymentAmount(String(debt.plannedMonthlyPayment || ''))
                            }}
                          >
                            Record Payment
                          </button>
                        )}
                        <button
                          type="button"
                          className="edit-transaction-button"
                          onClick={() => handleStartEditDebt(debt)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="delete-transaction-button"
                          onClick={() => handleDeleteDebt(debt)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(confirmState)}
        title={confirmState?.title || 'Confirm Action'}
        message={confirmState?.message || ''}
        confirmLabel={confirmState?.confirmLabel || 'Confirm'}
        danger
        busy={confirmBusy}
        onConfirm={() => confirmState?.onConfirm && confirmState.onConfirm()}
        onCancel={() => !confirmBusy && setConfirmState(null)}
      />
    </section>
  )
}

export default FinancialIntelligence
