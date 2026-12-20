"use client";
import { editorText } from "@/i18n";
import { useId, useState } from "react";
import { Filter, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  EMPTY_FOLDER_FILTERS,
  folderFilterLabel,
  folderFiltersCount,
  toggleFolderFilter,
  type FolderFilterOptions,
  type FolderFilters,
} from "@/lib/folder-filters";

type Props = { filters: FolderFilters; options: FolderFilterOptions; onChange: (filters: FolderFilters) => void };
export function FolderFiltersControl({ filters, options, onChange }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const count = folderFiltersCount(filters);
  const normalizedQuery = query.trim().replace(/^[#@]/, "").normalize("NFC").toLocaleLowerCase("ru-RU");
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          className="folder-filters-trigger"
          aria-label={editorText("Фильтры")}
          aria-describedby={count ? `${id}-count` : undefined}
          data-active={count > 0 || undefined}
        >
          <Filter aria-hidden="true" />
          {editorText("Фильтры")}
          {count > 0 && (
            <>
              <span className="folder-filters-count" aria-hidden="true">
                {count}
              </span>
              <span id={`${id}-count`} className="sr-only">
                {editorText("Выбрано фильтров:")} {count}
              </span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="folder-filters-panel" aria-label={editorText("Фильтры папки")}>
        <p className="folder-filters-title">{editorText("Фильтры папки")}</p>
        {options.tags.length + options.mentions.length > 10 && (
          <Input
            placeholder={editorText("Найти тег или упоминание")}
            aria-label={editorText("Найти тег или упоминание")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        {(["tags", "mentions"] as const).map((group) => {
          const filtered = options[group].filter((option) =>
            option.label.normalize("NFC").toLocaleLowerCase("ru-RU").includes(normalizedQuery),
          );
          return (
            <fieldset key={group} className="folder-filter-group">
              <legend>{group === "tags" ? editorText("Теги") : editorText("Упоминания")}</legend>
              <div className="folder-filter-options">
                {filtered.map((option, index) => (
                  <label key={option.value} htmlFor={`${id}-${group}-${index}`} className="folder-filter-option">
                    <Checkbox
                      id={`${id}-${group}-${index}`}
                      aria-label={
                        option.label +
                        (group === "mentions"
                          ? option.value.startsWith("member:")
                            ? editorText("· участник")
                            : editorText("· текст")
                          : "")
                      }
                      checked={filters[group].includes(option.value)}
                      onCheckedChange={() => onChange(toggleFolderFilter(filters, group, option.value))}
                    />
                    <span>
                      {option.label}
                      {group === "mentions" && (
                        <small>
                          {option.value.startsWith("member:") ? editorText("· участник") : editorText("· текст")}
                        </small>
                      )}
                    </span>
                  </label>
                ))}
                {filtered.length === 0 && (
                  <p className="folder-filter-empty">
                    {options[group].length
                      ? editorText("Совпадений нет")
                      : group === "tags"
                        ? editorText("В папке нет тегов")
                        : editorText("В папке нет упоминаний")}
                  </p>
                )}
              </div>
            </fieldset>
          );
        })}
        {count > 0 && (
          <Button variant="ghost" size="default" onClick={() => onChange(EMPTY_FOLDER_FILTERS)}>
            {editorText("Сбросить всё")}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

export function FolderActiveFilters({ filters, options, onChange }: Props) {
  if (!folderFiltersCount(filters)) return null;
  return (
    <div className="folder-active-filters" aria-label={editorText("Активные фильтры")}>
      {(["tags", "mentions"] as const).flatMap((group) =>
        filters[group].map((value) => {
          const label = folderFilterLabel(group, value, options);
          return (
            <Button
              key={`${group}:${value}`}
              variant="outline"
              size="default"
              className="folder-active-filter"
              aria-label={`${editorText("Удалить фильтр")} ${label}`}
              onClick={() => onChange(toggleFolderFilter(filters, group, value))}
            >
              <span>{label}</span>
              <X aria-hidden="true" />
            </Button>
          );
        }),
      )}
      <Button
        variant="ghost"
        size="default"
        className="folder-active-filters-reset"
        onClick={() => onChange(EMPTY_FOLDER_FILTERS)}
      >
        {editorText("Сбросить всё")}
      </Button>
    </div>
  );
}

export function FolderFilterEmpty({ onReset }: { onReset: () => void }) {
  return (
    <div className="folder-filter-empty-result" role="status">
      <p>{editorText("По выбранным фильтрам заметок не найдено")}</p>
      <Button variant="link" onClick={onReset}>
        {editorText("Сбросить фильтры")}
      </Button>
    </div>
  );
}
