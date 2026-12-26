import type { SupabaseClient } from '@supabase/supabase-js';

type StageWriteError = { code?: string; message?: string };
type StageWrite = { error: StageWriteError | null };

/** The stage was deleted elsewhere in the meantime, so nothing was changed. */
export const STAGE_GONE: StageWriteError = { code: 'STAGE_GONE', message: 'The stage no longer exists.' };

const LOOK_AGAIN_AFTER_MS = [0, 1500, 3000];
const WAIT_FOR_CHANGE_MS = 8000;

/** A refusal carries a database code. Without one the answer got lost, and the change may still have arrived. */
export function isAnswerLost(error: StageWriteError) {
    return (error.code ?? '').length < 5;
}

function readActive(client: SupabaseClient, userId: string) {
    return client.from('treatment_stages').select('id').eq('user_id', userId).eq('status', 'active');
}

/** The change this app is making right now. */
let running: Promise<unknown> | null = null;

const releasedKey = (userId: string) => `released-stages-v1:${userId}`;

/** Stages that are no longer active although their successor is not saved yet; none once that is settled. */
function keepReleased(userId: string, stageIds: string[]) {
    try {
        if (stageIds.length > 0) localStorage.setItem(releasedKey(userId), JSON.stringify(stageIds));
        else localStorage.removeItem(releasedKey(userId));
    } catch {
        // Only a change that is cut off halfway needs this.
    }
}

function readReleased(userId: string): string[] {
    try { return JSON.parse(localStorage.getItem(releasedKey(userId)) ?? '[]'); } catch { return []; }
}

/** The person has set the status of this stage, so it is not put back any more. */
export function forgetReleased(userId: string, stageId: string) {
    keepReleased(userId, readReleased(userId).filter((id) => id !== stageId));
}

/**
 * Call before reading the stages. A change that is still being saved is waited for. One that was cut off,
 * by closing the app or losing the connection, would leave no active stage, so the old one is put back.
 */
export async function settleActiveStage(client: SupabaseClient, userId: string, pauses = LOOK_AGAIN_AFTER_MS) {
    if (running) await Promise.race([running, new Promise((resolve) => { setTimeout(resolve, WAIT_FOR_CHANGE_MS); })]);
    if (running || readReleased(userId).length === 0) return;
    // The new stage can still be on its way from before the app was closed. With the old one put back there would be two.
    for (const pause of pauses) {
        await new Promise((resolve) => setTimeout(resolve, pause));
        const { data: active, error } = await readActive(client, userId);
        if (error || running) return;
        if (active.length > 0) return keepReleased(userId, []);
    }
    const { error: restoreError } = await client.from('treatment_stages').update({ status: 'active' })
        .eq('user_id', userId).eq('status', 'planned').in('id', readReleased(userId));
    if (!restoreError) keepReleased(userId, []);
}

/**
 * Make one stage the active one. The others are released first because the table may allow only
 * one, and they are put back when no other stage became active. `stageId` is the stage being saved.
 * A stage being added has none yet, so after an error the caller looks for it in the list.
 */
export async function changeActiveStage(...change: Parameters<typeof replaceActiveStage>): Promise<StageWrite> {
    const result = replaceActiveStage(...change);
    const current = result.then(() => undefined, () => undefined);
    running = current;
    await current;
    if (running === current) running = null;
    return result;
}

async function replaceActiveStage(
    client: SupabaseClient,
    userId: string,
    saveStage: () => PromiseLike<StageWrite>,
    stageId?: string,
    pauses = LOOK_AGAIN_AFTER_MS,
): Promise<StageWrite> {
    const { data: active, error: readError } = await readActive(client, userId);
    if (readError) return { error: readError };
    const others = active.map((stage) => String(stage.id)).filter((id) => id !== stageId);
    if (others.length === 0) return saveStage();
    const setOthers = (status: string) => client.from('treatment_stages').update({ status }).eq('user_id', userId).in('id', others);

    keepReleased(userId, others);
    const { error: releaseError } = await setOthers('planned');
    const { error } = releaseError ? { error: releaseError } : await saveStage();
    if (!error) {
        keepReleased(userId, []);
        return { error: null };
    }

    // Look again before putting the old stage back: if the save did arrive, there would be two.
    const findNew = async () => (await readActive(client, userId)).data?.map((stage) => String(stage.id)).filter((id) => !others.includes(id));
    let found: string[] | undefined;
    for (const pause of isAnswerLost(error) ? pauses : [0]) {
        await new Promise((resolve) => setTimeout(resolve, pause));
        found = await findNew();
        if (found?.length) break;
    }
    if (!found?.length) {
        const { error: restoreError } = await setOthers('active');
        if (restoreError) {
            console.error('진행중 단계 되돌리기 실패', restoreError);
            return { error };
        }
        // Nobody could tell so far, so ask once more now that the server answers again.
        if (!found && (found = await findNew())?.length) await setOthers('planned');
    }
    keepReleased(userId, []);
    return { error: stageId && found?.includes(stageId) ? null : error };
}
