import http from 'node:http';
import { PassThrough } from 'node:stream';

/**
 * Dispatch an HTTP request directly through an Express app instance completely
 * in-memory (no sockets, no open ports, no external dependencies).
 */
export const invokeApp = (
  app,
  {
    method = 'GET',
    url = '/',
    headers = {},
    body,
    rawBody,
    remoteAddress = '127.0.0.1',
  } = {}
) =>
  new Promise((resolve, reject) => {
    const normalizedHeaders = {};
    for (const [k, v] of Object.entries(headers)) {
      if (v !== undefined) {
        normalizedHeaders[k.toLowerCase()] = String(v);
      }
    }

    let payloadBuffer = null;
    if (rawBody !== undefined) {
      payloadBuffer = Buffer.isBuffer(rawBody)
        ? rawBody
        : Buffer.from(String(rawBody), 'utf8');
      if (!normalizedHeaders['content-type']) {
        normalizedHeaders['content-type'] = 'application/json';
      }
    } else if (body !== undefined) {
      payloadBuffer = Buffer.from(JSON.stringify(body), 'utf8');
      if (!normalizedHeaders['content-type']) {
        normalizedHeaders['content-type'] = 'application/json';
      }
    }

    if (payloadBuffer !== null && !normalizedHeaders['content-length']) {
      normalizedHeaders['content-length'] = String(payloadBuffer.byteLength);
    }

    const reqSocket = new PassThrough();
    reqSocket.remoteAddress = remoteAddress;
    reqSocket.encrypted = false;
    reqSocket.setTimeout = () => reqSocket;

    const req = new http.IncomingMessage(reqSocket);
    req.method = method.toUpperCase();
    req.url = url;
    req.headers = normalizedHeaders;
    req.httpVersion = '1.1';
    req.httpVersionMajor = 1;
    req.httpVersionMinor = 1;

    const chunks = [];
    const res = new http.ServerResponse(req);
    const resSocket = new PassThrough();
    resSocket.writable = true;
    resSocket.cork = () => {};
    resSocket.uncork = () => {};
    resSocket.destroy = () => {};
    res.assignSocket(resSocket);

    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);

    res.write = (chunk, encoding, cb) => {
      if (chunk) {
        chunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
        );
      }
      return originalWrite(chunk, encoding, cb);
    };

    res.end = (chunk, encoding, cb) => {
      if (chunk && typeof chunk !== 'function') {
        chunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : 'utf8')
        );
      }
      const result = originalEnd(chunk, encoding, cb);
      const rawText = Buffer.concat(chunks).toString('utf8');
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch {
        json = null;
      }

      const outHeaders = {};
      for (const [k, v] of Object.entries(res.getHeaders())) {
        outHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      }

      const rawSetCookie = res.getHeader('set-cookie');
      const setCookies = Array.isArray(rawSetCookie)
        ? rawSetCookie.map(String)
        : rawSetCookie
          ? [String(rawSetCookie)]
          : [];

      resolve({
        status: res.statusCode,
        headers: outHeaders,
        setCookies,
        body: json,
        text: rawText,
      });
      return result;
    };

    res.on('error', reject);

    if (payloadBuffer !== null) {
      req.push(payloadBuffer);
    }
    req.push(null);

    try {
      app(req, res);
    } catch (err) {
      reject(err);
    }
  });

/**
 * Temporarily replace properties on an object (e.g. Mongoose Model static methods)
 * and return a restore() cleanup function.
 */
export const stubProperties = (target, replacements) => {
  const originals = new Map();
  for (const [key, replacement] of Object.entries(replacements)) {
    originals.set(key, target[key]);
    target[key] = replacement;
  }

  return () => {
    for (const [key, original] of originals.entries()) {
      target[key] = original;
    }
  };
};
