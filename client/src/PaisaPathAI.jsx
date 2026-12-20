import { useEffect, useRef, useState } from 'react'
import { askPaisaPathAI, dismissAiRecommendation } from './api/api'
import { formatDisplayDate } from './utils/dateUtils'

const formatAmount = (amount) =>
  Number(amount || 0).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })

const SUGGESTED_PROMPTS = [
  'What is my monthly spending summary?',
  'What is my highest expense category this month?',
  'How is my savings goal progress?',
  'Show my current budget status',
  'What is my net worth and debt overview?',
  'What is my financial health score and forecast?',
]

function PaisaPathAI({
  insights = null,
  loading = false,
  loadError = '',
  onRefreshInsights,
}) {
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState('')
  const [dismissError, setDismissError] = useState('')
  const [dismissingId, setDismissingId] = useState(null)
  const msgCounterRef = useRef(1)
  const chatLogRef = useRef(null)
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hello! I am PaisaPath AI. Ask me about your recorded spending, budgets, bills, savings goals, debt, or net worth. Every answer is computed deterministically on the server strictly from your own account records.',
      uncertaintyNote:
        'Informational guidance only—no external LLM calls are made, and PaisaPath never invents data or moves money automatically.',
    },
  ])

  const recommendations = insights?.recommendations || []
  const patterns = insights?.spendingPatterns || null

  useEffect(() => {
    if (chatLogRef.current) {
      chatLogRef.current.scrollTop = chatLogRef.current.scrollHeight
    }
  }, [messages, asking])

  const submitQuestion = async (promptText) => {
    const trimmed = String(promptText || '').trim()
    if (!trimmed) return

    setAskError('')
    const userMsgId = `user-${msgCounterRef.current}`
    msgCounterRef.current += 1
    const userMsg = {
      id: userMsgId,
      role: 'user',
      text: trimmed,
    }
    setMessages((prev) => [...prev, userMsg])
    setQuestion('')

    try {
      setAsking(true)
      const response = await askPaisaPathAI(trimmed)
      const aiMsgId = `ai-${msgCounterRef.current}`
      msgCounterRef.current += 1
      setMessages((prev) => [
        ...prev,
        {
          id: aiMsgId,
          role: 'assistant',
          text: response.answer,
          uncertaintyNote:
            response.uncertaintyNote || response.safetyDisclosure || '',
        },
      ])
    } catch (error) {
      setAskError(error.message || 'Unable to answer right now.')
    } finally {
      setAsking(false)
    }
  }

  const handleFormSubmit = (event) => {
    event.preventDefault()
    submitQuestion(question)
  }

  const handleDismissRecommendation = async (recId) => {
    setDismissError('')
    try {
      setDismissingId(recId)
      await dismissAiRecommendation(recId)
      if (onRefreshInsights) await onRefreshInsights()
    } catch (error) {
      setDismissError(error.message || 'Failed to dismiss recommendation.')
    } finally {
      setDismissingId(null)
    }
  }

  return (
    <section className="budgets-page">
      {/* Conversational Assistant Panel */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h2>✦ PaisaPath AI Financial Assistant</h2>
            <p>
              {insights?.aiConfigurationNote ||
                'Deterministic on-server financial queries grounded exclusively in your authenticated PaisaPath records (zero external LLM calls).'}
            </p>
          </div>
          <span className="period-label">Deterministic On-Server Engine</span>
        </div>

        <div className="ai-prompt-chips">
          {SUGGESTED_PROMPTS.map((prompt) => (
            <button
              key={prompt}
              type="button"
              className="ai-chip-btn"
              onClick={() => submitQuestion(prompt)}
              disabled={asking}
            >
              {prompt}
            </button>
          ))}
        </div>

        <div className="ai-chat-log" ref={chatLogRef} aria-live="polite">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`ai-chat-bubble ${msg.role === 'user' ? 'user' : 'assistant'}`}
            >
              <strong>{msg.role === 'user' ? 'You' : '✦ PaisaPath AI'}</strong>
              <p>{msg.text}</p>
              {msg.uncertaintyNote && <small>{msg.uncertaintyNote}</small>}
            </div>
          ))}
          {asking && (
            <div className="ai-chat-bubble assistant" role="status">
              <strong>✦ PaisaPath AI</strong>
              <p>Analyzing your verified records...</p>
            </div>
          )}
        </div>

        {askError && (
          <p className="form-error" role="alert">
            {askError}
          </p>
        )}

        <form className="ai-chat-form" onSubmit={handleFormSubmit}>
          <input
            type="text"
            placeholder="Ask about your monthly spending, top category, goals, bills, or health score..."
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={500}
            aria-label="Ask PaisaPath AI a financial question"
          />
          <button
            type="submit"
            className="save-transaction-button ai-submit-btn"
            disabled={asking || !question.trim()}
          >
            {asking ? 'Analyzing...' : 'Ask AI'}
          </button>
        </form>
      </div>

      {/* Personalized Explainable Recommendations */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h2>Personalized Recommendations</h2>
            <p>
              Rule-based, explainable suggestions computed strictly from your recorded data (informational only—not licensed financial advice).
            </p>
          </div>
          {onRefreshInsights && (
            <button
              type="button"
              className="notification-action-btn"
              onClick={onRefreshInsights}
              disabled={loading}
            >
              {loading ? 'Refreshing...' : 'Refresh'}
            </button>
          )}
        </div>

        {dismissError && (
          <p className="form-error" role="alert">
            {dismissError}
          </p>
        )}

        {loadError ? (
          <div className="empty-state">
            <p className="form-error" role="alert">
              {loadError}
            </p>
            {onRefreshInsights && (
              <button
                type="button"
                className="notification-action-btn"
                onClick={onRefreshInsights}
              >
                Retry
              </button>
            )}
          </div>
        ) : loading ? (
          <p className="muted-text" role="status">
            Loading personalized recommendations...
          </p>
        ) : recommendations.length === 0 ? (
          <p className="muted-text">All current recommendations have been reviewed or dismissed.</p>
        ) : (
          <div className="budget-cards-grid">
            {recommendations.map((rec) => (
              <article className="budget-card" key={rec.id}>
                <div className="budget-card-header">
                  <div>
                    <h3>{rec.title}</h3>
                    <span className="budget-card-subtitle">{rec.category}</span>
                  </div>
                  <button
                    type="button"
                    className="notification-action-btn dismiss"
                    aria-label={`Dismiss recommendation: ${rec.title}`}
                    disabled={dismissingId === rec.id}
                    onClick={() => handleDismissRecommendation(rec.id)}
                  >
                    {dismissingId === rec.id ? 'Dismissing...' : 'Dismiss'}
                  </button>
                </div>
                <p className="notification-message">{rec.message}</p>
                <div className="forecast-assumptions">
                  <small>Why this appears: {rec.whyThisAppears}</small>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {/* Spending Pattern & Unusual Change Analysis */}
      {patterns && (
        <div className="panel budgets-main-panel">
          <div className="panel-heading">
            <div>
              <h2>Spending Pattern Analysis</h2>
              <p>{patterns.sufficiencyNote}</p>
            </div>
            <span className="period-label">Statistical Estimate</span>
          </div>

          {!patterns.hasSufficientData ? (
            <p className="muted-text">
              Continue recording expenses so PaisaPath can evaluate spending patterns responsibly without guessing.
            </p>
          ) : patterns.unusualTransactions.length === 0 &&
            patterns.categorySpikes.length === 0 ? (
            <p className="muted-text">
              No unusual spending spikes or outlier transactions were detected in your recent records.
            </p>
          ) : (
            <div className="budget-cards-grid">
              {patterns.categorySpikes.map((spike) => (
                <article className="budget-card" key={`spike-${spike.category}`}>
                  <div className="budget-card-header">
                    <h4>{spike.category} Trend Shift</h4>
                    <span className="recurring-status-badge status-paused">
                      +{spike.percentChange}%
                    </span>
                  </div>
                  <p className="notification-message">{spike.explanation}</p>
                </article>
              ))}

              {patterns.unusualTransactions.map((tx) => (
                <article className="budget-card" key={`unusual-${tx.transactionId}`}>
                  <div className="budget-card-header">
                    <div>
                      <h4>{tx.name}</h4>
                      <span className="budget-card-subtitle">
                        {tx.category} · {formatDisplayDate(tx.date) || tx.date}
                      </span>
                    </div>
                    <strong className="amount-expense">
                      Rs. {formatAmount(tx.amount)}
                    </strong>
                  </div>
                  <p className="notification-message">{tx.explanation}</p>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export default PaisaPathAI
