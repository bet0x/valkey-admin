/**
 * A connection error with a hint for a cause that the error text alone does
 * not say. A TLS handshake against a server without TLS fails with
 * "wrong version number": the server answered in plain text.
 */
export const withConnectionHint = (message: string, details: { tls?: boolean }): string =>
  details.tls && /wrong version number/i.test(message)
    ? `${message} The server may not use TLS: clear Use TLS and connect again.`
    : message
