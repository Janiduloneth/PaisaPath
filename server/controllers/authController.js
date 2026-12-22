
import User from '../models/User.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getAllowedOrigins } from '../config/corsOrigins.js';
import {
  CSRF_HEADER_NAME,
  clearSessionCookies,
  generateCsrfToken,
  setSessionCookies,
  validateRequestOrigin,
} from '../utils/cookieSecurity.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import {
  isPlainObject,
  parseEmail,
  parsePassword,
  parseRequiredString,
} from '../utils/validation.js';

export const JWT_ISSUER = 'paisapath-api';
export const JWT_AUDIENCE = 'paisapath-client';

// Pre-computed dummy bcrypt hash (cost 12) for constant-time login mitigation
// when an email does not exist, preventing user-enumeration timing side-channels.
const DUMMY_PASSWORD_HASH =
  '$2b$12$C6UzMDM.H6dfI/f/IKcEeO9mX8P2hL7Q4W9eV1K3sN5tB2rJ6aY0e';

// Generate JWT Token with tokenVersion, issuer, and audience claims
const generateToken = (id, tokenVersion = 0) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured.');
  }

  return jwt.sign(
    { id: String(id), tv: Number(tokenVersion) || 0 },
    process.env.JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: '7d',
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    }
  );
};

// Register User
export const registerUser = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { name, email, password } = req.body;

    if (
      name === undefined ||
      email === undefined ||
      password === undefined
    ) {
      return res.status(400).json({
        success: false,
        message: 'Please fill in all fields.',
      });
    }

    const parsedName = parseRequiredString(name, 'Name', {
      minLength: 1,
      maxLength: 100,
    });
    if (parsedName.error) {
      return res.status(400).json({
        success: false,
        message: parsedName.error,
      });
    }

    const parsedEmail = parseEmail(email);
    if (parsedEmail.error) {
      return res.status(400).json({
        success: false,
        message: parsedEmail.error,
      });
    }

    const parsedPassword = parsePassword(password, { isRegistration: true });
    if (parsedPassword.error) {
      return res.status(400).json({
        success: false,
        message: parsedPassword.error,
      });
    }

    if (!process.env.JWT_SECRET) {
      console.error('Authentication configuration error: JWT_SECRET is missing.');
      return res.status(500).json({
        success: false,
        message: 'Authentication service is not configured.',
      });
    }

    // Check existing user
    const existingUser = await User.findOne({
      email: parsedEmail.value,
    });

    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: 'Email already registered.',
      });
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(parsedPassword.value, 12);

    // Create user
    const user = await User.create({
      name: parsedName.value,
      email: parsedEmail.value,
      password: hashedPassword,
    });

    const activeTokenVersion = Number(user.tokenVersion) || 0;
    const token = generateToken(user._id, activeTokenVersion);
    const csrfToken = setSessionCookies(
      req,
      res,
      token,
      user._id,
      activeTokenVersion
    );

    return res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      token,
      csrfToken,
      cookieSession: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    if (error?.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Email already registered.',
      });
    }

    console.error('Registration error:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Registration failed.',
    });
  }
};

// Login User
export const loginUser = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { email, password } = req.body;

    // Validate fields
    if (
      typeof email !== 'string' ||
      typeof password !== 'string' ||
      !email.trim() ||
      !password
    ) {
      return res.status(400).json({
        success: false,
        message: 'Please enter email and password.',
      });
    }

    const parsedEmail = parseEmail(email);
    if (parsedEmail.error) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid email address.',
      });
    }

    const parsedPassword = parsePassword(password, { isRegistration: false });
    if (parsedPassword.error) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    if (!process.env.JWT_SECRET) {
      console.error('Authentication configuration error: JWT_SECRET is missing.');
      return res.status(500).json({
        success: false,
        message: 'Authentication service is not configured.',
      });
    }

    // Find user
    const user = await User.findOne({
      email: parsedEmail.value,
    }).select('+password');

    // Constant-time password check even when user does not exist
    const hashToCompare = user?.password || DUMMY_PASSWORD_HASH;
    const isPasswordValid = await bcrypt.compare(
      parsedPassword.value,
      hashToCompare
    );

    if (!user || !isPasswordValid) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    const activeTokenVersion = Number(user.tokenVersion) || 0;
    const token = generateToken(user._id, activeTokenVersion);
    const csrfToken = setSessionCookies(
      req,
      res,
      token,
      user._id,
      activeTokenVersion
    );

    // Successful login
    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token,
      csrfToken,
      cookieSession: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    console.error('Login error:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Login failed.',
    });
  }
};

