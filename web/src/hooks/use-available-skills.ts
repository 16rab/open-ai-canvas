import { useInfiniteQuery } from "@tanstack/react-query";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { listSkills } from "@/services/api/skills";
import { useUserStore } from "@/stores/use-user-store";

export function useAvailableSkills(open: boolean, keyword: string) {
    const userId = useUserStore((state) => state.user?.id);
    const search = useDebouncedValue(keyword.trim(), 250);
    const catalog = useInfiniteQuery({
        queryKey: ["skills", "available", userId, search],
        queryFn: ({ pageParam, signal }) => listSkills({ scope: "available", search, page: pageParam, pageSize: 20 }, signal),
        initialPageParam: 1,
        getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.page + 1 : undefined),
        enabled: open && Boolean(userId),
        staleTime: 30_000,
    });
    return { catalog, search, skills: catalog.data?.pages.flatMap((page) => page.skills) || [] };
}
