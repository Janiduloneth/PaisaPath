
const API_URL = (
  import.meta.env.VITE_API_URL || 'http://localhost:5001'
).replace(/\/+$/, '');

// ======================================
// AUTHENTICATION
// ======================================

export const createIdempotencyKey = (prefix = 'req') =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? `${prefix}_${crypto.randomUUID()}`
    : `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

export const COOKIE_SESSION_MARKER = 'cookie-session';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const readCookieValue = (cookieName) => {
  if (typeof document === 'undefined' || typeof document.cookie !== 'string') {
    return null;
  }
  const pairs = document.cookie.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === cookieName) {
      try {
        return decodeURIComponent(pair.slice(eqIdx + 1).trim());
      } catch {
        return pair.slice(eqIdx + 1).trim();
      }
    }
  }
  return null;
};

export const getCsrfToken = () => {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const stored = sessionStorage.getItem('paisaPathCsrfToken');
      if (stored) return stored;
    }
  } catch {
    // Ignore storage access errors in restricted environments
  }
  return readCookieValue('paisapath_csrf');
};

const saveCsrfToken = (csrfToken) => {
  if (!csrfToken) return;
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem('paisaPathCsrfToken', csrfToken);
    }
  } catch {
    // Ignore storage access errors
  }
};

const getExplicitBearerToken = () => {
  const stored = localStorage.getItem('paisaPathToken');
  return stored && stored !== COOKIE_SESSION_MARKER ? stored : null;
};

// Get saved authentication token or active HttpOnly cookie session marker
export const getToken = () => {
  const explicitToken = getExplicitBearerToken();
  if (explicitToken) return explicitToken;
  return localStorage.getItem('paisaPathSession') === 'cookie'
    ? COOKIE_SESSION_MARKER
    : null;
};

// Persist session state: HttpOnly cookie mode never writes raw JWTs into Web Storage
const persistAuthSession = (data) => {
  if (data?.csrfToken) {
    saveCsrfToken(data.csrfToken);
  }
  if (data?.cookieSession) {
    localStorage.removeItem('paisaPathToken');
    localStorage.setItem('paisaPathSession', 'cookie');
  } else if (data?.token) {
    localStorage.setItem('paisaPathToken', data.token);
  }
  if (data?.user) {
    localStorage.setItem('paisaPathUser', JSON.stringify(data.user));
  }
};

const clearLocalSession = () => {
  localStorage.removeItem('paisaPathToken');
  localStorage.removeItem('paisaPathSession');
  localStorage.removeItem('paisaPathUser');
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem('paisaPathCsrfToken');
    }
  } catch {
    // Ignore storage errors
  }
};

// Remove local session state and clear server HttpOnly session cookies best-effort
export const logout = ({ notifyServer = true } = {}) => {
  const csrfToken = getCsrfToken();
  const hadSession = Boolean(getToken());
  clearLocalSession();

  if (notifyServer && hadSession && typeof fetch === 'function') {
    const headers = csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
    Promise.resolve(
      fetch(`${API_URL}/api/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers,
      })
    ).catch(() => {});
  }
};

// Get logged-in user
export const getCurrentUser = () => {
  const user = localStorage.getItem('paisaPathUser');

  try {
    return user ? JSON.parse(user) : null;
  } catch {
    return null;
  }
};

// ======================================
// COMMON API REQUEST
// ======================================

const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

