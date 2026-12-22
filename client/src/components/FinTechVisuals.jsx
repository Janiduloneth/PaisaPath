import { useEffect, useId, useRef } from 'react'
import { formatMoney } from '../utils/formatUtils'

const CHART_PALETTE = [
  '#7ee8a5',
  '#34d399',
  '#2dd4bf',
  '#60a5fa',
  '#fbbf24',
  '#f472b6',
]

const formatCompact = (value) => {
  const abs = Math.abs(Number(value) || 0)
  const sign = Number(value) < 0 ? '-' : ''
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}k`
  return `${sign}${Math.round(abs)}`
}

export function HealthScoreGauge({ score = null, band = 'Insufficient Data' }) {
  const numericScore = score === null ? 0 : Math.max(0, Math.min(100, Number(score) || 0))
  const radius = 56
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference - (numericScore / 100) * circumference

  const strokeColor =
    score === null
      ? '#4b5f53'
      : numericScore >= 80
        ? '#7ee8a5'
        : numericScore >= 60
          ? '#34d399'
          : numericScore >= 40
            ? '#fbbf24'
            : '#f87171'

  return (
    <div
      className="ft-gauge-wrap"
      role="img"
      aria-label={
        score === null
          ? 'Financial health score: insufficient data'
          : `Financial health score: ${numericScore} out of 100, ${band}`
      }
    >
      <svg viewBox="0 0 144 144" className="ft-gauge-svg" aria-hidden="true">
        <circle
          cx="72"
          cy="72"
          r={radius}
          fill="none"
          stroke="rgba(165, 230, 181, 0.12)"
          strokeWidth="12"
        />
        <circle
          cx="72"
          cy="72"
          r={radius}
          fill="none"
          stroke={strokeColor}
          strokeWidth="12"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform="rotate(-90 72 72)"
          className="ft-gauge-arc"
        />
      </svg>
      <div className="ft-gauge-center">
        <strong>{score === null ? '—' : numericScore}</strong>
        <span>{band}</span>
      </div>
    </div>
  )
}

export function CashFlowTrendChart({
  months = [],
  currency = 'LKR',
  title = '6-Month Income vs. Expenses',
}) {
  if (!Array.isArray(months) || months.length === 0) {
    return null
  }

  const rawMax = Math.max(
    ...months.map((m) => Math.max(Number(m.income) || 0, Number(m.expenses) || 0)),
    0
  )
  const hasAnyValues = rawMax > 0
  const maxVal = hasAnyValues ? rawMax : 100
  const width = 560
  const height = 216
  const padLeft = 52
  const padRight = 16
  const padTop = 18
  const padBottom = 34
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom
  const slotW = plotW / months.length
  const barW = Math.min(20, Math.max(10, slotW * 0.26))

  const yTicks = hasAnyValues ? [0, 0.5, 1] : [0]
  const latestMonth = months[months.length - 1]
  const latestLabel = latestMonth?.shortLabel || latestMonth?.label || latestMonth?.key || 'latest month'
  const chartSummary = hasAnyValues
    ? `${title}. Latest period (${latestLabel}): income ${formatMoney(latestMonth?.income || 0, currency)}, expenses ${formatMoney(latestMonth?.expenses || 0, currency)}.`
    : `${title}. No income or expense transactions recorded across ${months.length} months.`

  return (
    <div className="ft-chart-card">
      <div className="ft-chart-header">
        <h4>{title}</h4>
        <div className="ft-chart-legend">
          <span className="ft-legend-item">
            <i className="ft-dot ft-dot-income" aria-hidden="true" /> Income
          </span>
          <span className="ft-legend-item">
            <i className="ft-dot ft-dot-expense" aria-hidden="true" /> Expenses
          </span>
        </div>
      </div>

      {!hasAnyValues && (
        <p className="muted-text" style={{ marginBottom: '10px', fontSize: '12px' }}>
          No income or expense transactions recorded in the last {months.length} months.
        </p>
      )}

      <div className="ft-svg-scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="ft-svg-chart"
          role="img"
          aria-label={chartSummary}
        >
          {yTicks.map((ratio) => {
            const y = padTop + plotH * (1 - ratio)
            return (
              <g key={ratio}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={width - padRight}
                  y2={y}
                  stroke="rgba(165, 230, 181, 0.12)"
                  strokeDasharray={ratio === 0 ? undefined : '4 4'}
                />
                <text
                  x={padLeft - 8}
                  y={y + 4}
                  textAnchor="end"
                  className="ft-axis-text"
                >
                  {formatCompact(maxVal * ratio)}
                </text>
              </g>
            )
          })}

          {months.map((m, idx) => {
            const inc = Math.max(0, Number(m.income) || 0)
            const exp = Math.max(0, Number(m.expenses) || 0)
            const cx = padLeft + slotW * idx + slotW / 2
            const incBarH = inc > 0 ? Math.max(4, (inc / maxVal) * plotH) : 0
            const expBarH = exp > 0 ? Math.max(4, (exp / maxVal) * plotH) : 0
            const label = m.shortLabel || m.label || m.key

            return (
              <g key={m.key || idx}>
                {inc === 0 && exp === 0 ? (
                  <line
                    x1={cx - barW}
                    y1={padTop + plotH - 1}
                    x2={cx + barW}
                    y2={padTop + plotH - 1}
                    stroke="rgba(165, 230, 181, 0.22)"
                    strokeWidth="2"
                    strokeLinecap="round"
                  >
                    <title>{`${label}: Income ${formatMoney(0, currency)}, Expenses ${formatMoney(0, currency)}`}</title>
                  </line>
                ) : (
                  <>
                    {incBarH > 0 && (
                      <rect
                        x={cx - barW - 3}
                        y={padTop + plotH - incBarH}
                        width={barW}
                        height={incBarH}
                        rx="5"
                        fill="#7ee8a5"
                      >
                        <title>{`${label} Income: ${formatMoney(inc, currency)}`}</title>
                      </rect>
                    )}
                    {expBarH > 0 && (
                      <rect
                        x={cx + 3}
                        y={padTop + plotH - expBarH}
                        width={barW}
                        height={expBarH}
                        rx="5"
                        fill="#f87171"
                        fillOpacity="0.88"
                      >
                        <title>{`${label} Expenses: ${formatMoney(exp, currency)}`}</title>
                      </rect>
                    )}
                  </>
                )}
                <text
                  x={cx}
                  y={height - 10}
                  textAnchor="middle"
                  className="ft-axis-text"
                >
                  {label}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}

export function SpendingDonutChart({ categories = [], currency = 'LKR' }) {
  const total = categories.reduce((s, c) => s + (Number(c.amount) || 0), 0)
  if (!categories.length || total <= 0) {
    return null
  }

  const top = categories.slice(0, 5)
  const otherTotal = categories
    .slice(5)
    .reduce((s, c) => s + (Number(c.amount) || 0), 0)
  const slices =
    otherTotal > 0
      ? [...top, { category: 'Other Categories', amount: otherTotal }]
      : top

  const radius = 52
  const circumference = 2 * Math.PI * radius
  const segmentData = slices.reduce((acc, slice, idx) => {
    const prevOffset = acc.length > 0 ? acc[acc.length - 1].nextOffset : 0
    const pct = (Number(slice.amount) || 0) / total
    const segLen = pct * circumference
    acc.push({
      label: slice.category || slice.name || 'Other',
      amount: Number(slice.amount) || 0,
      pct,
      color: CHART_PALETTE[idx % CHART_PALETTE.length],
      segLen,
      dashOffset: -prevOffset,
      nextOffset: prevOffset + segLen,
    })
    return acc
  }, [])

  return (
    <div className="ft-donut-layout">
      <div
        className="ft-donut-wrap"
        role="img"
        aria-label={`Monthly spending breakdown totaling ${formatMoney(total, currency)}`}
      >
        <svg viewBox="0 0 140 140" className="ft-donut-svg" aria-hidden="true">
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="rgba(165, 230, 181, 0.1)"
            strokeWidth="16"
          />
          {segmentData.map((seg) => (
            <circle
              key={seg.label}
              cx="70"
              cy="70"
              r={radius}
              fill="none"
              stroke={seg.color}
              strokeWidth="16"
              strokeDasharray={`${seg.segLen} ${circumference}`}
              strokeDashoffset={seg.dashOffset}
              transform="rotate(-90 70 70)"
            >
              <title>{`${seg.label}: ${formatMoney(seg.amount, currency)} (${Math.round(seg.pct * 100)}%)`}</title>
            </circle>
          ))}
        </svg>
        <div className="ft-donut-center">
          <small>Spent</small>
          <strong>{formatCompact(total)}</strong>
        </div>
      </div>

      <ul className="ft-donut-legend">
        {segmentData.map((seg) => (
          <li key={seg.label}>
            <span className="ft-donut-label">
              <i style={{ background: seg.color }} aria-hidden="true" />
              {seg.label}
            </span>
            <span className="ft-donut-val">
              {formatMoney(seg.amount, currency)} ({Math.round(seg.pct * 100)}%)
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export function NetWorthHistoryChart({ history = [], currency = 'LKR' }) {
  const gradientUid = useId().replace(/:/g, '')
  if (!Array.isArray(history) || history.length < 2) {
    return null
  }

  const ordered = [...history]
    .sort((a, b) => String(a.snapshotDate).localeCompare(String(b.snapshotDate)))
    .slice(-12)

  const values = ordered.map((h) => Number(h.netWorth) || 0)
  const minVal = Math.min(...values)
  const maxVal = Math.max(...values)
  const span = Math.max(1, maxVal - minVal)

  const width = 560
  const height = 180
  const padL = 54
  const padR = 18
  const padT = 18
  const padB = 30
  const plotW = width - padL - padR
  const plotH = height - padT - padB

  const points = ordered.map((item, idx) => {
    const x =
      ordered.length === 1
        ? padL + plotW / 2
        : padL + (idx / (ordered.length - 1)) * plotW
    const y = padT + plotH - (((Number(item.netWorth) || 0) - minVal) / span) * plotH
    return { x, y, item }
  })

  const linePath = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ')
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
  const gradientId = `nwGrad-${gradientUid}`
  const firstPoint = ordered[0]
  const lastPoint = ordered[ordered.length - 1]
  const nwSummary = `Historical net worth trend from ${firstPoint.snapshotDate} (${formatMoney(firstPoint.netWorth, currency)}) to ${lastPoint.snapshotDate} (${formatMoney(lastPoint.netWorth, currency)}) across ${ordered.length} snapshots.`

  return (
    <div className="ft-chart-card">
      <div className="ft-chart-header">
        <h4>Net Worth Snapshot History</h4>
        <span className="period-label">{ordered.length} Snapshots</span>
      </div>
      <div className="ft-svg-scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="ft-svg-chart"
          role="img"
          aria-label={nwSummary}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#7ee8a5" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#7ee8a5" stopOpacity="0.02" />
            </linearGradient>
          </defs>
          <line
            x1={padL}
            y1={padT + plotH}
            x2={width - padR}
            y2={padT + plotH}
            stroke="rgba(165, 230, 181, 0.14)"
          />
          <text x={padL - 8} y={padT + 4} textAnchor="end" className="ft-axis-text">
            {formatCompact(maxVal)}
          </text>
          <text x={padL - 8} y={padT + plotH + 4} textAnchor="end" className="ft-axis-text">
            {formatCompact(minVal)}
          </text>
          <path d={areaPath} fill={`url(#${gradientId})`} />
          <path d={linePath} fill="none" stroke="#7ee8a5" strokeWidth="2.5" strokeLinejoin="round" />
          {points.map((p) => (
            <g key={p.item.snapshotDate}>
              <circle cx={p.x} cy={p.y} r="4" fill="#0b2216" stroke="#7ee8a5" strokeWidth="2">
                <title>{`${p.item.snapshotDate}: ${formatMoney(p.item.netWorth, currency)}`}</title>
              </circle>
            </g>
          ))}
          <text x={points[0].x} y={height - 8} textAnchor="start" className="ft-axis-text">
            {ordered[0].snapshotDate}
          </text>
          <text
            x={points[points.length - 1].x}
            y={height - 8}
            textAnchor="end"
            className="ft-axis-text"
          >
            {ordered[ordered.length - 1].snapshotDate}
          </text>
        </svg>
      </div>
    </div>
  )
}

