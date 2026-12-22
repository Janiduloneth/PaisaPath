import { useRef, useState } from 'react'
import {
  addSavingsPlan,
  updateSavingsPlan,
  pauseSavingsPlan,
  resumeSavingsPlan,
  recordSavingsPlanContribution,
  deleteSavingsPlan,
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
  daily: 'Daily',
  weekly: 'Weekly',
  monthly: 'Monthly',
  yearly: 'Yearly',
}

function SavingsIntelligence({
  goals = [],
  plans = [],
  intelligence = null,
  milestoneNotifications = [],
  loading = false,
  loadError = '',
  onRefreshAll,
  onDismissNotification,
}) {
  const [showPlanForm, setShowPlanForm] = useState(false)
  const [editingPlanId, setEditingPlanId] = useState(null)
  const [planForm, setPlanForm] = useState({
    goalId: '',
    name: '',
    contributionAmount: '',
    frequency: 'monthly',
    startDate: getDateKey(new Date()),
    endDate: '',
    notes: '',
  })
  const [planError, setPlanError] = useState('')
  const [planActionError, setPlanActionError] = useState('')
  const [planNotice, setPlanNotice] = useState('')
  const [savingPlan, setSavingPlan] = useState(false)
  const [busyPlanId, setBusyPlanId] = useState(null)
  const [confirmDeletePlan, setConfirmDeletePlan] = useState(null)
  const contribIdemRef = useRef({ signature: '', key: '' })

  const summary = intelligence?.summary || null
  const recommendations = intelligence?.recommendations || []
  const forecasts = intelligence?.forecasts || []

  const resetPlanForm = () => {
    setPlanForm({
      goalId: goals[0]?._id || '',
      name: '',
      contributionAmount: '',
      frequency: 'monthly',
      startDate: getDateKey(new Date()),
      endDate: '',
      notes: '',
    })
    setEditingPlanId(null)
    setPlanError('')
    setShowPlanForm(false)
  }

  const handlePlanChange = (event) => {
    const { name, value } = event.target
    setPlanForm((prev) => ({ ...prev, [name]: value }))
  }

  const handlePlanSubmit = async (event) => {
    event.preventDefault()
    setPlanError('')
    setPlanNotice('')

    const numericAmount = Number(planForm.contributionAmount)
    if (!editingPlanId && !planForm.goalId) {
      setPlanError('Please select a savings goal.')
      return
    }
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setPlanError('Contribution amount must be greater than zero.')
      return
    }
    if (planForm.endDate && planForm.endDate < planForm.startDate) {
      setPlanError('End date cannot be earlier than start date.')
      return
    }

    try {
      setSavingPlan(true)

      if (editingPlanId) {
        await updateSavingsPlan(editingPlanId, {
          name: planForm.name.trim(),
          contributionAmount: numericAmount,
          frequency: planForm.frequency,
          startDate: planForm.startDate,
          endDate: planForm.endDate || null,
          notes: planForm.notes.trim(),
        })
        setPlanNotice('Savings plan updated.')
      } else {
        await addSavingsPlan({
          goalId: planForm.goalId,
          name: planForm.name.trim() || undefined,
          contributionAmount: numericAmount,
          frequency: planForm.frequency,
          startDate: planForm.startDate,
          endDate: planForm.endDate || null,
          notes: planForm.notes.trim(),
        })
        setPlanNotice('Savings plan created (tracking only — no automatic bank transfers).')
      }

      if (onRefreshAll) await onRefreshAll()
      resetPlanForm()
    } catch (error) {
      setPlanError(error.message || 'Failed to save savings plan.')
    } finally {
      setSavingPlan(false)
    }
  }

  const handleEditPlan = (plan) => {
    setEditingPlanId(plan._id)
    setPlanForm({
      goalId: String(plan.goal),
      name: plan.name,
      contributionAmount: String(plan.contributionAmount),
      frequency: plan.frequency,
      startDate: plan.startDate,
      endDate: plan.endDate || '',
      notes: plan.notes || '',
    })
    setPlanError('')
    setShowPlanForm(true)
  }

  const executePlanAction = async (plan, action) => {
    setPlanNotice('')
    setPlanActionError('')
    try {
      setBusyPlanId(plan._id)
      if (action === 'pause') {
        await pauseSavingsPlan(plan._id)
        setPlanNotice(`"${plan.name}" paused.`)
      } else if (action === 'resume') {
        await resumeSavingsPlan(plan._id)
        setPlanNotice(`"${plan.name}" resumed.`)
      } else if (action === 'contribute') {
        const signature = `${plan._id}:${plan.contributionsCount ?? 0}:${plan.nextContributionDate || ''}`
        if (
          contribIdemRef.current.signature !== signature ||
          !contribIdemRef.current.key
        ) {
          contribIdemRef.current = {
            signature,
            key: createIdempotencyKey('splan'),
          }
        }
        const res = await recordSavingsPlanContribution(plan._id, {
          recordTransaction: true,
          idempotencyKey: contribIdemRef.current.key,
        })
        contribIdemRef.current = { signature: '', key: '' }
        setPlanNotice(res.message || 'Contribution recorded.')
      } else if (action === 'delete') {
        await deleteSavingsPlan(plan._id)
        if (editingPlanId === plan._id) resetPlanForm()
        setPlanNotice(`"${plan.name}" deleted.`)
      }

      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      if (error?.status === 409 && error?.duplicate) {
        contribIdemRef.current = { signature: '', key: '' }
        if (onRefreshAll) await onRefreshAll()
      }
      setPlanActionError(error.message || 'Action failed.')
    } finally {
      setBusyPlanId(null)
      setConfirmDeletePlan(null)
    }
  }

  const handlePlanAction = (plan, action) => {
    if (action === 'delete') {
      setConfirmDeletePlan(plan)
      return
    }
    executePlanAction(plan, action)
  }

  return (
    <div className="savings-intelligence-wrapper">
      {loadError && (
        <div className="panel budgets-main-panel">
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
        </div>
      )}

      {/* Persisted Positive Milestone Notifications */}
      {milestoneNotifications.length > 0 && (
        <div className="panel budgets-main-panel">
          <div className="panel-heading">
            <div>
              <h3>Goal Milestones</h3>
              <p>Celebrating every milestone on your savings journey.</p>
            </div>
            <span className="budget-alerts-count">
              {milestoneNotifications.length} milestone
              {milestoneNotifications.length === 1 ? '' : 's'}
            </span>
          </div>

          <div className="budget-alerts-strip-list">
            {milestoneNotifications.map((item) => (
              <div
                key={item._id}
                className="budget-alert-banner unread"
              >
                <div className="budget-alert-banner-content">
                  <div className="budget-alert-banner-heading">
                    <strong>★ {item.title}</strong>
                    <span className="notification-threshold-badge severity-positive">
                      {item.thresholdPercent}% Reached
                    </span>
                  </div>
                  <p>{item.message}</p>
                </div>

                {onDismissNotification && (
                  <div className="budget-alert-banner-actions">
                    <button
                      type="button"
                      className="notification-action-btn dismiss"
                      onClick={() => onDismissNotification(item._id)}
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Smart Savings Recommendations */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Smart Savings Recommendations</h3>
            <p>
              Realistic opportunities calculated from your recent income, expenses, and subscriptions.
            </p>
          </div>
          {summary && (
            <span className="period-label">
              {summary.monthsAnalyzed > 0
                ? `${summary.monthsAnalyzed}-Month Analysis`
                : 'Awaiting Data'}
            </span>
          )}
        </div>

        {summary && (
          <div className="budgets-summary-grid">
            <div className="budget-summary-card">
              <span>Avg. Monthly Income</span>
              <h3>Rs. {formatAmount(summary.avgMonthlyIncome)}</h3>
              <p>Recent {summary.timeZone} average</p>
            </div>
            <div className="budget-summary-card">
              <span>Avg. Monthly Expenses</span>
              <h3>Rs. {formatAmount(summary.avgMonthlyExpenses)}</h3>
              <p>Recorded expenses</p>
            </div>
            <div className="budget-summary-card">
              <span>Available Surplus</span>
              <h3>Rs. {formatAmount(summary.monthlySurplus)}</h3>
              <p>After expenses & recorded savings</p>
            </div>
            <div className="budget-summary-card">
              <span>Current Savings Rate</span>
              <h3>{Number(summary.savingsRate || 0).toFixed(1)}%</h3>
              <p>Planned: Rs. {formatAmount(summary.totalPlannedMonthly)}/mo</p>
            </div>
          </div>
        )}

        {loading ? (
          <p className="muted-text">Analyzing your savings patterns...</p>
        ) : (
          <div className="budget-cards-grid">
            {recommendations.map((rec) => (
              <article className="budget-card" key={rec.id}>
                <div className="budget-card-header">
                  <div>
                    <h4>{rec.title}</h4>
                    <span className="budget-card-subtitle">{rec.category}</span>
                  </div>
                  <span className="budget-period-badge monthly">
                    {rec.confidence} confidence
                  </span>
                </div>
                <p className="notification-message">{rec.explanation}</p>
                <span className="budget-date-range">{rec.rationale}</span>
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Automated Savings Plans (Tracking Schedules — Never Auto-Moves Real Money) */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Savings Plans</h3>
            <p>
              Define flexible savings schedules for your goals. Plans track reminders and never move bank funds automatically.
            </p>
          </div>

          <button
            type="button"
            className="add-transaction-button"
            disabled={goals.length === 0 && !showPlanForm}
            onClick={() => {
              if (showPlanForm) {
                resetPlanForm()
              } else {
                setEditingPlanId(null)
                setPlanForm({
                  goalId: goals[0]?._id || '',
                  name: '',
                  contributionAmount: '',
                  frequency: 'monthly',
                  startDate: getDateKey(new Date()),
                  endDate: '',
                  notes: '',
                })
                setPlanError('')
                setShowPlanForm(true)
              }
            }}
          >
            {showPlanForm ? '✕ Cancel' : '+ New Savings Plan'}
          </button>
        </div>

        {planNotice && (
          <div className="recurring-notice">
            <span>{planNotice}</span>
            <button
              type="button"
              className="text-button"
              onClick={() => setPlanNotice('')}
            >
              Dismiss
            </button>
          </div>
        )}

        {planActionError && (
          <p className="form-error" role="alert" style={{ marginBottom: '12px' }}>
            {planActionError}
          </p>
        )}

        {showPlanForm && (
          <form className="transaction-form budget-form" onSubmit={handlePlanSubmit}>
            <h3>{editingPlanId ? 'Edit Savings Plan' : 'Create Savings Plan'}</h3>

            <div className="form-grid">
              {!editingPlanId && (
                <div className="form-group">
                  <label htmlFor="plan-goal">Target Goal *</label>
                  <select
                    id="plan-goal"
                    name="goalId"
                    value={planForm.goalId}
                    onChange={handlePlanChange}
                    required
                  >
                    {goals.map((goal) => (
                      <option key={goal._id} value={goal._id}>
                        {goal.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="form-group">
                <label htmlFor="plan-name">Plan Name</label>
                <input
                  id="plan-name"
                  type="text"
                  name="name"
                  placeholder="e.g. Payday Emergency Transfer"
                  value={planForm.name}
                  onChange={handlePlanChange}
                  maxLength={120}
                />
              </div>

              <div className="form-group">
                <label htmlFor="plan-amount">Contribution Amount (Rs.) *</label>
                <input
                  id="plan-amount"
                  type="number"
                  name="contributionAmount"
                  min="0.01"
                  step="0.01"
                  placeholder="Enter contribution"
                  value={planForm.contributionAmount}
                  onChange={handlePlanChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="plan-frequency">Frequency *</label>
                <select
                  id="plan-frequency"
                  name="frequency"
                  value={planForm.frequency}
                  onChange={handlePlanChange}
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="daily">Daily</option>
                  <option value="yearly">Yearly</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="plan-start">Start Date *</label>
                <input
                  id="plan-start"
                  type="date"
                  name="startDate"
                  value={planForm.startDate}
                  onChange={handlePlanChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="plan-end">End Date (Optional)</label>
                <input
                  id="plan-end"
                  type="date"
                  name="endDate"
                  value={planForm.endDate}
                  min={planForm.startDate || undefined}
                  onChange={handlePlanChange}
                />
              </div>
            </div>

            {planError && <p className="form-error" role="alert">{planError}</p>}

            <div className="budget-form-actions">
              <button
                type="submit"
                className="save-transaction-button"
                disabled={savingPlan}
              >
                {savingPlan
                  ? 'Saving...'
                  : editingPlanId
                    ? 'Update Plan'
                    : 'Create Plan'}
              </button>
              <button
                type="button"
                className="budget-cancel-button"
                onClick={resetPlanForm}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {plans.length === 0 ? (
          <p className="muted-text">
            {goals.length === 0
              ? 'Create a savings goal above to attach a flexible savings schedule.'
              : 'No savings plans yet. Add a weekly or monthly plan to forecast completion dates and log contributions with one click.'}
          </p>
        ) : (
          <div className="budget-cards-grid">
            {plans.map((plan) => {
              const isBusy = busyPlanId === plan._id
              return (
                <article className="budget-card" key={plan._id}>
                  <div className="budget-card-header">
                    <div>
                      <h4>{plan.name}</h4>
                      <span className="budget-card-subtitle">
                        Goal: {plan.goalName} ·{' '}
                        {FREQUENCY_LABELS[plan.frequency] || plan.frequency}
                      </span>
                    </div>
                    <div className="budget-badges">
                      <span
                        className={`recurring-status-badge status-${plan.status}`}
                      >
                        {plan.status}
                      </span>
                      <strong className="amount-income">
                        Rs. {formatAmount(plan.contributionAmount)}
                      </strong>
                    </div>
                  </div>

                  <div className="budget-metrics-grid">
                    <div className="budget-metric">
                      <span>Monthly Pace</span>
                      <strong>Rs. {formatAmount(plan.monthlyEquivalent)}</strong>
                    </div>
                    <div className="budget-metric">
                      <span>Next Planned</span>
                      <strong>
                        {plan.nextContributionDate
                          ? formatDisplayDate(plan.nextContributionDate) ||
                            plan.nextContributionDate
                          : '—'}
                      </strong>
                    </div>
                    <div className="budget-metric">
                      <span>Logged</span>
                      <strong>{Number(plan.contributionsCount) || 0}x</strong>
                    </div>
                    <div className="budget-metric">
                      <span>Transfer Mode</span>
                      <strong>Manual Confirm</strong>
                    </div>
                  </div>

                  <div className="budget-card-footer">
                    <span className="budget-date-range">
                      Tracking schedule only — no automatic bank debit
                    </span>

                    <div className="recurring-card-actions">
                      {plan.status === 'active' && (
                        <>
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => handlePlanAction(plan, 'contribute')}
                            disabled={isBusy}
                          >
                            ✓ Record Contribution
                          </button>
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => handlePlanAction(plan, 'pause')}
                            disabled={isBusy}
                          >
                            Pause
                          </button>
                        </>
                      )}

                      {plan.status === 'paused' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handlePlanAction(plan, 'resume')}
                          disabled={isBusy}
                        >
                          Resume
                        </button>
                      )}

                      {plan.status !== 'cancelled' && (
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => handleEditPlan(plan)}
                          disabled={isBusy}
                        >
                          Edit
                        </button>
                      )}

                      <button
                        type="button"
                        className="delete-transaction-button"
                        onClick={() => handlePlanAction(plan, 'delete')}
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
      </div>

      {/* Savings Forecasting */}
      {forecasts.length > 0 && (
        <div className="panel budgets-main-panel">
          <div className="panel-heading">
            <div>
              <h3>Savings Goal Forecasting</h3>
              <p>
                Projected completion timelines with transparent assumptions and scenario ranges.
              </p>
            </div>
          </div>

          <div className="budget-cards-grid">
            {forecasts.map((forecast) => (
              <article className="budget-card" key={forecast.goalId}>
                <div className="budget-card-header">
                  <div>
                    <h4>{forecast.goalName}</h4>
                    <span className="budget-card-subtitle">
                      {forecast.progressPercent.toFixed(1)}% complete · Remaining Rs.{' '}
                      {formatAmount(forecast.remainingAmount)}
                    </span>
                  </div>
                  <span className="budget-period-badge weekly">
                    {forecast.confidence} confidence
                  </span>
                </div>

                {/* Milestone Badges */}
                <div className="milestone-pills-row">
                  {forecast.milestones.map((m) => (
                    <span
                      key={m.percent}
                      className={`milestone-pill ${m.reached ? 'reached' : ''}`}
                    >
                      {m.reached ? '✓ ' : ''}
                      {m.percent}%
                    </span>
                  ))}
                </div>

                <div className="budget-metrics-grid">
                  <div className="budget-metric">
                    <span>Monthly Pace</span>
                    <strong>
                      {forecast.baselineMonthlyRate > 0
                        ? `Rs. ${formatAmount(forecast.baselineMonthlyRate)}`
                        : 'Not set'}
                    </strong>
                  </div>
                  <div className="budget-metric">
                    <span>Baseline Est.</span>
                    <strong>
                      {forecast.estimatedCompletionDate
                        ? formatDisplayDate(forecast.estimatedCompletionDate) ||
                          forecast.estimatedCompletionDate
                        : 'Needs pace'}
                    </strong>
                  </div>
                  <div className="budget-metric">
                    <span>Optimistic (+20%)</span>
                    <strong>
                      {forecast.optimisticCompletionDate
                        ? formatDisplayDate(forecast.optimisticCompletionDate) ||
                          forecast.optimisticCompletionDate
                        : '—'}
                    </strong>
                  </div>
                  <div className="budget-metric">
                    <span>Conservative (-25%)</span>
                    <strong>
                      {forecast.conservativeCompletionDate
                        ? formatDisplayDate(forecast.conservativeCompletionDate) ||
                          forecast.conservativeCompletionDate
                        : '—'}
                    </strong>
                  </div>
                </div>

                {forecast.requiredMonthlyForTarget !== null && (
                  <p className="notification-message">
                    Target date ({formatDisplayDate(forecast.targetDate)}): requires ~Rs.{' '}
                    {formatAmount(forecast.requiredMonthlyForTarget)}/month{' '}
                    {forecast.onTrackForTargetDate
                      ? '(currently on track).'
                      : '(consider increasing your monthly pace).'}
                  </p>
                )}

                <div className="forecast-assumptions">
                  {forecast.assumptions.map((note, idx) => (
                    <p key={idx}>• {note}</p>
                  ))}
                  <small>{forecast.uncertaintyNote}</small>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeletePlan)}
        title={`Delete savings plan "${confirmDeletePlan?.name || ''}"?`}
        message="Your already-recorded savings contributions and goal balances will remain unchanged."
        confirmLabel="Delete Plan"
        danger
        busy={Boolean(busyPlanId)}
        onConfirm={() => confirmDeletePlan && executePlanAction(confirmDeletePlan, 'delete')}
        onCancel={() => !busyPlanId && setConfirmDeletePlan(null)}
      />
    </div>
  )
}

export default SavingsIntelligence
