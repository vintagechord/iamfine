import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthApiError, AuthRetryableFetchError, AuthSessionMissingError } from '@supabase/supabase-js';
import { isSignedOut } from './authErrors.ts';

test('a missing or refused login is a sign-out', () => {
    assert.ok(isSignedOut(null));
    assert.ok(isSignedOut(new AuthSessionMissingError()));
    assert.ok(isSignedOut(new AuthApiError('Invalid Refresh Token: Refresh Token Not Found', 400, 'refresh_token_not_found')));
});

test('a connection that dropped or stalled is not a sign-out', () => {
    assert.ok(!isSignedOut(new AuthRetryableFetchError('Failed to fetch', 0)));
    assert.ok(!isSignedOut(new AuthRetryableFetchError('{}', 503)));
    assert.ok(!isSignedOut(new DOMException('signal is aborted without reason', 'AbortError')));
});