export function ConfirmDialog({
  open = false,
  title = 'Confirm Action',
  message = '',
  confirmLabel = 'Confirm',
  danger = true,
  busy = false,
  onConfirm,
  onCancel,
}) {
  const dialogUid = useId().replace(/:/g, '')
  const titleId = `ft-confirm-title-${dialogUid}`
  const descId = `ft-confirm-desc-${dialogUid}`
  const dialogRef = useRef(null)
  const cancelBtnRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const previousFocus = document.activeElement
    cancelBtnRef.current?.focus()

    const handleKey = (e) => {
      if (e.key === 'Escape' && !busy && onCancel) {
        onCancel()
        return
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('keydown', handleKey)
      if (previousFocus && typeof previousFocus.focus === 'function') {
        previousFocus.focus()
      }
    }
  }, [open, busy, onCancel])

  if (!open) return null

  return (
    <div
      className="ft-modal-backdrop"
      role="presentation"
      onClick={() => !busy && onCancel && onCancel()}
    >
      <div
        ref={dialogRef}
        className="ft-modal-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 id={titleId}>{title}</h3>
        <p id={descId}>{message}</p>
        <div className="ft-modal-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="budget-cancel-button"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className={danger ? 'ft-btn-danger' : 'save-transaction-button ft-btn-inline'}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ToastBanner({ toast = null, onClose }) {
  if (!toast) return null
  return (
    <div
      className={`ft-toast ft-toast-${toast.type || 'info'}`}
      role={toast.type === 'error' ? 'alert' : 'status'}
      aria-live="polite"
    >
      <span>{toast.message}</span>
      {onClose && (
        <button
          type="button"
          className="ft-toast-close"
          aria-label="Dismiss notification"
          onClick={onClose}
        >
          ✕
        </button>
      )}
    </div>
  )
}
