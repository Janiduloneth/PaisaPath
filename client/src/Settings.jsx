import { useState } from 'react'
import { changeUserPassword, logoutAllDevices } from './api/api'
import { CURRENCY_MAP } from './utils/formatUtils'
import { ConfirmDialog } from './components/FinTechVisuals'

const SUPPORTED_CURRENCIES = Object.values(CURRENCY_MAP)

function Settings({
  user = null,
  preferences = null,
  onUpdatePreferences,
  onSessionRevoked,
}) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwError, setPwError] = useState('')
  const [pwSuccess, setPwSuccess] = useState('')

  const [prefSaving, setPrefSaving] = useState(false)
  const [prefError, setPrefError] = useState('')
  const [prefSuccess, setPrefSuccess] = useState('')

  const [confirmLogoutAll, setConfirmLogoutAll] = useState(false)
  const [revoking, setRevoking] = useState(false)

  const notifPrefs = preferences?.notificationPreferences || {
    budgetAlerts: true,
    goalMilestones: true,
    billReminders: true,
    defaultReminderDaysBefore: 3,
  }
  const preferredCurrency = preferences?.preferredCurrency || 'LKR'
  const dashboardSections = preferences?.dashboardSections || []
  const savedReminderDays = notifPrefs.defaultReminderDaysBefore ?? 3
  const [reminderDaysDraft, setReminderDaysDraft] = useState(null)
  const displayedReminderDays =
    reminderDaysDraft !== null ? reminderDaysDraft : String(savedReminderDays)

  const commitReminderDays = async () => {
    const trimmed = displayedReminderDays.trim()
    if (trimmed === '') {
      setReminderDaysDraft(null)
      return
    }
    const days = Number(trimmed)
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      setPrefError('Default reminder lead days must be a whole number between 0 and 30.')
      return
    }
    if (days === savedReminderDays) {
      setReminderDaysDraft(null)
      return
    }
    await handleSavePreference(
      { notificationPreferences: { defaultReminderDaysBefore: days } },
      `Default reminder lead time updated to ${days} day${days === 1 ? '' : 's'}.`
    )
    setReminderDaysDraft(null)
  }

  const handlePasswordSubmit = async (event) => {
    event.preventDefault()
    setPwError('')
    setPwSuccess('')

    if (!currentPassword || !newPassword) {
      setPwError('Please enter both your current password and a new password.')
      return
    }
    if (newPassword.length < 8 || !/[A-Za-z]/.test(newPassword) || !/\d/.test(newPassword)) {
      setPwError('New password must be at least 8 characters and include letters and numbers.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPwError('New password and confirmation do not match.')
      return
    }

    try {
      setPwSaving(true)
      const res = await changeUserPassword({ currentPassword, newPassword })
      setPwSuccess(
        res.message || 'Password updated. All other sessions have been signed out.'
      )
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
    } catch (error) {
      setPwError(error.message || 'Failed to update password.')
    } finally {
      setPwSaving(false)
    }
  }

  const handleSavePreference = async (patch, successText = 'Preferences saved.') => {
    if (!onUpdatePreferences) return
    setPrefError('')
    setPrefSuccess('')
    try {
      setPrefSaving(true)
      await onUpdatePreferences(patch)
      setPrefSuccess(successText)
    } catch (error) {
      setPrefError(error.message || 'Failed to save preferences.')
    } finally {
      setPrefSaving(false)
    }
  }

  const handleRevokeAll = async () => {
    try {
      setRevoking(true)
      await logoutAllDevices()
      setConfirmLogoutAll(false)
      if (onSessionRevoked) onSessionRevoked()
    } catch (error) {
      setPwError(error.message || 'Failed to sign out of all devices.')
      setConfirmLogoutAll(false)
    } finally {
      setRevoking(false)
    }
  }

  return (
    <section className="budgets-page settings-page">
      {/* Account & Security Overview */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h2>Profile & Account Security</h2>
            <p>
              Manage your PaisaPath identity, password strength, and active sessions across devices.
            </p>
          </div>
          <span className="period-label">HS256 JWT + Token Revocation</span>
        </div>

        <div className="settings-profile-banner">
          <div className="avatar settings-avatar" aria-hidden="true">
            {(user?.name || 'U').trim().slice(0, 2).toUpperCase()}
          </div>
          <div className="settings-profile-meta">
            <h3>{user?.name || 'My Account'}</h3>
            <p>{user?.email || 'Authenticated PaisaPath Member'}</p>
            <span className="budget-period-badge monthly">
              Financial Calendar: Asia/Colombo (UTC+05:30)
            </span>
          </div>
          <button
            type="button"
            className="delete-transaction-button"
            onClick={() => setConfirmLogoutAll(true)}
            disabled={revoking}
          >
            Sign Out All Devices
          </button>
        </div>

        <form className="transaction-form" onSubmit={handlePasswordSubmit}>
          <h3>Change Password</h3>
          <p className="muted-text" style={{ marginBottom: '16px' }}>
            Updating your password automatically revokes all older sessions on other devices.
          </p>

          <div className="form-grid">
            <div className="form-group">
              <label htmlFor="settings-current-pw">Current Password *</label>
              <input
                id="settings-current-pw"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="settings-new-pw">New Password *</label>
              <input
                id="settings-new-pw"
                type="password"
                autoComplete="new-password"
                placeholder="8+ chars with letters & numbers"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={8}
                required
              />
            </div>

            <div className="form-group">
              <label htmlFor="settings-confirm-pw">Confirm New Password *</label>
              <input
                id="settings-confirm-pw"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                minLength={8}
                required
              />
            </div>
          </div>

          {pwError && (
            <p className="form-error" role="alert">
              {pwError}
            </p>
          )}
          {pwSuccess && (
            <p className="recurring-notice" role="status">
              {pwSuccess}
            </p>
          )}

          <button
            type="submit"
            className="save-transaction-button"
            disabled={pwSaving}
          >
            {pwSaving ? 'Updating Password...' : 'Update Password'}
          </button>
        </form>
      </div>

      {/* Regional Currency & Notifications Preferences */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h2>Currency & Notification Preferences</h2>
            <p>
              Customize your preferred display currency, alert categories, and bill reminder lead time.
            </p>
          </div>
          {prefSaving && <span className="period-label">Saving...</span>}
        </div>

        {prefError && (
          <p className="form-error" role="alert">
            {prefError}
          </p>
        )}
        {prefSuccess && (
          <p className="recurring-notice" role="status">
            {prefSuccess}
          </p>
        )}

        <div className="settings-grid">
          <div className="settings-subcard">
            <h3>Preferred Currency</h3>
            <p className="muted-text">
              Sets your default currency for new multi-currency accounts and holdings (supports zero-decimal currencies like JPY; core transaction ledgers remain LKR-denominated).
            </p>
            <div className="form-group" style={{ marginTop: '12px' }}>
              <label htmlFor="settings-currency">Primary Currency</label>
              <select
                id="settings-currency"
                value={preferredCurrency}
                disabled={prefSaving}
                onChange={(e) =>
                  handleSavePreference(
                    { preferredCurrency: e.target.value },
                    `Preferred currency updated to ${e.target.value}.`
                  )
                }
              >
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <option key={cur.code} value={cur.code}>
                    {cur.code} ({cur.symbol}) — {cur.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="settings-subcard">
            <h3>Smart Alerts & Reminders</h3>
            <p className="muted-text">
              Choose which proactive updates appear in your Notification Center.
            </p>
            <div className="settings-toggles">
              <label className="settings-toggle-row">
                <input
                  type="checkbox"
                  checked={notifPrefs.budgetAlerts !== false}
                  disabled={prefSaving}
                  onChange={(e) =>
                    handleSavePreference({
                      notificationPreferences: { budgetAlerts: e.target.checked },
                    })
                  }
                />
                <span>Budget threshold check-ins (50%–100%+)</span>
              </label>

              <label className="settings-toggle-row">
                <input
                  type="checkbox"
                  checked={notifPrefs.goalMilestones !== false}
                  disabled={prefSaving}
                  onChange={(e) =>
                    handleSavePreference({
                      notificationPreferences: { goalMilestones: e.target.checked },
                    })
                  }
                />
                <span>Savings goal milestone celebrations (25%–100%)</span>
              </label>

              <label className="settings-toggle-row">
                <input
                  type="checkbox"
                  checked={notifPrefs.billReminders !== false}
                  disabled={prefSaving}
                  onChange={(e) =>
                    handleSavePreference({
                      notificationPreferences: { billReminders: e.target.checked },
                    })
                  }
                />
                <span>Upcoming bill, subscription & goal target reminders</span>
              </label>

              <div className="form-group" style={{ marginTop: '8px' }}>
                <label htmlFor="settings-reminder-days">
                  Default Reminder Lead Days (0–30)
                </label>
                <div className="debt-payment-row" style={{ marginTop: '4px' }}>
                  <input
                    id="settings-reminder-days"
                    type="number"
                    min="0"
                    max="30"
                    step="1"
                    value={displayedReminderDays}
                    disabled={prefSaving}
                    onChange={(e) => {
                      setPrefError('')
                      setReminderDaysDraft(e.target.value)
                    }}
                    onBlur={commitReminderDays}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitReminderDays()
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="notification-action-btn"
                    disabled={
                      prefSaving ||
                      displayedReminderDays.trim() === '' ||
                      Number(displayedReminderDays) === savedReminderDays
                    }
                    onClick={commitReminderDays}
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Dashboard Sections Customization */}
      {dashboardSections.length > 0 && (
        <div className="panel budgets-main-panel">
          <div className="panel-heading">
            <div>
              <h2>Overview Dashboard Layout</h2>
              <p>
                Show or hide Overview widgets to tailor your daily financial command center.
              </p>
            </div>
          </div>

          <div className="customize-grid">
            {dashboardSections.map((section) => (
              <label key={section.id} className="customize-checkbox-label">
                <input
                  type="checkbox"
                  checked={section.enabled !== false}
                  disabled={prefSaving}
                  onChange={(e) => {
                    const updated = dashboardSections.map((s) =>
                      s.id === section.id ? { ...s, enabled: e.target.checked } : s
                    )
                    handleSavePreference(
                      { dashboardSections: updated },
                      'Dashboard layout updated.'
                    )
                  }}
                />
                <span>{section.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmLogoutAll}
        title="Sign out of all devices?"
        message="This will immediately revoke your active session on this browser and every other device signed into your PaisaPath account."
        confirmLabel="Sign Out Everywhere"
        danger
        busy={revoking}
        onConfirm={handleRevokeAll}
        onCancel={() => setConfirmLogoutAll(false)}
      />
    </section>
  )
}

export default Settings
