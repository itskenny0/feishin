// JSON.stringify replacer for log metadata. Errors have no enumerable
// properties (they serialise as {}), and BigInt throws.
export function jsonErrorReplacer(this: unknown, key: string, value: unknown): unknown {
    // `value` has already been through toJSON (AxiosError's dumps request headers
    // and params), so look at the original.
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Error) return { message: raw.message, name: raw.name, stack: raw.stack };
    return typeof value === 'bigint' ? String(value) : value;
}
