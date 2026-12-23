import dayjs from 'dayjs';

export type ShareExpiryValue = Date | null | number | string | undefined;

/**
 * Validate the chosen expiry. An empty value is intentional (the server's
 * default expiry applies) and is always valid. A provided value must be
 * strictly in the future.
 */
export const isShareExpiryValid = (value: ShareExpiryValue): boolean => {
    if (!value) return true;
    return dayjs(value).isAfter(dayjs());
};
