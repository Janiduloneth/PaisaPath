
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { JWT_AUDIENCE, JWT_ISSUER } from '../controllers/authController.js';
import { sanitizeLogMessage } from '../utils/logSanitizer.js';
import { execLean } from '../utils/queryHelpers.js';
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
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ['HS256'],
      });
    } catch (jwtError) {
      console.error('Authentication error:', sanitizeLogMessage(jwtError));
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token.',
      });
    }

    if (!decoded || typeof decoded !== 'object' || !isValidObjectId(decoded.id)) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token.',
      });
    }

    // Validate JWT issuer and audience without unexpectedly invalidating legitimate
    // pre-existing legacy sessions that lack iss/aud (unless JWT_REQUIRE_ISS_AUD=true).
    const requireIssAud = process.env.JWT_REQUIRE_ISS_AUD === 'true';
    const hasIss = decoded.iss !== undefined;
    const hasAud = decoded.aud !== undefined;
    if (
      (hasIss && decoded.iss !== JWT_ISSUER) ||
      (hasAud && decoded.aud !== JWT_AUDIENCE) ||
      (requireIssAud && (!hasIss || !hasAud))
    ) {
      return res.status(401).json({
        success: false,
        message: 'Invalid or expired token.',
      });
    }

    // Find Logged-in User (minimal inclusive projection automatically excludes password hash)
    let user;
    try {
      user = await execLean(
        User.findById(decoded.id),
        '_id name email tokenVersion'
      );
    } catch (dbError) {
      console.error(
        'Authentication database error:',
        sanitizeLogMessage(dbError)
      );
      return res.status(503).json({
        success: false,
        message: 'Authentication service is temporarily unavailable. Please try again.',
      });
    }

    if (!user) {
      return res.status(401).json({
        success: false,
        message: 'User not found. Please login again.',
      });
    }

    // Enforce server-side session revocation via tokenVersion
    const currentVersion = Number(user.tokenVersion) || 0;
    const tokenVersionClaim =
      decoded.tv === undefined ? 0 : Number(decoded.tv);
    if (
      !Number.isInteger(tokenVersionClaim) ||
      tokenVersionClaim !== currentVersion
    ) {
      return res.status(401).json({
        success: false,
        message: 'Session has been revoked. Please login again.',
      });
    }

    // Attach User to Request
    req.user = user;

    return next();
  } catch (error) {
    console.error('Authentication error:', sanitizeLogMessage(error));

    return res.status(500).json({
      success: false,
      message: 'Authentication check failed.',
    });
  }
};

export default protect;
