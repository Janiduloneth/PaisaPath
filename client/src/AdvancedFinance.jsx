import { useRef, useState } from 'react'
import {
  addAccount,
  updateAccount,
  transferAccounts,
  deleteAccount,
  addHolding,
  updateHolding,
  deleteHolding,
  createIdempotencyKey,
} from './api/api'
import { formatDisplayDate } from './utils/dateUtils'
import { formatMoney } from './utils/formatUtils'
import { ConfirmDialog } from './components/FinTechVisuals'

const CURRENCY_SYMBOLS = {
  LKR: 'Rs.',
  USD: '$',
  EUR: '€',
  GBP: '£',
  INR: '₹',
  AUD: 'A$',
  SGD: 'S$',
  JPY: '¥',
}

const formatCurrency = (amount, code = 'LKR') => formatMoney(amount, code)

function AdvancedFinance({
  accountsData = null,
  portfolioData = null,
  goals = [],
  preferredCurrency = 'LKR',
  loading = false,
  loadError = '',
  onRefreshAll,
}) {
  const defaultCurrency = CURRENCY_SYMBOLS[preferredCurrency] ? preferredCurrency : 'LKR'
  const [tab, setTab] = useState('accounts')
  const [notice, setNotice] = useState('')
  const [actionError, setActionError] = useState('')
  const [confirmState, setConfirmState] = useState(null)
  const [confirmBusy, setConfirmBusy] = useState(false)

  // Account form
  const [showAccForm, setShowAccForm] = useState(false)
  const [editingAccountId, setEditingAccountId] = useState(null)
  const [accForm, setAccForm] = useState({
    name: '',
    accountType: 'bank',
    currency: defaultCurrency,
    balance: '',
    institution: '',
    notes: '',
  })
  const [accError, setAccError] = useState('')
  const [accSaving, setAccSaving] = useState(false)

  // Transfer form
  const [showTransferForm, setShowTransferForm] = useState(false)
  const [transferForm, setTransferForm] = useState({
    fromAccountId: '',
    toAccountId: '',
    amount: '',
    exchangeRate: '',
    notes: '',
  })
  const [transferError, setTransferError] = useState('')
  const [transferSaving, setTransferSaving] = useState(false)
  const transferIdemRef = useRef({ signature: '', key: '' })

  // Investment holding form
  const [showHoldingForm, setShowHoldingForm] = useState(false)
  const [editingHoldingId, setEditingHoldingId] = useState(null)
  const [holdingForm, setHoldingForm] = useState({
    name: '',
    symbol: '',
    assetClass: 'stock',
    quantity: '',
    averageCost: '',
    currentPrice: '',
    currency: defaultCurrency,
    notes: '',
  })
  const [holdingError, setHoldingError] = useState('')
  const [holdingSaving, setHoldingSaving] = useState(false)
  const [updatingPriceId, setUpdatingPriceId] = useState(null)
  const [newPriceValue, setNewPriceValue] = useState('')
  const [savingPrice, setSavingPrice] = useState(false)

  const accounts = accountsData?.data || []
  const transfers = accountsData?.transfers || []
  const balancesByCurrency = accountsData?.summary?.balancesByCurrency || {}

  const holdings = portfolioData?.data || []
  const summaryByCurrency = portfolioData?.summaryByCurrency || {}

  const accountNameMap = new Map(accounts.map((a) => [String(a._id), a.name]))

  const selectedFrom = accounts.find((a) => a._id === transferForm.fromAccountId)
  const selectedTo = accounts.find((a) => a._id === transferForm.toAccountId)
  const needsExchangeRate =
    selectedFrom && selectedTo && selectedFrom.currency !== selectedTo.currency

  const resetAccountForm = () => {
    setEditingAccountId(null)
    setShowAccForm(false)
    setAccError('')
    setAccForm({
      name: '',
      accountType: 'bank',
      currency: 'LKR',
      balance: '',
      institution: '',
      notes: '',
    })
  }

  const handleStartEditAccount = (acc) => {
    setEditingAccountId(acc._id)
    setAccForm({
      name: acc.name || '',
      accountType: acc.accountType || 'bank',
      currency: acc.currency || 'LKR',
      balance: String(acc.balance ?? ''),
      institution: acc.institution || '',
      notes: acc.notes || '',
    })
    setShowAccForm(true)
    setAccError('')
  }

  const handleCreateAccount = async (event) => {
    event.preventDefault()
    setAccError('')
    setNotice('')

    if (!accForm.name.trim()) {
      setAccError('Please enter an account name.')
      return
    }

    const payload = {
      name: accForm.name.trim(),
      accountType: accForm.accountType,
      currency: accForm.currency,
      balance: Number(accForm.balance || 0),
      institution: accForm.institution.trim(),
      notes: accForm.notes.trim(),
    }

    try {
      setAccSaving(true)
      if (editingAccountId) {
        await updateAccount(editingAccountId, payload)
        setNotice('Account updated successfully.')
      } else {
        await addAccount(payload)
        setNotice('Account added successfully.')
      }
      resetAccountForm()
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      setAccError(error.message || 'Failed to save account.')
    } finally {
      setAccSaving(false)
    }
  }

  const handleTransferSubmit = async (event) => {
    event.preventDefault()
    setTransferError('')
    setNotice('')

    if (!transferForm.fromAccountId || !transferForm.toAccountId) {
      setTransferError('Select both source and destination accounts.')
      return
    }
    if (transferForm.fromAccountId === transferForm.toAccountId) {
      setTransferError('Source and destination accounts must be different.')
      return
    }
    const parsedTransferAmt = Number(transferForm.amount)
    if (!Number.isFinite(parsedTransferAmt) || parsedTransferAmt <= 0) {
      setTransferError('Enter a valid transfer amount greater than 0.')
      return
    }
    if (needsExchangeRate) {
      const parsedRate = Number(transferForm.exchangeRate)
      if (!Number.isFinite(parsedRate) || parsedRate <= 0) {
        setTransferError('Enter a valid positive exchange rate for cross-currency transfers.')
        return
      }
    }

    const transferSignature = [
      transferForm.fromAccountId,
      transferForm.toAccountId,
      parsedTransferAmt,
      needsExchangeRate ? Number(transferForm.exchangeRate) : '',
      transferForm.notes.trim(),
    ].join('|')

    if (
      transferIdemRef.current.signature !== transferSignature ||
      !transferIdemRef.current.key
    ) {
      transferIdemRef.current = {
        signature: transferSignature,
        key: createIdempotencyKey('trf'),
      }
    }
    const idempotencyKey = transferIdemRef.current.key

    try {
      setTransferSaving(true)
      const res = await transferAccounts({
        fromAccountId: transferForm.fromAccountId,
        toAccountId: transferForm.toAccountId,
        amount: parsedTransferAmt,
        ...(needsExchangeRate
          ? { exchangeRate: Number(transferForm.exchangeRate) }
          : {}),
        notes: transferForm.notes.trim(),
        idempotencyKey,
      })
      transferIdemRef.current = { signature: '', key: '' }
      setNotice(res.message || 'Transfer recorded cleanly.')
      setShowTransferForm(false)
      setTransferForm({
        fromAccountId: '',
        toAccountId: '',
        amount: '',
        exchangeRate: '',
        notes: '',
      })
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      if (error?.status === 409 && error?.duplicate) {
        transferIdemRef.current = { signature: '', key: '' }
        if (onRefreshAll) await onRefreshAll()
      }
      setTransferError(error.message || 'Failed to record transfer.')
    } finally {
      setTransferSaving(false)
    }
  }

  const handleDeleteAccount = (acc) => {
    setActionError('')
    setConfirmState({
      title: `Delete "${acc.name}"?`,
      message:
        'Removing this account deletes it from your tracked accounts. Accounts with recorded transfer history are protected to preserve your audit trail.',
      confirmLabel: 'Delete Account',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteAccount(acc._id)
          setNotice(`Account "${acc.name}" deleted.`)
          if (onRefreshAll) await onRefreshAll()
        } catch (error) {
          setActionError(error.message || 'Failed to delete account.')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  const resetHoldingForm = () => {
    setEditingHoldingId(null)
    setShowHoldingForm(false)
    setHoldingError('')
    setHoldingForm({
      name: '',
      symbol: '',
      assetClass: 'stock',
      quantity: '',
      averageCost: '',
      currentPrice: '',
      currency: 'LKR',
      notes: '',
    })
  }

  const handleStartEditHolding = (h) => {
    setEditingHoldingId(h._id)
    setHoldingForm({
      name: h.name || '',
      symbol: h.symbol || '',
      assetClass: h.assetClass || 'stock',
      quantity: String(h.quantity ?? ''),
      averageCost: String(h.averageCost ?? ''),
      currentPrice:
        h.currentPrice !== null && h.currentPrice !== undefined
          ? String(h.currentPrice)
          : '',
      currency: h.currency || 'LKR',
      notes: h.notes || '',
    })
    setShowHoldingForm(true)
    setHoldingError('')
  }

  const handleCreateHolding = async (event) => {
    event.preventDefault()
    setHoldingError('')
    setNotice('')

    if (!holdingForm.name.trim() || !holdingForm.quantity) {
      setHoldingError('Please enter holding name and quantity.')
      return
    }

    const payload = {
      name: holdingForm.name.trim(),
      symbol: holdingForm.symbol.trim(),
      assetClass: holdingForm.assetClass,
      quantity: Number(holdingForm.quantity),
      averageCost: Number(holdingForm.averageCost || 0),
      currentPrice:
        holdingForm.currentPrice !== ''
          ? Number(holdingForm.currentPrice)
          : null,
      currency: holdingForm.currency,
      notes: holdingForm.notes.trim(),
    }

    try {
      setHoldingSaving(true)
      if (editingHoldingId) {
        await updateHolding(editingHoldingId, payload)
        setNotice('Investment holding updated successfully.')
      } else {
        await addHolding(payload)
        setNotice('Manual holding recorded.')
      }
      resetHoldingForm()
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      setHoldingError(error.message || 'Failed to save holding.')
    } finally {
      setHoldingSaving(false)
    }
  }

  const handleSaveManualPrice = async (holding) => {
    if (savingPrice) return
    setActionError('')
    try {
      setSavingPrice(true)
      await updateHolding(holding._id, {
        currentPrice: newPriceValue === '' ? null : Number(newPriceValue),
      })
      setNotice(`Manual price updated for "${holding.name}".`)
      setUpdatingPriceId(null)
      setNewPriceValue('')
      if (onRefreshAll) await onRefreshAll()
    } catch (error) {
      setActionError(error.message || 'Failed to update valuation price.')
    } finally {
      setSavingPrice(false)
    }
  }

  const handleDeleteHolding = (holding) => {
    setActionError('')
    setConfirmState({
      title: `Delete holding "${holding.name}"?`,
      message:
        'This permanently removes the manual investment holding record from your portfolio view.',
      confirmLabel: 'Delete Holding',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteHolding(holding._id)
          setNotice(`Holding "${holding.name}" deleted.`)
          if (onRefreshAll) await onRefreshAll()
        } catch (error) {
          setActionError(error.message || 'Failed to delete holding.')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  const priorityOrder = { high: 1, medium: 2, low: 3 }
  const prioritizedGoals = [...goals].sort(
    (a, b) =>
      (priorityOrder[a.priority || 'medium'] || 2) -
      (priorityOrder[b.priority || 'medium'] || 2)
  )

  return (
    <section className="budgets-page">
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>Accounts, Currencies & Portfolio</h3>
            <p>
              Manage multiple cash/bank/wallet accounts with double-count-proof transfers, multi-currency balances, manual investment tracking, and long-term goal priorities.
            </p>
          </div>

          <div className="budget-filter-group" role="tablist" aria-label="Advanced finance tabs">
            {[
              { key: 'accounts', label: 'Accounts & Transfers' },
              { key: 'portfolio', label: 'Investments' },
              { key: 'planner', label: 'Goal Planner' },
            ].map((item) => (
              <button
                key={item.key}
                type="button"
                role="tab"
                aria-selected={tab === item.key}
                className={`budget-filter-tab ${tab === item.key ? 'active' : ''}`}
                onClick={() => setTab(item.key)}
              >
                {item.label}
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

        {loading && <p className="muted-text">Loading advanced finance data...</p>}

        {/* TAB 1: ACCOUNTS & MULTI-CURRENCY TRANSFERS */}
        {tab === 'accounts' && (
          <div className="fi-section-stack">
            <div className="budgets-summary-grid">
              {Object.keys(balancesByCurrency).length === 0 ? (
                <div className="budget-summary-card">
                  <span>Tracked Accounts</span>
                  <h3>0</h3>
                  <p>Add your cash, bank, or wallet accounts</p>
                </div>
              ) : (
                Object.entries(balancesByCurrency).map(([code, total]) => (
                  <div className="budget-summary-card" key={code}>
                    <span>Total {code} Balance</span>
                    <h3>{formatCurrency(total, code)}</h3>
                    <p>Native {code} account total</p>
                  </div>
                ))
              )}
            </div>

            <div className="panel-heading">
              <div>
                <h3>Accounts</h3>
                <p>Transfers move balances cleanly without double-counting as income or expenses.</p>
              </div>
              <div className="budgets-header-actions">
                {accounts.length >= 2 && (
                  <button
                    type="button"
                    className="budget-cancel-button"
                    onClick={() => {
                      const nextOpen = !showTransferForm
                      setShowTransferForm(nextOpen)
                      setTransferError('')
                      transferIdemRef.current = { signature: '', key: '' }
                      if (nextOpen && accounts.length >= 2) {
                        const fromValid = accounts.some(
                          (a) => a._id === transferForm.fromAccountId
                        )
                        const toValid = accounts.some(
                          (a) => a._id === transferForm.toAccountId
                        )
                        if (!fromValid || !toValid || transferForm.fromAccountId === transferForm.toAccountId) {
                          setTransferForm((p) => ({
                            ...p,
                            fromAccountId: accounts[0]._id,
                            toAccountId: accounts[1]._id,
                          }))
                        }
                      }
                    }}
                  >
                    {showTransferForm ? '✕ Cancel Transfer' : '↔ Transfer Funds'}
                  </button>
                )}
                <button
                  type="button"
                  className="add-transaction-button"
                  onClick={() => {
                    if (showAccForm) {
                      resetAccountForm()
                    } else {
                      setEditingAccountId(null)
                      setShowAccForm(true)
                      setAccError('')
                    }
                  }}
                >
                  {showAccForm ? '✕ Cancel' : '+ Add Account'}
                </button>
              </div>
            </div>

            {showAccForm && (
              <form className="transaction-form budget-form" onSubmit={handleCreateAccount}>
                <h3>{editingAccountId ? 'Edit Account' : 'Add Account'}</h3>
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="acc-name">Account Name *</label>
                    <input
                      id="acc-name"
                      type="text"
                      value={accForm.name}
                      onChange={(e) => setAccForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Main Savings, Cash Wallet"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="acc-type">Account Type *</label>
                    <select
                      id="acc-type"
                      value={accForm.accountType}
                      onChange={(e) => setAccForm((p) => ({ ...p, accountType: e.target.value }))}
                    >
                      <option value="bank">Bank</option>
                      <option value="cash">Cash</option>
                      <option value="wallet">Digital Wallet</option>
                      <option value="credit">Credit</option>
                      <option value="investment">Investment Cash</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="acc-currency">Currency *</label>
                    <select
                      id="acc-currency"
                      value={accForm.currency}
                      onChange={(e) => setAccForm((p) => ({ ...p, currency: e.target.value }))}
                    >
                      {Object.keys(CURRENCY_SYMBOLS).map((code) => (
                        <option key={code} value={code}>{code}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="acc-balance">Current Balance *</label>
                    <input
                      id="acc-balance"
                      type="number"
                      step={accForm.currency === 'JPY' ? '1' : '0.01'}
                      value={accForm.balance}
                      onChange={(e) => setAccForm((p) => ({ ...p, balance: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="acc-institution">Institution</label>
                    <input
                      id="acc-institution"
                      type="text"
                      value={accForm.institution}
                      onChange={(e) => setAccForm((p) => ({ ...p, institution: e.target.value }))}
                      placeholder="e.g. Commercial Bank"
                    />
                  </div>
                </div>
                {accError && <p className="form-error" role="alert">{accError}</p>}
                <button type="submit" className="save-transaction-button" disabled={accSaving}>
                  {accSaving ? 'Saving...' : 'Save Account'}
                </button>
              </form>
            )}

            {showTransferForm && accounts.length >= 2 && (
              <form className="transaction-form budget-form" onSubmit={handleTransferSubmit}>
                <h3>Transfer Between Accounts</h3>
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="tr-from">From Account *</label>
                    <select
                      id="tr-from"
                      value={transferForm.fromAccountId}
                      onChange={(e) =>
                        setTransferForm((p) => ({ ...p, fromAccountId: e.target.value }))
                      }
                    >
                      {accounts.map((acc) => (
                        <option key={acc._id} value={acc._id}>
                          {acc.name} ({acc.currency})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="tr-to">To Account *</label>
                    <select
                      id="tr-to"
                      value={transferForm.toAccountId}
                      onChange={(e) =>
                        setTransferForm((p) => ({ ...p, toAccountId: e.target.value }))
                      }
                    >
                      {accounts.map((acc) => (
                        <option key={acc._id} value={acc._id}>
                          {acc.name} ({acc.currency})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="tr-amount">
                      Amount ({selectedFrom?.currency || 'LKR'}) *
                    </label>
                    <input
                      id="tr-amount"
                      type="number"
                      min={selectedFrom?.currency === 'JPY' ? '1' : '0.01'}
                      step={selectedFrom?.currency === 'JPY' ? '1' : '0.01'}
                      value={transferForm.amount}
                      onChange={(e) =>
                        setTransferForm((p) => ({ ...p, amount: e.target.value }))
                      }
                      required
                    />
                  </div>
                  {needsExchangeRate && (
                    <div className="form-group">
                      <label htmlFor="tr-rate">
                        Exchange Rate (1 {selectedFrom.currency} → {selectedTo.currency}) *
                      </label>
                      <input
                        id="tr-rate"
                        type="number"
                        min="0.000001"
                        step="any"
                        value={transferForm.exchangeRate}
                        onChange={(e) =>
                          setTransferForm((p) => ({ ...p, exchangeRate: e.target.value }))
                        }
                        required
                      />
                    </div>
                  )}
                </div>
                {transferError && <p className="form-error" role="alert">{transferError}</p>}
                <button
                  type="submit"
                  className="save-transaction-button"
                  disabled={transferSaving}
                >
                  {transferSaving ? 'Recording...' : 'Record Transfer'}
                </button>
              </form>
            )}

            {accounts.length === 0 ? (
              <p className="muted-text">
                No accounts created yet. Add your cash, bank, or multi-currency accounts above.
              </p>
            ) : (
              <div className="budget-cards-grid">
                {accounts.map((acc) => (
                  <article className="budget-card" key={acc._id}>
                    <div className="budget-card-header">
                      <div>
                        <h4>{acc.name}</h4>
                        <span className="budget-card-subtitle">
                          {acc.accountType} {acc.institution ? `· ${acc.institution}` : ''}
                        </span>
                      </div>
                      <strong className={Number(acc.balance) < 0 ? 'amount-expense' : 'amount-income'}>
                        {formatCurrency(acc.balance, acc.currency)}
                      </strong>
                    </div>
                    <div className="budget-card-footer">
                      <span className="budget-period-badge weekly">{acc.currency}</span>
                      <div className="recurring-card-actions">
                        <button
                          type="button"
                          className="edit-transaction-button"
                          onClick={() => handleStartEditAccount(acc)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="delete-transaction-button"
                          onClick={() => handleDeleteAccount(acc)}
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            )}

            {transfers.length > 0 && (
              <div className="fi-subpanel">
                <h4>Recent Account Transfers (Excluded from Income/Expense Totals)</h4>
                <div className="report-table-wrapper" tabIndex={0} style={{ marginTop: '12px' }}>
                  <table className="report-table report-table-responsive">
                    <thead>
                      <tr>
                        <th className="report-col-date">Date</th>
                        <th>From</th>
                        <th>To</th>
                        <th className="report-col-amount">Sent</th>
                        <th className="report-col-amount">Received</th>
                      </tr>
                    </thead>
                    <tbody>
                      {transfers.map((tr) => (
                        <tr key={tr._id}>
                          <td className="report-col-date" data-label="Date">{formatDisplayDate(tr.transferDate) || tr.transferDate}</td>
                          <td data-label="From">{accountNameMap.get(String(tr.fromAccount)) || 'Account'}</td>
                          <td data-label="To">{accountNameMap.get(String(tr.toAccount)) || 'Account'}</td>
                          <td className="report-col-amount" data-label="Sent">{formatCurrency(tr.amount, tr.fromCurrency)}</td>
                          <td className="report-col-amount" data-label="Received">
                            {formatCurrency(tr.convertedAmount, tr.toCurrency)}
                            {tr.isConvertedEstimate ? ` (est. @ ${tr.exchangeRate})` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: MANUAL INVESTMENT PORTFOLIO TRACKING */}
        {tab === 'portfolio' && (
          <div className="fi-section-stack">
            <div className="forecast-assumptions">
              <p>
                {portfolioData?.disclaimer ||
                  'Manual portfolio tracking only — PaisaPath does not execute brokerage trades or fabricate live market prices.'}
              </p>
            </div>

            {Object.keys(summaryByCurrency).length > 0 && (
              <div className="budgets-summary-grid">
                {Object.entries(summaryByCurrency).map(([code, bucket]) => (
                  <div className="budget-summary-card" key={code}>
                    <span>{code} Portfolio (Valued)</span>
                    <h3>{formatCurrency(bucket.currentValue, code)}</h3>
                    <p>
                      Valued Cost Basis: {formatCurrency(bucket.valuedCostBasis ?? bucket.costBasis, code)} · Gain/Loss:{' '}
                      {bucket.unrealizedGainLoss >= 0 ? '+' : ''}
                      {formatCurrency(bucket.unrealizedGainLoss, code)}
                      {bucket.unpricedHoldingsCount > 0
                        ? ` · Total Cost Basis (incl. ${bucket.unpricedHoldingsCount} unpriced): ${formatCurrency(bucket.costBasis, code)}`
                        : ''}
                    </p>
                  </div>
                ))}
              </div>
            )}

            <div className="panel-heading">
              <div>
                <h3>Holdings</h3>
                <p>Enter your own prices to calculate unrealized gain/loss; unpriced holdings never show fabricated valuations.</p>
              </div>
              <button
                type="button"
                className="add-transaction-button"
                onClick={() => {
                  if (showHoldingForm) {
                    resetHoldingForm()
                  } else {
                    setEditingHoldingId(null)
                    setShowHoldingForm(true)
                    setHoldingError('')
                  }
                }}
              >
                {showHoldingForm ? '✕ Cancel' : '+ Add Holding'}
              </button>
            </div>

            {showHoldingForm && (
              <form className="transaction-form budget-form" onSubmit={handleCreateHolding}>
                <h3>{editingHoldingId ? 'Edit Investment Holding' : 'Add Manual Holding'}</h3>
                <div className="form-grid">
                  <div className="form-group">
                    <label htmlFor="holding-name">Asset Name *</label>
                    <input
                      id="holding-name"
                      type="text"
                      value={holdingForm.name}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Fixed Deposit, Vanguard ETF"
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-symbol">Symbol / Ticker</label>
                    <input
                      id="holding-symbol"
                      type="text"
                      value={holdingForm.symbol}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, symbol: e.target.value }))}
                      placeholder="Optional e.g. VOO"
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-class">Asset Class *</label>
                    <select
                      id="holding-class"
                      value={holdingForm.assetClass}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, assetClass: e.target.value }))}
                    >
                      <option value="stock">Stock</option>
                      <option value="etf">ETF</option>
                      <option value="mutual_fund">Mutual Fund</option>
                      <option value="fixed_deposit">Fixed Deposit</option>
                      <option value="bond">Bond</option>
                      <option value="gold">Gold</option>
                      <option value="crypto">Crypto</option>
                      <option value="real_estate">Real Estate</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-currency">Currency *</label>
                    <select
                      id="holding-currency"
                      value={holdingForm.currency}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, currency: e.target.value }))}
                    >
                      {Object.keys(CURRENCY_SYMBOLS).map((code) => (
                        <option key={code} value={code}>{code}</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-qty">Quantity *</label>
                    <input
                      id="holding-qty"
                      type="number"
                      min="0.0001"
                      step="any"
                      value={holdingForm.quantity}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, quantity: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-avg-cost">Average Cost / Unit *</label>
                    <input
                      id="holding-avg-cost"
                      type="number"
                      min="0"
                      step={holdingForm.currency === 'JPY' ? '1' : '0.01'}
                      value={holdingForm.averageCost}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, averageCost: e.target.value }))}
                      required
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="holding-cur-price">Manual Current Price (Optional)</label>
                    <input
                      id="holding-cur-price"
                      type="number"
                      min="0"
                      step={holdingForm.currency === 'JPY' ? '1' : '0.01'}
                      value={holdingForm.currentPrice}
                      onChange={(e) => setHoldingForm((p) => ({ ...p, currentPrice: e.target.value }))}
                      placeholder="Leave blank if unknown"
                    />
                  </div>
                </div>
                {holdingError && <p className="form-error" role="alert">{holdingError}</p>}
                <button type="submit" className="save-transaction-button" disabled={holdingSaving}>
                  {holdingSaving ? 'Saving...' : 'Save Holding'}
                </button>
              </form>
            )}

            {holdings.length === 0 ? (
              <p className="muted-text">
                No manual investment holdings recorded yet.
              </p>
            ) : (
              <div className="budget-cards-grid">
                {holdings.map((h) => (
                  <article className="budget-card" key={h._id}>
                    <div className="budget-card-header">
                      <div>
                        <h4>
                          {h.name} {h.symbol ? `(${h.symbol})` : ''}
                        </h4>
                        <span className="budget-card-subtitle">
                          {h.assetClass.replace('_', ' ')} · Qty {h.quantity}
                        </span>
                      </div>
                      <span className="budget-period-badge weekly">{h.currency}</span>
                    </div>

                    <div className="budget-metrics-grid">
                      <div className="budget-metric">
                        <span>Cost Basis</span>
                        <strong>{formatCurrency(h.costBasis, h.currency)}</strong>
                      </div>
                      <div className="budget-metric">
                        <span>Manual Value</span>
                        <strong>
                          {h.currentValue !== null
                            ? formatCurrency(h.currentValue, h.currency)
                            : 'Not priced'}
                        </strong>
                      </div>
                      <div className="budget-metric">
                        <span>Gain / Loss</span>
                        <strong
                          className={
                            h.unrealizedGainLoss === null
                              ? ''
                              : h.unrealizedGainLoss >= 0
                                ? 'budget-value-healthy'
                                : 'budget-value-over'
                          }
                        >
                          {h.unrealizedGainLoss !== null
                            ? `${h.unrealizedGainLoss >= 0 ? '+' : ''}${formatCurrency(h.unrealizedGainLoss, h.currency)}`
                            : '—'}
                        </strong>
                      </div>
                      <div className="budget-metric">
                        <span>Return</span>
                        <strong>
                          {h.returnPercent !== null ? `${h.returnPercent}%` : '—'}
                        </strong>
                      </div>
                    </div>

                    {updatingPriceId === h._id && (
                      <div className="debt-payment-row">
                        <input
                          type="number"
                          min="0"
                          step={h.currency === 'JPY' ? '1' : '0.01'}
                          aria-label={`Manual current price for ${h.name} in ${h.currency}`}
                          placeholder={`Manual price (${h.currency})`}
                          value={newPriceValue}
                          onChange={(e) => setNewPriceValue(e.target.value)}
                        />
                        <button
                          type="button"
                          className="notification-action-btn"
                          disabled={savingPrice}
                          onClick={() => handleSaveManualPrice(h)}
                        >
                          {savingPrice ? 'Saving...' : 'Save Price'}
                        </button>
                        <button
                          type="button"
                          className="notification-action-btn dismiss"
                          disabled={savingPrice}
                          onClick={() => setUpdatingPriceId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    )}

                    <div className="budget-card-footer">
                      <span className="budget-date-range">
                        {h.lastPriceUpdatedDate
                          ? `Price updated: ${formatDisplayDate(h.lastPriceUpdatedDate)}`
                          : 'No manual price entered'}
                      </span>
                      <div className="recurring-card-actions">
                        <button
                          type="button"
                          className="notification-action-btn"
                          onClick={() => {
                            setUpdatingPriceId(h._id)
                            setNewPriceValue(
                              h.currentPrice !== null && h.currentPrice !== undefined
                                ? String(h.currentPrice)
                                : ''
                            )
                          }}
                        >
                          Update Price
                        </button>
                        <button
                          type="button"
                          className="edit-transaction-button"
                          onClick={() => handleStartEditHolding(h)}
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          className="delete-transaction-button"
                          onClick={() => handleDeleteHolding(h)}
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

        {/* TAB 3: LONG-TERM FINANCIAL GOAL PLANNER */}
        {tab === 'planner' && (
          <div className="fi-section-stack">
            <div className="panel-heading">
              <div>
                <h3>Long-Term Financial Goal Planner</h3>
                <p>Prioritized roadmap of your savings goals across short, medium, and long horizons.</p>
              </div>
            </div>

            {prioritizedGoals.length === 0 ? (
              <p className="muted-text">
                Create goals under Savings Goals to view your prioritized long-term goal timeline here.
              </p>
            ) : (
              <div className="budget-cards-grid">
                {prioritizedGoals.map((goal) => {
                  const target = Number(goal.targetAmount) || 0
                  const saved = Number(goal.savedAmount) || 0
                  const pct = target > 0 ? Math.min(100, (saved / target) * 100) : 0
                  return (
                    <article className="budget-card" key={goal._id}>
                      <div className="budget-card-header">
                        <div>
                          <h4>{goal.name}</h4>
                          <span className="budget-card-subtitle">
                            {goal.category || 'Other'} ·{' '}
                            {(goal.horizon || 'medium_term').replace('_', ' ')}
                          </span>
                        </div>
                        <span
                          className={`recurring-status-badge ${
                            goal.priority === 'high'
                              ? 'status-cancelled'
                              : goal.priority === 'low'
                                ? 'status-completed'
                                : 'status-paused'
                          }`}
                        >
                          {goal.priority || 'medium'} priority
                        </span>
                      </div>

                      <div
                        className="progress-track"
                        role="progressbar"
                        aria-valuenow={Math.round(pct)}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-label={`${goal.name} goal progress`}
                      >
                        <div
                          className="progress-fill budget-fill-healthy"
                          style={{ width: `${pct}%` }}
                        />
                      </div>

                      <div className="budget-card-footer">
                        <span className="budget-date-range">
                          {formatCurrency(saved, 'LKR')} of {formatCurrency(target, 'LKR')} ({pct.toFixed(1)}%)
                        </span>
                        <span className="budget-date-range">
                          {goal.targetDate
                            ? `Target: ${formatDisplayDate(goal.targetDate)}`
                            : 'No target date'}
                        </span>
                      </div>
                    </article>
                  )
                })}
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

export default AdvancedFinance
