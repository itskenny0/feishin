import { useCallback, useRef, useState } from 'react';

import { toast } from '/@/shared/components/toast/toast';

/**
 * Runs an acked send (useConfirmedSend/useSendAcked) and tracks which item
 * triggered it, so an action sheet can show a spinner on that item and
 * disable the rest until the desktop confirms the operation actually
 * finished — without this, tapping "Next" gave no sign anything had
 * happened, which invited a repeat tap that could queue the same track
 * twice before the first send had even landed.
 */
export function useAckedAction() {
    const [pendingKey, setPendingKey] = useState<null | string>(null);
    const generationRef = useRef(0);

    const run = useCallback((key: string, promise: Promise<void>, onSuccess: () => void) => {
        const generation = ++generationRef.current;
        const isCurrent = () => generation === generationRef.current;
        setPendingKey(key);
        promise.then(
            () => {
                if (!isCurrent()) return;
                setPendingKey(null);
                onSuccess();
            },
            (error: Error) => {
                if (isCurrent()) setPendingKey(null);
                toast.error({ message: error.message, title: 'Action failed' });
            },
        );
    }, []);

    // For when the user dismisses the sheet: it stays mounted, so without this
    // a late ack would close whichever item's sheet is open by then.
    const reset = useCallback(() => {
        generationRef.current++;
        setPendingKey(null);
    }, []);

    return { pendingKey, reset, run };
}
