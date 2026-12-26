import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js';
import type { AuthChangeEvent, Session, SupabaseClient, User } from '@supabase/supabase-js';
import { isSignedOut } from '@/lib/authErrors';
import { fetchWithLimit } from '@/lib/limitedFetch';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const AUTH_STORAGE_KEY = 'iamfine:auth-session:v1';
const AUTH_CLIENT_STORAGE_KEY = 'iamfine-supabase-auth';
const ACCOUNT_COPY_KEY = 'iamfine:account-copy:v1';

function parseSupabaseProjectRef(url?: string) {
    if (!url) {
        return '';
    }
    try {
        const hostname = new URL(url).hostname;
        return hostname.split('.')[0] ?? '';
    } catch {
        return '';
    }
}

const supabaseProjectRef = parseSupabaseProjectRef(supabaseUrl);
const LEGACY_AUTH_COOKIE_BASE = supabaseProjectRef ? `sb-${supabaseProjectRef}-auth-token` : '';

export const hasSupabaseEnv = Boolean(supabaseUrl && supabaseAnonKey);

const browserStorage = {
    getItem: (key: string) => {
        if (typeof window === 'undefined') {
            return null;
        }
        return window.localStorage.getItem(key);
    },
    setItem: (key: string, value: string) => {
        if (typeof window === 'undefined') {
            return;
        }
        window.localStorage.setItem(key, value);
    },
    removeItem: (key: string) => {
        if (typeof window === 'undefined') {
            return;
        }
        window.localStorage.removeItem(key);
    },
};

// The auth client keeps retrying an expired login for half a minute each time it is asked.
const ACCOUNT_LIMIT_MS = 20_000;

export const supabase: SupabaseClient | null = hasSupabaseEnv
    ? createClient(supabaseUrl!, supabaseAnonKey!, {
          global: { fetch: fetchWithLimit },
          auth: {
              storage: browserStorage,
              storageKey: AUTH_CLIENT_STORAGE_KEY,
              persistSession: true,
              autoRefreshToken: true,
              detectSessionInUrl: true,
              flowType: 'pkce',
          },
      })
    : null;

// The auth client starts once per page. When another tab holds the login for too long, every later question gets that same failure.
let authStartFailed = false;
supabase?.auth.initialize().catch(() => { authStartFailed = true; });

/** Load again on this screen, or open the page anew when nothing else can help. */
export function retryLoad(load: () => void) {
    if (authStartFailed) window.location.reload();
    else load();
}

type AuthSessionUserResult = {
    user: User | null;
    error: Error | null;
    /** 'session' means the server could not be asked just now, so this copy must not be saved back. */
    metadataSource?: 'server' | 'session';
    /** The server gave or stored this copy since the app was opened, so no newer change made here is missing. */
    confirmed?: boolean;
};

let confirmedUser: User | null = null;
let confirmedSaves = 0;

let renewedAt = 0;
let renewedAgain = false;
// Coming back to the app is a reason to read the account again, however recently the login was renewed.
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { renewedAt = 0; });

supabase?.auth.onAuthStateChange((event, session) => {
    if (event === 'TOKEN_REFRESHED') {
        renewedAgain = Date.now() - renewedAt < 60_000;
        renewedAt = Date.now();
    }
    if (event === 'SIGNED_OUT') browserStorage.removeItem(ACCOUNT_COPY_KEY);
    // A renewed login replaces the old one, which could not be restored any more.
    else if (session) saveSessionSnapshot(session);
});

/**
 * Whether the account is worth reading again. A phone whose clock runs an hour ahead takes every login for
 * expired, so each reading renews it, and answering that with another reading would never end.
 */
export function isReasonToReload(event: AuthChangeEvent) {
    return event !== 'INITIAL_SESSION' && !(event === 'TOKEN_REFRESHED' && renewedAgain);
}

/**
 * What to tell the person when there is no usable login; null when there is one. Check before writing:
 * the database does not refuse a request without a login. It answers as if nothing were stored.
 */
export async function findLoginProblem() {
    // It throws when another tab holds the login for too long.
    const { data, error } = await supabase!.auth.getSession().catch((failure: Error) => ({ data: { session: null }, error: failure }));
    if (data.session) return null;
    return isSignedOut(error) ? '로그인이 필요해요. 다시 로그인해 주세요.' : '로그인을 확인하지 못했어요. 인터넷을 확인하고 다시 눌러 주세요.';
}

