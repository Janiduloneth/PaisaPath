import { lazy, Suspense, useState, useEffect, useMemo, useRef } from 'react'
import Auth from './Auth'
import NotificationCenter from './NotificationCenter'

const Budgets = lazy(() => import('./Budgets'))
const RecurringTransactions = lazy(() => import('./RecurringTransactions'))
const BillsSubscriptions = lazy(() => import('./BillsSubscriptions'))
const SavingsIntelligence = lazy(() => import('./SavingsIntelligence'))
const FinancialIntelligence = lazy(() => import('./FinancialIntelligence'))
const PaisaPathAI = lazy(() => import('./PaisaPathAI'))
const AdvancedFinance = lazy(() => import('./AdvancedFinance'))
const SpendingInsights = lazy(() => import('./SpendingInsights'))
const Reports = lazy(() => import('./Reports'))
const Settings = lazy(() => import('./Settings'))
import {
  CashFlowTrendChart,
  SpendingDonutChart,
  ConfirmDialog,
  ToastBanner,
} from './components/FinTechVisuals'
import {
  logout,
  logoutAllDevices,
  getCurrentUser,
  getToken
} from './api/api'
import {
  checkServer,
  getTransactions,
  addTransaction,
  updateTransaction,
  deleteTransaction,
  getSavingsGoals,
  addSavingsGoal,
  updateSavingsGoal,
  addMoneyToSavingsGoal,
  deleteSavingsGoal,
  getBudgets,
  getNotifications,
  refreshNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
  dismissAllNotifications,
  getRecurringTransactions,
  getBills,
  getSavingsPlans,
  getSavingsIntelligence,
  getNetWorthOverview,
  getDebtAccounts,
  getFinancialIntelligence,
  getAiInsights,
  getUserPreferences,
  updateUserPreferences,
  getAccounts,
  getPortfolio,
} from './api/api'
import {
  getDateKey,
  getMonthKey,
  getRecentMonthKeys,
  formatDisplayDate,
  formatMonthLabel,
  compareDatesDesc,
} from './utils/dateUtils'
import { roundMoney } from './utils/formatUtils'
import './App.css'
import './styles/fintechTheme.css'

