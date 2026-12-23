// The gradients audioMotion ships with; every other name has to be registered first.
export const builtInGradients = ['classic', 'prism', 'rainbow', 'steelblue', 'orangered'];

/**
 * Gradient names are Select values and Mantine throws on a duplicate one, so an
 * incoming gradient replaces the existing one of the same name.
 */
export const mergeGradients = <T extends { name: string }>(existing: T[], incoming: T[]): T[] => [
    ...new Map([...existing, ...incoming].map((gradient) => [gradient.name, gradient])).values(),
];

/** `name`, numbered if a built-in or another custom gradient already has it. */
export const uniqueGradientName = (name: string, customNames: string[]): string => {
    const taken = [...builtInGradients, ...customNames];
    if (!taken.includes(name)) return name;

    const baseName = name.replace(/\s+\(\d+\)$/, '');
    let counter = 1;
    while (taken.includes(`${baseName} (${counter})`)) {
        counter++;
    }
    return `${baseName} (${counter})`;
};
