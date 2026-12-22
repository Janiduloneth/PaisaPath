import { useEffect, useRef, useState } from 'react'
import { formatDisplayDate } from './utils/dateUtils'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

const getThresholdBadgeLabel = (notification) => {
  if (notification.type === 'bill_reminder') {
    return notification.isOverBudget ? 'Overdue Bill' : 'Bill Reminder'
  }
  if (notification.type === 'goal_reminder') {
    return 'Goal Reminder'
  }
  if (notification.thresholdKey === 'exceeded' || notification.isOverBudget) {
    return 'Over 100%'
  }
  return `${notification.thresholdPercent || notification.thresholdKey}%`
}

const getSeverityIcon = (severity) => {
  if (severity === 'positive') return '★'
  if (severity === 'over') return '◈'
  if (severity === 'attention') return '✦'
  if (severity === 'reminder') return '◔'
  return '✓'
}

function NotificationCenter({
  notifications = [],
  unreadCount = 0,
  loading = false,
  loadError = '',
  notificationPreferences = null,
  onUpdatePreferences,
  onRefresh,
  onMarkRead,
  onMarkAllRead,
  onDismiss,
  onDismissAll,
  onNavigateToBudgets,
  onNavigateToGoals,
  onNavigateToBills,
}) {
  const [isOpen, setIsOpen] = useState(false)
  const [showPrefs, setShowPrefs] = useState(false)
  const [prefBusy, setPrefBusy] = useState(false)
  const [prefError, setPrefError] = useState('')
  const [filter, setFilter] = useState('all')
  const [busyId, setBusyId] = useState(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const containerRef = useRef(null)
  const triggerRef = useRef(null)

  const handlePrefToggle = async (patch) => {
    if (!onUpdatePreferences || prefBusy) return
    setPrefError('')
    try {
      setPrefBusy(true)
      await onUpdatePreferences(patch)
    } catch (error) {
      setPrefError(error?.message || 'Failed to update notification preferences.')
    } finally {
      setPrefBusy(false)
    }
  }

  useEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (event) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target)
      ) {
        setIsOpen(false)
      }
    }

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleKeyDown)

    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [isOpen])

  const visibleNotifications =
    filter === 'unread'
      ? notifications.filter((item) => !item.isRead)
      : notifications

  const handleToggleOpen = () => {
    setIsOpen((prev) => !prev)
  }

  const handleToggleRead = async (notification) => {
    if (!onMarkRead) return
    try {
      setBusyId(notification._id)
      await onMarkRead(notification._id, !notification.isRead)
    } finally {
      setBusyId(null)
    }
  }

  const handleDismissOne = async (notificationId) => {
    if (!onDismiss) return
    try {
      setBusyId(notificationId)
      await onDismiss(notificationId)
    } finally {
      setBusyId(null)
    }
  }

  const handleMarkAll = async () => {
    if (!onMarkAllRead) return
    try {
      setBulkBusy(true)
      await onMarkAllRead()
    } finally {
      setBulkBusy(false)
    }
  }

  const handleDismissAllItems = async () => {
    if (!onDismissAll) return
    try {
      setBulkBusy(true)
      await onDismissAll()
    } finally {
      setBulkBusy(false)
    }
  }

  return (
    <div className="notification-center-wrapper" ref={containerRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`icon-button notification-trigger ${isOpen ? 'active' : ''}`}
        aria-label={
          unreadCount > 0
            ? `Notifications (${unreadCount} unread)`
            : 'Notifications'
        }
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        onClick={handleToggleOpen}
      >
        <span aria-hidden="true">🔔</span>
        {unreadCount > 0 && (
          <span className="notification-badge" aria-hidden="true">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && (
        <div
          className="notification-panel"
          role="dialog"
          aria-label="Notifications center"
        >
          <div className="notification-panel-header">
            <div>
              <h3>Notifications</h3>
              <p>
                {unreadCount > 0
                  ? `${unreadCount} unread update${unreadCount === 1 ? '' : 's'}`
                  : 'You are all caught up'}
              </p>
            </div>

            <div className="notification-header-controls">
              {onUpdatePreferences && (
                <button
                  type="button"
                  className="notification-filter-btn"
                  onClick={() => setShowPrefs((prev) => !prev)}
                  aria-expanded={showPrefs}
                >
                  {showPrefs ? 'Hide Prefs' : '⚙ Prefs'}
                </button>
              )}
              <button
                type="button"
                className="notification-close-btn"
                onClick={() => setIsOpen(false)}
                aria-label="Close notifications"
              >
                ✕
              </button>
            </div>
          </div>

          {showPrefs && onUpdatePreferences && (
            <div className="notification-prefs-panel">
              {prefError && (
                <p className="form-error" role="alert">
                  {prefError}
                </p>
              )}
              {!notificationPreferences ? (
                <p className="muted-text">Loading notification preferences...</p>
              ) : (
                <>
                  <label>
                    <input
                      type="checkbox"
                      checked={notificationPreferences.budgetAlerts !== false}
                      disabled={prefBusy}
                      onChange={(e) =>
                        handlePrefToggle({
                          budgetAlerts: e.target.checked,
                        })
                      }
                    />
                    Budget usage alerts (50%–100%+)
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={notificationPreferences.goalMilestones !== false}
                      disabled={prefBusy}
                      onChange={(e) =>
                        handlePrefToggle({
                          goalMilestones: e.target.checked,
                        })
                      }
                    />
                    Goal milestone celebrations
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={notificationPreferences.billReminders !== false}
                      disabled={prefBusy}
                      onChange={(e) =>
                        handlePrefToggle({
                          billReminders: e.target.checked,
                        })
                      }
                    />
                    Upcoming bill & goal reminders
                  </label>
                </>
              )}
            </div>
          )}

          <div className="notification-toolbar">
            <div className="notification-filter-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'all'}
                className={`notification-filter-btn ${
                  filter === 'all' ? 'active' : ''
                }`}
                onClick={() => setFilter('all')}
              >
                All ({notifications.length})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={filter === 'unread'}
                className={`notification-filter-btn ${
                  filter === 'unread' ? 'active' : ''
                }`}
                onClick={() => setFilter('unread')}
              >
                Unread ({unreadCount})
              </button>
            </div>

            <div className="notification-bulk-actions">
              {unreadCount > 0 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={handleMarkAll}
                  disabled={bulkBusy}
                >
                  Mark all read
                </button>
              )}
              {notifications.length > 0 && (
                <button
                  type="button"
                  className="notification-dismiss-all-btn"
                  onClick={handleDismissAllItems}
                  disabled={bulkBusy}
                >
                  Dismiss all
                </button>
              )}
            </div>
          </div>

          <div className="notification-list">
            {loadError ? (
              <div className="notification-empty">
                <p className="form-error">{loadError}</p>
                {onRefresh && (
                  <button
                    type="button"
                    className="text-button"
                    onClick={onRefresh}
                  >
                    Retry
                  </button>
                )}
              </div>
            ) : loading ? (
              <div className="notification-empty">
                <p>Checking your budget alerts...</p>
              </div>
            ) : visibleNotifications.length === 0 ? (
              <div className="notification-empty">
                <span className="notification-empty-icon" aria-hidden="true">
                  ✦
                </span>
                <strong>
                  {filter === 'unread'
                    ? 'No unread alerts'
                    : 'No active budget alerts'}
                </strong>
                <p>
                  {filter === 'unread'
                    ? 'Every alert has been reviewed.'
                    : 'Helpful check-ins appear here when a monthly or weekly budget reaches 50%, 75%, 90%, or 100%.'}
                </p>
              </div>
            ) : (
              visibleNotifications.map((notification) => {
                const isBusy = busyId === notification._id || bulkBusy
                const thresholdLabel = getThresholdBadgeLabel(notification)

                return (
                  <article
                    key={notification._id}
                    className={`notification-item ${
                      notification.isRead ? 'read' : 'unread'
                    } severity-${notification.severity || 'info'}`}
                  >
                    <div className="notification-item-top">
                      <div className="notification-item-badges">
                        {!notification.isRead && (
                          <span
                            className="notification-unread-dot"
                            title="Unread"
                          />
                        )}
                        <span
                          className={`notification-threshold-badge severity-${
                            notification.severity || 'info'
                          }`}
                        >
                          {getSeverityIcon(notification.severity)}{' '}
                          {thresholdLabel}
                        </span>
                        <span
                          className={`budget-period-badge ${
                            notification.type === 'goal_milestone' ||
                            notification.type === 'goal_reminder'
                              ? 'monthly'
                              : notification.type === 'bill_reminder'
                                ? 'weekly'
                                : notification.budgetPeriod || 'monthly'
                          }`}
                        >
                          {notification.type === 'goal_milestone'
                            ? 'Goal Milestone'
                            : notification.type === 'bill_reminder'
                              ? 'Bill / Sub'
                              : notification.type === 'goal_reminder'
                                ? 'Goal Target'
                                : notification.budgetPeriod === 'weekly'
                                  ? 'Weekly'
                                  : 'Monthly'}
                        </span>
                      </div>

                      <span className="notification-date">
                        {formatDisplayDate(notification.createdAt) || ''}
                      </span>
                    </div>

                    <h4 className="notification-title">{notification.title}</h4>
                    <p className="notification-message">
                      {notification.message}
                    </p>

                    <div className="notification-meta">
                      {notification.type === 'bill_reminder' ? (
                        <span>
                          Bill amount: Rs. {formatAmount(notification.budgetAmount)} ·{' '}
                          {notification.isOverBudget ? 'Overdue' : 'Upcoming due date'}
                        </span>
                      ) : notification.type === 'goal_milestone' ||
                        notification.type === 'goal_reminder' ? (
                        <span>
                          Saved: Rs. {formatAmount(notification.spentAmount)} of Rs.{' '}
                          {formatAmount(notification.budgetAmount)} (
                          {Number(notification.percentageUsed || 0).toFixed(1)}%)
                        </span>
                      ) : (
                        <span>
                          Spent: Rs. {formatAmount(notification.spentAmount)} of Rs.{' '}
                          {formatAmount(notification.budgetAmount)} (
                          {Number(notification.percentageUsed || 0).toFixed(1)}%)
                        </span>
                      )}
                    </div>

                    <div className="notification-item-actions">
                      <button
                        type="button"
                        className="notification-action-btn"
                        onClick={() => handleToggleRead(notification)}
                        disabled={isBusy}
                      >
                        {notification.isRead ? 'Mark unread' : 'Mark read'}
                      </button>

                      {(notification.type === 'goal_milestone' ||
                        notification.type === 'goal_reminder') &&
                        onNavigateToGoals && (
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => {
                              onNavigateToGoals()
                              setIsOpen(false)
                            }}
                          >
                            View Goals
                          </button>
                        )}

                      {notification.type === 'bill_reminder' &&
                        onNavigateToBills && (
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => {
                              onNavigateToBills()
                              setIsOpen(false)
                            }}
                          >
                            View Bills
                          </button>
                        )}

                      {notification.type === 'budget_alert' &&
                        onNavigateToBudgets && (
                          <button
                            type="button"
                            className="notification-action-btn"
                            onClick={() => {
                              onNavigateToBudgets()
                              setIsOpen(false)
                            }}
                          >
                            View Budgets
                          </button>
                        )}

                      <button
                        type="button"
                        className="notification-action-btn dismiss"
                        onClick={() => handleDismissOne(notification._id)}
                        disabled={isBusy}
                      >
                        Dismiss
                      </button>
                    </div>
                  </article>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default NotificationCenter
