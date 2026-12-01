type ResponseLike = { getStatus: () => number; getBody: () => string } | null | undefined;
type ErrorLike = Error & { originalResponse?: ResponseLike };

/**
 * Codes for failures the server did not cause on purpose: the connection dropped (no
 * response, typically a phone that locked its screen or put the browser in the
 * background), or a gateway or tusd hiccup. These resume on their own once the page is
 * visible and online again; tusd keeps the received offset.
 */
const RESUMABLE = new Set(['network', 'upload_service_unavailable', 'unknown']);

/** Maps a tus-js-client error to a `upload.rejections.*` message key. */
export const errorCode = (error: ErrorLike): string => {
  const response = error.originalResponse;

  if (!response) {
    return 'network';
  }

  const status = response.getStatus();

  try {
    const body = JSON.parse(response.getBody() || '') as { code?: unknown };

    if (typeof body.code === 'string') {
      return body.code;
    }
  } catch {
    // Not JSON: fall through to the status.
  }

  if (status === 0) {
    return 'network';
  }

  if (status === 401 || status === 403) {
    return 'unauthorized';
  }

  return status === 502 || status === 503 ? 'upload_service_unavailable' : 'unknown';
};

export const resumesAutomatically = (code: string | null) => code !== null && RESUMABLE.has(code);
