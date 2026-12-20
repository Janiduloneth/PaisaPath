import { useRef, useState } from 'react'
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
  onRefreshInsights,
}) {
  const [question, setQuestion] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState('')
  const msgCounterRef = useRef(1)
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hello! I am PaisaPath AI. Ask me anything about your recorded spending, budgets, bills, savings goals, debt, or net worth. Every answer is grounded strictly in your own account records.',
      uncertaintyNote:
        'Informational guidance only—PaisaPath AI never invents data or executes financial transfers automatically.',
    },
  ])

  const recommendations = insights?.recommendations || []
  const patterns = insights?.spendingPatterns || null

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
          uncertaintyNote: response.uncertaintyNote,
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
    try {
      await dismissAiRecommendation(recId)
      if (onRefreshInsights) await onRefreshInsights()
    } catch (error) {
      alert(error.message || 'Failed to dismiss recommendation.')
    }
  }

  return (
    <section className="budgets-page">
      {/* Conversational Assistant Panel */}
      <div className="panel budgets-main-panel">
        <div className="panel-heading">
          <div>
            <h3>✦ PaisaPath AI Financial Assistant</h3>
            <p>
              Ask natural language questions grounded exclusively in your authenticated PaisaPath records.
            </p>
          </div>
          <span className="period-label">Grounded Server-Side AI</span>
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

        <div className="ai-chat-log" aria-live="polite">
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
        </div>

        {askError && <p className="form-error">{askError}</p>}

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
            className="save-transaction-button"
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
            <h3>Personalized Recommendations</h3>
            <p>
              Clear, explainable suggestions based on your real data—dismiss any item anytime.
            </p>
          </div>
        </div>

        {loading ? (
          <p className="muted-text">Loading personalized recommendations...</p>
        ) : recommendations.length === 0 ? (
          <p className="muted-text">All current recommendations have been dismissed.</p>
        ) : (
          <div className="budget-cards-grid">
            {recommendations.map((rec) => (
              <article className="budget-card" key={rec.id}>
                <div className="budget-card-header">
                  <div>
                    <h4>{rec.title}</h4>
                    <span className="budget-card-subtitle">{rec.category}</span>
                  </div>
                  <button
                    type="button"
                    className="notification-action-btn dismiss"
                    onClick={() => handleDismissRecommendation(rec.id)}
                  >
                    Dismiss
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
              <h3>Spending Pattern Analysis</h3>
              <p>{patterns.sufficiencyNote}</p>
            </div>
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
