import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../src/api/api', () => ({
  changeUserPassword: vi.fn(),
  logoutAllDevices: vi.fn(),
}))

import { changeUserPassword, logoutAllDevices } from '../../src/api/api'
import Settings from '../../src/Settings'

const samplePrefs = {
  preferredCurrency: 'LKR',
  notificationPreferences: {
    budgetAlerts: true,
    goalMilestones: true,
    billReminders: true,
    defaultReminderDaysBefore: 3,
  },
  dashboardSections: [
    { id: 'balance_hero', label: 'Balance Summary', enabled: true },
    { id: 'recent_transactions', label: 'Recent Transactions', enabled: true },
  ],
}

describe('Settings Component', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('validates password strength and mismatch, submits valid changes, and handles API errors', async () => {
    const user = userEvent.setup()
    changeUserPassword
      .mockRejectedValueOnce(new Error('Current password is incorrect.'))
      .mockResolvedValueOnce({ message: 'Password updated successfully.' })

    render(
      <Settings
        user={{ name: 'Janindu', email: 'janindu@example.com' }}
        preferences={samplePrefs}
        onUpdatePreferences={vi.fn()}
      />
    )

    expect(screen.getByText('Janindu')).toBeInTheDocument()
    expect(screen.getByText(/Asia\/Colombo/i)).toBeInTheDocument()

    const form = screen.getByRole('button', { name: /update password/i }).closest('form')

    // Weak password without digits
    await user.type(screen.getByLabelText(/current password/i), 'OldPass123')
    await user.type(screen.getByLabelText(/^new password/i), 'weakpassword')
    await user.type(screen.getByLabelText(/confirm new password/i), 'weakpassword')
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/at least 8 characters and include letters and numbers/i)
    expect(changeUserPassword).not.toHaveBeenCalled()

    // Mismatched confirmation
    await user.clear(screen.getByLabelText(/^new password/i))
    await user.type(screen.getByLabelText(/^new password/i), 'StrongPass123')
    await user.clear(screen.getByLabelText(/confirm new password/i))
    await user.type(screen.getByLabelText(/confirm new password/i), 'DifferentPass123')
    fireEvent.submit(form)
    expect(screen.getByRole('alert')).toHaveTextContent(/do not match/i)

    // First API call returns 401/error -> displayed in role="alert"
    await user.clear(screen.getByLabelText(/confirm new password/i))
    await user.type(screen.getByLabelText(/confirm new password/i), 'StrongPass123')
    await user.click(screen.getByRole('button', { name: /update password/i }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Current password is incorrect.')
    })

    // Second API call succeeds -> displayed in role="status"
    await user.click(screen.getByRole('button', { name: /update password/i }))
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Password updated successfully.')
    })
  })

  it('persists currency preferences and Dashboard Layout toggles, and confirms Sign Out All Devices', async () => {
    const user = userEvent.setup()
    const onUpdatePreferences = vi.fn().mockResolvedValue()
    const onSessionRevoked = vi.fn()
    logoutAllDevices.mockResolvedValueOnce({ success: true })

    render(
      <Settings
        user={{ name: 'Janindu', email: 'janindu@example.com' }}
        preferences={samplePrefs}
        onUpdatePreferences={onUpdatePreferences}
        onSessionRevoked={onSessionRevoked}
      />
    )

    // Change currency to JPY
    await user.selectOptions(screen.getByLabelText(/primary currency/i), 'JPY')
    await waitFor(() => {
      expect(onUpdatePreferences).toHaveBeenCalledWith({ preferredCurrency: 'JPY' })
    })

    // Toggle Dashboard Layout section checkbox
    const balanceCheckbox = screen.getByLabelText('Balance Summary')
    await user.click(balanceCheckbox)
    await waitFor(() => {
      expect(onUpdatePreferences).toHaveBeenCalledWith({
        dashboardSections: [
          { id: 'balance_hero', label: 'Balance Summary', enabled: false },
          { id: 'recent_transactions', label: 'Recent Transactions', enabled: true },
        ],
      })
    })

    // Sign Out All Devices opens accessible alertdialog
    await user.click(screen.getByRole('button', { name: /sign out all devices/i }))
    expect(screen.getByRole('alertdialog')).toHaveTextContent(/sign out of all devices/i)
    await user.click(screen.getByRole('button', { name: /sign out everywhere/i }))

    await waitFor(() => {
      expect(logoutAllDevices).toHaveBeenCalledTimes(1)
      expect(onSessionRevoked).toHaveBeenCalledTimes(1)
    })
  })
})
