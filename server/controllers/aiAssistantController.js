import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import SavingsGoal from '../models/SavingsGoal.js';
import BillSubscription from '../models/BillSubscription.js';
import DebtAccount from '../models/DebtAccount.js';
import NetWorthItem from '../models/NetWorthItem.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import UserPreference from '../models/UserPreference.js';
import {
  SAFETY_REFUSAL_RESULT,
  analyzeSpendingPatterns,
  answerFinancialQuery,
  buildPersonalizedRecommendations,
  isSafetyRefusalQuestion,
} from '../services/aiAssistantService.js';
import { isPlainObject, parseRequiredString } from '../utils/validation.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';

const REC_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

const fetchUserFinancialContext = async (userId) => {
  const [
    transactions,
    budgets,
    goals,
    bills,
    debts,
    netWorthItems,
    recurringRules,
    preferences,
  ] = await Promise.all([
    execLean(
      Transaction.find({ user: userId }),
      '_id name amount category type date'
    ),
    execLean(
      Budget.find({ user: userId }),
      '_id period scope category amount'
    ),
    execLean(
      SavingsGoal.find({ user: userId }),
      '_id name targetAmount savedAmount'
    ),
    execLean(
      BillSubscription.find({ user: userId }),
      '_id amount billingFrequency dueDate status recurringRule'
    ),
    execLean(
      DebtAccount.find({ user: userId }),
      '_id name status principalBalance interestRate minimumPayment'
    ),
    execLean(
      NetWorthItem.find({ user: userId }),
      'itemType value valuationType'
    ),
    execLean(
      RecurringTransaction.find({ user: userId }),
      '_id status type amount frequency'
    ),
    execLean(
      UserPreference.findOne({ user: userId }),
      'dismissedRecommendationIds'
    ),
  ]);

  return {
    transactions: Array.isArray(transactions) ? transactions : [],
    budgets: Array.isArray(budgets) ? budgets : [],
    goals: Array.isArray(goals) ? goals : [],
    bills: Array.isArray(bills) ? bills : [],
    debts: Array.isArray(debts) ? debts : [],
    netWorthItems: Array.isArray(netWorthItems) ? netWorthItems : [],
    recurringRules: Array.isArray(recurringRules) ? recurringRules : [],
    preferences: preferences || null,
  };
};

// Insights only uses transactions, budgets, goals, bills, debts, and preferences
// (never NetWorthItem or RecurringTransaction).
const fetchAiInsightsContext = async (userId) => {
  const [transactions, budgets, goals, bills, debts, preferences] =
    await Promise.all([
      execLean(
        Transaction.find({ user: userId }),
        '_id name amount category type date'
      ),
      execLean(
        Budget.find({ user: userId }),
        '_id period scope category amount'
      ),
      execLean(
        SavingsGoal.find({ user: userId }),
        '_id name targetAmount savedAmount'
      ),
      execLean(
        BillSubscription.find({ user: userId }),
        '_id amount billingFrequency dueDate status'
      ),
      execLean(
        DebtAccount.find({ user: userId }),
        '_id name status principalBalance interestRate'
      ),
      execLean(
        UserPreference.findOne({ user: userId }),
        'dismissedRecommendationIds'
      ),
    ]);

  return {
    transactions: Array.isArray(transactions) ? transactions : [],
    budgets: Array.isArray(budgets) ? budgets : [],
    goals: Array.isArray(goals) ? goals : [],
    bills: Array.isArray(bills) ? bills : [],
    debts: Array.isArray(debts) ? debts : [],
    preferences: preferences || null,
  };
};