/** The copy stored with the login only changes when the login is renewed, so keep what the server last said beside it. */
function keepConfirmedUser(user: User) {
    confirmedUser = user;
    try {
        browserStorage.setItem(ACCOUNT_COPY_KEY, JSON.stringify(user));
    } catch {
        // A full device still has the older copy stored with the login.
    }
}

/** What this device last heard from the server, for when the server cannot be asked. */
function lastKnownUser(sessionUser: User) {
    if (confirmedUser?.id === sessionUser.id) return confirmedUser;
    try {
        const copy = JSON.parse(browserStorage.getItem(ACCOUNT_COPY_KEY) ?? 'null') as User | null;
        const isNewer = (copy?.updated_at ?? '') > (sessionUser.updated_at ?? '');
        return copy && copy.id === sessionUser.id && isNewer ? copy : sessionUser;
    } catch {
        return sessionUser;
    }
}

type AuthSessionSnapshot = {
    accessToken: string;
    refreshToken: string;
};

function saveSessionSnapshot(session: Session | null) {
    if (typeof window === 'undefined') {
        return;
    }

    try {
        if (!session) {
            localStorage.removeItem(AUTH_STORAGE_KEY);
            return;
        }

        const snapshot: AuthSessionSnapshot = {
            accessToken: session.access_token,
            refreshToken: session.refresh_token,
        };
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(snapshot));
    } catch {
        // no-op: localStorage access can fail in private mode or restricted contexts.
    }
}

function clearCookie(name: string) {
    const expires = 'Thu, 01 Jan 1970 00:00:00 GMT';
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const parts = host.split('.');
    const topLevelDomain = parts.length >= 2 ? `.${parts.slice(-2).join('.')}` : '';

    const candidates = [
        `${name}=; expires=${expires}; path=/`,
        `${name}=; expires=${expires}; path=/; domain=${host}`,
        topLevelDomain ? `${name}=; expires=${expires}; path=/; domain=${topLevelDomain}` : '',
    ].filter(Boolean);

    candidates.forEach((cookie) => {
        document.cookie = cookie;
    });
}

function clearLegacySupabaseAuthCookies() {
    if (typeof document === 'undefined') {
        return;
    }

    const cookieNames = new Set<string>([
        'sb-access-token',
        'sb-refresh-token',
        'supabase-auth-token',
    ]);

    if (LEGACY_AUTH_COOKIE_BASE) {
        cookieNames.add(LEGACY_AUTH_COOKIE_BASE);
        for (let chunk = 0; chunk <= 5; chunk += 1) {
            cookieNames.add(`${LEGACY_AUTH_COOKIE_BASE}.${chunk}`);
        }
    }

    cookieNames.forEach((name) => clearCookie(name));
}

function readSessionSnapshot() {
    if (typeof window === 'undefined') {
        return null;
    }

    try {
        const raw = localStorage.getItem(AUTH_STORAGE_KEY);
        if (!raw) {
            return null;
        }

        const parsed = JSON.parse(raw) as Partial<AuthSessionSnapshot>;
        if (
            typeof parsed.accessToken !== 'string' ||
            parsed.accessToken.length === 0 ||
            typeof parsed.refreshToken !== 'string' ||
            parsed.refreshToken.length === 0
        ) {
            return null;
        }
        return {
            accessToken: parsed.accessToken,
            refreshToken: parsed.refreshToken,
        } satisfies AuthSessionSnapshot;
    } catch {
        return null;
    }
}

/** The reason the copy could not be restored; null when it was, or when there is none. */
async function restoreSessionFromSnapshot(): Promise<Error | null> {
    if (!supabase) {
        return null;
    }

    const snapshot = readSessionSnapshot();
    if (!snapshot) {
        return null;
    }

    const { data, error } = await supabase.auth.setSession({
        access_token: snapshot.accessToken,
        refresh_token: snapshot.refreshToken,
    });

    if (error || !data.session) {
        const errorText = error?.message?.toLowerCase() ?? '';
        const shouldClearSnapshot =
            errorText.includes('refresh token') ||
            errorText.includes('invalid') ||
            errorText.includes('expired') ||
            errorText.includes('jwt');
        if (shouldClearSnapshot) {
            saveSessionSnapshot(null);
        }
        return error;
    }

    saveSessionSnapshot(data.session);
    return null;
}

/** Sign out on this device only; the default would also sign out this person's other devices. */
export async function signOutHere() {
    if (!supabase) return null;
    // Like reading the login, it throws when another tab holds the login for too long.
    const { error } = await supabase.auth.signOut({ scope: 'local' }).catch((failure: Error) => ({ error: failure }));
    if (!error) saveSessionSnapshot(null);
    return error;
}

