import { useState } from "react";
import { AlertCircle, CalendarDays, Check, File, FolderOpen, PanelLeft, Plus } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis } from "recharts";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AspectRatio } from "@/components/ui/aspect-ratio";
import {
  Attachment,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { Avatar, AvatarBadge, AvatarFallback, AvatarGroup, AvatarGroupCount } from "@/components/ui/avatar";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { Button } from "@/components/ui/button";
import { ButtonGroup, ButtonGroupSeparator } from "@/components/ui/button-group";
import { Calendar } from "@/components/ui/calendar";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Carousel, CarouselContent, CarouselItem, CarouselNext, CarouselPrevious } from "@/components/ui/carousel";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { DirectionProvider } from "@/components/ui/direction";
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Input } from "@/components/ui/input";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { Marker, MarkerContent, MarkerIcon } from "@/components/ui/marker";
import {
  Menubar,
  MenubarCheckboxItem,
  MenubarContent,
  MenubarItem,
  MenubarMenu,
  MenubarShortcut,
  MenubarTrigger,
} from "@/components/ui/menubar";
import {
  NavigationMenu,
  NavigationMenuContent,
  NavigationMenuItem,
  NavigationMenuLink,
  NavigationMenuList,
  NavigationMenuTrigger,
} from "@/components/ui/navigation-menu";
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@/components/ui/pagination";
import { Progress } from "@/components/ui/progress";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Slider } from "@/components/ui/slider";
import { Toaster } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ResolvedJournalTheme } from "@/lib/client/journal-theme";

const sampleDate = new Date(2026, 9, 19);
const chartData = [
  { day: "Mon", notes: 2 },
  { day: "Tue", notes: 4 },
  { day: "Wed", notes: 3 },
];
const chartConfig = { notes: { label: "Notes", color: "var(--primary)" } } satisfies ChartConfig;
const attachmentStates = ["idle", "uploading", "processing", "done", "error"] as const;

export function SurfaceExamples() {
  const [completion, setCompletion] = useState(60);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>October plans</CardTitle>
            <CardDescription>Journal notes and attached files</CardDescription>
          </CardHeader>
          <CardContent>
            <AspectRatio ratio={16 / 5} className="rounded-md bg-muted">
              <div className="grid h-full place-items-center text-muted-foreground">
                <CalendarDays size={24} aria-hidden="true" />
              </div>
            </AspectRatio>
          </CardContent>
          <CardFooter>
            <ButtonGroup aria-label="Note actions">
              <Button variant="outline">
                <Plus aria-hidden="true" />
                New note
              </Button>
              <ButtonGroupSeparator />
              <Button variant="outline">Import</Button>
            </ButtonGroup>
          </CardFooter>
        </Card>
        <Card size="sm" className="self-start">
          <CardHeader>
            <CardTitle>Weekly review</CardTitle>
            <CardDescription>Three notes in this collection</CardDescription>
          </CardHeader>
          <CardContent>
            <AvatarGroup aria-label="Example workspaces">
              <Avatar size="lg" aria-label="Personal workspace" role="img">
                <AvatarFallback>PE</AvatarFallback>
                <AvatarBadge>
                  <Check aria-hidden="true" />
                </AvatarBadge>
              </Avatar>
              <Avatar aria-label="Work workspace" role="img">
                <AvatarFallback>WO</AvatarFallback>
              </Avatar>
              <AvatarGroupCount>+1</AvatarGroupCount>
            </AvatarGroup>
          </CardContent>
          <CardFooter className="flex flex-col items-stretch gap-2">
            <Progress aria-label="Review progress" value={completion} />
            <Slider
              aria-label="Review completion"
              value={[completion]}
              onValueChange={([value]) => setCompletion(value)}
            />
          </CardFooter>
        </Card>
      </div>
      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <Alert>
          <Check aria-hidden="true" />
          <AlertTitle>Export complete</AlertTitle>
          <AlertDescription>The notes are ready to open.</AlertDescription>
        </Alert>
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertTitle>Export failed</AlertTitle>
          <AlertDescription>Choose a writable folder and try again.</AlertDescription>
        </Alert>
      </div>
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FolderOpen aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No files yet</EmptyTitle>
          <EmptyDescription>Attach a file to keep it with this note.</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline">Add file</Button>
        </EmptyContent>
      </Empty>
      <AttachmentGroup aria-label="Attachment states">
        {attachmentStates.map((state) => (
          <Attachment key={state} state={state} size={state === "idle" ? "sm" : "default"}>
            <AttachmentMedia>
              <File aria-hidden="true" />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>Review.md</AttachmentTitle>
              <AttachmentDescription>{state}</AttachmentDescription>
            </AttachmentContent>
          </Attachment>
        ))}
      </AttachmentGroup>
      <Marker variant="separator">
        <MarkerIcon>
          <CalendarDays />
        </MarkerIcon>
        <MarkerContent>19 October</MarkerContent>
      </Marker>
      <FieldSet>
        <FieldLegend>Workspace details</FieldLegend>
        <FieldGroup>
          <Field data-invalid>
            <FieldLabel htmlFor="kit-workspace-name">Workspace name</FieldLabel>
            <Input
              id="kit-workspace-name"
              aria-invalid
              aria-describedby="kit-workspace-error"
              defaultValue="Personal"
            />
            <FieldError id="kit-workspace-error">That name is already in use.</FieldError>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="kit-reminders">Show reminders</FieldLabel>
              <FieldDescription>Display upcoming dates alongside this workspace.</FieldDescription>
            </FieldContent>
            <Switch id="kit-reminders" defaultChecked />
          </Field>
        </FieldGroup>
      </FieldSet>
    </>
  );
}