// Change Password (authenticated) — revokes all older tokens and returns a fresh token
export const changePassword = async (req, res) => {
  try {
    if (!isPlainObject(req.body)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid request body.',
      });
    }

    const { currentPassword, newPassword } = req.body;

    const parsedCurrent = parsePassword(currentPassword, {
      isRegistration: false,
    });
    if (parsedCurrent.error) {
      return res.status(400).json({
        success: false,
        message: 'Current password is required.',
      });
    }

    const parsedNew = parsePassword(newPassword, { isRegistration: true });
    if (parsedNew.error) {
      return res.status(400).json({
        success: false,
        message: parsedNew.error,
      });
    }

    if (parsedCurrent.value === parsedNew.value) {
      return res.status(400).json({
        success: false,
        message: 'New password must be different from your current password.',
      });
    }

    const user = await User.findById(req.user._id).select('+password');
    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found. Please login again.',
      });
    }

    const matchesCurrent = await bcrypt.compare(
      parsedCurrent.value,
      user.password
    );
    if (!matchesCurrent) {
      return res.status(401).json({
        success: false,
        code: 'INVALID_CURRENT_PASSWORD',
        message: 'Current password is incorrect.',
      });
    }

    const hashedPassword = await bcrypt.hash(parsedNew.value, 12);

    const expectedTokenVersion = Number(req.user.tokenVersion) || 0;
    const updatedUser = await User.findOneAndUpdate(
      { _id: user._id, tokenVersion: expectedTokenVersion },
      {
        $set: {
          password: hashedPassword,
          passwordChangedAt: new Date(),
        },
        $inc: {
          tokenVersion: 1,
        },
      },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updatedUser) {
      return res.status(401).json({
        success: false,
        message: 'Session has been revoked. Please login again.',
      });
    }

    const activeTokenVersion = Number(updatedUser.tokenVersion) || 0;
    const token = generateToken(updatedUser._id, activeTokenVersion);
    const csrfToken = setSessionCookies(
      req,
      res,
      token,
      updatedUser._id,
      activeTokenVersion
    );

    return res.status(200).json({
      success: true,
      message: 'Password updated successfully. All other sessions have been signed out.',
      token,
      csrfToken,
      cookieSession: true,
      user: {
        id: updatedUser._id,
        name: updatedUser.name,
        email: updatedUser.email,
      },
    });
  } catch (error) {
    console.error('Change password error:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to update password.',
    });
  }
};

// Logout Current Session — clears HttpOnly session and CSRF cookies safely
export const logoutSession = async (req, res) => {
  try {
    const originCheck = validateRequestOrigin(req, getAllowedOrigins());
    if (!originCheck.ok) {
      return res.status(403).json({
        success: false,
        code: originCheck.code,
        message: originCheck.message,
      });
    }

    clearSessionCookies(req, res);

    return res.status(200).json({
      success: true,
      message: 'Logged out successfully.',
    });
  } catch (error) {
    console.error('Logout session error:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to log out.',
    });
  }
};

// Get Current Authenticated Session & CSRF Bootstrap (authenticated)
export const getCurrentSession = async (req, res) => {
  try {
    const activeTokenVersion = Number(req.user.tokenVersion) || 0;
    const csrfToken = generateCsrfToken(req.user._id, activeTokenVersion);
    res.setHeader(CSRF_HEADER_NAME, csrfToken);

    return res.status(200).json({
      success: true,
      authenticated: true,
      authTransport: req.authTransport || 'bearer',
      csrfToken,
      user: {
        id: req.user._id,
        name: req.user.name,
        email: req.user.email,
      },
    });
  } catch (error) {
    console.error('Get current session error:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to inspect current session.',
    });
  }
};

// Rotate / Refresh Active Session Token & CSRF Cookie (authenticated)
export const refreshSessionToken = async (req, res) => {
  try {
    const activeTokenVersion = Number(req.user.tokenVersion) || 0;
    const token = generateToken(req.user._id, activeTokenVersion);
    const csrfToken = setSessionCookies(
      req,
      res,
      token,
      req.user._id,
      activeTokenVersion
    );

    return res.status(200).json({
      success: true,
      message: 'Session refreshed successfully.',
      token,
      csrfToken,
      cookieSession: true,
      user: {
        id: req.user._id,
        name: req.user.name,
        email: req.user.email,
      },
    });
  } catch (error) {
    console.error('Refresh session error:', sanitizeLogMessage(error));
    return res.status(500).json({
      success: false,
      message: 'Failed to refresh session.',
    });
  }
};

// Logout All Devices (authenticated) — atomically increments tokenVersion to invalidate all issued JWTs
export const logoutAllSessions = async (req, res) => {
  try {
    await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { tokenVersion: 1 } }
    );
    clearSessionCookies(req, res);

    return res.status(200).json({
      success: true,
      message: 'Signed out of all devices successfully.',
    });
  } catch (error) {
    console.error('Logout all sessions error:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Failed to sign out of all devices.',
    });
  }
};
