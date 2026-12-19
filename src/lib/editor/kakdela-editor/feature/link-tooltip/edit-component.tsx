import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { EditorIcon } from "../../utils/icon";
import type { LinkTooltipConfig } from "./state";

type EditLinkProps = {
  config: LinkTooltipConfig;
  src: string;
  onConfirm: (href: string) => void;
  onCancel: () => void;
};

export function EditLink({
  config,
  src,
  onConfirm,
  onCancel,
}: EditLinkProps) {
  const [hasLink, setHasLink] = useState(Boolean(src));
  const input = useRef<HTMLInputElement>(null);
  const inputId = useId();

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.key === "Enter") {
      event.preventDefault();
      onConfirm(event.currentTarget.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    }
  };

  return (
    <div className="link-edit">
      <input
        id={`milkdown-link-edit-${inputId}`}
        ref={input}
        className="input-area"
        placeholder={config.inputPlaceholder}
        onKeyDown={onKeyDown}
        onInput={(event) => setHasLink(Boolean(event.currentTarget.value))}
        defaultValue={src}
      />
      {hasLink && (
        <EditorIcon
          className="button confirm"
          icon={config.confirmButton}
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onConfirm(input.current?.value ?? "");
          }}
        />
      )}
    </div>
  );
}
