import { NavigationTooltip } from "@/components/navigation/tooltip-button";

import { getLanguage, editorText } from "@/i18n";
import { SpaceSettingsDialog } from "@/components/space-settings-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { spaceNameTaken, spaceNameSchema, type SpaceSummary } from "@/lib/space";
import { Check, Layers2, LoaderCircle, Plus, Settings2 } from "lucide-react";
import { useRef, useState, type FormEvent, type ReactNode } from "react";

function createErrorMessage(error: unknown): string {
  const code = (error as Error & { code?: string }).code;
  if (code === "SPACE_NAME_CONFLICT") return editorText("Пространство с таким названием уже существует.");
  return editorText("Не удалось создать пространство. Попробуйте ещё раз.");
}

export function SpaceSwitcher({
  spaces,
  activeSpace,
  onSelect,
  onCreate,
  onUpdated,
  onDelete,
  trigger,
  onOpenSettings,
  leadingItems,
}: {
  spaces: SpaceSummary[];
  activeSpace: SpaceSummary;
  onSelect(space: SpaceSummary): void;
  onCreate(name: string): Promise<SpaceSummary>;
  onUpdated(space: SpaceSummary): void;
  onDelete(id: string): Promise<void>;
  trigger?: ReactNode;
  onOpenSettings?(space: SpaceSummary): void;
  leadingItems?: ReactNode;
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [settingsTarget, setSettingsTarget] = useState<SpaceSummary | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const [submittedError, setError] = useState<string | null>(null);

  const taken = spaceNameTaken(spaces, name);
  const error = submittedError ?? (taken ? editorText("Пространство с таким названием уже существует.") : null);

  function openCreate() {
    setName("");
    setError(null);
    setCreateOpen(true);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busy || taken) return;
    const parsed = spaceNameSchema.safeParse(name);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? editorText("Введите название пространства."));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(parsed.data);
      setCreateOpen(false);
    } catch (caught) {
      setError(createErrorMessage(caught));
      nameRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-switcher">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {trigger ?? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="space-switcher-trigger"
              aria-label={`${editorText("Текущее пространство:")} ${activeSpace.name}`}
            >
              <Layers2 aria-hidden="true" />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" collisionPadding={16} className="space-switcher-menu">
          {leadingItems}
          {spaces.map((space) => (
            <div
              className="group/space flex min-w-0 items-center gap-1 rounded-md focus-within:bg-accent hover:bg-accent"
              key={space.id}
            >
              <DropdownMenuItem
                className="min-w-0 flex-1"
                aria-current={space.id === activeSpace.id ? "true" : undefined}
                onSelect={() => onSelect(space)}
              >
                <Check
                  className={`size-4 ${space.id === activeSpace.id ? "opacity-100" : "opacity-0"}`}
                  aria-hidden="true"
                />
                <span className="truncate">{space.name}</span>
              </DropdownMenuItem>
              <NavigationTooltip label={editorText("Настройки") + " · " + space.name} side="top">
                <DropdownMenuItem
                  className="w-11 shrink-0 justify-center p-0 text-muted-foreground opacity-0 group-hover/space:opacity-100 group-focus-within/space:opacity-100 focus:opacity-100 pointer-coarse:opacity-100"
                  aria-label={`${editorText("Настройки пространства «")}${space.name}${getLanguage() === "ru" ? "»" : "”"}`}
                  onSelect={() => (onOpenSettings ?? setSettingsTarget)(space)}
                >
                  <Settings2 aria-hidden="true" />
                </DropdownMenuItem>
              </NavigationTooltip>
            </div>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={openCreate}>
            <Plus className="size-4" aria-hidden="true" />
            {editorText("Создать пространство")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!busy) setCreateOpen(open);
        }}
      >
        <DialogContent className="[&>[data-slot=dialog-close]]:size-11">
          <form onSubmit={create} className="grid gap-4" noValidate>
            <DialogHeader>
              <DialogTitle>{editorText("Создать пространство")}</DialogTitle>
              <DialogDescription className="sr-only">
                {editorText("Укажите название нового пространства.")}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="new-space-name">{editorText("Название")}</Label>
              <Input
                ref={nameRef}
                readOnly={busy}
                id="new-space-name"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                maxLength={100}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "new-space-name-error" : undefined}
                autoFocus
              />
              {error && (
                <p id="new-space-name-error" className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)} disabled={busy}>
                {editorText("Отмена")}
              </Button>
              <Button type="submit" disabled={busy || taken || !name.trim()}>
                {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
                {busy ? editorText("Создаём…") : editorText("Создать")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {settingsTarget && (
        <SpaceSettingsDialog
          key={settingsTarget.id}
          spaces={spaces}
          space={settingsTarget}
          onOpenChange={(open) => {
            if (!open) setSettingsTarget(null);
          }}
          onUpdated={onUpdated}
          onDeleted={onDelete}
        />
      )}
    </div>
  );
}
