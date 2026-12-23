import DomPurify, { Config } from 'dompurify';

const SANITIZE_OPTIONS: Config = {
    ALLOWED_ATTR: ['href'],
    ALLOWED_TAGS: ['a', 'b', 'div', 'em', 'i', 'p', 'span', 'strong', 'ruby', 'rt', 'rp'],
    // allow http://, https://, and // (mapped to https)
    ALLOWED_URI_REGEXP: /^(http(s?):)?\/\/.+/i,
};

const regex = /(url\(["'](?!data:))/gim;

// Stricter than `regex`: also matches unquoted urls, image-set() and CSS escapes,
// which survive verbatim in the raw text of declarations that use var().
const unsafeCssText = /url\((?!\s*["']?data:)|image-set\(|\\/i;

// `content` and custom properties are forced !important so they override the theme, except in
// keyframes, where browsers ignore !important declarations.
const addStyles = (output: string[], styles: CSSStyleDeclaration, important = true) => {
    // cssText keeps shorthands that use var(), whose longhands read back empty.
    if (!unsafeCssText.test(styles.cssText)) {
        for (const key of Array.from(styles)) {
            if (important && (key === 'content' || key.startsWith('--'))) {
                styles.setProperty(key, styles.getPropertyValue(key), 'important');
            }
        }
        output.push(styles.cssText);
        return;
    }

    for (let prop = 0; prop < styles.length; prop += 1) {
        const key = styles[prop] as string;
        if (key !== 'content' && styles[key]) {
            const value = styles[key];
            const priority = styles.getPropertyPriority(key as string);
            const priorityString = priority === 'important' ? ` !important` : '';
            if (typeof value === 'string') {
                if (!value.match(regex)) {
                    output.push(`${key}:${value}${priorityString};`);
                }
            } else if (typeof value === 'number') {
                output.push(`${key}:${value}${priorityString};`);
            }
        } else if (styles.getPropertyValue(key)) {
            const priorityString = important ? ' !important' : '';
            output.push(`${key}: ${styles.getPropertyValue(key)}${priorityString};`);
        }
    }
};

const addCssRules = (rules: CSSRuleList, output: string[]) => {
    // Source order matters: later rules override earlier ones.
    for (let index = 0; index < rules.length; index += 1) {
        const rule = rules[index];
        if (rule.constructor.name === 'CSSStyleRule') {
            const cssRule = rule as CSSStyleRule;
            output.push(`${cssRule.selectorText} {`);
            if (cssRule.style) {
                addStyles(output, cssRule.style);
            }
            output.push('}');
        } else if (rule.constructor.name === 'CSSMediaRule') {
            const mediaRule = rule as CSSMediaRule;
            output.push(`@media ${mediaRule.media.mediaText}{`);
            addCssRules(mediaRule.cssRules, output);
            output.push('}');
        } else if (rule.constructor.name === 'CSSKeyframesRule') {
            const keyFrameRule = rule as CSSKeyframesRule;
            // `name` is unescaped: written raw, a quoted name could close the rule and add others.
            output.push(`@keyframes ${CSS.escape(keyFrameRule.name)}{`);
            for (let i = 0; i < keyFrameRule.cssRules.length; i += 1) {
                const frame = keyFrameRule.cssRules[i];
                if (frame.constructor.name === 'CSSKeyframeRule') {
                    const keyframeRule = frame as CSSKeyframeRule;
                    if (keyframeRule.keyText) {
                        output.push(`${keyframeRule.keyText}{`);
                        if (keyframeRule.style) {
                            addStyles(output, keyframeRule.style, false);
                        }
                        output.push('}');
                    }
                }
            }
            output.push('}');
        }
    }
};

DomPurify.addHook('afterSanitizeAttributes', (node: Element) => {
    if (node.tagName === 'A') {
        if (node.getAttribute('href')?.startsWith('//')) {
            node.setAttribute('href', `https:${node.getAttribute('href')}`);
        }
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
    }
});

(DomPurify as any).addHook('uponSanitizeElement', (node: Element) => {
    if (node.tagName === 'STYLE') {
        const rules = (node as HTMLStyleElement).sheet?.cssRules;
        if (rules) {
            const output: string[] = [];
            addCssRules(rules, output);
            node.textContent = output.join('\n');
        }
    }
});

export const sanitize = (text: string): string => {
    return DomPurify.sanitize(text, SANITIZE_OPTIONS);
};

export const sanitizeCss = (text: string): string => {
    return (DomPurify as any).sanitize(text, {
        ALLOWED_ATTR: [],
        ALLOWED_TAGS: ['style'],
        RETURN_DOM: true,
        WHOLE_DOCUMENT: true,
    }).innerText;
};