const apiRequest = async (endpoint, options = {}) => {
  const explicitBearerToken = getExplicitBearerToken();
  const activeSession = getToken();
  const {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    signal: externalSignal,
    ...fetchOptions
  } = options;

  const method = String(fetchOptions.method || 'GET').toUpperCase();
  const csrfToken = !SAFE_METHODS.has(method) ? getCsrfToken() : null;

  const headers = {
    ...(fetchOptions.body ? { 'Content-Type': 'application/json' } : {}),
    ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    ...fetchOptions.headers,
  };

  if (explicitBearerToken) {
    headers.Authorization = `Bearer ${explicitBearerToken}`;
  }

  const controller = new AbortController();
  let timedOut = false;
  const timerId =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let response;

  try {
    response = await fetch(`${API_URL}${endpoint}`, {
      ...fetchOptions,
      credentials: fetchOptions.credentials || 'include',
      headers,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('The request timed out. Please try again.', { cause: err });
    }
    if (err?.name === 'AbortError') {
      throw new Error('The request was cancelled.', { cause: err });
    }
    throw new Error(
      'Unable to connect to the server. Please check your connection.',
      { cause: err }
    );
  } finally {
    if (timerId !== null) clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  const responseCsrf = response.headers?.get?.('X-CSRF-Token');
  if (responseCsrf) {
    saveCsrfToken(responseCsrf);
  }

  // Handle HTTP 401 carefully before normal response parsing:
  // - Never clear session on public auth endpoints (/api/auth/login, /api/auth/register)
  // - Preserve the active session for structured validation errors like INVALID_CURRENT_PASSWORD
  // - Revoke local session state on genuine expired/revoked tokens AND non-JSON gateway 401s
  const isPublicAuthEndpoint =
    endpoint === '/api/auth/login' || endpoint === '/api/auth/register';

  if (response.status === 401 && activeSession && !isPublicAuthEndpoint) {
    let errorData = null;
    try {
      errorData = await response.json();
    } catch {
      // Non-JSON 401 response (e.g. gateway/proxy HTML) still triggers session revocation below
    }

    if (errorData?.code === 'INVALID_CURRENT_PASSWORD') {
      const err = new Error(errorData.message || 'Current password is incorrect.');
      err.status = 401;
      err.code = errorData.code;
      throw err;
    }

    clearLocalSession();
    window.dispatchEvent(new Event('paisaPath:unauthorized'));

    const err = new Error('Your session has expired. Please log in again.');
    err.status = 401;
    throw err;
  }

  if (response.status === 204) {
    return { success: true };
  }

  let data;

  try {
    data = await response.json();
  } catch {
    const err = new Error(
      response.ok
        ? 'The server returned an invalid response.'
        : `Server request failed (HTTP ${response.status}).`
    );
    err.status = response.status;
    err.retryAfter = response.headers?.get?.('Retry-After') || null;
    throw err;
  }

  if (!response.ok || data.success === false) {
    const err = new Error(data.message || 'Something went wrong.');
    err.status = response.status;
    err.code = data.code || null;
    err.duplicate = Boolean(data.duplicate);
    err.retryAfter = response.headers?.get?.('Retry-After') || null;
    throw err;
  }

  return data;
};

// ======================================
// REGISTER USER
// ======================================

export const registerUser = async (userData) => {
  const data = await apiRequest('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(userData),
  });

  persistAuthSession(data);

  return data;
};

// ======================================
// LOGIN USER
// ======================================

export const loginUser = async (credentials) => {
  const data = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(credentials),
  });

  persistAuthSession(data);

  return data;
};

// Change Password (authenticated)
export const changeUserPassword = async ({ currentPassword, newPassword }) => {
  const data = await apiRequest('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword }),
  });

  persistAuthSession(data);

  return data;
};

// Inspect active session & synchronize CSRF token
export const fetchCurrentSession = async () => {
  const data = await apiRequest('/api/auth/session');
  if (data?.csrfToken) {
    saveCsrfToken(data.csrfToken);
  }
  return data;
};

// Rotate / Refresh active session cookie & CSRF token
export const refreshSession = async () => {
  const data = await apiRequest('/api/auth/refresh', {
    method: 'POST',
  });
  persistAuthSession(data);
  return data;
};

// Sign Out All Devices (authenticated)
export const logoutAllDevices = async () => {
  const data = await apiRequest('/api/auth/logout-all', {
    method: 'POST',
  });
  clearLocalSession();
  return data;
};

// ======================================
// SERVER CONNECTION
// ======================================

export const checkServer = async () => {
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(`${API_URL}/`, { signal: controller.signal });

    if (!response.ok) {
      throw new Error('Server connection failed.');
    }

    return await response.json();
  } catch (error) {
    console.error('API Connection Error:', error);
    return null;
  } finally {
    clearTimeout(timerId);
  }
};

// ======================================
// TRANSACTIONS API
// ======================================

// Get All Transactions
export const getTransactions = async () => {
  const data = await apiRequest('/api/transactions');

  return Array.isArray(data.data) ? data.data : [];
};

// Add Transaction
export const addTransaction = async (transaction) => {
  const data = await apiRequest('/api/transactions', {
    method: 'POST',
    body: JSON.stringify(transaction),
  });

  return data.data;
};

// Update Transaction
export const updateTransaction = async (id, transaction) => {
  const data = await apiRequest(`/api/transactions/${id}`, {
    method: 'PUT',
    body: JSON.stringify(transaction),
  });

  return data.data;
};

// Delete Transaction
export const deleteTransaction = async (id) => {
  return await apiRequest(`/api/transactions/${id}`, {
    method: 'DELETE',
  });
};