function App() {
  const [activePage, setActivePage] = useState('Overview')
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [showCustomizeDashboard, setShowCustomizeDashboard] = useState(false)
  const [userPreferences, setUserPreferences] = useState(null)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  const profileContainerRef = useRef(null)
  const profileTriggerRef = useRef(null)
  const budgetsLoadedRef = useRef(false)
  const recurringLoadedRef = useRef(false)
  const [confirmState, setConfirmState] = useState(null)
  const [confirmBusy, setConfirmBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const [apiStatus, setApiStatus] = useState('Checking...')
  const [transactions, setTransactions] = useState([])

  const [currentUser, setCurrentUser] = useState(() =>
    getToken() ? getCurrentUser() : null
  )

  const handleAuthSuccess = () => {
    budgetsLoadedRef.current = false
    recurringLoadedRef.current = false
    setLoading(true)
    setGoalsLoading(true)
    setBudgetsLoading(false)
    setNotificationsLoading(true)
    setRecurringLoading(false)
    setBillsLoading(true)
    setSavingsIntelLoading(false)
    setFinancialIntelLoading(false)
    setAiLoading(false)
    setAdvancedLoading(false)
    setTransactionLoadError('')
    setGoalsLoadError('')
    setBudgetsLoadError('')
    setNotificationsLoadError('')
    setRecurringLoadError('')
    setBillsLoadError('')
    setSavingsIntelLoadError('')
    setFinancialIntelLoadError('')
    setAiLoadError('')
    setAdvancedLoadError('')
    setCurrentUser(getCurrentUser())
  }

  const resetSessionState = () => {
    budgetsLoadedRef.current = false
    recurringLoadedRef.current = false
    setCurrentUser(null)
    setTransactions([])
    setSavingsGoals([])
    setBudgets([])
    setNotifications([])
    setRecurringRules([])
    setRecurringSummary(null)
    setBills([])
    setBillsSummary(null)
    setSavingsPlans([])
    setSavingsIntelligence(null)
    setFinancialIntelligence(null)
    setNetWorthData(null)
    setDebtData(null)
    setAiInsights(null)
    setAccountsData(null)
    setPortfolioData(null)
    setUserPreferences(null)
    setMobileNavOpen(false)
    setShowCustomizeDashboard(false)
    setLoading(false)
    setGoalsLoading(false)
    setBudgetsLoading(false)
    setNotificationsLoading(false)
    setRecurringLoading(false)
    setBillsLoading(false)
    setSavingsIntelLoading(false)
    setFinancialIntelLoading(false)
    setAiLoading(false)
    setAdvancedLoading(false)
    setTransactionLoadError('')
    setGoalsLoadError('')
    setBudgetsLoadError('')
    setNotificationsLoadError('')
    setRecurringLoadError('')
    setBillsLoadError('')
    setSavingsIntelLoadError('')
    setFinancialIntelLoadError('')
    setAiLoadError('')
    setAdvancedLoadError('')
    setShowProfileMenu(false)
    setShowForm(false)
    setEditingId(null)
    setFormError('')
    setFormData({
      name: '',
      amount: '',
      category: '',
      type: 'expense',
      date: getDateKey(new Date()),
      description: '',
    })
    setSearchTerm('')
    setFilterType('all')
    setShowGoalForm(false)
    setEditingGoalId(null)
    setGoalError('')
    setGoalFormData({
      name: '',
      targetAmount: '',
      savedAmount: '0',
      targetDate: '',
      category: 'Other',
      priority: 'medium',
      horizon: 'medium_term',
      description: '',
    })
    setAddingMoneyGoalId(null)
    setAddMoneyAmount('')
    setAddMoneyError('')
    setSavingsMilestoneMessage('')
    setActivePage('Overview')
  }

  // Logout User
  const handleLogout = () => {
    logout()
    resetSessionState()
  }

  // Savings Goals State
  const [savingsGoals, setSavingsGoals] = useState([])
  const [goalsLoading, setGoalsLoading] = useState(() =>
    Boolean(getToken() && getCurrentUser())
  )

  const [savingsMilestoneMessage, setSavingsMilestoneMessage] =
    useState('')
  const [savingsIntelLoadError, setSavingsIntelLoadError] = useState('')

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
    priority: 'medium',
    horizon: 'medium_term',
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
    date: getDateKey(new Date()),
    description: '',
  })

  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [loading, setLoading] = useState(() =>
    Boolean(getToken() && getCurrentUser())
  )
  const [transactionLoadError, setTransactionLoadError] = useState('')
  const [goalsLoadError, setGoalsLoadError] = useState('')

  // Budgets State (lazy-loaded when visiting Budgets tab)
  const [budgets, setBudgets] = useState([])
  const [budgetsLoading, setBudgetsLoading] = useState(false)
  const [budgetsLoadError, setBudgetsLoadError] = useState('')

  // Budget Alerts / Notifications State
  const [notifications, setNotifications] = useState([])
  const unreadNotificationCount = useMemo(
    () => notifications.filter((item) => !item.isRead).length,
    [notifications]
  )
  const budgetOnlyNotifications = useMemo(
    () => notifications.filter((item) => item.type === 'budget_alert'),
    [notifications]
  )
  const [notificationsLoading, setNotificationsLoading] = useState(() =>
    Boolean(getToken() && getCurrentUser())
  )
  const [notificationsLoadError, setNotificationsLoadError] = useState('')

  // Recurring Transactions State (lazy-loaded when visiting Recurring tab)
  const [recurringRules, setRecurringRules] = useState([])
  const [recurringSummary, setRecurringSummary] = useState(null)
  const [recurringLoading, setRecurringLoading] = useState(false)
  const [recurringLoadError, setRecurringLoadError] = useState('')

  // Bills & Subscriptions State
  const [bills, setBills] = useState([])
  const [billsSummary, setBillsSummary] = useState(null)
  const [billsLoading, setBillsLoading] = useState(() =>
    Boolean(getToken() && getCurrentUser())
  )
  const [billsLoadError, setBillsLoadError] = useState('')

  // Phase 3: Savings Plans & Intelligence State (lazy-loaded on tab visit)
  const [savingsPlans, setSavingsPlans] = useState([])
  const [savingsIntelligence, setSavingsIntelligence] = useState(null)
  const [savingsIntelLoading, setSavingsIntelLoading] = useState(false)

  // Phase 4: Financial Intelligence, Net Worth & Debt State (lazy-loaded on tab visit)
  const [financialIntelligence, setFinancialIntelligence] = useState(null)
  const [netWorthData, setNetWorthData] = useState(null)
  const [debtData, setDebtData] = useState(null)
  const [financialIntelLoading, setFinancialIntelLoading] = useState(false)
  const [financialIntelLoadError, setFinancialIntelLoadError] = useState('')
  const [aiLoadError, setAiLoadError] = useState('')
  const [advancedLoadError, setAdvancedLoadError] = useState('')

  // Phase 5: PaisaPath AI State (lazy-loaded on tab visit)
  const [aiInsights, setAiInsights] = useState(null)
  const [aiLoading, setAiLoading] = useState(false)

  // Phase 7: Accounts & Portfolio State (lazy-loaded on tab visit)
  const [accountsData, setAccountsData] = useState(null)
  const [portfolioData, setPortfolioData] = useState(null)
  const [advancedLoading, setAdvancedLoading] = useState(false)

  // Cent-safe memoized totals & monthly aggregations
  const round2 = (value) => roundMoney(value, 2)

  const currentMonthKey = getMonthKey(new Date())

  const {
    totalIncome,
    totalExpenses,
    totalBalance,
    monthlyIncome,
    monthlyExpenses,
    spendingCategories,
    maxCategorySpending,
    overviewTrendMonths,
  } = useMemo(() => {
    let inc = 0
    let exp = 0
    let sav = 0
    let mInc = 0
    let mExp = 0
    const byCat = new Map()
    const trendBuckets = getRecentMonthKeys(6, new Date()).map((m) => ({
      ...m,
      income: 0,
      expenses: 0,
    }))
    const trendMap = new Map(trendBuckets.map((b) => [b.key, b]))

    for (const item of transactions) {
      const amt = Number(item.amount || 0)
      const itemMonth = getMonthKey(item.date)
      const isThisMonth = itemMonth === currentMonthKey
      const trendBucket = trendMap.get(itemMonth)
      if (item.type === 'income') {
        inc += amt
        if (isThisMonth) mInc += amt
        if (trendBucket) trendBucket.income = round2(trendBucket.income + amt)
      } else if (item.type === 'expense') {
        exp += amt
        if (trendBucket) trendBucket.expenses = round2(trendBucket.expenses + amt)
        if (isThisMonth) {
          mExp += amt
          const rawCat = (item.category || 'Other').trim() || 'Other'
          const catKey = rawCat.toLowerCase()
          const prev = byCat.get(catKey)
          byCat.set(catKey, {
            category: prev?.category || rawCat,
            amount: round2((prev?.amount || 0) + amt),
          })
        }
      } else if (item.type === 'saving') {
        sav += amt
      }
    }

    const rInc = round2(inc)
    const rExp = round2(exp)
    const rSav = round2(sav)
    const cats = Array.from(byCat.values()).sort((a, b) => b.amount - a.amount)

    return {
      totalIncome: rInc,
      totalExpenses: rExp,
      totalSavings: rSav,
      totalBalance: round2(rInc - rExp - rSav),
      monthlyIncome: round2(mInc),
      monthlyExpenses: round2(mExp),
      spendingCategories: cats,
      maxCategorySpending: Math.max(...cats.map((c) => c.amount), 1),
      overviewTrendMonths: trendBuckets,
    }
  }, [transactions, currentMonthKey])

  const currentMonthLabel = formatMonthLabel(currentMonthKey)

  // Logged-in user details
  const userName = currentUser?.name || 'My Account'
  const userEmail = currentUser?.email || 'Personal Finance'

  const userInitials = userName
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join('') || 'U'

  const menu = [
    { name: 'Overview', icon: '▦' },
    { name: 'Transactions', icon: '↔' },
    { name: 'Recurring', icon: '↻' },
    { name: 'Bills & Subs', icon: '▣' },
    { name: 'Budgets', icon: '◔' },
    { name: 'Savings Goals', icon: '◎' },
    { name: 'Wealth & Debt', icon: '◆' },
    { name: 'Accounts & Portfolio', icon: '◫' },
    { name: 'PaisaPath AI', icon: '✦' },
    { name: 'Spending Insights', icon: '◷' },
    { name: 'Reports', icon: '▤' },
    { name: 'Settings', icon: '⚙' },
  ]

  // Check API Connection
  useEffect(() => {
    const connectAPI = async () => {
      const data = await checkServer()

      if (data && data.success) {
        setApiStatus('Connected')
      } else {
        setApiStatus('Disconnected')
      }
    }

    connectAPI()
  }, [])

  // Keyboard Escape and click-outside dismissal for mobile navigation drawer and profile menu
  useEffect(() => {
    if (!mobileNavOpen && !showProfileMenu) return
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        const wasProfileOpen = showProfileMenu
        setMobileNavOpen(false)
        setShowProfileMenu(false)
        if (wasProfileOpen) {
          profileTriggerRef.current?.focus()
        }
      }
    }
    const onMouseDown = (event) => {
      if (
        showProfileMenu &&
        profileContainerRef.current &&
        !profileContainerRef.current.contains(event.target)
      ) {
        setShowProfileMenu(false)
      }
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onMouseDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onMouseDown)
    }
  }, [mobileNavOpen, showProfileMenu])

  // Handle Expired Authentication Session
useEffect(() => {
  const handleUnauthorized = () => {
    resetSessionState()
  }

  window.addEventListener(
    'paisaPath:unauthorized',
    handleUnauthorized
  )

  return () => {
    window.removeEventListener(
      'paisaPath:unauthorized',
      handleUnauthorized
    )
  }
}, [])

  // Load Transactions
useEffect(() => {
  let isActive = true

  if (!currentUser || !getToken()) {
    return
  }

  const loadTransactions = async () => {
    setLoading(true)
    setTransactionLoadError('')

    try {
      const data = await getTransactions()

      if (isActive) {
        setTransactions(data)
      }
    } catch (error) {
      if (isActive) {
        setTransactionLoadError(
          error.message || 'Failed to load transactions.'
        )
      }
    } finally {
      if (isActive) {
        setLoading(false)
      }
    }
  }

  loadTransactions()

  return () => {
    isActive = false
  }
}, [currentUser])

  // Load Savings Goals