export function NavigationExamples() {
  const [page, setPage] = useState(2);
  const [archived, setArchived] = useState(false);
  return (
    <>
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink href="#ui-navigation">Workspaces</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>October plans</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      <Menubar aria-label="Workspace commands" className="w-fit">
        <MenubarMenu>
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarContent>
            <MenubarItem>
              New note
              <MenubarShortcut>
                <KbdGroup>
                  <Kbd>Ctrl</Kbd>
                  <Kbd>N</Kbd>
                </KbdGroup>
              </MenubarShortcut>
            </MenubarItem>
            <MenubarItem disabled>Print</MenubarItem>
          </MenubarContent>
        </MenubarMenu>
        <MenubarMenu>
          <MenubarTrigger>View</MenubarTrigger>
          <MenubarContent>
            <MenubarCheckboxItem checked={archived} onCheckedChange={setArchived}>
              Show archived notes
            </MenubarCheckboxItem>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
      <NavigationMenu aria-label="Example library sections" viewport={false}>
        <NavigationMenuList className="flex-wrap">
          <NavigationMenuItem>
            <NavigationMenuTrigger>Library</NavigationMenuTrigger>
            <NavigationMenuContent>
              <NavigationMenuLink href="#ui-collections">Local files</NavigationMenuLink>
              <NavigationMenuLink href="#ui-navigation">Workspaces</NavigationMenuLink>
            </NavigationMenuContent>
          </NavigationMenuItem>
          <NavigationMenuItem>
            <HoverCard>
              <HoverCardTrigger asChild>
                <NavigationMenuLink href="#ui-collections">Weekly review</NavigationMenuLink>
              </HoverCardTrigger>
              <HoverCardContent>Three notes and one file in this review.</HoverCardContent>
            </HoverCard>
          </NavigationMenuItem>
        </NavigationMenuList>
      </NavigationMenu>
      <Pagination aria-label="Example pages">
        <PaginationContent className="flex-wrap">
          <PaginationItem>
            <PaginationPrevious
              href="#ui-navigation"
              text="Previous"
              onClick={(event) => {
                event.preventDefault();
                setPage(Math.max(1, page - 1));
              }}
            />
          </PaginationItem>
          {[1, 2, 3].map((number) => (
            <PaginationItem key={number}>
              <PaginationLink
                href="#ui-navigation"
                isActive={page === number}
                onClick={(event) => {
                  event.preventDefault();
                  setPage(number);
                }}
              >
                {number}
              </PaginationLink>
            </PaginationItem>
          ))}
          <PaginationItem>
            <PaginationNext
              href="#ui-navigation"
              text="Next"
              onClick={(event) => {
                event.preventDefault();
                setPage(Math.min(3, page + 1));
              }}
            />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </>
  );
}

export function CollectionExamples({ theme }: { theme: ResolvedJournalTheme }) {
  const [date, setDate] = useState<Date | undefined>(sampleDate);
  return (
    <>
      <div className="flex flex-wrap items-start gap-4">
        <Drawer>
          <DrawerTrigger asChild>
            <Button variant="outline">Open drawer</Button>
          </DrawerTrigger>
          <DrawerContent>
            <DrawerHeader>
              <DrawerTitle>Note details</DrawerTitle>
              <DrawerDescription>Review a local note.</DrawerDescription>
            </DrawerHeader>
            <DrawerFooter>
              <DrawerClose asChild>
                <Button>Done</Button>
              </DrawerClose>
            </DrawerFooter>
          </DrawerContent>
        </Drawer>
        <Button variant="outline" onClick={() => toast.success("Notes exported")}>
          Show notification
        </Button>
        <Toaster theme={theme} />
      </div>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <ScrollArea className="h-48 rounded-lg border" type="always">
            <Table>
              <TableCaption>Workspace files</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">File</TableHead>
                  <TableHead scope="col">Type</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {["Planning", "Reviews", "Notes", "Agenda", "Decisions", "Archive"].map((file) => (
                  <TableRow key={file}>
                    <TableCell>{file}</TableCell>
                    <TableCell>Markdown</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollArea>
          <ChartContainer config={chartConfig} className="w-full" aria-label="Notes written by day">
            <BarChart data={chartData}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="day" tick={{ fill: "var(--muted-foreground)" }} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <Bar dataKey="notes" fill="var(--color-notes)" isAnimationActive={false} />
            </BarChart>
          </ChartContainer>
        </div>
        <div className="grid min-w-0 gap-4">
          <DirectionProvider dir="rtl">
            <Calendar mode="single" dir="rtl" defaultMonth={sampleDate} selected={date} onSelect={setDate} />
          </DirectionProvider>
          <ResizablePanelGroup orientation="horizontal" className="min-h-24 rounded-lg border">
            <ResizablePanel defaultSize="40%" minSize="20%">
              <div className="p-3">
                <PanelLeft aria-hidden="true" /> Files
              </div>
            </ResizablePanel>
            <ResizableHandle withHandle aria-label="Resize file panel" />
            <ResizablePanel defaultSize="60%" minSize="20%">
              <div className="p-3">Preview</div>
            </ResizablePanel>
          </ResizablePanelGroup>
        </div>
      </div>
      <div className="px-12">
        <Carousel aria-label="Sample notes">
          <CarouselContent>
            {["Planning", "Review", "Follow-up"].map((title) => (
              <CarouselItem key={title}>
                <Card size="sm">
                  <CardHeader>
                    <CardTitle>{title}</CardTitle>
                  </CardHeader>
                </Card>
              </CarouselItem>
            ))}
          </CarouselContent>
          <CarouselPrevious />
          <CarouselNext />
        </Carousel>
      </div>
    </>
  );
}
