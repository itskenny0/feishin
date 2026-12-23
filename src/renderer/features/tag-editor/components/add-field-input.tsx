import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { KNOWN_TAG_MAP, resolveTagKey } from '../utils/known-tags';
import { hasHighlightedOption } from '../utils/utils';

import { ActionIcon } from '/@/shared/components/action-icon/action-icon';
import { Autocomplete } from '/@/shared/components/autocomplete/autocomplete';
import { Group } from '/@/shared/components/group/group';

interface AddFieldInputProps {
    availableFields: Array<{ label: string; value: string }>;
    existingFieldKeys: string[];
    onAddField: (key: string) => void;
}

export const AddFieldInput = ({
    availableFields,
    existingFieldKeys,
    onAddField,
}: AddFieldInputProps) => {
    const { t } = useTranslation();
    const skipNextOnChangeResetRef = useRef(false);
    const [input, setInput] = useState('');
    const [duplicateAttempted, setDuplicateAttempted] = useState(false);

    const trimmedInput = input.trim();
    const resolvedInputKey = trimmedInput ? resolveTagKey(trimmedInput) : '';
    const isKnownTag = Boolean(resolvedInputKey && KNOWN_TAG_MAP.has(resolvedInputKey));
    const customKeyError =
        trimmedInput && !isKnownTag
            ? trimmedInput.includes('=')
                ? t('page.itemDetail.tagKeyNoEquals')
                : // eslint-disable-next-line no-control-regex
                  /[^\x00-\x7F]/.test(trimmedInput)
                  ? t('page.itemDetail.tagKeyAsciiOnly')
                  : null
            : null;

    const duplicateError =
        trimmedInput && !customKeyError && existingFieldKeys.includes(resolvedInputKey)
            ? t('page.itemDetail.fieldAlreadyExists')
            : null;
    const fieldError = customKeyError ?? (duplicateAttempted ? duplicateError : null);

    const addField = (key: string): boolean => {
        const trimmed = key.trim();
        if (!trimmed) return false;

        const normalizedKey = resolveTagKey(trimmed);
        const isKnown = KNOWN_TAG_MAP.has(normalizedKey);
        if (
            !isKnown &&
            (trimmed.includes('=') || // eslint-disable-next-line no-control-regex
                /[^\x00-\x7F]/.test(trimmed))
        )
            return false;

        if (existingFieldKeys.includes(normalizedKey)) {
            setDuplicateAttempted(true);
            return false;
        }

        setDuplicateAttempted(false);
        setInput('');
        onAddField(normalizedKey);
        return true;
    };

    return (
        <Group>
            <Autocomplete
                data={availableFields}
                error={fieldError}
                flex={1}
                onChange={(value) => {
                    setInput(value);
                    if (skipNextOnChangeResetRef.current) {
                        skipNextOnChangeResetRef.current = false;
                    } else {
                        setDuplicateAttempted(false);
                    }
                }}
                onKeyDown={(event) => {
                    if (event.key === 'Enter' && !hasHighlightedOption(event.currentTarget)) {
                        addField(input);
                    }
                }}
                onOptionSubmit={(value) => {
                    skipNextOnChangeResetRef.current = true;
                    const added = addField(value);
                    if (added) {
                        queueMicrotask(() => setInput(''));
                    }
                }}
                placeholder={t('page.itemDetail.addField', 'Add field…')}
                value={input}
            />
            <ActionIcon
                aria-label={t('common.add')}
                disabled={!!fieldError}
                icon="add"
                onClick={() => addField(input)}
                variant="filled"
            />
        </Group>
    );
};
