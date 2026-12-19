// Adapted from Milkdown 7.22.1 (MIT); see ../../LICENSE.crepe.
import { sanitizeLinkHref } from "@milkdown/kit/preset/commonmark";

import { EditorIcon } from "../../utils/icon";
import type { LinkTooltipConfig } from "./state";

type PreviewLinkProps = {
  config: LinkTooltipConfig;
  src: string;
  onEdit: () => void;
  onRemove: () => void;
};

export function PreviewLink({
  config,
  src,
  onEdit,
  onRemove,
}: PreviewLinkProps) {
  const safeHref = sanitizeLinkHref(src);

  const copyLink = () => {
    if (!navigator.clipboard || !src) return;
    navigator.clipboard.writeText(src)
      .then(() => config.onCopyLink(src))
      .catch((error) => console.error(error));
  };

  return (
    <div className="link-preview">
      <EditorIcon
        className="button link-icon"
        icon={config.linkIcon}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          copyLink();
        }}
      />
      <a
        href={safeHref}
        target="_blank"
        rel="noopener noreferrer"
        className="link-display"
      >
        {src}
      </a>
      <EditorIcon
        className="button link-edit-button"
        icon={config.editButton}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onEdit();
        }}
      />
      <EditorIcon
        className="button link-remove-button"
        icon={config.removeButton}
        onPointerDown={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onRemove();
        }}
      />
    </div>
  );
}
