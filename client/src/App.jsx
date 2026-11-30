
import { useState, useEffect } from 'react'
import {
  checkServer,
  getTransactions,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  getSavingsGoals,
  addSavingsGoal,
  updateSavingsGoal,
  deleteSavingsGoal,
} from './api/api'
import './App.css'

function App() {
  const [activePage, setActivePage] = useState('Overview')
  const [apiStatus, setApiStatus] = useState('Checking...')
  const [transactions, setTransactions] = useState([])

  // Savings Goals State
const [savingsGoals, setSavingsGoals] = useState([])
const [goalsLoading, setGoalsLoading] = useState(true)

// Savings Notification Settings
const [savingsNotificationsEnabled, setSavingsNotificationsEnabled] =
  useState(() => localStorage.getItem('paisaPathSavingsNotifications') !== 'false')
  const [savingsMilestoneMessage, setSavingsMilestoneMessage] =
  useState('')
useEffect(() => {
  localStorage.setItem(
    'paisaPathSavingsNotifications',
    savingsNotificationsEnabled
  )
}, [savingsNotificationsEnabled])

// Savings Goal Form State
const [showGoalForm, setShowGoalForm] = useState(false)
const [goalSaving, setGoalSaving] = useState(false)
const [goalError, setGoalError] = useState('')
const [editingGoalId, setEditingGoalId] = useState(null)
const [addingMoneyGoalId, setAddingMoneyGoalId] = useState(null)
const [addMoneyAmount, setAddMoneyAmount] = useState('')
const [addMoneyError, setAddMoneyError] = useState('')
const [addingMoney, setAddingMoney] = useState(false)

const [goalFormData, setGoalFormData] = useState({
  name: '',
  targetAmount: '',
  savedAmount: '0',
  targetDate: '',
  category: 'Other',
  description: '',
})

  const [showForm, setShowForm] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [filterType, setFilterType] = useState('all')
  const [editingId, setEditingId] = useState(null)
  const [formData, setFormData] = useState({
  name: '',
  amount: '',
  category: '',
  type: 'expense',
  date: new Date().toISOString().split('T')[0],
  description: '',
})
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [loading, setLoading] = useState(true)

  const totalIncome = transactions
    .filter((item) => item.type === 'income')
    .reduce((total, item) => total + Number(item.amount), 0)

  const totalExpenses = transactions
    .filter((item) => item.type === 'expense')
    .reduce((total, item) => total + Number(item.amount), 0)

  const totalSavings = transactions
    .filter((item) => item.type === 'saving')
    .reduce((total, item) => total + Number(item.amount), 0)

  const totalBalance = totalIncome - totalExpenses - totalSavings

  const menu = [
    { name: 'Overview', icon: '▦' },
    { name: 'Transactions', icon: '↔' },
    { name: 'Savings Goals', icon: '◎' },
    { name: 'Spending Insights', icon: '◷' },
    { name: 'Reports', icon: '▤' },
  ]

  useEffect(() => {
    const connectAPI = async () => {
      const data = await checkServer()

      if (data && data.success) {
        setApiStatus('Connected')
        console.log('PaisaPath API Connected:', data)
      } else {
        setApiStatus('Disconnected')
      }
    }

    connectAPI()
  }, [])

  useEffect(() => {
    const loadTransactions = async () => {
      setLoading(true)

      const data = await getTransactions()

      setTransactions(data)
      setLoading(false)
    }

    loadTransactions()
  }, [])

  // Load Savings Goals
useEffect(() => {
  const loadSavingsGoals = async () => {
    setGoalsLoading(true)

    const data = await getSavingsGoals()

    setSavingsGoals(data)
    setGoalsLoading(false)
  }

  loadSavingsGoals()
}, [])

const handleFormChange = (e) => {
  const { name, value } = e.target

  setFormData((previous) => ({
    ...previous,
    [name]: value,
  }))
}


const handleGoalFormChange = (e) => {
  const { name, value } = e.target

  setGoalFormData((previous) => ({
    ...previous,
    [name]: value,
  }))
}


// Save or Update Savings Goal
const handleAddSavingsGoal = async (e) => {
  e.preventDefault()
  setGoalError('')

  if (!goalFormData.name.trim() || !goalFormData.targetAmount) {
    setGoalError('Please enter a goal name and target amount.')
    return
  }

  if (Number(goalFormData.targetAmount) <= 0) {
    setGoalError('Target amount must be greater than zero.')
    return
  }

  if (Number(goalFormData.savedAmount) < 0) {
    setGoalError('Saved amount cannot be negative.')
    return
  }

  try {
    setGoalSaving(true)

    const goalData = {
      ...goalFormData,
      name: goalFormData.name.trim(),
      targetAmount: Number(goalFormData.targetAmount),
      savedAmount: Number(goalFormData.savedAmount || 0),
      targetDate: goalFormData.targetDate || null,
      category: goalFormData.category.trim(),
      description: goalFormData.description.trim(),
    }

    if (editingGoalId) {
      await updateSavingsGoal(editingGoalId, goalData)
    } else {
      await addSavingsGoal(goalData)
    }

    const updatedGoals = await getSavingsGoals()
    setSavingsGoals(updatedGoals)

    setGoalFormData({
      name: '',
      targetAmount: '',
      savedAmount: '0',
      targetDate: '',
      category: 'Other',
      description: '',
    })

    setEditingGoalId(null)
    setShowGoalForm(false)
  } catch (error) {
    setGoalError(error.message || 'Failed to save savings goal.')
  } finally {
    setGoalSaving(false)
  }
}

// Edit Savings Goal
const handleEditSavingsGoal = (goal) => {
  setEditingGoalId(goal._id)

  setGoalFormData({
    name: goal.name,
    targetAmount: goal.targetAmount,
    savedAmount: goal.savedAmount,
    targetDate: goal.targetDate
      ? new Date(goal.targetDate).toISOString().split('T')[0]
      : '',
    category: goal.category || 'Other',
    description: goal.description || '',
  })

  setShowGoalForm(true)
  setGoalError('')
}

// Delete Savings Goal
const handleDeleteSavingsGoal = async (id) => {
  const confirmDelete = window.confirm(
    'Are you sure you want to delete this savings goal?'
  )

  if (!confirmDelete) return

  try {
    await deleteSavingsGoal(id)

    const updatedGoals = await getSavingsGoals()
    setSavingsGoals(updatedGoals)
  } catch (error) {
    console.error('Delete Savings Goal Error:', error)
    alert(error.message || 'Failed to delete savings goal.')
  }
}


const handleCancelSavingsGoal = () => {
  setShowGoalForm(false)
  setEditingGoalId(null)
  setGoalError('')

  setGoalFormData({
    name: '',
    targetAmount: '',
    savedAmount: '0',
    targetDate: '',
    category: 'Other',
    description: '',
  })
}

// Add Money to Savings Goal
const handleAddMoney = async (goal) => {
  setAddMoneyError('')

  const amount = Number(addMoneyAmount)

  if (!Number.isFinite(amount) || amount <= 0) {
    setAddMoneyError('Please enter an amount greater than zero.')
    return
  }

  try {
    setAddingMoney(true)

    await updateSavingsGoal(goal._id, {
      savedAmount: Number(goal.savedAmount || 0) + amount,
    })
    const oldProgress =
  (Number(goal.savedAmount || 0) / Number(goal.targetAmount)) * 100

const newSavedAmount = Number(goal.savedAmount || 0) + amount

const newProgress =
  (newSavedAmount / Number(goal.targetAmount)) * 100

if (savingsNotificationsEnabled) {
  const milestones = [25, 50, 75, 100]

  const reachedMilestone = milestones.find(
    (milestone) =>
      oldProgress < milestone && newProgress >= milestone
  )

  if (reachedMilestone) {
    const messages = {
      25: '🌱 Great start! You are making progress!',
      50: '💚 Halfway there! Keep it up!',
      75: '✨ You are getting closer to your dream!',
      100: '🎉 Congratulations! You reached your goal!',
    }

    setSavingsMilestoneMessage(messages[reachedMilestone])
  }
}

    const updatedGoals = await getSavingsGoals()
    setSavingsGoals(updatedGoals)

    setAddingMoneyGoalId(null)
    setAddMoneyAmount('')
  } catch (error) {
    setAddMoneyError(error.message || 'Failed to add money.')
  } finally {
    setAddingMoney(false)
  }
}


const handleAddTransaction = async (e) => {
  e.preventDefault()
  setFormError('')

  if (!formData.name.trim() || !formData.category.trim() || !formData.amount) {
    setFormError('Please fill in all required fields.')
    return
  }

  if (Number(formData.amount) <= 0) {
    setFormError('Amount must be greater than zero.')
    return
  }

  try {
    setSaving(true)

    if (editingId) {
  await updateTransaction(editingId, {
    ...formData,
    name: formData.name.trim(),
    category: formData.category.trim(),
    amount: Number(formData.amount),
  })
} else {
  await addTransaction({
    ...formData,
    name: formData.name.trim(),
    category: formData.category.trim(),
    amount: Number(formData.amount),
  })
}
    const updatedTransactions = await getTransactions()
    setTransactions(updatedTransactions)

    setFormData({
      name: '',
      amount: '',
      category: '',
      type: 'expense',
      date: new Date().toISOString().split('T')[0],
      description: '',
    })

    setShowForm(false)
    setEditingId(null)
  } catch (error) {
    setFormError(error.message || 'Failed to save transaction.')
  } finally {
    setSaving(false)
  }
}

// Start Editing Transaction
const handleEditTransaction = (transaction) => {
  setEditingId(transaction._id)

  setFormData({
    name: transaction.name,
    amount: transaction.amount,
    category: transaction.category,
    type: transaction.type,
    date: new Date(transaction.date).toISOString().split('T')[0],
    description: transaction.description || '',
  })

  setShowForm(true)
  setFormError('')
}
const handleDeleteTransaction = async (id) => {
  const confirmDelete = window.confirm(
    'Are you sure you want to delete this transaction?'
  )

  if (!confirmDelete) return

  try {
    await deleteTransaction(id)

    const updatedTransactions = await getTransactions()
    setTransactions(updatedTransactions)
  } catch (error) {
    console.error('Delete Transaction Error:', error)
    alert('Failed to delete transaction.')
  }
}


  const formatAmount = (amount) =>
    Number(amount || 0).toLocaleString('en-US')

  const formatDate = (date) =>
    new Date(date).toLocaleDateString('en-US', {
      month: 'short',
      day: '2-digit',
      year: 'numeric',
    })

  const getTransactionIcon = (type) => {
    if (type === 'income') return '💼'
    if (type === 'expense') return '💸'
    return '🐷'
  }

  const filteredTransactions = transactions.filter((transaction) => {
  const matchesSearch = transaction.name
    .toLowerCase()
    .includes(searchTerm.toLowerCase())

  const matchesType =
    filterType === 'all' || transaction.type === filterType

  return matchesSearch && matchesType
})


  const renderTransaction = (transaction) => (
    <div className="transaction-row" key={transaction._id}>
      <div className="transaction-icon">
        {getTransactionIcon(transaction.type)}
      </div>

      <div className="transaction-info">
        <strong>{transaction.name}</strong>
        <span>
          {transaction.category} · {formatDate(transaction.date)}
        </span>
      </div>

      <strong
        className={
          transaction.type === 'income'
            ? 'amount-income'
            : transaction.type === 'saving'
              ? 'amount-saving'
              : 'amount-expense'
        }
      >
        {transaction.type === 'expense' ? '-' : '+'}
        Rs. {formatAmount(transaction.amount)}
      </strong>

          <div className="transaction-actions">
        <button
          className="edit-transaction-button"
          onClick={() => handleEditTransaction(transaction)}
        >
          Edit
        </button>
        <button
  className="delete-transaction-button"
  onClick={() => handleDeleteTransaction(transaction._id)}
>
  Delete
</button>
      </div>
    </div>
  )

  const renderOverview = () => (
    <>
      <section className="balance-section">
        <div className="balance-card">
          <div className="card-top">
            <span>Total Available Balance</span>
            <span className="balance-icon">◈</span>
          </div>

          <h2>
            Rs. {totalBalance.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </h2>

          <div className="balance-footer">
            <span>↑ Your financial journey is progressing</span>
            <span>November 2026</span>
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-icon income-icon">↙</div>
          <span>Total Income</span>
          <h2>Rs. {formatAmount(totalIncome)}</h2>
          <small>For this month</small>
        </div>

        <div className="summary-card">
          <div className="summary-icon expense-icon">↗</div>
          <span>Total Expenses</span>
          <h2>Rs. {formatAmount(totalExpenses)}</h2>
          <small>For this month</small>
        </div>
      </section>

      <section className="dashboard-grid">
        <div className="panel savings-panel">
          <div className="panel-heading">
            <div>
              <h3>My Savings Goals</h3>
              <p>Every little step brings you closer.</p>
            </div>
            <button className="text-button">View all →</button>
          </div>

          <div className="goal-item">
            <div className="goal-heading">
              <span>🏖️ Emergency Fund</span>
              <strong>65%</strong>
            </div>

            <div className="progress-track">
              <div
                className="progress-fill green-fill"
                style={{ width: '65%' }}
              />
            </div>

            <div className="goal-footer">
              <span>Rs. 65,000 saved</span>
              <span>Target Rs. 100,000</span>
            </div>
          </div>

          <div className="goal-item">
            <div className="goal-heading">
              <span>💻 New Laptop</span>
              <strong>40%</strong>
            </div>

            <div className="progress-track">
              <div
                className="progress-fill purple-fill"
                style={{ width: '40%' }}
              />
            </div>

            <div className="goal-footer">
              <span>Rs. 40,000 saved</span>
              <span>Target Rs. 100,000</span>
            </div>
          </div>

          <button className="add-goal-button">
            + Create a Savings Goal
          </button>
        </div>

        <div className="panel spending-panel">
          <div className="panel-heading">
            <div>
              <h3>Spending Insights</h3>
              <p>Understand where your money goes.</p>
            </div>
            <span className="period-label">This Month</span>
          </div>

          <div className="spending-total">
            Rs. {formatAmount(totalExpenses)}
          </div>

          <span className="muted-text">Total spending</span>

          <div className="spending-category">
            <div>
              <span>🍔 Food & Dining</span>
              <strong>Rs. 12,000</strong>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill orange-fill"
                style={{ width: '70%' }}
              />
            </div>
          </div>

          <div className="spending-category">
            <div>
              <span>🚕 Transport</span>
              <strong>Rs. 8,500</strong>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill blue-fill"
                style={{ width: '50%' }}
              />
            </div>
          </div>

          <div className="spending-category">
            <div>
              <span>🛍️ Shopping</span>
              <strong>Rs. 7,000</strong>
            </div>
            <div className="progress-track">
              <div
                className="progress-fill purple-fill"
                style={{ width: '40%' }}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="dashboard-grid lower-grid">
        <div className="panel transactions-panel">
          <div className="panel-heading">
            <div>
              <h3>Recent Transactions</h3>
              <p>Your latest financial activities.</p>
            </div>

            <button
              className="text-button"
              onClick={() => setActivePage('Transactions')}
            >
              See all →
            </button>
          </div>

          {loading ? (
            <p>Loading transactions...</p>
          ) : transactions.length === 0 ? (
            <p>No transactions found.</p>
          ) : (
            transactions.slice(0, 5).map(renderTransaction)
          )}
        </div>

        <div className="panel insight-card">
          <div className="insight-icon">✦</div>
          <span className="insight-label">
            YOUR MONEY, YOUR FUTURE
          </span>

          <h3>Small changes. Bigger savings.</h3>

          <p>
            Track your daily spending and discover opportunities
            to save more money for the things that matter.
          </p>

          <div className="insight-highlight">
            <span>Potential monthly savings</span>
            <strong>Rs. 5,000</strong>
          </div>

          <small>
            Illustrative estimate · Based on example spending
          </small>
        </div>
      </section>
    </>
  )

  
const renderTransactions = () => (
  <section className="dashboard-grid">
    <div
      className="panel transactions-panel"
      style={{ gridColumn: '1 / -1' }}
    >
      <div className="panel-heading">
        <div>
          <h3>All Transactions</h3>
          <p>View and manage your financial activities.</p>
        </div>

        <button
          className="add-transaction-button"
          onClick={() => {
            setShowForm(!showForm)
            setFormError('')
          }}
        >
          {showForm ? '✕ Cancel' : '+ Add Transaction'}
        </button>
      </div>

      {showForm && (
        <form
          className="transaction-form"
          onSubmit={handleAddTransaction}
        >
          <h3>{editingId ? 'Edit Transaction' : 'New Transaction'}</h3>

          <div className="form-grid">
            <div className="form-group">
              <label>Transaction Name *</label>
              <input
                type="text"
                name="name"
                placeholder="e.g. Monthly Salary"
                value={formData.name}
                onChange={handleFormChange}
                required
              />
            </div>

            <div className="form-group">
              <label>Amount (Rs.) *</label>
              <input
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
              <label>Transaction Type *</label>
              <select
                name="type"
                value={formData.type}
                onChange={handleFormChange}
              >
                <option value="income">Income</option>
                <option value="expense">Expense</option>
                <option value="saving">Saving</option>
              </select>
            </div>

            <div className="form-group">
              <label>Category *</label>
              <input
                type="text"
                name="category"
                placeholder="e.g. Salary, Food, Transport"
                value={formData.category}
                onChange={handleFormChange}
                required
              />
            </div>

            <div className="form-group">
              <label>Date *</label>
              <input
                type="date"
                name="date"
                value={formData.date}
                onChange={handleFormChange}
                required
              />
            </div>

            <div className="form-group">
              <label>Description</label>
              <input
                type="text"
                name="description"
                placeholder="Optional description"
                value={formData.description}
                onChange={handleFormChange}
              />
            </div>
          </div>

          {formError && (
            <p className="form-error">{formError}</p>
          )}

          <button
            type="submit"
            className="save-transaction-button"
            disabled={saving}
          >
            {saving
  ? (editingId ? 'Updating...' : 'Saving...')
  : (editingId ? 'Update Transaction' : 'Save Transaction')}
          </button>
        </form>
      )}

      <div className="transaction-filters">
  <input
    type="text"
    placeholder="Search transactions..."
    value={searchTerm}
    onChange={(e) => setSearchTerm(e.target.value)}
  />

  <select
    value={filterType}
    onChange={(e) => setFilterType(e.target.value)}
  >
    <option value="all">All Transactions</option>
    <option value="income">Income</option>
    <option value="expense">Expense</option>
    <option value="saving">Saving</option>
  </select>
</div>

      <div className="transaction-summary">
        <div>
          <span>Total Transactions</span>
          <h2>{transactions.length}</h2>
        </div>

        <div>
          <span>Total Income</span>
          <h2>Rs. {formatAmount(totalIncome)}</h2>
        </div>

        <div>
          <span>Total Expenses</span>
          <h2>Rs. {formatAmount(totalExpenses)}</h2>
        </div>
      </div>

      <div className="transaction-list">
        {loading ? (
          <p>Loading transactions...</p>
        ) : transactions.length === 0 ? (
          <p>No transactions found. Add your first transaction!</p>
        ) : (
          filteredTransactions.map(renderTransaction)
        )}
      </div>
    </div>
  </section>
)


const renderSavingsGoals = () => (
  <section className="dashboard-grid">
    <div className="panel transactions-panel" style={{ gridColumn: '1 / -1' }}>
      
      <div className="panel-heading">
        <div>
          <h3>My Savings Goals</h3>
          <p>Every little step brings you closer to your dreams.</p>
        </div>

        <div className="notification-setting">
          <label>
            <input
              type="checkbox"
              checked={savingsNotificationsEnabled}
              onChange={(e) =>
                setSavingsNotificationsEnabled(e.target.checked)
              }
            />
            Enable Savings Notifications
          </label>
        </div>

        <button
          className="add-transaction-button"
          onClick={() => {
            if (showGoalForm) {
              handleCancelSavingsGoal()
            } else {
              setShowGoalForm(true)
              setGoalError('')
            }
          }}
        >
          {showGoalForm ? '✕ Cancel' : '+ Create Goal'}
        </button>
      </div>

      {savingsMilestoneMessage && (
        <div className="savings-milestone-notification">
          <p>{savingsMilestoneMessage}</p>
          <button
            type="button"
            onClick={() => setSavingsMilestoneMessage('')}
          >
            Dismiss
          </button>
        </div>
      )}


      {showGoalForm && (
        <form className="transaction-form" onSubmit={handleAddSavingsGoal}>
          <h3>{editingGoalId ? 'Edit Savings Goal' : 'Create a Savings Goal'}</h3>
          <div className="form-grid">
            <div className="form-group">
              <label>Goal Name *</label>
              <input
                type="text"
                name="name"
                placeholder="e.g. New Laptop"
                value={goalFormData.name}
                onChange={handleGoalFormChange}
                required
              />
            </div>

            <div className="form-group">
              <label>Target Amount (Rs.) *</label>
              <input
                type="number"
                name="targetAmount"
                placeholder="Enter target amount"
                min="1"
                value={goalFormData.targetAmount}
                onChange={handleGoalFormChange}
                required
              />
            </div>

            <div className="form-group">
              <label>Already Saved (Rs.)</label>
              <input
                type="number"
                name="savedAmount"
                min="0"
                value={goalFormData.savedAmount}
                onChange={handleGoalFormChange}
              />
            </div>

            <div className="form-group">
              <label>Target Date</label>
              <input
                type="date"
                name="targetDate"
                value={goalFormData.targetDate}
                onChange={handleGoalFormChange}
              />
            </div>

            <div className="form-group">
              <label>Category</label>
              <select
                name="category"
                value={goalFormData.category}
                onChange={handleGoalFormChange}
              >
                <option value="Other">Other</option>
                <option value="Emergency Fund">Emergency Fund</option>
                <option value="Technology">Technology</option>
                <option value="Education">Education</option>
                <option value="Travel">Travel</option>
                <option value="Vehicle">Vehicle</option>
                <option value="Home">Home</option>
              </select>
            </div>

            <div className="form-group">
              <label>Description</label>
              <input
                type="text"
                name="description"
                placeholder="Optional description"
                value={goalFormData.description}
                onChange={handleGoalFormChange}
              />
            </div>
          </div>

          {goalError && (
            <p className="form-error">{goalError}</p>
          )}

          <button
            type="submit"
            className="save-transaction-button"
            disabled={goalSaving}
          >
            {goalSaving
  ? (editingGoalId ? 'Updating...' : 'Creating...')
  : (editingGoalId ? 'Update Savings Goal' : 'Create Savings Goal')}
          </button>
        </form>
      )}

      {goalsLoading ? (
        <p>Loading your savings goals...</p>
      ) : savingsGoals.length === 0 ? (
        <div className="goal-empty-state">
          <h3>🌱 Every big dream starts small.</h3>
          <p>Create your first savings goal and take that first step.</p>
        </div>
      ) : (
        savingsGoals.map((goal) => {
          const progress = Math.min(
            100,
            Math.max(
              0,
              (Number(goal.savedAmount) / Number(goal.targetAmount)) * 100
            )
          )

          return (
            <div className="goal-item" key={goal._id}>
              <div className="goal-heading">
                <span>🎯 {goal.name}</span>
                <strong>{progress.toFixed(1)}%</strong>
              </div>

              <div className="progress-track">
                <div
                  className="progress-fill green-fill"
                  style={{ width: `${progress}%` }}
                />
              </div>

              <div className="goal-footer">
                <span>Rs. {formatAmount(goal.savedAmount)} saved</span>
                <span>Target Rs. {formatAmount(goal.targetAmount)}</span>
              </div>

              <p>Every small step counts. Keep going!</p>

<button
  type="button"
  className="add-goal-button"
  onClick={() => {
    setAddingMoneyGoalId(
      addingMoneyGoalId === goal._id ? null : goal._id
    )
    setAddMoneyAmount('')
    setAddMoneyError('')
  }}
>
  + Add Money
</button>

{addingMoneyGoalId === goal._id && (
  <form
    className="transaction-form"
    onSubmit={(e) => {
      e.preventDefault()
      handleAddMoney(goal)
    }}
  >
    <div className="form-group">
      <label>Amount to add (Rs.)</label>
      <input
        type="number"
        min="0.01"
        step="0.01"
        placeholder="Enter amount"
        value={addMoneyAmount}
        onChange={(e) => setAddMoneyAmount(e.target.value)}
        required
      />
    </div>

    {addMoneyError && (
      <p className="form-error">{addMoneyError}</p>
    )}

    <button
      type="submit"
      className="save-transaction-button"
      disabled={addingMoney}
    >
      {addingMoney ? 'Adding...' : 'Add to Savings'}
    </button>
  </form>
)}

<div className="transaction-actions">
  <button
    className="edit-transaction-button"
    onClick={() => handleEditSavingsGoal(goal)}
  >
    Edit
  </button>

  <button
    className="delete-transaction-button"
    onClick={() => handleDeleteSavingsGoal(goal._id)}
  >
    Delete
  </button>
</div>
            </div>
            
          )
        })
      )}
    </div>
  </section>
)


  const renderOtherPage = () => (
    <section className="panel" style={{ padding: '40px', marginTop: '30px' }}>
      <h2>{activePage}</h2>
      <p>This section is coming soon. Stay tuned!</p>
    </section>
  )

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-icon">P</div>

          <div>
            <h2>PaisaPath</h2>
            <span>YOUR MONEY JOURNEY</span>
          </div>
        </div>

        <div className="menu-label">MENU</div>

        <nav className="navigation">
          {menu.map((item) => (
            <button
              key={item.name}
              className={
                activePage === item.name
                  ? 'nav-item active'
                  : 'nav-item'
              }
              onClick={() => setActivePage(item.name)}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="upgrade-card">
            <div>✦</div>
            <h3>Your future starts today.</h3>
            <p>Small savings create big possibilities.</p>
          </div>

          <div className="profile">
            <div className="avatar">JL</div>

            <div>
              <strong>My Account</strong>
              <span>Personal Finance</span>
            </div>

            <span className="profile-more">•••</span>
          </div>
        </div>
      </aside>

      <main className="main-content">
        <header className="topbar">
          <div>
            <div className="breadcrumb">
              PaisaPath / {activePage}
            </div>

            <h1>{activePage}</h1>

            <p>
              Welcome back! Let's make your money work for you.
            </p>
          </div>

          <div className="topbar-actions">
            <div
              className={`api-status ${
                apiStatus === 'Checking...'
                  ? 'checking'
                  : apiStatus.toLowerCase()
              }`}
            >
              <span className="status-dot"></span>
              API {apiStatus}
            </div>

            <button className="icon-button" aria-label="Notifications">
              ♧
            </button>

            <div className="avatar">JL</div>
          </div>
        </header>

        
{activePage === 'Overview' && renderOverview()}

{activePage === 'Transactions' && renderTransactions()}

{activePage === 'Savings Goals' && renderSavingsGoals()}

{!['Overview', 'Transactions', 'Savings Goals'].includes(activePage) &&
  renderOtherPage()}


        <footer className="footer">
          <span>© 2026 PaisaPath. Your money, your journey.</span>
          <span>Built for a better financial future ✦</span>
        </footer>
      </main>
    </div>
  )
}

export default App
