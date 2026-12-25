import { editorText as t } from "@/i18n";

import { useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import styles from "./save-note.module.css";

export function MiddleName({ value }: { value: string }) {
  const points = Array.from(value);
  const long = points.length > 24;
  return (
    <span className={styles.middleName} aria-hidden="true">
      <span className={styles.namePrefix}>{long ? points.slice(0, -12).join("") : value}</span>
      {long && <span className={styles.nameSuffix}>{points.slice(-12).join("")}</span>}
    </span>
  );
}

export function FolderPicker({
  folders,
  value,
  disabled,
  onChange,
  id = "save-note-folder",
}: {
  folders: { id: string; path: string }[];
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pointerOpen = useRef(true);
  const options = [{ id: "root", path: t("Без папки") }, ...folders];
  const label = options.find((folder) => folder.id === value)?.path ?? t("Папка недоступна");
  const search = folders.length > 8;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={id === "save-note-folder" ? "save-folder-popup" : `${id}-popup`}
          aria-label={t("Папка") + " · " + label}
          disabled={disabled}
          className="w-full justify-between font-normal"
          onPointerDown={() => {
            pointerOpen.current = true;
          }}
          onKeyDown={(event) => {
            if (["Enter", " ", "ArrowDown"].includes(event.key)) pointerOpen.current = false;
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <MiddleName value={label} />
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        id={id === "save-note-folder" ? "save-folder-popup" : `${id}-popup`}
        align="start"
        className={styles.folderPopover}
        aria-label={t("Выбор папки")}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (search && !pointerOpen.current ? input.current : list.current)?.focus({ preventScroll: true });
        }}
      >
        <Command>
          {search && (
            <CommandInput
              ref={input}
              aria-label={t("Найти папку")}
              placeholder={t("Найти папку…")}
              value={query}
              onValueChange={setQuery}
            />
          )}
          <CommandList ref={list} tabIndex={0} label={t("Папки пространства")} className="focus-visible:focus-surface">
            <CommandEmpty role="status">{t("Папки не найдены.")}</CommandEmpty>
            <CommandGroup>
              {options.map((folder) => {
                const parts = folder.path.split(" / ");
                const name = parts.pop()!;
                const parent = parts.join(" / ");
                return (
                  <CommandItem
                    key={folder.id}
                    value={folder.path}
                    aria-label={folder.path}
                    data-checked={value === folder.id}
                    onSelect={() => {
                      onChange(folder.id);
                      setOpen(false);
                      setQuery("");
                    }}
                  >
                    <span className="grid min-w-0 flex-1 gap-1">
                      <span className="line-clamp-2 break-words">{name}</span>
                      {parent && (
                        <span className={`${styles.folderParent} text-xs`}>
                          <MiddleName value={parent} />
                        </span>
                      )}
                    </span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