// ======================================
// SAVINGS GOALS API
// ======================================

// Get All Savings Goals
export const getSavingsGoals = async () => {
  const data = await apiRequest('/api/savings-goals');

  if (Array.isArray(data.data)) return data.data;
  if (Array.isArray(data.goals)) return data.goals;

  return [];
};

// Add Savings Goal
export const addSavingsGoal = async (goal) => {
  const data = await apiRequest('/api/savings-goals', {
    method: 'POST',
    body: JSON.stringify(goal),
  });

  return data.data || data.goal;
};

// Get Single Savings Goal
export const getSavingsGoalById = async (id) => {
  const data = await apiRequest(`/api/savings-goals/${encodeURIComponent(id)}`);

  return data.data || data.goal;
};

// Update Savings Goal
export const updateSavingsGoal = async (id, goal) => {
  const data = await apiRequest(`/api/savings-goals/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify(goal),
  });

  return data.data || data.goal;
};

// Atomic Add Money Deposit to Savings Goal
export const addMoneyToSavingsGoal = async (id, amount) => {
  const data = await apiRequest(
    `/api/savings-goals/${encodeURIComponent(id)}/add-money`,
    {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }
  );

  return data.data || data.goal;
};

// Delete Savings Goal
export const deleteSavingsGoal = async (id) => {
  return await apiRequest(`/api/savings-goals/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
};

// ======================================
// BUDGETS API
// ======================================

// Get All Budgets (optional period: 'monthly' | 'weekly')
export const getBudgets = async (period = '') => {
  const query = period ? `?period=${encodeURIComponent(period)}` : '';
  const data = await apiRequest(`/api/budgets${query}`);

  return Array.isArray(data.data) ? data.data : [];
};

// Create Budget
export const addBudget = async (budget) => {
  const data = await apiRequest('/api/budgets', {
    method: 'POST',
    body: JSON.stringify(budget),
  });

  return data.data;
};

// Update Budget
export const updateBudget = async (id, budget) => {
  const data = await apiRequest(`/api/budgets/${id}`, {
    method: 'PUT',
    body: JSON.stringify(budget),
  });

  return data.data;
};

// Delete Budget
export const deleteBudget = async (id) => {
  return await apiRequest(`/api/budgets/${id}`, {
    method: 'DELETE',
  });
};

// ======================================
// NOTIFICATIONS (BUDGET ALERTS) API
// ======================================

// Get Active Notifications (optional filter: 'all' | 'unread')
export const getNotifications = async (filter = 'all') => {
  const query =
    filter && filter !== 'all'
      ? `?filter=${encodeURIComponent(filter)}`
      : '';
  const data = await apiRequest(`/api/notifications${query}`);

  return {
    notifications: Array.isArray(data.data) ? data.data : [],
    unreadCount: Number(data.unreadCount) || 0,
  };
};

// Refresh Budget Alerts
export const refreshNotifications = async () => {
  const data = await apiRequest('/api/notifications/refresh', {
    method: 'POST',
  });

  return {
    notifications: Array.isArray(data.data) ? data.data : [],
    unreadCount: Number(data.unreadCount) || 0,
  };
};

// Mark Single Notification Read / Unread
export const markNotificationRead = async (id, isRead = true) => {
  const data = await apiRequest(`/api/notifications/${id}/read`, {
    method: 'PATCH',
    body: JSON.stringify({ isRead }),
  });

  return data.data;
};

// Mark All Notifications Read
export const markAllNotificationsRead = async () => {
  return await apiRequest('/api/notifications/read-all', {
    method: 'PATCH',
  });
};

// Dismiss Single Notification
export const dismissNotification = async (id) => {
  return await apiRequest(`/api/notifications/${id}/dismiss`, {
    method: 'PATCH',
  });
};

// Dismiss All Notifications
export const dismissAllNotifications = async () => {
  return await apiRequest('/api/notifications/dismiss-all', {
    method: 'PATCH',
  });
};

// ======================================
// RECURRING TRANSACTIONS API
// ======================================

// Get All Recurring Transactions
export const getRecurringTransactions = async () => {
  const data = await apiRequest('/api/recurring-transactions');

  return {
    rules: Array.isArray(data.data) ? data.data : [],
    summary: data.summary || null,
    generatedCount: Number(data.generatedCount) || 0,
  };
};

// Create Recurring Transaction
export const addRecurringTransaction = async (rule) => {
  return await apiRequest('/api/recurring-transactions', {
    method: 'POST',
    body: JSON.stringify(rule),
  });
};

// Update Recurring Transaction
export const updateRecurringTransaction = async (id, rule) => {
  const data = await apiRequest(`/api/recurring-transactions/${id}`, {
    method: 'PUT',
    body: JSON.stringify(rule),
  });

  return data.data;
};

// Pause Recurring Transaction
export const pauseRecurringTransaction = async (id) => {
  const data = await apiRequest(`/api/recurring-transactions/${id}/pause`, {
    method: 'PATCH',
  });

  return data.data;
};

// Resume Recurring Transaction
export const resumeRecurringTransaction = async (id) => {
  return await apiRequest(`/api/recurring-transactions/${id}/resume`, {
    method: 'PATCH',
  });
};

// Cancel Recurring Transaction
export const cancelRecurringTransaction = async (id) => {
  const data = await apiRequest(`/api/recurring-transactions/${id}/cancel`, {
    method: 'PATCH',
  });

  return data.data;
};

// Delete Recurring Transaction
export const deleteRecurringTransaction = async (id) => {
  return await apiRequest(`/api/recurring-transactions/${id}`, {
    method: 'DELETE',
  });
};

// Process Due Recurring Transactions Now
export const processRecurringTransactions = async () => {
  return await apiRequest('/api/recurring-transactions/process', {
    method: 'POST',
  });
};

// ======================================
// BILLS & SUBSCRIPTIONS API
// ======================================

export const getBills = async () => {
  const data = await apiRequest('/api/bills');

  return {
    bills: Array.isArray(data.data) ? data.data : [],
    summary: data.summary || null,
  };
};

export const addBill = async (bill) => {
  const data = await apiRequest('/api/bills', {
    method: 'POST',
    body: JSON.stringify(bill),
  });

  return data.data;
};

export const updateBill = async (id, bill) => {
  const data = await apiRequest(`/api/bills/${id}`, {
    method: 'PUT',
    body: JSON.stringify(bill),
  });

  return data.data;
};

export const payBill = async (id, recordTransaction = true, options = {}) => {
  const payload = { recordTransaction };
  const headers = {};
  if (options?.expectedDueDate) {
    payload.expectedDueDate = options.expectedDueDate;
  }
  if (options?.idempotencyKey && recordTransaction !== false) {
    payload.idempotencyKey = options.idempotencyKey;
    headers['Idempotency-Key'] = options.idempotencyKey;
  }
  return await apiRequest(`/api/bills/${id}/pay`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload),
  });
};

