
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { isValidObjectId } from '../utils/validation.js';

// Protect Routes
const protect = async (req, res, next) => {
  try {
    if (!process.env.JWT_SECRET) {
      console.error('Authentication configuration error: JWT_SECRET is missing.');
      return res.status(500).json({
        success: false,
        message: 'Authentication service is not configured.',
      });
    }

    let token;

    // Check Authorization Header strictly ("Bearer <token>")
    if (typeof req.headers.authorization === 'string') {
      const parts = req.headers.authorization.trim().split(/\s+/);

      if (parts.length === 2 && parts[0] === 'Bearer' && parts[1]) {
        token = parts[1];
      }
    }

    if (!token) {
      return res.status(401).json({
        success: false,
        message: 'Not authorized. Please login.',
      });
    }

    // Verify JWT Token (explicitly pin HS256 to prevent algorithm confusion)
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ['HS256'],
    });

    if (!decoded || typeof decoded !== 'object' || !isValidObjectId(decoded.id)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token.',
      });
    }

    // Find Logged-in User (explicitly exclude password hash as defense-in-depth)
    const user = await User.findById(decoded.id).select('-password');

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found. Please login again.',
      });
    }

    // Attach User to Request
    req.user = user;

    return next();
  } catch (error) {
    console.error('Authentication error:', error.message);

    return res.status(401).json({
      success: false,
      message: 'Invalid or expired token.',
    });
  }
};

export default protect;
