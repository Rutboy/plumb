"use client";

import { usePathname, useSearchParams } from "@/navigation";

/** URL state stays in returnTo, so links also work after reload and in new tabs. */
export function useNoteListSource() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams?.toString() ?? "";
  return `${pathname ?? ""}${query ? `?${query}` : ""}`;
}
