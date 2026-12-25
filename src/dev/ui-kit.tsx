import { useLayoutEffect, useState, type ReactNode } from "react";
import { CalendarDays, Check, ChevronRight, FileText, MoreHorizontal, Plus, Search, Trash2 } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { Message, MessageContent, MessageFooter } from "@/components/ui/message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from "@/components/ui/combobox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { applyJournalTheme, type ResolvedJournalTheme } from "@/lib/client/journal-theme";
import { CollectionExamples, NavigationExamples, SurfaceExamples } from "./ui-kit-library";
import { CompositionExamples } from "./ui-kit-compositions";

const colors = [
  "background",
  "surface",
  "popover",
  "accent",
  "brand",
  "brand-hover",
  "brand-soft",
  "border",
  "border-strong",
  "foreground",
  "muted-foreground",
  "destructive",
];
const destinations = ["Personal", "Work", "Project with a long folder name"];

function Section({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="grid min-w-0 gap-4 border-t py-6">
      <h2 id={id} className="ui-section-title">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function UiKit() {
  const [theme, setTheme] = useState<ResolvedJournalTheme>("light");
  const [completed, setCompleted] = useState(true);
  useLayoutEffect(() => applyJournalTheme(theme), [theme]);

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 md:px-8">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="ui-page-title">Plumb UI Kit</h1>
        <RadioGroup
          aria-label="Theme"
          value={theme}
          onValueChange={(value: ResolvedJournalTheme) => setTheme(value)}
          className="flex items-center gap-4"
        >
          <label className="flex min-h-control items-center gap-2">
            <RadioGroupItem value="light" />
            Light
          </label>
          <label className="flex min-h-control items-center gap-2">
            <RadioGroupItem value="dark" />
            Dark
          </label>
        </RadioGroup>
      </header>

      <Section title="Chat messages" id="kit-chat">
        <Message align="end">
          <MessageContent>
            <Bubble variant="muted" align="end">
              <BubbleContent>When does the workshop start?</BubbleContent>
            </Bubble>
          </MessageContent>
        </Message>
        <Message align="start">
          <MessageContent>
            <p>The workshop starts at 10 am.</p>
            <MessageFooter className="text-muted-foreground">Sample reply</MessageFooter>
          </MessageContent>
        </Message>
      </Section>
      <Section title="Controls and states" id="kit-controls">
        <div className="flex flex-wrap items-center gap-2">
          <Button>
            <Plus aria-hidden="true" />
            Create
          </Button>
          <Button variant="outline">Cancel</Button>
          <Button variant="ghost">Details</Button>
          <Button variant="destructive">
            <Trash2 aria-hidden="true" />
            Delete
          </Button>
          <Button variant="outline" disabled>
            Disabled
          </Button>
          <Button disabled aria-busy="true">
            <Spinner aria-hidden="true" />
            Saving…
          </Button>
          <Toggle defaultPressed variant="outline">
            Selected
          </Toggle>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-compact" aria-label="Example actions">
                <MoreHorizontal aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Example actions</TooltipContent>
          </Tooltip>
        </div>

        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="kit-title">Title</Label>
            <Input id="kit-title" placeholder="Note title" defaultValue="Ideas for the week" />
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="kit-disabled">Disabled input</Label>
            <Input id="kit-disabled" disabled value="View only" />
          </div>
          <div className="grid min-w-0 content-start gap-2">
            <Label htmlFor="kit-invalid">Folder name</Label>
            <Input id="kit-invalid" defaultValue="Project" aria-invalid="true" aria-describedby="kit-invalid-help" />
            <p id="kit-invalid-help" className="text-sm text-destructive">
              A folder with this name already exists.
            </p>
          </div>
          <div className="grid min-w-0 content-start gap-2">
            <Label htmlFor="kit-select">Workspace</Label>
            <Select defaultValue="personal">
              <SelectTrigger id="kit-select" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectItem value="personal">Personal</SelectItem>
                <SelectItem value="work">Work</SelectItem>
                <SelectItem value="unavailable" disabled>
                  Unavailable workspace
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid min-w-0 content-start gap-2">
            <Label htmlFor="kit-combobox">Move to folder</Label>
            <Combobox items={destinations}>
              <ComboboxInput id="kit-combobox" placeholder="Find a folder" showClear />
              <ComboboxContent>
                <ComboboxEmpty>No folders found</ComboboxEmpty>
                <ComboboxList>
                  {(folder: string) => (
                    <ComboboxItem key={folder} value={folder}>
                      {folder}
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="kit-description">Description</Label>
            <Textarea id="kit-description" defaultValue="Write down the next step." />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <label className="flex min-h-control items-center gap-2">
            <Checkbox checked={completed} onCheckedChange={(value) => setCompleted(value === true)} />
            Show completed
          </label>
          <label className="flex min-h-control items-center gap-2">
            <Switch defaultChecked />
            Recognize dates
          </label>
          <RadioGroup className="flex flex-wrap gap-4" aria-label="Search scope" defaultValue="all">
            <label className="flex min-h-control items-center gap-2">
              <RadioGroupItem value="all" />
              All notes
            </label>
            <label className="flex min-h-control items-center gap-2">
              <RadioGroupItem value="current" />
              Current workspace
            </label>
          </RadioGroup>
        </div>
      </Section>

      <Section title="Menus and overlays" id="kit-overlays">
        <div className="flex flex-wrap items-center gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline">Actions menu</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-64">
              <DropdownMenuItem>
                <FileText aria-hidden="true" />
                Open note
              </DropdownMenuItem>
              <DropdownMenuCheckboxItem checked={completed} onCheckedChange={setCompleted}>
                Show completed
              </DropdownMenuCheckboxItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem>Personal</DropdownMenuItem>
                  <DropdownMenuItem>Work</DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuItem disabled>Unavailable action</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive">
                <Trash2 aria-hidden="true" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Popover>
            <PopoverTrigger asChild>
              <Button variant="outline">Example popover</Button>
            </PopoverTrigger>
            <PopoverContent aria-labelledby="kit-popover-title">
              <PopoverHeader>
                <PopoverTitle id="kit-popover-title">Note preferences</PopoverTitle>
                <PopoverDescription>Only this example is affected.</PopoverDescription>
              </PopoverHeader>
              <Label htmlFor="kit-popover-input">Title</Label>
              <Input id="kit-popover-input" defaultValue="Plan" />
            </PopoverContent>
          </Popover>
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline">Example dialog</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>New folder</DialogTitle>
                <DialogDescription>Enter a name for the project’s notes.</DialogDescription>
              </DialogHeader>
              <div className="grid gap-2">
                <Label htmlFor="kit-folder">Name</Label>
                <Input id="kit-folder" defaultValue="Weekly plan" />
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline">Cancel</Button>
                </DialogClose>
                <DialogClose asChild>
                  <Button>Create folder</Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button variant="outline">Example confirmation</Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogMedia>
                  <FileText aria-hidden="true" />
                </AlertDialogMedia>
                <AlertDialogTitle>Delete the example note?</AlertDialogTitle>
                <AlertDialogDescription>This action only affects the preview.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction variant="destructive">Delete</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>

        <Tabs defaultValue="notes">
          <TabsList aria-label="Example views">
            <TabsTrigger value="notes">Notes</TabsTrigger>
            <TabsTrigger value="tasks">Tasks</TabsTrigger>
            <TabsTrigger value="archived" disabled>
              Archived
            </TabsTrigger>
          </TabsList>
          <TabsContent value="notes">Notes without a journal date.</TabsContent>
          <TabsContent value="tasks">Tasks collected from your notes.</TabsContent>
        </Tabs>
        <Accordion type="single" collapsible>
          <AccordionItem value="details">
            <AccordionTrigger>Advanced preferences</AccordionTrigger>
            <AccordionContent>Open and close this group with Enter or Space.</AccordionContent>
          </AccordionItem>
        </Accordion>
      </Section>

      <Section title="Cards, forms and status" id="ui-surfaces">
        <SurfaceExamples />
      </Section>
      <Section title="Navigation controls" id="ui-navigation">
        <NavigationExamples />
      </Section>
      <Section title="Collections and panels" id="ui-collections">
        <CollectionExamples theme={theme} />
      </Section>
      <Section title="Control compositions" id="ui-compositions">
        <CompositionExamples />
      </Section>
      <Section title="Typography, icons and colors" id="kit-foundations">
        <div className="grid gap-2">
          <p className="ui-page-title">Page title</p>
          <p className="ui-section-title">Section title</p>
          <p className="ui-body">Interface body · Inter 14 / 21 px</p>
          <p className="ui-label">Field label</p>
          <p className="ui-meta">Supporting detail · 12 / 18 px</p>
        </div>
        <div className="flex flex-wrap items-end gap-4">
          <span className="grid justify-items-center gap-2 text-xs">
            <ChevronRight size={12} aria-hidden="true" />
            12 px
          </span>
          <span className="grid justify-items-center gap-2 text-xs">
            <Search size={16} aria-hidden="true" />
            16 px
          </span>
          <span className="grid justify-items-center gap-2 text-xs">
            <CalendarDays size={20} aria-hidden="true" />
            20 px
          </span>
          <span className="grid justify-items-center gap-2 text-xs">
            <FileText size={24} aria-hidden="true" />
            24 px
          </span>
          <Badge>
            <Check aria-hidden="true" />
            Saved
          </Badge>
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {colors.map((color) => (
            <div key={color} className="flex min-w-0 flex-col gap-2">
              <dt className="order-last break-all text-xs text-muted-foreground">
                <code>--{color}</code>
              </dt>
              <dd className="h-control rounded-md border" style={{ background: `var(--${color})` }} />
            </div>
          ))}
        </dl>
      </Section>
    </main>
  );
}
