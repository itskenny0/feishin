/**
 * The builds name CSS-module classes `fs-[file name]-[class]`, so two modules
 * with the same file name share every class name they both declare, and the one
 * whose chunk loads last restyles the other.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Neither module overrides the other on these. The one difference is a fade
// transition on the visualizer controls, which only one side declares.
const ALLOWED = new Set([
    'title-column.module.css .active',
    'visualizer.module.css .icon-group',
    'visualizer.module.css .icon-group-top',
]);

const classNames = (file: string) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const selectors = css.match(/[^{};]+(?=\{)/g) ?? [];
    return new Set(selectors.join(' ').match(/\.[a-zA-Z][\w-]*/g));
};

describe('CSS module class names', () => {
    it('are not shared by two modules with the same file name', () => {
        const src = path.resolve(__dirname, '../..');
        const declared = new Set<string>();
        const shared: string[] = [];

        for (const file of readdirSync(src, { recursive: true }) as string[]) {
            if (!file.endsWith('.module.css')) continue;
            for (const className of classNames(path.join(src, file))) {
                const key = `${path.basename(file)} ${className}`;
                if (declared.has(key) && !ALLOWED.has(key)) shared.push(key);
                declared.add(key);
            }
        }

        expect(declared.size).toBeGreaterThan(0);
        expect(shared).toEqual([]);
    });
});
