import { useMediaQuery as useMantineMediaQuery } from '@mantine/hooks';

// Read matchMedia on the first render: there is no SSR here, and Mantine's
// default reports false first, so every matching caller rendered twice.
export const useMediaQuery = (query: string) =>
    useMantineMediaQuery(query, undefined, { getInitialValueInEffect: false });