export const markBillUnpaid = async (id) => {
  return await apiRequest(`/api/bills/${id}/unpaid`, {
    method: 'PATCH',
  });
};

export const deleteBill = async (id) => {
  return await apiRequest(`/api/bills/${id}`, {
    method: 'DELETE',
  });
};

// ======================================
// PHASE 3: SAVINGS PLANS & INTELLIGENCE API
// ======================================

export const getSavingsPlans = async () => {
  const data = await apiRequest('/api/savings-plans');

  return {
    plans: Array.isArray(data.data) ? data.data : [],
    summary: data.summary || null,
  };
};

export const addSavingsPlan = async (plan) => {
  const data = await apiRequest('/api/savings-plans', {
    method: 'POST',
    body: JSON.stringify(plan),
  });

  return data.data;
};

export const updateSavingsPlan = async (id, plan) => {
  const data = await apiRequest(`/api/savings-plans/${id}`, {
    method: 'PUT',
    body: JSON.stringify(plan),
  });

  return data.data;
};

export const pauseSavingsPlan = async (id) => {
  const data = await apiRequest(`/api/savings-plans/${id}/pause`, {
    method: 'PATCH',
  });

  return data.data;
};

export const resumeSavingsPlan = async (id) => {
  const data = await apiRequest(`/api/savings-plans/${id}/resume`, {
    method: 'PATCH',
  });

  return data.data;
};

