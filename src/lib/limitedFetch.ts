const REQUEST_LIMIT_MS = 15_000;
// Signing up also sends a mail; giving up early would report an account that was made as a failure.
const SIGN_UP_LIMIT_MS = 60_000;

/** A request the network never answers would leave the screen waiting for minutes with no way to retry. */
export const fetchWithLimit: typeof fetch = async (input, init) => {
    const url = String(input);
    const limit = url.includes('/auth/v1/signup') ? SIGN_UP_LIMIT_MS : REQUEST_LIMIT_MS;
    // Phones with iOS 15 or older have no AbortSignal.timeout, so there the request goes without a limit.
    const response = await fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout?.(limit) });
    // The auth client throws the login away unless it knows the answer as temporary, and it knows only 502 to 504.
    const isServerTrouble = response.status === 429 || response.status >= 500;
    return isServerTrouble && url.includes('grant_type=refresh_token') ? new Response(null, { status: 503 }) : response;
};
