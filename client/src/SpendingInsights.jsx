
import { useMemo } from 'react'
import { getMonthKey, getRecentMonthKeys } from './utils/dateUtils'
import {
  CashFlowTrendChart,
  SpendingDonutChart,
} from './components/FinTechVisuals'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-LK', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

function SpendingInsights({ transactions = [], loading = false, loadError = '' }) {
  const analytics = useMemo(() => {
    const now = new Date()
    const currentMonthKey = getMonthKey(now)

    const months = getRecentMonthKeys(6, now).map((month) => ({
      ...month,
      income: 0,
      expenses: 0,
      savings: 0,
    }))

    const monthMap = new Map(
      months.map((month) => [month.key, month])
    )

    const categoryTotals = {}

    transactions.forEach((transaction) => {
      const amount = Number(transaction.amount) || 0
      const transactionMonthKey = getMonthKey(transaction.date)

      if (!transactionMonthKey || amount <= 0) return

      const month = monthMap.get(transactionMonthKey)

      if (month) {
        if (transaction.type === 'income') {
          month.income += amount
        } else if (transaction.type === 'expense') {
          month.expenses += amount
        } else if (transaction.type === 'saving') {
          month.savings += amount
        }
      }

      if (
        transactionMonthKey === currentMonthKey &&
        transaction.type === 'expense'
      ) {
        const category = transaction.category || 'Other'

        categoryTotals[category] =
          (categoryTotals[category] || 0) + amount
      }
    })

    const currentMonth = monthMap.get(currentMonthKey)

    const categories = Object.entries(categoryTotals)
      .map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount)

    const totalCategorySpending = categories.reduce(
      (total, category) => total + category.amount,
      0
    )

    const highestCategory = categories[0] || null

    const totalIncome = currentMonth?.income || 0
    const totalExpenses = currentMonth?.expenses || 0
    const totalSavings = currentMonth?.savings || 0

    const savingsRate = totalIncome > 0
      ? (totalSavings / totalIncome) * 100
      : 0

    return {
      months,
      categories,
      totalCategorySpending,
      highestCategory,
      totalIncome,
      totalExpenses,
      totalSavings,
      savingsRate,
    }
  }, [transactions])

  const maxMonthlyValue = Math.max(
    ...analytics.months.map(
      (month) => Math.max(month.income, month.expenses)
    ),
    1
  )

  return (
    <section className="spending-insights-page">

      {/* Monthly Overview */}
      <div className="insights-intro">
        <div>
          <h2>Your Spending Overview</h2>
          <p>
            Understand your money habits and make informed financial decisions.
          </p>
        </div>
        <span className="insights-period">Current Month · Asia/Colombo</span>
      </div>

      {loadError && (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      )}
      {loading && (
        <p className="muted-text" role="status">
          Loading spending analytics...
        </p>
      )}

      <div className="ft-overview-charts-grid">
        <CashFlowTrendChart
          months={analytics.months}
          title="6-Month Income vs. Expenses"
        />
        {analytics.categories.length > 0 && (
          <div className="ft-chart-card">
            <div className="ft-chart-header">
              <h4>Monthly Expense Mix</h4>
              <span className="period-label">Category Share</span>
            </div>
            <SpendingDonutChart categories={analytics.categories} />
          </div>
        )}
      </div>

      <div className="insights-summary-grid">

        <div className="insight-summary-card">
          <span>Total Income</span>
          <h3>Rs. {formatAmount(analytics.totalIncome)}</h3>
          <p>Income received this month</p>
        </div>

        <div className="insight-summary-card">
          <span>Total Expenses</span>
          <h3>Rs. {formatAmount(analytics.totalExpenses)}</h3>
          <p>Money spent this month</p>
        </div>

        <div className="insight-summary-card">
          <span>Total Savings</span>
          <h3>Rs. {formatAmount(analytics.totalSavings)}</h3>
          <p>Saving transactions this month</p>
        </div>

        <div className="insight-summary-card">
          <span>Savings Rate</span>
          <h3>{analytics.savingsRate.toFixed(1)}%</h3>
          <p>Of this month's income</p>
        </div>

      </div>

      {/* Monthly Trends */}
      <div className="insights-panel">
        <div className="insights-panel-heading">
          <div>
            <h3>Monthly Financial Trends</h3>
            <p>Income and expenses over the last six months.</p>
          </div>
        </div>

        <div className="monthly-trend-chart">
          {analytics.months.map((month) => {
            const incomeHeight =
              (month.income / maxMonthlyValue) * 100

            const expenseHeight =
              (month.expenses / maxMonthlyValue) * 100

            return (
              <div className="trend-month" key={month.key}>
                <div className="trend-bars">
                  <div
                    className="trend-bar income-bar"
                    style={{
                      height: `${Math.max(incomeHeight, month.income > 0 ? 3 : 0)}%`,
                    }}
                    title={`Income: Rs. ${formatAmount(month.income)}`}
                  />

                  <div
                    className="trend-bar expense-bar"
                    style={{
                      height: `${Math.max(expenseHeight, month.expenses > 0 ? 3 : 0)}%`,
                    }}
                    title={`Expenses: Rs. ${formatAmount(month.expenses)}`}
                  />
                </div>

                <span>{month.label}</span>
              </div>
            )
          })}
        </div>

        <div className="trend-legend">
          <span><i className="legend-income" /> Income</span>
          <span><i className="legend-expense" /> Expenses</span>
        </div>
      </div>

      {/* Category Breakdown */}
      <div className="insights-panel">
        <div className="insights-panel-heading">
          <div>
            <h3>Spending by Category</h3>
            <p>Understand where your money goes.</p>
          </div>
          <strong>Rs. {formatAmount(analytics.totalCategorySpending)}</strong>
        </div>

        {analytics.categories.length === 0 ? (
          <div className="insights-empty-state">
            <span>📊</span>
            <h3>No spending data yet</h3>
            <p>
              Your category breakdown will appear here when you record expenses.
            </p>
          </div>
        ) : (
          <div className="category-breakdown">
            {analytics.categories.map((category) => {
              const percentage =
                analytics.totalCategorySpending > 0
                  ? (category.amount / analytics.totalCategorySpending) * 100
                  : 0

              return (
                <div className="category-insight" key={category.name}>
                  <div className="category-insight-heading">
                    <strong>{category.name}</strong>
                    <span>Rs. {formatAmount(category.amount)}</span>
                  </div>

                  <div className="category-insight-track">
                    <div
                      className="category-insight-fill"
                      style={{ width: `${percentage}%` }}
                    />
                  </div>

                  <span className="category-percentage">
                    {percentage.toFixed(1)}% of recorded expenses
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Income vs Expenses */}
      <div className="insights-panel">
        <div className="insights-panel-heading">
          <div>
            <h3>Income vs Expenses</h3>
            <p>This month's financial comparison.</p>
          </div>
        </div>

        <div className="comparison-list">
          <div className="comparison-item">
            <div>
              <span>Income</span>
              <strong>Rs. {formatAmount(analytics.totalIncome)}</strong>
            </div>
            <div className="comparison-track">
              <div
                className="comparison-fill income-comparison"
                style={{
                  width: `${analytics.totalIncome > 0 ? 100 : 0}%`,
                }}
              />
            </div>
          </div>

          <div className="comparison-item">
            <div>
              <span>Expenses</span>
              <strong>Rs. {formatAmount(analytics.totalExpenses)}</strong>
            </div>
            <div className="comparison-track">
              <div
                className="comparison-fill expense-comparison"
                style={{
                  width: `${
                    analytics.totalIncome > 0
                      ? Math.min(
                          100,
                          (analytics.totalExpenses / analytics.totalIncome) * 100
                        )
                      : analytics.totalExpenses > 0 ? 100 : 0
                  }%`,
                }}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Smart Insights */}
      <div className="insights-panel smart-insights-panel">
        <div className="insights-panel-heading">
          <div>
            <h3>Smart Spending Insights</h3>
            <p>Helpful observations based on your recorded data.</p>
          </div>
          <span className="smart-insights-icon">✦</span>
        </div>

        {analytics.totalIncome === 0 &&
        analytics.totalExpenses === 0 &&
        analytics.totalSavings === 0 ? (
          <p>
            Start recording your income, expenses and savings to discover useful financial insights.
          </p>
        ) : (
          <div className="smart-insights-list">
            {analytics.totalIncome > 0 && (
              <p>
                You recorded Rs. {formatAmount(analytics.totalIncome)} in income this month.
              </p>
            )}

            {analytics.totalExpenses > 0 && (
              <p>
                Your recorded expenses this month are Rs. {formatAmount(analytics.totalExpenses)}.
              </p>
            )}

            {analytics.highestCategory && (
              <p>
                {analytics.highestCategory.name} is your highest recorded spending category, with Rs. {formatAmount(analytics.highestCategory.amount)} in total recorded expenses.
              </p>
            )}

            {analytics.totalIncome > 0 && (
              <p>
                Your recorded savings transactions represent {analytics.savingsRate.toFixed(1)}% of this month's income.
              </p>
            )}
          </div>
        )}
      </div>

    </section>
  )
}

export default SpendingInsights
