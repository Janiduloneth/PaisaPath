const sanitizeLogMessage = (message) =>
  String(message || 'Unknown error').replace(
    /(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi,
    '$1[REDACTED]@'
  );

// Handle unknown API routes consistently in JSON
export const notFoundHandler = (req, res) => {
  return res.status(404).json({
    success: false,
    message: 'Route not found.',
  });
};

// Centralized error handler (malformed JSON, payload limits, unexpected errors)
export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }

  if (err?.code === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({
      success: false,
      message: 'Origin not allowed by CORS policy.',
    });
  }

  if (err?.status === 403) {
    return res.status(403).json({
      success: false,
      message: 'Access denied.',
    });
  }

  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON payload.',
    });
  }

  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      success: false,
      message: 'Request payload is too large.',
    });
  }

  console.error('Unhandled server error:', sanitizeLogMessage(err?.message));

  return res.status(500).json({
    success: false,
    message: 'Internal server error.',
  });
};
