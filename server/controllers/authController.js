
import User from '../models/User.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {
  isPlainObject,
  parseEmail,
  parsePassword,
  parseRequiredString,
} from '../utils/validation.js';

// Generate JWT Token
const generateToken = (id) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured.');
  }

  return jwt.sign(
    { id: String(id) },
    process.env.JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '7d' }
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

    return res.status(201).json({
      success: true,
      message: 'Account created successfully.',
      token: generateToken(user._id),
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

    console.error('Registration error:', error.message);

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

    // Find user
    const user = await User.findOne({
      email: parsedEmail.value,
    }).select('+password');

    // Check password
    if (!user || !(await bcrypt.compare(parsedPassword.value, user.password))) {
      return res.status(401).json({
        success: false,
        message: 'Invalid email or password.',
      });
    }

    // Successful login
    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      token: generateToken(user._id),
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    console.error('Login error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Login failed.',
    });
  }
};
