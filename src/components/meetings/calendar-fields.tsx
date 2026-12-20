"use client";
import { editorText } from "@/i18n";
import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { calendarColors as colors } from "./calendar-colors";
import styles from "./meetings.module.css";
function CalendarSpacesField({
  spaces,
  value,
  onValueChange,
  disabled,
  hint = editorText("Выберите хотя бы одно пространство."),
}: {
  spaces: readonly { id: string; name: string; disabled?: boolean }[];
  value: string[];
  onValueChange(value: string[]): void;
  disabled?: boolean;
  hint?: string;
}) {
  const id = useId();
  const names = spaces.filter((s) => value.includes(s.id)).map((s) => s.name);
  return (
    <div className={styles.field}>
      <Label id={`${id}-label`} htmlFor={id}>
        {editorText("Пространства")}
      </Label>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            disabled={disabled}
            className="w-full justify-between font-normal"
            aria-labelledby={`${id}-label ${id}-value`}
            aria-describedby={`${id}-hint`}
          >
            <span id={`${id}-value`} className="min-w-0 truncate">
              {names.length
                ? names.length > 2
                  ? `${names.slice(0, 2).join(", ")} ${editorText("и ещё")} ${names.length - 2}`
                  : names.join(", ")
                : editorText("Выберите пространства")}
            </span>
            <ChevronDown size={16} className="text-muted-foreground" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          collisionPadding={12}
          className={styles.actionMenu}
          aria-labelledby={`${id}-label`}
        >
          {spaces.map((s) => (
            <DropdownMenuCheckboxItem
              key={s.id}
              disabled={s.disabled && !value.includes(s.id)}
              checked={value.includes(s.id)}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(checked) =>
                onValueChange(checked ? [...new Set([...value, s.id])] : value.filter((v) => v !== s.id))
              }
            >
              <span className="min-w-0 break-words whitespace-normal">{s.name}</span>
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <p id={`${id}-hint`} className="ui-meta">
        {hint}
      </p>
    </div>
  );
}

export function CalendarFields({
  name,
  onNameChange,
  nameLocked = false,
  autoFocus = !nameLocked,
  color,
  onColorChange,
  spaces,
  selectedSpaces,
  onSpacesChange,
  disabled,
  spacesHint,
}: {
  name: string;
  onNameChange?(name: string): void;
  nameLocked?: boolean;
  autoFocus?: boolean;
  color: string;
  onColorChange(color: string): void;
  spaces: readonly { id: string; name: string; disabled?: boolean }[];
  selectedSpaces: string[];
  onSpacesChange(spaces: string[]): void;
  disabled?: boolean;
  spacesHint?: string;
}) {
  const id = useId();
  return (
    <fieldset disabled={disabled} className={styles.form}>
      <div className={styles.field}>
        <Label htmlFor={`${id}-name`}>{editorText("Название календаря")}</Label>
        <Input
          id={`${id}-name`}
          autoFocus={autoFocus}
          required={!nameLocked}
          disabled={nameLocked || disabled}
          maxLength={120}
          value={name}
          onChange={(event) => onNameChange?.(event.target.value)}
        />
      </div>
      <div className={styles.field}>
        <Label htmlFor={`${id}-color`}>{editorText("Цвет")}</Label>
        <Select value={color} onValueChange={onColorChange} disabled={disabled}>
          <SelectTrigger id={`${id}-color`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent className={styles.colors}>
            {colors.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                <span className={styles.dot} style={{ background: c.value }} />
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <CalendarSpacesField
        spaces={spaces}
        value={selectedSpaces}
        onValueChange={onSpacesChange}
        disabled={disabled}
        hint={spacesHint}
      />
    </fieldset>
  );
}
