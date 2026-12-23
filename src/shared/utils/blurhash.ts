/**
 * BlurHash decoder (pure pixels; no canvas / DOM).
 *
 * Decodes a BlurHash string into RGBA pixels. Hand-rolled and adapted from the
 * published BlurHash TypeScript reference (woltapp/blurhash, used by
 * moldycrew's JS port). Only the decode path is included (this app never
 * encodes).
 *
 * Reference: https://github.com/woltapp/blurhash
 */

// Base-83 alphabet (order matters). See the BlurHash spec.
const BASE83_ALPHABET =
    '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';

type Color = [number, number, number];

/**
 * Decodes a BlurHash string into RGBA pixels (opaque, alpha 255).
 *
 * @param blurhash A valid BlurHash string.
 * @param width Output width in pixels (default 32).
 * @param height Output height in pixels (default 32).
 * @returns The rendered pixels.
 */
export function blurHashToRgba(blurhash: string, width = 32, height = 32): Uint8ClampedArray {
    const { colors, numX, numY } = decodeComponents(blurhash);

    const bytesPerRow = width * 4;
    const pixels = new Uint8ClampedArray(bytesPerRow * height);
    const cosX = cosineTable(width, numX);
    const cosY = cosineTable(height, numY);

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let r = 0;
            let g = 0;
            let b = 0;
            for (let j = 0; j < numY; j++) {
                const basisY = cosY[y * numY + j];
                for (let i = 0; i < numX; i++) {
                    const basis = cosX[x * numX + i] * basisY;
                    const color = colors[i + j * numX];
                    r += color[0] * basis;
                    g += color[1] * basis;
                    b += color[2] * basis;
                }
            }

            const offset = 4 * x + y * bytesPerRow;
            pixels[offset] = linearTosRGB(r);
            pixels[offset + 1] = linearTosRGB(g);
            pixels[offset + 2] = linearTosRGB(b);
            pixels[offset + 3] = 255;
        }
    }

    return pixels;
}

// Largest per-component difference (linear colour units) at which two
// BlurHashes still count as the same picture. Re-encoding the same artwork from
// another source file (a track's embedded art vs. the album's folder image)
// moves a few components by a quantization step: measured on a 29k-track
// Jellyfin library, same-art pairs differed by <= 0.052 and genuinely different
// covers by >= 0.106.
const SAME_PICTURE_TOLERANCE = 0.075;

/**
 * True only when two BlurHashes provably describe different pictures: both are
 * well-formed and either their component grids differ or some component
 * differs by more than quantization noise. Missing or malformed input cannot
 * prove anything and returns false.
 */
export function blurHashesDiffer(
    a: null | string | undefined,
    b: null | string | undefined,
): boolean {
    if (!a || !b || a === b || !isWellFormed(a) || !isWellFormed(b)) return false;
    const ca = decodeComponents(a);
    const cb = decodeComponents(b);
    if (ca.numX !== cb.numX || ca.numY !== cb.numY) return true;
    return ca.colors.some((color, i) =>
        color.some((v, c) => Math.abs(v - cb.colors[i][c]) > SAME_PICTURE_TOLERANCE),
    );
}

// cos(PI * position * component / size) for every position and component.
function cosineTable(size: number, components: number): Float64Array {
    const table = new Float64Array(size * components);
    for (let p = 0; p < size; p++) {
        for (let c = 0; c < components; c++) {
            table[p * components + c] = Math.cos((Math.PI * p * c) / size);
        }
    }
    return table;
}

function decode83(input: string): number {
    let value = 0;
    for (let i = 0; i < input.length; i++) {
        value = value * 83 + BASE83_ALPHABET.indexOf(input[i]);
    }
    return value;
}

function decodeAC(value: number, maximumValue: number): Color {
    const quantR = Math.floor(value / (19 * 19));
    const quantG = Math.floor(value / 19) % 19;
    const quantB = value % 19;
    return [
        signPow((quantR - 9) / 9, 2.0) * maximumValue,
        signPow((quantG - 9) / 9, 2.0) * maximumValue,
        signPow((quantB - 9) / 9, 2.0) * maximumValue,
    ];
}

function decodeComponents(blurhash: string): { colors: Color[]; numX: number; numY: number } {
    const sizeFlag = decode83(blurhash[0]);
    const numY = Math.floor(sizeFlag / 9) + 1;
    const numX = (sizeFlag % 9) + 1;

    const quantisedMaximumValue = decode83(blurhash[1]);
    const maximumValue = (quantisedMaximumValue + 1) / 166;

    const colors: Color[] = new Array(numX * numY);
    for (let i = 0; i < colors.length; i++) {
        if (i === 0) {
            colors[i] = decodeDC(decode83(blurhash.substring(2, 6)));
        } else {
            colors[i] = decodeAC(decode83(blurhash.substring(4 + i * 2, 6 + i * 2)), maximumValue);
        }
    }
    return { colors, numX, numY };
}

function decodeDC(value: number): Color {
    const r = value >> 16;
    const g = (value >> 8) & 255;
    const b = value & 255;
    return [sRGBToLinear(r), sRGBToLinear(g), sRGBToLinear(b)];
}

function isWellFormed(blurhash: string): boolean {
    if (blurhash.length < 6) return false;
    for (const ch of blurhash) {
        if (!BASE83_ALPHABET.includes(ch)) return false;
    }
    const sizeFlag = decode83(blurhash[0]);
    const numY = Math.floor(sizeFlag / 9) + 1;
    const numX = (sizeFlag % 9) + 1;
    return blurhash.length === 4 + 2 * numX * numY;
}

function linearTosRGB(value: number): number {
    const v = Math.max(0, Math.min(1, value));
    return v <= 0.0031308
        ? Math.trunc(v * 12.92 * 255 + 0.5)
        : Math.trunc((1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255 + 0.5);
}

function sign(n: number): number {
    return n < 0 ? -1 : 1;
}

function signPow(value: number, exponent: number): number {
    return sign(value) * Math.pow(Math.abs(value), exponent);
}

function sRGBToLinear(value: number): number {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
