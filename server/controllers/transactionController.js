
import mongoose from 'mongoose';
import Transaction from '../models/Transaction.js';

// Create Transaction
export const createTransaction = async (req, res) => {
  try {
    const {
      name,
      amount,
      category,
      type,
      date,
      description,
    } = req.body;

    const transaction = await Transaction.create({
      user: req.user._id,
      name,
      amount,
      category,
      type,
      date,
      description,
    });

    return res.status(201).json({
      success: true,
      message: 'Transaction created successfully',
      data: transaction,
    });
  } catch (error) {
    console.error('CREATE TRANSACTION ERROR:', error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

// Get All Transactions
export const getTransactions = async (req, res) => {
  try {
    const transactions = await Transaction.find({
      user: req.user._id,
    }).sort({
      date: -1,
    });

    return res.status(200).json({
      success: true,
      count: transactions.length,
      data: transactions,
    });
  } catch (error) {
    console.error('GET TRANSACTIONS ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve transactions.',
    });
  }
};

// Get Single Transaction
export const getTransactionById = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
      });
    }

    const transaction = await Transaction.findOne({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    return res.status(200).json({
      success: true,
      data: transaction,
    });
  } catch (error) {
    console.error('GET SINGLE TRANSACTION ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to retrieve transaction.',
    });
  }
};

// Update Transaction
export const updateTransaction = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
      });
    }

    const {
      name,
      amount,
      category,
      type,
      date,
      description,
    } = req.body;

    const transaction = await Transaction.findOneAndUpdate(
      {
        _id: req.params.id,
        user: req.user._id,
      },
      {
        name,
        amount,
        category,
        type,
        date,
        description,
      },
      {
        new: true,
        runValidators: true,
      }
    );

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Transaction updated successfully',
      data: transaction,
    });
  } catch (error) {
    console.error('UPDATE TRANSACTION ERROR:', error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

// Delete Transaction
export const deleteTransaction = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid transaction ID.',
      });
    }

    const transaction = await Transaction.findOneAndDelete({
      _id: req.params.id,
      user: req.user._id,
    });

    if (!transaction) {
      return res.status(404).json({
        success: false,
        message: 'Transaction not found.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Transaction deleted successfully',
    });
  } catch (error) {
    console.error('DELETE TRANSACTION ERROR:', error);

    return res.status(500).json({
      success: false,
      message: 'Failed to delete transaction.',
    });
  }
};