useEffect(() => {
  let isActive = true

  if (!currentUser || !getToken()) {
    return
  }

  const loadSavingsGoals = async () => {
    setGoalsLoading(true)
    setGoalsLoadError('')

    try {
      const data = await getSavingsGoals()

      if (isActive) {
        setSavingsGoals(data)
      }
    } catch (error) {
      if (isActive) {
        setGoalsLoadError(
          error.message || 'Failed to load savings goals.'
        )
      }
    } finally {
      if (isActive) {
        setGoalsLoading(false)
      }
    }
  }

  loadSavingsGoals()

  return () => {
    isActive = false
  }
}, [currentUser])

  const refreshBudgetAlerts = async () => {
    if (!getToken()) return

    setNotificationsLoadError('')
    try {
      const result = await refreshNotifications()
      setNotifications(result.notifications)
    } catch (error) {
      setNotificationsLoadError(
        error.message || 'Failed to load notifications.'
      )
    }
  }

  const refreshBudgets = async () => {
    if (!getToken()) return

    if (budgetsLoadedRef.current || activePage === 'Budgets') {
      setBudgetsLoadError('')
      try {
        const data = await getBudgets()
        setBudgets(data)
        budgetsLoadedRef.current = true
      } catch (error) {
        setBudgetsLoadError(error.message || 'Failed to load budgets.')
      }
    }

    await refreshBudgetAlerts()
  }

  const refreshRecurringAndLinkedData = async () => {
    if (!getToken()) return

    if (recurringLoadedRef.current || activePage === 'Recurring') {
      setRecurringLoadError('')
      try {
        const result = await getRecurringTransactions()
        setRecurringRules(result.rules)
        setRecurringSummary(result.summary)
        recurringLoadedRef.current = true
      } catch (error) {
        setRecurringLoadError(
          error.message || 'Failed to load recurring transactions.'
        )
      }
    }

    try {
      const updatedTransactions = await getTransactions()
      setTransactions(updatedTransactions)
    } catch (error) {
      setTransactionLoadError(
        error.message || 'Failed to refresh transactions.'
      )
    }

    await refreshBudgets()
  }

  const refreshBillsAndLinkedData = async () => {
    if (!getToken()) return

    setBillsLoadError('')
    try {
      const result = await getBills()
      setBills(result.bills)
      setBillsSummary(result.summary)
    } catch (error) {
      setBillsLoadError(
        error.message || 'Failed to load bills and subscriptions.'
      )
    }

    await refreshRecurringAndLinkedData()
  }

  const refreshSavingsIntelligence = async () => {
    if (!getToken()) return
    setSavingsIntelLoadError('')

    try {
      const [goalsData, plansData, intelData, txData] = await Promise.all([
        getSavingsGoals(),
        getSavingsPlans(),
        getSavingsIntelligence(),
        getTransactions(),
      ])
      setSavingsGoals(goalsData)
      setSavingsPlans(plansData.plans)
      setSavingsIntelligence(intelData)
      setTransactions(txData)
    } catch (error) {
      console.error('Refresh Savings Intelligence Error:', error)
      setSavingsIntelLoadError(
        error.message || 'Failed to load savings intelligence.'
      )
    }

    await refreshBudgetAlerts()
  }

  const refreshFinancialIntelligence = async () => {
    if (!getToken()) return
    setFinancialIntelLoadError('')

    try {
      const [fiData, nwRes, debtRes, txData] = await Promise.all([
        getFinancialIntelligence(),
        getNetWorthOverview(),
        getDebtAccounts(),
        getTransactions(),
      ])
      setFinancialIntelligence(fiData)
      setNetWorthData(nwRes)
      setDebtData(debtRes)
      setTransactions(txData)
    } catch (error) {
      console.error('Refresh Financial Intelligence Error:', error)
      setFinancialIntelLoadError(
        error.message || 'Failed to load financial intelligence data.'
      )
    }

    await Promise.all([refreshBudgets(), refreshBudgetAlerts()])
  }

  const handleMarkNotificationRead = async (id, isRead = true) => {
    try {
      const updated = await markNotificationRead(id, isRead)
      setNotifications((prev) =>
        prev.map((item) =>
          item._id === id ? { ...item, ...updated, isRead } : item
        )
      )
    } catch (error) {
      setNotificationsLoadError(
        error.message || 'Failed to update notification.'
      )
    }
  }

  const handleMarkAllNotificationsRead = async () => {
    try {
      await markAllNotificationsRead()
      setNotifications((prev) => prev.map((item) => ({ ...item, isRead: true })))
    } catch (error) {
      setNotificationsLoadError(
        error.message || 'Failed to mark notifications as read.'
      )
    }
  }

  const handleDismissNotification = async (id) => {
    try {
      await dismissNotification(id)
      setNotifications((prev) => prev.filter((item) => item._id !== id))
    } catch (error) {
      setNotificationsLoadError(
        error.message || 'Failed to dismiss notification.'
      )
    }
  }

  const handleDismissAllNotifications = async () => {
    try {
      await dismissAllNotifications()
      setNotifications([])
    } catch (error) {
      setNotificationsLoadError(
        error.message || 'Failed to dismiss notifications.'
      )
    }
  }

  // Lazy-load Budgets when visiting the Budgets view
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'Budgets') {
      return
    }

    const loadBudgets = async () => {
      setBudgetsLoading(true)
      setBudgetsLoadError('')

      try {
        const data = await getBudgets()

        if (isActive) {
          setBudgets(data)
          budgetsLoadedRef.current = true
        }
      } catch (error) {
        if (isActive) {
          setBudgetsLoadError(
            error.message || 'Failed to load budgets.'
          )
        }
      } finally {
        if (isActive) {
          setBudgetsLoading(false)
        }
      }
    }

    loadBudgets()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  // Load Notifications (Budget Alerts)
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken()) {
      return
    }

    const loadNotifications = async () => {
      setNotificationsLoading(true)
      setNotificationsLoadError('')

      try {
        const result = await getNotifications()

        if (isActive) {
          setNotifications(result.notifications)
        }
      } catch (error) {
        if (isActive) {
          setNotificationsLoadError(
            error.message || 'Failed to load notifications.'
          )
        }
      } finally {
        if (isActive) {
          setNotificationsLoading(false)
        }
      }
    }

    loadNotifications()

    return () => {
      isActive = false
    }
  }, [currentUser])

  // Lazy-load Recurring Transactions when visiting the Recurring view
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'Recurring') {
      return
    }

    const loadRecurring = async () => {
      setRecurringLoading(true)
      setRecurringLoadError('')

      try {
        const result = await getRecurringTransactions()

        if (isActive) {
          setRecurringRules(result.rules)
          setRecurringSummary(result.summary)
          recurringLoadedRef.current = true
        }
      } catch (error) {
        if (isActive) {
          setRecurringLoadError(
            error.message || 'Failed to load recurring transactions.'
          )
        }
      } finally {
        if (isActive) {
          setRecurringLoading(false)
        }
      }
    }

    loadRecurring()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  // Load Bills & Subscriptions
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken()) {
      return
    }

    const loadBills = async () => {
      setBillsLoading(true)
      setBillsLoadError('')

      try {
        const result = await getBills()

        if (isActive) {
          setBills(result.bills)
          setBillsSummary(result.summary)
        }
      } catch (error) {
        if (isActive) {
          setBillsLoadError(
            error.message || 'Failed to load bills and subscriptions.'
          )
        }
      } finally {
        if (isActive) {
          setBillsLoading(false)
        }
      }
    }

    loadBills()

    return () => {
      isActive = false
    }
  }, [currentUser])

  // Load Savings Plans & Intelligence on login and when visiting Savings Goals
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'Savings Goals') {
      return
    }

    const loadSavingsIntelligence = async () => {
      setSavingsIntelLoading(true)
      setSavingsIntelLoadError('')

      try {
        const [plansRes, intelRes] = await Promise.all([
          getSavingsPlans(),
          getSavingsIntelligence(),
        ])

        if (isActive) {
          setSavingsPlans(plansRes.plans)
          setSavingsIntelligence(intelRes)
        }
      } catch (error) {
        console.error('Load Savings Intelligence Error:', error)
        if (isActive) {
          setSavingsIntelLoadError(
            error.message || 'Failed to load savings intelligence.'
          )
        }
      } finally {
        if (isActive) {
          setSavingsIntelLoading(false)
        }
      }
    }

    loadSavingsIntelligence()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  // Load Phase 4 Financial Intelligence, Net Worth & Debts on tab visit
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'Wealth & Debt') {
      return
    }

    const loadPhase4 = async () => {
      setFinancialIntelLoading(true)
      setFinancialIntelLoadError('')

      try {
        const [fiRes, nwRes, debtRes] = await Promise.all([
          getFinancialIntelligence(),
          getNetWorthOverview(),
          getDebtAccounts(),
        ])

        if (isActive) {
          setFinancialIntelligence(fiRes)
          setNetWorthData(nwRes)
          setDebtData(debtRes)
        }
      } catch (error) {
        console.error('Load Financial Intelligence Error:', error)
        if (isActive) {
          setFinancialIntelLoadError(
            error.message || 'Failed to load financial intelligence data.'
          )
        }
      } finally {
        if (isActive) {
          setFinancialIntelLoading(false)
        }
      }
    }

    loadPhase4()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  const refreshAiInsights = async () => {
    if (!getToken()) return
    setAiLoadError('')
    try {
      const data = await getAiInsights()
      setAiInsights(data)
    } catch (error) {
      console.error('Refresh AI Insights Error:', error)
      setAiLoadError(error.message || 'Failed to load AI insights.')
    }
  }

  // Load Phase 5 AI Insights on tab visit
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'PaisaPath AI') {
      return
    }

    const loadAi = async () => {
      setAiLoading(true)
      setAiLoadError('')
      try {
        const data = await getAiInsights()
        if (isActive) setAiInsights(data)
      } catch (error) {
        console.error('Load AI Insights Error:', error)
        if (isActive) {
          setAiLoadError(error.message || 'Failed to load AI insights.')
        }
      } finally {
        if (isActive) setAiLoading(false)
      }
    }

    loadAi()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  // Load Phase 6 User Preferences
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken()) {
      return
    }

    const loadPrefs = async () => {
      try {
        const data = await getUserPreferences()
        if (isActive && data) setUserPreferences(data)
      } catch (error) {
        console.error('Load Preferences Error:', error)
      }
    }

    loadPrefs()

    return () => {
      isActive = false
    }
  }, [currentUser])

  const refreshAdvancedFinance = async () => {
    if (!getToken()) return
    setAdvancedLoadError('')
    try {
      const [accRes, portRes] = await Promise.all([
        getAccounts(),
        getPortfolio(),
      ])
      setAccountsData(accRes)
      setPortfolioData(portRes)
    } catch (error) {
      console.error('Refresh Advanced Finance Error:', error)
      setAdvancedLoadError(error.message || 'Failed to load accounts and portfolio.')
    }
  }

  // Load Phase 7 Accounts & Investment Portfolio on tab visit
  useEffect(() => {
    let isActive = true

    if (!currentUser || !getToken() || activePage !== 'Accounts & Portfolio') {
      return
    }

    const loadPhase7 = async () => {
      setAdvancedLoading(true)
      setAdvancedLoadError('')
      try {
        const [accRes, portRes] = await Promise.all([
          getAccounts(),
          getPortfolio(),
        ])
        if (isActive) {
          setAccountsData(accRes)
          setPortfolioData(portRes)
        }
      } catch (error) {
        console.error('Load Advanced Finance Error:', error)
        if (isActive) {
          setAdvancedLoadError(
            error.message || 'Failed to load accounts and portfolio.'
          )
        }
      } finally {
        if (isActive) setAdvancedLoading(false)
      }
    }

    loadPhase7()

    return () => {
      isActive = false
    }
  }, [currentUser, activePage])

  const showToast = (message, type = 'success') => {
    setToast({ message, type })
  }

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4000)
    return () => clearTimeout(t)
  }, [toast])

  const handleUpdateSettingsPreferences = async (patch) => {
    const next = await updateUserPreferences(patch)
    if (next) setUserPreferences(next)
    if (patch.notificationPreferences) {
      await refreshBudgetAlerts()
    }
  }

  const handleUpdateNotificationPreferences = async (patch) => {
    const next = await updateUserPreferences({
      notificationPreferences: patch,
    })
    if (next) setUserPreferences(next)
    await refreshBudgetAlerts()
  }

  const handleToggleDashboardSection = async (sectionId) => {
    const currentSections = userPreferences?.dashboardSections || [
      { id: 'balance_summary', label: 'Balance & Monthly Summary', enabled: true },
      { id: 'quick_actions', label: 'Quick Actions', enabled: true },
      { id: 'upcoming_reminders', label: 'Upcoming Bill & Goal Reminders', enabled: true },
      { id: 'savings_goals', label: 'My Savings Goals', enabled: true },
      { id: 'spending_insights', label: 'Spending Insights', enabled: true },
      { id: 'recent_transactions', label: 'Recent Transactions', enabled: true },
    ]
    const updatedSections = currentSections.map((sec) =>
      sec.id === sectionId ? { ...sec, enabled: !sec.enabled } : sec
    )
    try {
      const next = await updateUserPreferences({
        dashboardSections: updatedSections,
      })
      if (next) setUserPreferences(next)
    } catch (error) {
      console.error('Update Dashboard Layout Error:', error)
    }
  }

  const isDashboardSectionEnabled = (sectionId) => {
    const sections = userPreferences?.dashboardSections
    if (!Array.isArray(sections) || sections.length === 0) return true
    const found = sections.find((s) => s.id === sectionId)
    return found ? Boolean(found.enabled) : true
  }

  // Transaction Form Change
  const handleFormChange = (e) => {
    const { name, value } = e.target

    setFormData((previous) => ({
      ...previous,
      [name]: value,
    }))
  }

  // Savings Goal Form Change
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

    if (Number(goalFormData.savedAmount) > Number(goalFormData.targetAmount)) {
      setGoalError('Saved amount cannot exceed the target amount.')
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

      await refreshSavingsIntelligence()

      setGoalFormData({
        name: '',
        targetAmount: '',
        savedAmount: '0',
        targetDate: '',
        category: 'Other',
        priority: 'medium',
        horizon: 'medium_term',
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
        ? getDateKey(goal.targetDate)
        : '',
      category: goal.category || 'Other',
      priority: goal.priority || 'medium',
      horizon: goal.horizon || 'medium_term',
      description: goal.description || '',
    })

    setShowGoalForm(true)
    setGoalError('')
  }

  // Delete Savings Goal (uses accessible ConfirmDialog instead of window.confirm)
  const handleDeleteSavingsGoal = (id) => {
    setConfirmState({
      title: 'Delete savings goal?',
      message:
        'This will permanently remove this savings goal and pause/cancel any linked savings plans. Recorded transactions remain untouched.',
      confirmLabel: 'Delete Goal',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteSavingsGoal(id)
          await refreshSavingsIntelligence()
          showToast('Savings goal deleted.', 'success')
        } catch (error) {
          console.error('Delete Savings Goal Error:', error)
          showToast(error.message || 'Failed to delete savings goal.', 'error')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  // Cancel Savings Goal Form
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
    const currentSaved = Number(goal.savedAmount || 0)
    const targetAmount = Number(goal.targetAmount)
    const remainingAmount = Math.max(
      0,
      round2(targetAmount - currentSaved)
    )

    if (!Number.isFinite(amount) || amount <= 0) {
      setAddMoneyError('Please enter an amount greater than zero.')
      return
    }

    if (amount > remainingAmount) {
      setAddMoneyError(
        `You only need Rs. ${remainingAmount.toLocaleString('en-US')} to reach this goal.`
      )
      return
    }

    try {
      setAddingMoney(true)

      const updatedGoal = await addMoneyToSavingsGoal(goal._id, amount)
      const newSavedAmount = Number(
        updatedGoal?.savedAmount ?? round2(currentSaved + amount)
      )

      const oldProgress =
        (currentSaved / targetAmount) * 100

      const newProgress =
        (newSavedAmount / targetAmount) * 100

      const milestonesEnabled =
        userPreferences?.notificationPreferences?.goalMilestones !== false
      if (milestonesEnabled) {
        const milestones = [100, 75, 50, 25]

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

      await refreshSavingsIntelligence()

      setAddingMoneyGoalId(null)
      setAddMoneyAmount('')
    } catch (error) {
      setAddMoneyError(error.message || 'Failed to add money.')
    } finally {
      setAddingMoney(false)
    }
  }

  // Add or Update Transaction
  const handleAddTransaction = async (e) => {
    e.preventDefault()
    setFormError('')

    if (
      !formData.name.trim() ||
      !formData.category.trim() ||
      !formData.amount
    ) {
      setFormError('Please fill in all required fields.')
      return
    }

    if (!Number.isFinite(Number(formData.amount)) || Number(formData.amount) <= 0) {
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
      await refreshBudgets()

      setFormData({
        name: '',
        amount: '',
        category: '',
        type: 'expense',
        date: getDateKey(new Date()),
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

  // Start Editing Transaction (navigates to Transactions if invoked from Overview)
  const handleEditTransaction = (transaction) => {
    setEditingId(transaction._id)

    setFormData({
      name: transaction.name,
      amount: transaction.amount,
      category: transaction.category,
      type: transaction.type,
      date: getDateKey(transaction.date),
      description: transaction.description || '',
    })

    setActivePage('Transactions')
    setShowForm(true)
    setFormError('')
  }

  // Delete Transaction (uses accessible ConfirmDialog instead of window.confirm)
  const handleDeleteTransaction = (id) => {
    setConfirmState({
      title: 'Delete transaction?',
      message:
        'Are you sure you want to permanently remove this transaction? Your dashboard balance and budget usage will recalculate automatically.',
      confirmLabel: 'Delete Transaction',
      onConfirm: async () => {
        try {
          setConfirmBusy(true)
          await deleteTransaction(id)
          const updatedTransactions = await getTransactions()
          setTransactions(updatedTransactions)
          await refreshBudgets()
          showToast('Transaction deleted.', 'success')
        } catch (error) {
          console.error('Delete Transaction Error:', error)
          showToast(error.message || 'Failed to delete transaction.', 'error')
        } finally {
          setConfirmBusy(false)
          setConfirmState(null)
        }
      },
    })
  }

  // Format Amount (cent-safe, max 2 decimals)
  const formatAmount = (amount) =>
    Math.abs(round2(amount)).toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    })

  // Format Date
  const formatDate = (date) => formatDisplayDate(date) || '—'

  // Transaction Icon
  const getTransactionIcon = (type) => {
    if (type === 'income') return '💼'
    if (type === 'expense') return '💸'
    return '🐷'
  }

  // Memoized newest-first sorted transactions & filtered transaction list
  const sortedTransactions = useMemo(
    () => [...transactions].sort((a, b) => compareDatesDesc(a.date, b.date)),
    [transactions]
  )

  const recentOverviewTransactions = useMemo(
    () => sortedTransactions.slice(0, 5),
    [sortedTransactions]
  )

  const filteredTransactions = useMemo(() => {
    const normalizedSearch = searchTerm.trim().toLowerCase()
    return sortedTransactions.filter((transaction) => {
      const matchesSearch =
        !normalizedSearch ||
        (transaction.name || '').toLowerCase().includes(normalizedSearch)

      const matchesType =
        filterType === 'all' || transaction.type === filterType

      return matchesSearch && matchesType
    })
  }, [sortedTransactions, searchTerm, filterType])

  // Render Single Transaction
  const renderTransaction = (transaction) => (
    <div className="transaction-row" key={transaction._id}>
      <div className="transaction-icon" aria-hidden="true">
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
        {transaction.type === 'expense'
          ? '-'
          : transaction.type === 'income'
            ? '+'
            : ''}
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
    // Render Overview Page
  const renderOverview = () => (
    <>
      <div className="dashboard-customize-bar">
        <span className="muted-text">
          Personalize your PaisaPath home dashboard
        </span>
        <button
          type="button"
          className="text-button"
          aria-expanded={showCustomizeDashboard}
          onClick={() => setShowCustomizeDashboard((prev) => !prev)}
        >
          {showCustomizeDashboard ? 'Done Customizing' : '⚙ Customize Dashboard'}
        </button>
      </div>

      {showCustomizeDashboard && (
        <div className="panel dashboard-customize-panel">
          <div className="dashboard-customize-options">
            {(
              userPreferences?.dashboardSections || [
                { id: 'balance_summary', label: 'Balance & Monthly Summary', enabled: true },
                { id: 'quick_actions', label: 'Quick Actions', enabled: true },
                { id: 'upcoming_reminders', label: 'Upcoming Bill & Goal Reminders', enabled: true },
                { id: 'savings_goals', label: 'My Savings Goals', enabled: true },
                { id: 'spending_insights', label: 'Spending Insights', enabled: true },
                { id: 'recent_transactions', label: 'Recent Transactions', enabled: true },
              ]
            ).map((sec) => (
              <label key={sec.id} className="dashboard-section-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(sec.enabled)}
                  onChange={() => handleToggleDashboardSection(sec.id)}
                />
                {sec.label}
              </label>
            ))}
          </div>
        </div>
      )}

      {isDashboardSectionEnabled('quick_actions') && (
        <section className="quick-actions-bar" aria-label="Quick actions">
          <button
            type="button"
            className="quick-action-btn"
            onClick={() => {
              setActivePage('Transactions')
              setShowForm(true)
            }}
          >
            + Add Transaction
          </button>
          <button
            type="button"
            className="quick-action-btn"
            onClick={() => setActivePage('Budgets')}
          >
            ◔ Manage Budgets
          </button>
          <button
            type="button"
            className="quick-action-btn"
            onClick={() => setActivePage('Bills & Subs')}
          >
            ▣ Bills & Subs
          </button>
          <button
            type="button"
            className="quick-action-btn"
            onClick={() => setActivePage('Savings Goals')}
          >
            ◎ Savings Goals
          </button>
          <button
            type="button"
            className="quick-action-btn"
            onClick={() => setActivePage('PaisaPath AI')}
          >
            ✦ Ask PaisaPath AI
          </button>
        </section>
      )}

      {isDashboardSectionEnabled('balance_summary') && (
      <section className="balance-section">
        <div className="balance-card">
          <div className="card-top">
            <span>Total Available Balance</span>
            <span className="balance-icon">◈</span>
          </div>

          <h2 className={totalBalance < 0 ? 'amount-expense' : ''}>
            {totalBalance < 0 ? '-' : ''}Rs. {Math.abs(totalBalance).toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </h2>

          <div className="balance-footer">
            <span>↑ All-time net across recorded transactions</span>
            <span>As of {currentMonthLabel}</span>
          </div>
        </div>

        <div className="summary-card">
          <div className="summary-icon income-icon">↙</div>
          <span>Total Income</span>
          <h2>Rs. {formatAmount(monthlyIncome)}</h2>
          <small>For this month</small>
        </div>

        <div className="summary-card">
          <div className="summary-icon expense-icon">↗</div>
          <span>Total Expenses</span>
          <h2>Rs. {formatAmount(monthlyExpenses)}</h2>
          <small>For this month</small>
        </div>
      </section>
      )}

      {isDashboardSectionEnabled('upcoming_reminders') &&
        Array.isArray(billsSummary?.upcomingReminders) &&
        billsSummary.upcomingReminders.length > 0 && (
          <section className="panel overview-reminders-panel">
            <div className="panel-heading">
              <div>
                <h3>Upcoming Payment Reminders</h3>
                <p>Stay ahead of your upcoming and overdue bills.</p>
              </div>
              <button
                type="button"
                className="text-button"
                onClick={() => setActivePage('Bills & Subs')}
              >
                Manage Bills →
              </button>
            </div>
            <div className="budget-alerts-strip-list">
              {billsSummary.upcomingReminders.slice(0, 3).map((rem) => (
                <div className="budget-alert-banner unread" key={rem._id}>
                  <div className="budget-alert-banner-content">
                    <strong>{rem.name}</strong>
                    <p>
                      {rem.message} · Rs. {formatAmount(rem.amount)}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

      {(isDashboardSectionEnabled('savings_goals') ||
        isDashboardSectionEnabled('spending_insights')) && (
      <section className="dashboard-grid">
        {isDashboardSectionEnabled('savings_goals') && (
        <div className="panel savings-panel">
          <div className="panel-heading">
            <div>
              <h3>My Savings Goals</h3>
              <p>Every little step brings you closer.</p>
            </div>

            <button
              className="text-button"
              onClick={() => setActivePage('Savings Goals')}
            >
              View all →
            </button>
          </div>

          {goalsLoadError ? (
  <p className="form-error">{goalsLoadError}</p>
) : goalsLoading ? (
  <p>Loading savings goals...</p>
) : savingsGoals.length === 0 ? (
            <p>No savings goals yet. Start with a small goal!</p>
          ) : (
            savingsGoals.slice(0, 3).map((goal) => {
              const target = Number(goal.targetAmount) || 0
              const saved = Number(goal.savedAmount) || 0

              const progress = target > 0
                ? Math.min(100, Math.max(0, (saved / target) * 100))
                : 0

              return (
                <div className="goal-item" key={goal._id}>
                  <div className="goal-heading">
                    <span>🎯 {goal.name}</span>
                    <strong>{progress.toFixed(1)}%</strong>
                  </div>

                  <div
                    className="progress-track"
                    role="progressbar"
                    aria-valuenow={Math.round(progress)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`${goal.name} savings progress`}
                  >
                    <div
                      className="progress-fill green-fill"
                      style={{ width: `${progress}%` }}
                    />
                  </div>

                  <div className="goal-footer">
                    <span>Rs. {formatAmount(saved)} saved</span>
                    <span>Target Rs. {formatAmount(target)}</span>
                  </div>
                </div>
              )
            })
          )}
        </div>
        )}

        {isDashboardSectionEnabled('spending_insights') && (
        <div className="panel spending-panel">
          <div className="panel-heading">
            <div>
              <h3>Spending Insights</h3>
              <p>Understand where your money goes.</p>
            </div>

            <span className="period-label">This Month</span>
          </div>

          <div className="spending-total">
            Rs. {formatAmount(monthlyExpenses)}
          </div>

          <span className="muted-text">Total spending</span>

          {spendingCategories.length > 0 && (
            <div style={{ marginTop: '14px', marginBottom: '12px' }}>
              <SpendingDonutChart categories={spendingCategories} />
            </div>
          )}

          {spendingCategories.length === 0 ? (
            <p className="muted-text">
              No expenses recorded yet. Your spending insights will appear here.
            </p>
          ) : (
            spendingCategories.slice(0, 4).map(({ category, amount }, index) => (
              <div className="spending-category" key={category}>
                <div>
                  <span>{category}</span>
                  <strong>Rs. {formatAmount(amount)}</strong>
                </div>

                <div
                  className="progress-track"
                  role="progressbar"
                  aria-valuenow={Math.round((amount / maxCategorySpending) * 100)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${category} relative spending`}
                >
                  <div
                    className={`progress-fill ${
                      ['orange-fill', 'blue-fill', 'purple-fill'][index % 3]
                    }`}
                    style={{
                      width: `${(amount / maxCategorySpending) * 100}%`,
                    }}
                  />
                </div>
              </div>
            ))
          )}
        </div>
        )}
      </section>
      )}

      {isDashboardSectionEnabled('spending_insights') && transactions.length > 0 && (
        <section style={{ marginBottom: '24px' }}>
          <CashFlowTrendChart
            months={overviewTrendMonths}
            title="6-Month Cash Flow Pulse (Asia/Colombo)"
          />
        </section>
      )}

      {isDashboardSectionEnabled('recent_transactions') && (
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

          {transactionLoadError ? (
  <p className="form-error" role="alert">{transactionLoadError}</p>
) : loading ? (
  <p>Loading transactions...</p>
) : transactions.length === 0 ? (
            <p>No transactions found.</p>
          ) : (
            recentOverviewTransactions.map(renderTransaction)
          )}
        </div>

        <div className="panel insight-card">
          <div className="insight-icon" aria-hidden="true">✦</div>

          <span className="insight-label">
            YOUR MONEY, YOUR FUTURE
          </span>

          <h3>Small changes. Bigger savings.</h3>

          <p>
            Track your daily spending and discover opportunities
            to save more money for the things that matter.
          </p>
        </div>
      </section>
      )}
    </>
  )

  // Render Transactions Page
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
              if (showForm) {
                setShowForm(false)
                setEditingId(null)
                setFormError('')
                setFormData({
                  name: '',
                  amount: '',
                  category: '',
                  type: 'expense',
                  date: getDateKey(new Date()),
                  description: '',
                })
              } else {
                setShowForm(true)
                setFormError('')
              }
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
                <label htmlFor="tx-name">Transaction Name *</label>
                <input
                  id="tx-name"
                  type="text"
                  name="name"
                  placeholder="e.g. Monthly Salary"
                  value={formData.name}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="tx-amount">Amount (Rs.) *</label>
                <input
                  id="tx-amount"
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
                <label htmlFor="tx-type">Transaction Type *</label>
                <select
                  id="tx-type"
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
                <label htmlFor="tx-category">Category *</label>
                <input
                  id="tx-category"
                  type="text"
                  name="category"
                  placeholder="e.g. Salary, Food, Transport"
                  value={formData.category}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="tx-date">Date *</label>
                <input
                  id="tx-date"
                  type="date"
                  name="date"
                  value={formData.date}
                  onChange={handleFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="tx-description">Description</label>
                <input
                  id="tx-description"
                  type="text"
                  name="description"
                  placeholder="Optional description"
                  value={formData.description}
                  onChange={handleFormChange}
                />
              </div>
            </div>

            {formError && (
              <p className="form-error" role="alert">{formError}</p>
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
            aria-label="Search transactions by name"
            placeholder="Search transactions..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />

          <select
            aria-label="Filter transactions by type"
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
  {transactionLoadError ? (
    <p className="form-error" role="alert">{transactionLoadError}</p>
  ) : loading ? (
    <p>Loading transactions...</p>
          ) : transactions.length === 0 ? (
            <p>No transactions found. Add your first transaction!</p>
          ) : filteredTransactions.length === 0 ? (
            <p>No matching transactions found.</p>
          ) : (
            filteredTransactions.map(renderTransaction)
          )}
        </div>
      </div>
    </section>
  )
    // Render Savings Goals Page
  const renderSavingsGoals = () => (
    <section className="dashboard-grid">
      <div
        className="panel transactions-panel"
        style={{ gridColumn: '1 / -1' }}
      >
        <div className="panel-heading">
          <div>
            <h3>My Savings Goals</h3>
            <p>Every little step brings you closer to your dreams.</p>
          </div>

          <div className="notification-setting">
            <label>
              <input
                type="checkbox"
                checked={
                  userPreferences?.notificationPreferences?.goalMilestones !==
                  false
                }
                onChange={(e) => {
                  handleUpdateNotificationPreferences({
                    goalMilestones: e.target.checked,
                  }).catch((err) => {
                    showToast(
                      err?.message || 'Failed to update notification setting.',
                      'error'
                    )
                  })
                }}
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
          <div className="savings-milestone-notification" role="status">
            <p>{savingsMilestoneMessage}</p>
            <button
              type="button"
              onClick={() => setSavingsMilestoneMessage('')}
            >
              Dismiss
            </button>
          </div>
        )}

{goalsLoadError && (
  <p className="form-error" role="alert">{goalsLoadError}</p>
)}

        {showGoalForm && (
          <form
            className="transaction-form"
            onSubmit={handleAddSavingsGoal}
          >
            <h3>
              {editingGoalId ? 'Edit Savings Goal' : 'Create a Savings Goal'}
            </h3>

            <div className="form-grid">
              <div className="form-group">
                <label htmlFor="goal-name">Goal Name *</label>
                <input
                  id="goal-name"
                  type="text"
                  name="name"
                  placeholder="e.g. New Laptop"
                  value={goalFormData.name}
                  onChange={handleGoalFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="goal-target-amount">Target Amount (Rs.) *</label>
                <input
                  id="goal-target-amount"
                  type="number"
                  name="targetAmount"
                  placeholder="Enter target amount"
                  min="1"
                  step="0.01"
                  value={goalFormData.targetAmount}
                  onChange={handleGoalFormChange}
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="goal-saved-amount">Already Saved (Rs.)</label>
                <input
                  id="goal-saved-amount"
                  type="number"
                  name="savedAmount"
                  min="0"
                  step="0.01"
                  value={goalFormData.savedAmount}
                  onChange={handleGoalFormChange}
                />
              </div>

              <div className="form-group">
                <label htmlFor="goal-target-date">Target Date</label>
                <input
                  id="goal-target-date"
                  type="date"
                  name="targetDate"
                  value={goalFormData.targetDate}
                  onChange={handleGoalFormChange}
                />
              </div>

              <div className="form-group">
                <label htmlFor="goal-category">Category</label>
                <select
                  id="goal-category"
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
                <label htmlFor="goal-priority">Priority</label>
                <select
                  id="goal-priority"
                  name="priority"
                  value={goalFormData.priority || 'medium'}
                  onChange={handleGoalFormChange}
                >
                  <option value="high">High Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="low">Low Priority</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="goal-horizon">Planning Horizon</label>
                <select
                  id="goal-horizon"
                  name="horizon"
                  value={goalFormData.horizon || 'medium_term'}
                  onChange={handleGoalFormChange}
                >
                  <option value="short_term">Short Term (&lt; 1 yr)</option>
                  <option value="medium_term">Medium Term (1–3 yrs)</option>
                  <option value="long_term">Long Term (3+ yrs)</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="goal-description">Description</label>
                <input
                  id="goal-description"
                  type="text"
                  name="description"
                  placeholder="Optional description"
                  value={goalFormData.description}
                  onChange={handleGoalFormChange}
                />
              </div>
            </div>

            {goalError && (
              <p className="form-error" role="alert">{goalError}</p>
            )}

            <button
              type="submit"
              className="save-transaction-button"
              disabled={goalSaving}
            >
              {goalSaving
                ? (editingGoalId ? 'Updating...' : 'Creating...')
                : (editingGoalId
                    ? 'Update Savings Goal'
                    : 'Create Savings Goal')}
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
            const target = Number(goal.targetAmount) || 0
            const saved = Number(goal.savedAmount) || 0

            const progress = target > 0
              ? Math.min(100, Math.max(0, (saved / target) * 100))
              : 0

            return (
              <div className="goal-item" key={goal._id}>
                <div className="goal-heading">
                  <span>🎯 {goal.name}</span>
                  <strong>{progress.toFixed(1)}%</strong>
                </div>

                <div
                  className="progress-track"
                  role="progressbar"
                  aria-valuenow={Math.round(progress)}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label={`${goal.name} savings goal progress`}
                >
                  <div
                    className="progress-fill green-fill"
                    style={{ width: `${progress}%` }}
                  />
                </div>

                <div className="goal-footer">
                  <span>Rs. {formatAmount(saved)} saved</span>
                  <span>Target Rs. {formatAmount(target)}</span>
                </div>

                <p>Every small step counts. Keep going!</p>

                <button
                  type="button"
                  className="add-goal-button"
                  disabled={progress >= 100}
                  onClick={() => {
                    setAddingMoneyGoalId(
                      addingMoneyGoalId === goal._id ? null : goal._id
                    )
                    setAddMoneyAmount('')
                    setAddMoneyError('')
                  }}
                >
                  {progress >= 100 ? 'Goal Completed ✓' : '+ Add Money'}
                </button>

                {addingMoneyGoalId === goal._id && progress < 100 && (
                  <form
                    className="transaction-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      handleAddMoney(goal)
                    }}
                  >
                    <div className="form-group">
                      <label htmlFor={`add-money-${goal._id}`}>Amount to add (Rs.)</label>
                      <input
                        id={`add-money-${goal._id}`}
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
                      <p className="form-error" role="alert">{addMoneyError}</p>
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

      <SavingsIntelligence
        goals={savingsGoals}
        plans={savingsPlans}
        intelligence={savingsIntelligence}
        milestoneNotifications={notifications.filter(
          (n) => n.type === 'goal_milestone'
        )}
        loading={savingsIntelLoading}
        loadError={savingsIntelLoadError}
        onRefreshAll={refreshSavingsIntelligence}
        onDismissNotification={handleDismissNotification}
      />
    </section>
  )

  // Other Pages
  const renderOtherPage = () => (
    <section
      className="panel"
      style={{ padding: '40px', marginTop: '30px' }}
    >
      <h2>{activePage}</h2>
      <p>This section is coming soon. Stay tuned!</p>
    </section>
  )

  // Show Login Page
  if (!currentUser) {
    return <Auth onAuthSuccess={handleAuthSuccess} />
  }

  // Main Dashboard
  return (
    <div className="app">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {mobileNavOpen && (
        <div
          className="mobile-nav-backdrop"
          onClick={() => setMobileNavOpen(false)}
          aria-hidden="true"
        />
      )}

      <aside
        className={`sidebar ${mobileNavOpen ? 'mobile-open' : ''}`}
        aria-label="Primary sidebar navigation"
      >
        <div className="brand">
          <div className="brand-icon" aria-hidden="true">P</div>

          <div>
            <p className="brand-title">PaisaPath</p>
            <span>YOUR MONEY JOURNEY</span>
          </div>

          <button
            type="button"
            className="mobile-drawer-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
          >
            ✕
          </button>
        </div>

        <div className="menu-label">MENU</div>

        <nav className="navigation" aria-label="Main navigation">
          {menu.map((item) => (
            <button
              key={item.name}
              type="button"
              aria-current={activePage === item.name ? 'page' : undefined}
              className={
                activePage === item.name
                  ? 'nav-item active'
                  : 'nav-item'
              }
              onClick={() => {
                setActivePage(item.name)
                setMobileNavOpen(false)
              }}
            >
              <span className="nav-icon" aria-hidden="true">{item.icon}</span>
              {item.name}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className="upgrade-card">
            <div aria-hidden="true">✦</div>
            <h3>Your future starts today.</h3>
            <p>Small savings create big possibilities.</p>
          </div>

          <div className="profile" ref={profileContainerRef}>
            <div className="avatar" aria-hidden="true">{userInitials}</div>

            <div>
              <strong>{userName}</strong>
              <span>{userEmail}</span>
            </div>

            <button
              ref={profileTriggerRef}
              type="button"
              className="profile-more"
              onClick={() => setShowProfileMenu(!showProfileMenu)}
              aria-label="Open profile menu"
              aria-expanded={showProfileMenu}
              aria-haspopup="menu"
            >
              •••
            </button>

            {showProfileMenu && (
              <div className="profile-menu" role="menu">
                <p>Signed in as</p>
                <span>{userEmail}</span>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setActivePage('Settings')
                    setShowProfileMenu(false)
                    setMobileNavOpen(false)
                  }}
                >
                  Profile &amp; Settings
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={async () => {
                    try {
                      await logoutAllDevices()
                      resetSessionState()
                    } catch (error) {
                      setShowProfileMenu(false)
                      showToast(
                        error.message ||
                          'Failed to sign out of all devices. Please try again.',
                        'error'
                      )
                    }
                  }}
                >
                  Sign Out All Devices
                </button>

                <button type="button" role="menuitem" onClick={handleLogout}>
                  Logout
                </button>
              </div>
            )}
        </div>
        </div>
      </aside>

      <main id="main-content" className="main-content" tabIndex={-1}>
        <header className="topbar">
          <div className="topbar-title-block">
            <button
              type="button"
              className="mobile-menu-toggle"
              aria-label="Open navigation menu"
              aria-expanded={mobileNavOpen}
              onClick={() => setMobileNavOpen((prev) => !prev)}
            >
              ☰ Menu
            </button>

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

            <NotificationCenter
              notifications={notifications}
              unreadCount={unreadNotificationCount}
              loading={notificationsLoading}
              loadError={notificationsLoadError}
              notificationPreferences={userPreferences?.notificationPreferences}
              onUpdatePreferences={handleUpdateNotificationPreferences}
              onRefresh={refreshBudgetAlerts}
              onMarkRead={handleMarkNotificationRead}
              onMarkAllRead={handleMarkAllNotificationsRead}
              onDismiss={handleDismissNotification}
              onDismissAll={handleDismissAllNotifications}
              onNavigateToBudgets={() => setActivePage('Budgets')}
              onNavigateToGoals={() => setActivePage('Savings Goals')}
              onNavigateToBills={() => setActivePage('Bills & Subs')}
            />

            <button
              type="button"
              className="logout-button"
              onClick={handleLogout}
            >
              Logout
            </button>
          </div>
        </header>

        <Suspense
          fallback={
            <div className="panel" role="status">
              <p className="muted-text">Loading {activePage}...</p>
            </div>
          }
        >
        {activePage === 'Overview' && renderOverview()}

{activePage === 'Transactions' && renderTransactions()}

{activePage === 'Recurring' && (
  <RecurringTransactions
    rules={recurringRules}
    summary={recurringSummary}
    transactions={transactions}
    loading={recurringLoading}
    loadError={recurringLoadError}
    onRefreshAll={refreshRecurringAndLinkedData}
  />
)}

{activePage === 'Bills & Subs' && (
  <BillsSubscriptions
    bills={bills}
    summary={billsSummary}
    loading={billsLoading}
    loadError={billsLoadError}
    onRefreshAll={refreshBillsAndLinkedData}
  />
)}

{activePage === 'Budgets' && (
  <Budgets
    budgets={budgets}
    transactions={transactions}
    notifications={budgetOnlyNotifications}
    loading={budgetsLoading}
    loadError={budgetsLoadError}
    onRefreshBudgets={refreshBudgets}
    onMarkNotificationRead={handleMarkNotificationRead}
    onDismissNotification={handleDismissNotification}
  />
)}

{activePage === 'Savings Goals' && renderSavingsGoals()}

{activePage === 'Wealth & Debt' && (
  <FinancialIntelligence
    intelligence={financialIntelligence}
    netWorthData={netWorthData}
    debtData={debtData}
    loading={financialIntelLoading}
    loadError={financialIntelLoadError}
    onRefreshAll={refreshFinancialIntelligence}
  />
)}

{activePage === 'Accounts & Portfolio' && (
  <AdvancedFinance
    accountsData={accountsData}
    portfolioData={portfolioData}
    goals={savingsGoals}
    preferredCurrency={userPreferences?.preferredCurrency || 'LKR'}
    loading={advancedLoading}
    loadError={advancedLoadError}
    onRefreshAll={refreshAdvancedFinance}
  />
)}

{activePage === 'PaisaPath AI' && (
  <PaisaPathAI
    insights={aiInsights}
    loading={aiLoading}
    loadError={aiLoadError}
    onRefreshInsights={refreshAiInsights}
  />
)}

{activePage === 'Spending Insights' && (
  <SpendingInsights
    transactions={transactions}
    loading={loading}
    loadError={transactionLoadError}
  />
)}

{activePage === 'Reports' && (
  <Reports
    transactions={transactions}
    loading={loading}
    loadError={transactionLoadError}
  />
)}

{activePage === 'Settings' && (
  <Settings
    user={currentUser}
    preferences={userPreferences}
    onUpdatePreferences={handleUpdateSettingsPreferences}
    onSessionRevoked={resetSessionState}
  />
)}

{![
  'Overview',
  'Transactions',
  'Recurring',
  'Bills & Subs',
  'Budgets',
  'Savings Goals',
  'Wealth & Debt',
  'Accounts & Portfolio',
  'PaisaPath AI',
  'Spending Insights',
  'Reports',
  'Settings'
].includes(activePage) && renderOtherPage()}
        </Suspense>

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

        <ToastBanner toast={toast} onClose={() => setToast(null)} />

        <footer className="footer">
          <span>© 2026 PaisaPath. Your money, your journey.</span>
          <span>Built for a better financial future ✦</span>
        </footer>
      </main>
    </div>
  )
}

export default App