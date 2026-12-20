import { type ComponentProps } from "react";
import type { SpaceSummary } from "./lib/space";
import { useJournalController } from "./components/journal/shared/journal-controller";

export type LibraryScope = { accountId: string; spaces: SpaceSummary[]; defaultSpaceId: string; systemSpaceId: string };
export function useRouter() {
  return useJournalController().router;
}
export function usePathname() {
  return useJournalController().viewPath.split("?")[0];
}
export function useSearchParams() {
  return new URLSearchParams(useJournalController().viewPath.split("?")[1]);
}
export function Link({ href, onClick, ...props }: ComponentProps<"a">) {
  const router = useRouter();
  return (
    <a
      {...props}
      href={href}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || !href) return;
        event.preventDefault();
        router.push(href);
      }}
    />
  );
}