export async function getAuthSessionUser(): Promise<AuthSessionUserResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            readAuthSessionUser(),
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('The account check took too long.')), ACCOUNT_LIMIT_MS);
            }),
        ]);
    } catch (error) {
        // Also reached when another request held the session lock for too long.
        return { user: null, error: error instanceof Error ? error : new Error(String(error)) };
    } finally {
        clearTimeout(timer);
    }
}

async function readAuthSessionUser(): Promise<AuthSessionUserResult> {
    if (!supabase) {
        return { user: null, error: null };
    }

    clearLegacySupabaseAuthCookies();

    let { data: sessionData, error: sessionError } = await supabase.auth.getSession();
    // The login is still stored; trying the other copies would only repeat the same long wait.
    if (!sessionData.session && !isSignedOut(sessionError)) {
        return { user: null, error: sessionError };
    }
    if (!sessionData.session) {
        const restoreError = await restoreSessionFromSnapshot();
        // The copy is still good when the server could not answer, so the login comes back with the server.
        if (isAuthRetryableFetchError(restoreError)) {
            return { user: null, error: restoreError };
        }
        const nextSession = await supabase.auth.getSession();
        sessionData = nextSession.data;
        sessionError = nextSession.error;
    }

    const sessionUser = sessionData.session?.user ?? null;
    if (sessionData.session) {
        saveSessionSnapshot(sessionData.session);
    }

    // getSession() user metadata can be stale across devices.
    // Refresh from Auth server first so shared account data is consistent.
    // Passing the token keeps a slow answer from holding the session lock every other request needs.
    const savesBefore = confirmedSaves;
    const { data: userData, error: userError } = await supabase.auth.getUser(sessionData.session?.access_token);
    if (userData.user) {
        if (sessionData.session) {
            saveSessionSnapshot(sessionData.session);
        }
        // An answer that was on its way while a save finished would bring back the older values.
        if (savesBefore === confirmedSaves || confirmedUser?.id !== userData.user.id) {
            keepConfirmedUser(userData.user);
        }
        return {
            user: confirmedUser,
            error: null,
            metadataSource: 'server',
            confirmed: true,
        };
    }

    // This login was ended on the server, so its stored copy no longer counts either.
    if (sessionUser && userError?.name !== 'AuthSessionMissingError') {
        return {
            user: lastKnownUser(sessionUser),
            error: null,
            metadataSource: 'session',
            confirmed: confirmedUser?.id === sessionUser.id,
        };
    }

    const authErrorText = `${userError?.message ?? ''} ${sessionError?.message ?? ''}`.toLowerCase();
    if (
        authErrorText.includes('auth session missing') ||
        authErrorText.includes('refresh token') ||
        authErrorText.includes('invalid') ||
        authErrorText.includes('expired')
    ) {
        saveSessionSnapshot(null);
    }

    return {
        user: null,
        error: userError ?? sessionError,
    };
}

/** Save metadata with the caller's captured token without replacing the SDK's active session. */
export async function updateUserMetadataForSession(
    accessToken: string,
    metadata: Record<string, unknown>
): Promise<AuthSessionUserResult> {
    if (!supabaseUrl || !supabaseAnonKey || !accessToken.trim()) {
        return { user: null, error: new Error('사용자 정보를 저장할 연결 정보가 없어요.') };
    }

    try {
        // auth.updateUser() saves its captured session when a delayed response arrives.
        // A direct authenticated request lets callers discard old-account responses safely.
        const response = await fetchWithLimit(`${supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
            method: 'PUT',
            headers: {
                apikey: supabaseAnonKey,
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ data: metadata }),
            credentials: 'omit',
            cache: 'no-store',
        });
        if (!response.ok) {
            return { user: null, error: new Error(`사용자 정보를 저장하지 못했어요. (${response.status})`) };
        }
        const payload: unknown = await response.json();
        const record = payload && typeof payload === 'object' && !Array.isArray(payload)
            ? payload as Record<string, unknown> : {};
        const user = record.user ?? record;
        if (!user || typeof user !== 'object' || Array.isArray(user) || typeof (user as { id?: unknown }).id !== 'string') {
            return { user: null, error: new Error('저장 결과를 확인하지 못했어요.') };
        }
        keepConfirmedUser(user as User);
        confirmedSaves += 1;
        return { user: confirmedUser, error: null };
    } catch {
        return { user: null, error: new Error('사용자 정보를 저장하지 못했어요. 연결을 확인해 주세요.') };
    }
}
