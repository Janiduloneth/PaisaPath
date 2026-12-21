import { useState, useMemo } from 'react'
import {
  getDateKey,
  getMonthKey,
  getYearKey,
  isWithinDateRange,
  formatDisplayDate,
  formatMonthLabel,
  compareDatesDesc,
} from './utils/dateUtils'
import { escapeCsvCell, roundMoney } from './utils/formatUtils'

const round2 = (value) => roundMoney(value, 2)

const formatAmount = (amount) =>
  Math.abs(round2(amount)).toLocaleString('en-LK', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

const formatSignedRs = (amount) => {
  const rounded = round2(amount)
  return `${rounded < 0 ? '-' : ''}Rs. ${formatAmount(rounded)}`
}

function Reports({ transactions = [], loading = false, loadError = '' }) {
  const today = new Date()

  const [reportType, setReportType] = useState('monthly')
  const [selectedMonth, setSelectedMonth] = useState(
    getMonthKey(today)
  )
  const [selectedYear, setSelectedYear] = useState(
    getYearKey(today)
  )

  const [startDate, setStartDate] = useState('')
const [endDate, setEndDate] = useState('')

  const report = useMemo(() => {
    const filteredTransactions = transactions.filter((transaction) => {
  if (reportType === 'monthly') {
    return getMonthKey(transaction.date) === selectedMonth
  }

  if (reportType === 'yearly') {
    return getYearKey(transaction.date) === selectedYear
  }

  if (reportType === 'custom') {
    if (!startDate || !endDate) return false

    return isWithinDateRange(
      transaction.date,
      startDate,
      endDate
    )
  }

  return false
})

    const totals = {
      income: 0,
      expenses: 0,
      savings: 0,
    }

    const categories = new Map()

    filteredTransactions.forEach((transaction) => {
      const amount = Number(transaction.amount) || 0

      if (amount <= 0) return

      if (transaction.type === 'income') {
        totals.income += amount
      } else if (transaction.type === 'expense') {
        totals.expenses += amount

        const rawLabel = (transaction.category || 'Other').trim() || 'Other'
        const catKey = rawLabel.toLowerCase()
        const existing = categories.get(catKey)
        categories.set(catKey, {
          name: existing?.name || rawLabel,
          amount: (existing?.amount || 0) + amount,
        })
      } else if (transaction.type === 'saving') {
        totals.savings += amount
      }
    })

    const categoryList = Array.from(categories.values())
      .map(({ name, amount }) => ({ name, amount: round2(amount) }))
      .sort((a, b) => b.amount - a.amount)

    totals.income = round2(totals.income)
    totals.expenses = round2(totals.expenses)
    totals.savings = round2(totals.savings)

    return {
      transactions: filteredTransactions,
      totals,
      categories: categoryList,
      balance: round2(totals.income - totals.expenses - totals.savings),
      count: filteredTransactions.length,
    }
  }, [transactions, reportType, selectedMonth, selectedYear, startDate, endDate])

  const reportTitle =
    reportType === 'monthly'
      ? formatMonthLabel(selectedMonth)
      : reportType === 'yearly'
        ? selectedYear
        : startDate && endDate
          ? `${formatDisplayDate(startDate, 'en-GB', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            })} - ${formatDisplayDate(endDate, 'en-GB', {
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            })}`
          : 'Custom Date Range'

  const isValidPeriod =
    reportType === 'monthly'
      ? Boolean(selectedMonth)
      : reportType === 'yearly'
        ? Boolean(selectedYear && /^\d{4}$/.test(String(selectedYear).trim()))
        : Boolean(startDate && endDate && startDate <= endDate)

  const escapeCSV = escapeCsvCell

  const downloadCSV = () => {
    if (!isValidPeriod) return

    const sortedTransactions = [...report.transactions].sort((a, b) =>
      compareDatesDesc(a.date, b.date)
    )

    const rows = [
      ['PaisaPath Financial Report'],
      ['Report Period', reportTitle],
      ['Currency', 'LKR (Rs.)'],
      ['Timezone', 'Asia/Colombo (UTC+05:30)'],
      [],
      ['Financial Summary'],
      ['Total Income', report.totals.income.toFixed(2)],
      ['Total Expenses', report.totals.expenses.toFixed(2)],
      ['Total Savings', report.totals.savings.toFixed(2)],
      ['Period Net Balance', report.balance.toFixed(2)],
      ['Transaction Count', report.count],
      [],
      ['Spending by Category'],
      ['Category', 'Amount'],
      ...report.categories.map((item) => [item.name, item.amount.toFixed(2)]),
      [],
      ['Transaction Details'],
      ['Date', 'Name', 'Type', 'Category', 'Amount', 'Description'],
      ...sortedTransactions.map((item) => [
        getDateKey(item.date),
        item.name || '',
        item.type || '',
        item.category || '',
        round2(item.amount).toFixed(2),
        item.description || '',
      ]),
    ]

    const csv = '\uFEFF' + rows
      .map((row) => row.map(escapeCSV).join(','))
      .join('\r\n')

    const blob = new Blob([csv], {
      type: 'text/csv;charset=utf-8;',
    })

    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')

    link.href = url
    const filePeriod =
  reportType === 'monthly'
    ? selectedMonth
    : reportType === 'yearly'
      ? selectedYear
      : `${startDate}-to-${endDate}`

link.download = `PaisaPath-Report-${reportType}-${filePeriod}.csv`

    document.body.appendChild(link)
    link.click()
    link.remove()

    URL.revokeObjectURL(url)
  }

  const handlePrint = () => {
    window.print()
  }

  return (
    <section className="reports-page">

      {/* Report Header */}
      <div className="reports-intro">
        <div>
          <h2>Financial Reports</h2>
          <p>
            Review your financial performance and understand your money journey.
          </p>
        </div>
      </div>

      {/* Report Controls */}
      <div className="reports-controls">
        <div className="report-type-control">
          <label htmlFor="reportType">Report Type</label>
          <select
            id="reportType"
            value={reportType}
            onChange={(e) => setReportType(e.target.value)}
          >
            <option value="monthly">Monthly Report</option>
<option value="yearly">Yearly Report</option>
<option value="custom">Custom Date Range</option>
          </select>
        </div>

        
{reportType === 'monthly' ? (
  <div className="report-type-control">
    <label htmlFor="reportMonth">Select Month</label>
    <input
      id="reportMonth"
      type="month"
      value={selectedMonth}
      onChange={(e) => setSelectedMonth(e.target.value)}
      max={getMonthKey(today)}
    />
  </div>
) : reportType === 'yearly' ? (
  <div className="report-type-control">
    <label htmlFor="reportYear">Select Year</label>
    <input
      id="reportYear"
      type="number"
      min="2000"
      max={getYearKey(today)}
      value={selectedYear}
      onChange={(e) => setSelectedYear(e.target.value)}
    />
  </div>
) : (
  <>
    <div className="report-type-control">
      <label htmlFor="startDate">Start Date</label>
      <input
        id="startDate"
        type="date"
        value={startDate}
        onChange={(e) => setStartDate(e.target.value)}
        max={endDate || getDateKey(today)}
      />
    </div>

    <div className="report-type-control">
      <label htmlFor="endDate">End Date</label>
      <input
        id="endDate"
        type="date"
        value={endDate}
        onChange={(e) => setEndDate(e.target.value)}
        min={startDate || undefined}
        max={getDateKey(today)}
      />
    </div>
  </>
)}

        <div className="report-actions">
          <button
            type="button"
            onClick={downloadCSV}
            disabled={!isValidPeriod}
          >
            ↓ Download CSV
          </button>

          <button
            type="button"
            onClick={handlePrint}
            disabled={!isValidPeriod}
          >
            Print / Save PDF
          </button>
        </div>
      </div>

      {loadError && (
        <p className="form-error" role="alert">
          {loadError}
        </p>
      )}
      {loading && (
        <p className="muted-text" role="status">
          Loading financial report data...
        </p>
      )}

      {/* Report Period */}
      <div className="report-period-heading">
        <div>
          <span>FINANCIAL REPORT</span>
          <h3>{reportTitle}</h3>
        </div>
        <span>{report.count} Transactions</span>
      </div>

      {/* Financial Summary */}
      <div className="reports-summary-grid">
        <div className="report-summary-card">
          <span>Total Income</span>
          <h3>Rs. {formatAmount(report.totals.income)}</h3>
        </div>

        <div className="report-summary-card">
          <span>Total Expenses</span>
          <h3>Rs. {formatAmount(report.totals.expenses)}</h3>
        </div>

        <div className="report-summary-card">
          <span>Total Savings</span>
          <h3>Rs. {formatAmount(report.totals.savings)}</h3>
        </div>

        <div className="report-summary-card">
          <span>Period Net Balance</span>
          <h3 className={report.balance < 0 ? 'amount-expense' : ''}>
            {formatSignedRs(report.balance)}
          </h3>
        </div>
      </div>

      {/* Spending Categories */}
      <div className="reports-panel">
        <div className="reports-panel-heading">
          <div>
            <h3>Expense Breakdown</h3>
            <p>Recorded expenses grouped by category.</p>
          </div>
        </div>

        {report.categories.length === 0 ? (
          <div className="reports-empty-state">
            <span>📊</span>
            <h3>No expense records</h3>
            <p>
              Expense breakdowns will appear here when you record expenses for this period.
            </p>
          </div>
        ) : (
          <div className="report-category-list">
            {report.categories.map((category) => {
              const percentage =
                report.totals.expenses > 0
                  ? (category.amount / report.totals.expenses) * 100
                  : 0

              return (
                <div className="report-category-item" key={category.name}>
                  <div>
                    <strong>{category.name}</strong>
                    <span>Rs. {formatAmount(category.amount)}</span>
                  </div>

                  <div className="report-category-track">
                    <div
                      className="report-category-fill"
                      style={{ width: `${percentage}%` }}
                    />
                  </div>

                  <small>{percentage.toFixed(1)}% of expenses</small>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Transaction Details */}
      <div className="reports-panel report-transactions-panel">
        <div className="reports-panel-heading">
          <div>
            <h3>Transaction History</h3>
            <p>All recorded transactions for the selected period.</p>
          </div>
        </div>

        {report.transactions.length === 0 ? (
          <div className="reports-empty-state">
            <span>📝</span>
            <h3>No transactions found</h3>
            <p>
              There are no recorded transactions for this reporting period.
            </p>
          </div>
        ) : (
          <div
            className="report-table-wrapper"
            tabIndex={0}
            aria-label="Transaction history table"
          >
            <table className="report-table report-table-responsive">
              <thead>
                <tr>
                  <th className="report-col-date">Date</th>
                  <th className="report-col-desc">Description</th>
                  <th>Category</th>
                  <th className="report-col-type">Type</th>
                  <th className="report-col-amount">Amount</th>
                </tr>
              </thead>

              <tbody>
                {[...report.transactions]
                  .sort((a, b) => compareDatesDesc(a.date, b.date))
                  .map((transaction) => {
                    const isExpense = transaction.type === 'expense'
                    const isIncome = transaction.type === 'income'
                    return (
                      <tr key={transaction._id}>
                        <td className="report-col-date" data-label="Date">
                          {formatDisplayDate(transaction.date) || '—'}
                        </td>

                        <td className="report-col-desc" data-label="Description">
                          {transaction.name || '—'}
                        </td>
                        <td data-label="Category">
                          {transaction.category || '—'}
                        </td>
                        <td className="report-col-type" data-label="Type">
                          <span className={`report-type-badge ${transaction.type}`}>
                            {transaction.type || '—'}
                          </span>
                        </td>
                        <td
                          className={`report-col-amount ${
                            isIncome
                              ? 'amount-income'
                              : isExpense
                                ? 'amount-expense'
                                : ''
                          }`}
                          data-label="Amount"
                        >
                          {isExpense ? '-' : isIncome ? '+' : ''}Rs.{' '}
                          {formatAmount(transaction.amount)}
                        </td>
                      </tr>
                    )
                  })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Report Footer */}
      <div className="reports-footer-note">
        <span>✦</span>
        <p>
          Your financial report is based on transactions recorded in PaisaPath.
        </p>
      </div>

    </section>
  )
}

export default Reports
