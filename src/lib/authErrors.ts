/** No usable login on this device, as opposed to a connection that failed while checking it. */
export function isSignedOut(error: { name?: string; message?: string } | null | undefined) {
    return !error
        || error.name === 'AuthSessionMissingError'
        || /session missing|refresh token|invalid|expired/i.test(error.message ?? '');
}