// POST /api/ai/query
export const queryAiAssistant = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const parsedQuestion = parseRequiredString(req.body.question, 'Question', {
      minLength: 2,
      maxLength: 500,
    });
    if (parsedQuestion.error) {
      return res.status(400).json({
        success: false,
        message: parsedQuestion.error,
      });
    }

    // Check safety refusal BEFORE issuing any database queries
    if (isSafetyRefusalQuestion(parsedQuestion.value)) {
      return res.status(200).json({
        success: true,
        data: {
          question: parsedQuestion.value,
          ...SAFETY_REFUSAL_RESULT,
          supportingMetrics: {},
          providerMode: 'deterministic_local_engine',
          externalLlmActive: false,
          safetyDisclosure:
            'Answers are computed deterministically on the PaisaPath server strictly from your authenticated records (no external LLM calls) and are for informational purposes only.',
        },
      });
    }

    const context = await fetchUserFinancialContext(req.user._id);
    const result = answerFinancialQuery({
      question: parsedQuestion.value,
      ...context,
    });

    return res.status(200).json({
      success: true,
      data: {
        question: parsedQuestion.value,
        ...result,
        providerMode: 'deterministic_local_engine',
        externalLlmActive: false,
        safetyDisclosure:
          'Answers are computed deterministically on the PaisaPath server strictly from your authenticated records (no external LLM calls) and are for informational purposes only.',
      },
    });
  } catch (error) {
    console.error('AI QUERY ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to process your financial question.',
    });
  }
};

// GET /api/ai/insights
export const getAiInsights = async (req, res) => {
  try {
    const context = await fetchAiInsightsContext(req.user._id);
    const dismissedIds = Array.isArray(
      context.preferences?.dismissedRecommendationIds
    )
      ? context.preferences.dismissedRecommendationIds
      : [];

    const recommendations = buildPersonalizedRecommendations({
      ...context,
      dismissedIds,
    });

    const spendingPatterns = analyzeSpendingPatterns(context.transactions);

    return res.status(200).json({
      success: true,
      data: {
        recommendations,
        spendingPatterns,
        dismissedCount: dismissedIds.length,
        providerMode: 'deterministic_local_engine',
        externalLlmActive: false,
        aiConfigurationNote:
          'Running in verified deterministic on-server mode: all insights, recommendations, and pattern checks are computed strictly from your authenticated MongoDB records with zero external LLM calls.',
      },
    });
  } catch (error) {
    console.error('AI INSIGHTS ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to load AI insights.',
    });
  }
};

const MAX_DISMISSED_RECOMMENDATIONS = 200;

// POST /api/ai/recommendations/:recId/dismiss
export const dismissAiRecommendation = async (req, res) => {
  try {
    const parsedRecId = parseRequiredString(
      req.params.recId,
      'Recommendation ID',
      { minLength: 1, maxLength: 120 }
    );
    if (parsedRecId.error) {
      return res.status(400).json({
        success: false,
        message: parsedRecId.error,
      });
    }

    if (!REC_ID_PATTERN.test(parsedRecId.value)) {
      return res.status(400).json({
        success: false,
        message:
          'Recommendation ID may only contain letters, numbers, dots, underscores, colons, and hyphens.',
      });
    }

    let savedPref = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const existing = await execLean(
        UserPreference.findOne({ user: req.user._id }),
        'dismissedRecommendationIds'
      );
      const currentList = Array.isArray(existing?.dismissedRecommendationIds)
        ? existing.dismissedRecommendationIds
        : [];

      if (
        !currentList.includes(parsedRecId.value) &&
        currentList.length >= MAX_DISMISSED_RECOMMENDATIONS
      ) {
        return res.status(400).json({
          success: false,
          message: 'Maximum dismissed recommendation limit reached.',
        });
      }

      try {
        savedPref = await UserPreference.findOneAndUpdate(
          { user: req.user._id },
          {
            $setOnInsert: { user: req.user._id },
            $addToSet: { dismissedRecommendationIds: parsedRecId.value },
          },
          { upsert: true, returnDocument: 'after' }
        );
        break;
      } catch (upsertErr) {
        if (upsertErr?.code === 11000 && attempt < 2) {
          continue;
        }
        throw upsertErr;
      }
    }

    const finalCount = Array.isArray(savedPref?.dismissedRecommendationIds)
      ? savedPref.dismissedRecommendationIds.length
      : 1;

    return res.status(200).json({
      success: true,
      message: 'Recommendation dismissed.',
      dismissedCount: finalCount,
    });
  } catch (error) {
    console.error('DISMISS RECOMMENDATION ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to dismiss recommendation.',
    });
  }
};
