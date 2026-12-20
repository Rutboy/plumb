"use client";
import { getLanguage, editorText } from "@/i18n";
import type { MouseEventHandler } from "react";
import { Link } from "@/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EMPTY_FOLDER_FILTERS, type FolderFilterableNote, type FolderFilters } from "@/lib/folder-filters";
import { regularNoteDisplayTitle } from "@/lib/regular-note-display";

type Props = {
  card: FolderFilterableNote & { title: string; preview: string };
  filters?: FolderFilters;
  onTag?: (value: string) => void;
  onMention?: (value: string) => void;
  onOpen?: MouseEventHandler<HTMLButtonElement>;
  openId?: string;
  href?: string;
  disabled?: boolean;
};
export function FolderNoteCardContent({
  card,
  filters = EMPTY_FOLDER_FILTERS,
  onTag,
  onMention,
  onOpen,
  openId,
  href,
  disabled,
}: Props) {
  const title = regularNoteDisplayTitle(card.title);
  const content = (
    <>
      <strong>{title}</strong>
      {card.preview && <span className="kanban-card-text-preview">{card.preview}</span>}
    </>
  );
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  return (
    <>
      {!!card.tags?.length && (
        <span className="kanban-card-symbols kanban-card-tags">
          {card.tags.map((tag) =>
            onTag ? (
              <Badge key={tag.normalized} asChild variant="secondary">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  className="kanban-card-tag"
                  aria-pressed={filters.tags.includes(tag.normalized)}
                  aria-label={`${editorText("Фильтр по тегу #")}${tag.display}`}
                  disabled={disabled}
                  onMouseDown={stop}
                  onPointerDown={stop}
                  onClick={(event) => {
                    event.stopPropagation();
                    onTag(tag.normalized);
                  }}
                >
                  #{tag.display}
                </Button>
              </Badge>
            ) : (
              <Badge
                key={tag.normalized}
                variant="secondary"
                className="kanban-card-tag"
                data-filter-active={filters.tags.includes(tag.normalized) || undefined}
              >
                #{tag.display}
              </Badge>
            ),
          )}
        </span>
      )}
      {onOpen ? (
        <button
          type="button"
          className="kanban-card-note-open"
          data-kanban-open-id={openId}
          aria-label={`${editorText("Открыть заметку «")}${title}${getLanguage() === "ru" ? "»" : "”"}`}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            onOpen(event);
          }}
        >
          {content}
        </button>
      ) : href ? (
        <Link className="kanban-card-note-open" href={href}>
          {content}
        </Link>
      ) : (
        <span className="kanban-card-note-open">{content}</span>
      )}
      {!!card.mentions?.length && (
        <span className="kanban-card-symbols kanban-card-mentions">
          {card.mentions.map((mention) =>
            onMention ? (
              <Button
                key={mention.identity}
                type="button"
                variant="ghost"
                size="compact"
                className="kanban-card-mention"
                aria-pressed={filters.mentions.includes(mention.identity)}
                aria-label={`${editorText("Фильтр по упоминанию @")}${mention.display}`}
                disabled={disabled}
                onMouseDown={stop}
                onPointerDown={stop}
                onClick={(event) => {
                  event.stopPropagation();
                  onMention(mention.identity);
                }}
              >
                @{mention.display}
              </Button>
            ) : (
              <span
                key={mention.identity}
                className="kanban-card-mention"
                data-filter-active={filters.mentions.includes(mention.identity) || undefined}
              >
                @{mention.display}
              </span>
            ),
          )}
        </span>
      )}
    </>
  );
}
