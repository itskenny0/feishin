export function shuffle<T>(array: T[]): T[] {
    return shuffleInPlace(array.slice());
}

export function shuffleInPlace<T>(array: T[]): T[] {
    // One getRandomValues call per element takes over a second for a huge queue
    // on a phone. It fills at most 65536 bytes per call.
    const random = new Uint32Array(Math.min(array.length, 16384));
    let used = random.length;
    for (let i = array.length - 1; i > 0; i--) {
        if (used === random.length) {
            crypto.getRandomValues(random);
            used = 0;
        }
        const j = Math.floor((random[used++] / 0x100000000) * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}
