import { useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { TimePicker } from "@/components/ui/time-picker";

export function CompositionExamples() {
  const [time, setTime] = useState("09:00");
  return (
    <>
      <Item variant="outline">
        <ItemContent>
          <ItemTitle>Meeting time</ItemTitle>
          <ItemDescription>Enter a time or choose hours and minutes.</ItemDescription>
        </ItemContent>
        <ItemActions>
          <TimePicker id="kit-meeting-time" label="Meeting time" value={time} onChange={setTime} />
        </ItemActions>
      </Item>
      <Separator />
      <div className="flex flex-wrap gap-2">
        <Sheet>
          <SheetTrigger asChild>
            <Button variant="outline">Open sheet</Button>
          </SheetTrigger>
          <SheetContent>
            <SheetHeader>
              <SheetTitle>Note preview</SheetTitle>
              <SheetDescription>Review the available note details.</SheetDescription>
            </SheetHeader>
            <div className="grid gap-3 px-4" role="status" aria-label="Loading preview">
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
            <SheetClose asChild>
              <Button className="mx-4 self-start">Done</Button>
            </SheetClose>
          </SheetContent>
        </Sheet>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <Button variant="outline">Note row · context menu</Button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem>Rename note</ContextMenuItem>
            <ContextMenuItem disabled>Move note</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      </div>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="outline">Show searchable commands</Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-4">
          <Command aria-label="Example commands" className="rounded-lg border">
            <CommandInput aria-label="Filter commands" placeholder="Find an action" />
            <CommandList>
              <CommandEmpty>No matching commands</CommandEmpty>
              <CommandItem>
                <Search aria-hidden="true" />
                Search notes
              </CommandItem>
              <CommandItem disabled>Open archived workspace</CommandItem>
            </CommandList>
          </Command>
        </CollapsibleContent>
      </Collapsible>
    </>
  );
}