export const recordSavingsPlanContribution = async (
  id,
  { amount, recordTransaction = true, idempotencyKey } = {}
) => {
  const headers = {};
  const payload = {
    ...(amount !== undefined ? { amount } : {}),
    recordTransaction,
  };
  if (idempotencyKey && recordTransaction !== false) {
    payload.idempotencyKey = idempotencyKey;
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return await apiRequest(`/api/savings-plans/${id}/record-contribution`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
};

export const deleteSavingsPlan = async (id) => {
  return await apiRequest(`/api/savings-plans/${id}`, {
    method: 'DELETE',
  });
};

export const getSavingsIntelligence = async () => {
  const data = await apiRequest('/api/savings-intelligence');
  return data.data || null;
};

// ======================================
// PHASE 4: NET WORTH, DEBT & FINANCIAL INTELLIGENCE API
// ======================================

export const getNetWorthOverview = async () => {
  return await apiRequest('/api/net-worth');
};

export const addNetWorthItem = async (item) => {
  return await apiRequest('/api/net-worth/items', {
    method: 'POST',
    body: JSON.stringify(item),
  });
};

export const updateNetWorthItem = async (id, item) => {
  return await apiRequest(`/api/net-worth/items/${id}`, {
    method: 'PUT',
    body: JSON.stringify(item),
  });
};

export const deleteNetWorthItem = async (id) => {
  return await apiRequest(`/api/net-worth/items/${id}`, {
    method: 'DELETE',
  });
};

export const getDebtAccounts = async () => {
  return await apiRequest('/api/debts');
};

export const addDebtAccount = async (debt) => {
  return await apiRequest('/api/debts', {
    method: 'POST',
    body: JSON.stringify(debt),
  });
};

export const updateDebtAccount = async (id, debt) => {
  return await apiRequest(`/api/debts/${id}`, {
    method: 'PUT',
    body: JSON.stringify(debt),
  });
};

export const recordDebtPayment = async (
  id,
  { amount, recordTransaction = true, idempotencyKey }
) => {
  const headers = {};
  const payload = { amount, recordTransaction };
  if (idempotencyKey && recordTransaction !== false) {
    payload.idempotencyKey = idempotencyKey;
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return await apiRequest(`/api/debts/${id}/payment`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify(payload),
  });
};

export const deleteDebtAccount = async (id) => {
  return await apiRequest(`/api/debts/${id}`, {
    method: 'DELETE',
  });
};

export const getFinancialIntelligence = async () => {
  const data = await apiRequest('/api/financial-intelligence');
  return data.data || null;
};

// ======================================
// PHASE 5: PAISAPATH AI API
// ======================================

export const askPaisaPathAI = async (question) => {
  const data = await apiRequest('/api/ai/query', {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
  return data.data;
};

export const getAiInsights = async () => {
  const data = await apiRequest('/api/ai/insights');
  return data.data || null;
};

export const dismissAiRecommendation = async (recId) => {
  return await apiRequest(
    `/api/ai/recommendations/${encodeURIComponent(recId)}/dismiss`,
    { method: 'POST' }
  );
};

// ======================================
// PHASE 6: USER PREFERENCES API
// ======================================

export const getUserPreferences = async () => {
  const data = await apiRequest('/api/preferences');
  return data.data || null;
};

export const updateUserPreferences = async (preferences) => {
  const data = await apiRequest('/api/preferences', {
    method: 'PUT',
    body: JSON.stringify(preferences),
  });
  return data.data || null;
};

// ======================================
// PHASE 7: ACCOUNTS & INVESTMENTS API
// ======================================

export const getAccounts = async () => {
  return await apiRequest('/api/accounts');
};

export const addAccount = async (account) => {
  return await apiRequest('/api/accounts', {
    method: 'POST',
    body: JSON.stringify(account),
  });
};

export const updateAccount = async (id, account) => {
  return await apiRequest(`/api/accounts/${id}`, {
    method: 'PUT',
    body: JSON.stringify(account),
  });
};

export const transferAccounts = async (transfer) => {
  const headers = {};
  if (transfer?.idempotencyKey) {
    headers['Idempotency-Key'] = transfer.idempotencyKey;
  }
  return await apiRequest('/api/accounts/transfer', {
    method: 'POST',
    headers,
    body: JSON.stringify(transfer),
  });
};

export const deleteAccount = async (id) => {
  return await apiRequest(`/api/accounts/${id}`, {
    method: 'DELETE',
  });
};

export const getPortfolio = async () => {
  return await apiRequest('/api/investments');
};

export const addHolding = async (holding) => {
  return await apiRequest('/api/investments', {
    method: 'POST',
    body: JSON.stringify(holding),
  });
};

export const updateHolding = async (id, holding) => {
  return await apiRequest(`/api/investments/${id}`, {
    method: 'PUT',
    body: JSON.stringify(holding),
  });
};

export const deleteHolding = async (id) => {
  return await apiRequest(`/api/investments/${id}`, {
    method: 'DELETE',
  });
};
