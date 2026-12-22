/**
 * Centralized log redaction utility.
 * Strips MongoDB connection credentials, Bearer/JWT tokens, and email PII
 * before errors are written to server logs.
 */
export const sanitizeLogMessage = (input) => {
  const raw =
    typeof input === 'string'
      ? input
      : input && typeof input === 'object' && typeof input.message === 'string'
        ? input.message
        : String(input || 'Unknown error');

  return raw
    // Strip CR/LF control characters to prevent multi-line log forging
    .replace(/[\r\n]+/g, ' ')
    // Redact MongoDB URI credentials (mongodb:// or mongodb+srv://)
    .replace(/(mongodb(?:\+srv)?:\/\/)[^\s@]+@/gi, '$1[REDACTED]@')
    // Redact Bearer tokens in Authorization headers or error text
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, '$1 [REDACTED]')
    // Redact session or CSRF cookie values in Cookie/Set-Cookie log fragments
    .replace(
      /\b(paisapath_(?:token|csrf))=[^;\s]+/gi,
      '$1=[REDACTED_COOKIE]'
    )
    // Redact raw JWT tokens (header.payload.signature)
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
      '[REDACTED_JWT]'
    )
    // Redact email addresses (e.g., from E11000 dup key or validation messages)
    .replace(
      /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
      '[REDACTED_EMAIL]'
    );
};
