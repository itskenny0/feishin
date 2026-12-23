import { useLocalStorage as useMantineLocalStorage, type UseStorageOptions } from '@mantine/hooks';

// Read storage on the first render: there is no SSR here, and Mantine's default
// returns defaultValue first, which form initial values then keep forever.
export const useLocalStorage = ((props: UseStorageOptions<any>) =>
    useMantineLocalStorage({
        getInitialValueInEffect: false,
        ...props,
    })) as typeof useMantineLocalStorage;
