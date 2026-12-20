import Transaction from '../models/Transaction.js';
import Budget from '../models/Budget.js';
import SavingsGoal from '../models/SavingsGoal.js';
import BillSubscription from '../models/BillSubscription.js';
import DebtAccount from '../models/DebtAccount.js';
import NetWorthItem from '../models/NetWorthItem.js';
import RecurringTransaction from '../models/RecurringTransaction.js';
import UserPreference from '../models/UserPreference.js';
import {
  analyzeSpendingPatterns,
  answerFinancialQuery,
  buildPersonalizedRecommendations,
} from '../services/aiAssistantService.js';
import { isPlainObject, parseRequiredString } from '../utils/validation.js';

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
    Transaction.find({ user: userId }),
    Budget.find({ user: userId }),
    SavingsGoal.find({ user: userId }),
    BillSubscription.find({ user: userId }),
    DebtAccount.find({ user: userId }),
    NetWorthItem.find({ user: userId }),
    RecurringTransaction.find({ user: userId }),
    UserPreference.findOne({ user: userId }),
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

    const context = await fetchUserFinancialContext(req.user._id);
    const result = answerFinancialQuery({
      question: parsedQuestion.value,
      ...context,
    });

    const hasExternalKey = Boolean(
      process.env.AI_API_KEY && process.env.AI_API_KEY.trim()
    );

    return res.status(200).json({
      success: true,
      data: {
        question: parsedQuestion.value,
        ...result,
        providerMode: hasExternalKey
          ? 'grounded_hybrid_ready'
          : 'grounded_local_engine',
        safetyDisclosure:
          'Answers are computed strictly from your authenticated PaisaPath data and are for informational purposes only.',
      },
    });
  } catch (error) {
    console.error('AI QUERY ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to process your financial question.',
    });
  }
};

// GET /api/ai/insights
export const getAiInsights = async (req, res) => {
  try {
    const context = await fetchUserFinancialContext(req.user._id);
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
        aiConfigurationNote: process.env.AI_API_KEY
          ? 'Server-side AI key detected; financial calculations remain grounded in verified database records.'
          : 'Running in verified deterministic server-side mode (no external AI API key required; optional AI_API_KEY documented in server/.env.example).',
      },
    });
  } catch (error) {
    console.error('AI INSIGHTS ERROR:', error.message);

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

    const existing = await UserPreference.findOne({ user: req.user._id });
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

    const updatedSet = Array.from(
      new Set([...currentList, parsedRecId.value])
    ).slice(-MAX_DISMISSED_RECOMMENDATIONS);

    await UserPreference.findOneAndUpdate(
      { user: req.user._id },
      {
        $set: {
          user: req.user._id,
          dismissedRecommendationIds: updatedSet,
        },
      },
      { upsert: true, new: true }
    );

    return res.status(200).json({
      success: true,
      message: 'Recommendation dismissed.',
      dismissedCount: updatedSet.length,
    });
  } catch (error) {
    console.error('DISMISS RECOMMENDATION ERROR:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Failed to dismiss recommendation.',
    });
  }
};
