import UserPreference, {
  DEFAULT_DASHBOARD_SECTIONS,
} from '../models/UserPreference.js';
import { SUPPORTED_CURRENCY_CODES } from '../utils/currencyUtils.js';
import { isPlainObject, parseReminderDays } from '../utils/validation.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';

const SUPPORTED_CURRENCIES = SUPPORTED_CURRENCY_CODES;

const VALID_SECTION_IDS = new Set(DEFAULT_DASHBOARD_SECTIONS.map((s) => s.id));

const buildDefaultPreferences = (userId) => ({
  user: userId,
  dismissedRecommendationIds: [],
  notificationPreferences: {
    budgetAlerts: true,
    goalMilestones: true,
    billReminders: true,
    defaultReminderDaysBefore: 3,
  },
  dashboardSections: DEFAULT_DASHBOARD_SECTIONS.map((s) => ({ ...s })),
  preferredCurrency: 'LKR',
});

const mergeWithDefaults = (doc, userId) => {
  const defaults = buildDefaultPreferences(userId);
  if (!doc) return defaults;

  const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
  const savedSections = Array.isArray(plain.dashboardSections)
    ? plain.dashboardSections
    : [];
  const savedMap = new Map(savedSections.map((s) => [s.id, s]));

  // Keep user's saved ordering while ensuring any newly added sections appear
  const mergedSections = [
    ...savedSections.filter((s) => VALID_SECTION_IDS.has(s.id)),
    ...DEFAULT_DASHBOARD_SECTIONS.filter((s) => !savedMap.has(s.id)).map((s) => ({
      ...s,
    })),
  ];

  return {
    ...defaults,
    ...plain,
    notificationPreferences: {
      ...defaults.notificationPreferences,
      ...(plain.notificationPreferences || {}),
    },
    dashboardSections: mergedSections,
    preferredCurrency: plain.preferredCurrency || 'LKR',
  };
};

// GET /api/preferences
export const getUserPreferences = async (req, res) => {
  try {
    const doc = await execLean(UserPreference.findOne({ user: req.user._id }));
    const data = mergeWithDefaults(doc, req.user._id);

    return res.status(200).json({
      success: true,
      data,
    });
  } catch (error) {
    console.error('GET PREFERENCES ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve user preferences.',
    });
  }
};

// PUT /api/preferences
export const updateUserPreferences = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const existingDoc = await UserPreference.findOne({ user: req.user._id });
    const current = mergeWithDefaults(existingDoc, req.user._id);
    const updateFields = {};

    if (req.body.notificationPreferences !== undefined) {
      if (!isPlainObject(req.body.notificationPreferences)) {
        return res.status(400).json({
          success: false,
          message: 'notificationPreferences must be an object.',
        });
      }

      const incoming = req.body.notificationPreferences;
      const nextNotifPrefs = { ...current.notificationPreferences };

      for (const boolKey of ['budgetAlerts', 'goalMilestones', 'billReminders']) {
        if (incoming[boolKey] !== undefined) {
          if (typeof incoming[boolKey] !== 'boolean') {
            return res.status(400).json({
              success: false,
              message: `${boolKey} must be a boolean.`,
            });
          }
          nextNotifPrefs[boolKey] = incoming[boolKey];
        }
      }

      if (incoming.defaultReminderDaysBefore !== undefined) {
        const parsedDays = parseReminderDays(incoming.defaultReminderDaysBefore);
        if (parsedDays.error) {
          return res.status(400).json({
            success: false,
            message: parsedDays.error,
          });
        }
        nextNotifPrefs.defaultReminderDaysBefore = parsedDays.value;
      }

      updateFields.notificationPreferences = nextNotifPrefs;
    }

    if (req.body.dashboardSections !== undefined) {
      if (!Array.isArray(req.body.dashboardSections)) {
        return res.status(400).json({
          success: false,
          message: 'dashboardSections must be an array.',
        });
      }

      const defaultLabelMap = new Map(
        DEFAULT_DASHBOARD_SECTIONS.map((s) => [s.id, s.label])
      );
      const seen = new Set();
      const cleaned = [];

      for (const item of req.body.dashboardSections) {
        if (!isPlainObject(item) || !VALID_SECTION_IDS.has(item.id) || seen.has(item.id)) {
          return res.status(400).json({
            success: false,
            message: 'Invalid dashboard section configuration.',
          });
        }
        seen.add(item.id);
        cleaned.push({
          id: item.id,
          label: defaultLabelMap.get(item.id),
          enabled: Boolean(item.enabled),
        });
      }

      updateFields.dashboardSections = cleaned;
    }

    if (req.body.preferredCurrency !== undefined) {
      const code =
        typeof req.body.preferredCurrency === 'string'
          ? req.body.preferredCurrency.trim().toUpperCase()
          : '';
      if (!SUPPORTED_CURRENCIES.includes(code)) {
        return res.status(400).json({
          success: false,
          message: `Currency must be one of: ${SUPPORTED_CURRENCIES.join(', ')}.`,
        });
      }
      updateFields.preferredCurrency = code;
    }

    if (Object.keys(updateFields).length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No valid preference fields provided.',
      });
    }

    let saved = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        saved = await UserPreference.findOneAndUpdate(
          { user: req.user._id },
          {
            $set: {
              user: req.user._id,
              ...updateFields,
            },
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

    return res.status(200).json({
      success: true,
      message: 'Preferences updated successfully',
      data: mergeWithDefaults(saved, req.user._id),
    });
  } catch (error) {
    console.error('UPDATE PREFERENCES ERROR:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to update user preferences.',
    });
  }
};
