
const API_URL = "http://localhost:5001";

// Check API Server
export const checkServer = async () => {
  try {
    const response = await fetch(`${API_URL}/`);

    if (!response.ok) {
      throw new Error("Server connection failed");
    }

    return await response.json();
  } catch (error) {
    console.error("API Connection Error:", error);
    return null;
  }
};

// Get All Transactions
export const getTransactions = async () => {
  try {
    const response = await fetch(
      `${API_URL}/api/transactions`
    );

    if (!response.ok) {
      throw new Error("Failed to fetch transactions");
    }

    const data = await response.json();

    return data.success ? data.data : [];
  } catch (error) {
    console.error("Transaction Fetch Error:", error);
    return [];
  }
};


export const addTransaction = async (transaction) => {
  try {
    const response = await fetch(`${API_URL}/api/transactions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(transaction),
    })

    const data = await response.json()

    if (!response.ok || !data.success) {
      throw new Error(data.message || 'Failed to add transaction')
    }

    return data.data
  } catch (error) {
    console.error('Add Transaction Error:', error)
    throw error
  }
}
// Update Transaction
export const updateTransaction = async (id, transaction) => {
  try {
    const response = await fetch(`${API_URL}/api/transactions/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(transaction),
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.message || 'Failed to update transaction');
    }

    return data.data;
  } catch (error) {
    console.error('Update Transaction Error:', error);
    throw error;
  }
};
export const deleteTransaction = async (id) => {
  try {
    const response = await fetch(`${API_URL}/api/transactions/${id}`, {
      method: 'DELETE',
    });

    const data = await response.json();

    if (!response.ok || !data.success) {
      throw new Error(data.message || 'Failed to delete transaction');
    }

    return data;
  } catch (error) {
    console.error('Delete Transaction Error:', error);
    throw error;
  }
};


// ===============================
// SAVINGS GOALS API
// ===============================

// Get All Savings Goals
export const getSavingsGoals = async () => {
  try {
    const response = await fetch(`${API_URL}/api/savings-goals`);

    if (!response.ok) {
      throw new Error('Failed to fetch savings goals');
    }

    return await response.json();
  } catch (error) {
    console.error('Savings Goals Fetch Error:', error);
    return [];
  }
};

// Add Savings Goal
export const addSavingsGoal = async (goal) => {
  try {
    const response = await fetch(`${API_URL}/api/savings-goals`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(goal),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'Failed to add savings goal');
    }

    return data.goal;
  } catch (error) {
    console.error('Add Savings Goal Error:', error);
    throw error;
  }
};

// Get Single Savings Goal
export const getSavingsGoalById = async (id) => {
  try {
    const response = await fetch(`${API_URL}/api/savings-goals/${id}`);

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'Failed to fetch savings goal');
    }

    return data;
  } catch (error) {
    console.error('Get Savings Goal Error:', error);
    throw error;
  }
};

// Update Savings Goal
export const updateSavingsGoal = async (id, goal) => {
  try {
    const response = await fetch(`${API_URL}/api/savings-goals/${id}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(goal),
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'Failed to update savings goal');
    }

    return data.goal;
  } catch (error) {
    console.error('Update Savings Goal Error:', error);
    throw error;
  }
};

// Delete Savings Goal
export const deleteSavingsGoal = async (id) => {
  try {
    const response = await fetch(`${API_URL}/api/savings-goals/${id}`, {
      method: 'DELETE',
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.message || 'Failed to delete savings goal');
    }

    return data;
  } catch (error) {
    console.error('Delete Savings Goal Error:', error);
    throw error;
  }
};
