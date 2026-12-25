import { editorText as t } from "@/i18n";
import { Shield, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type ApprovalPolicy = "ask" | "auto";

// Presentation only. The caller persists this conversation's server policy.
export function ApprovalPolicySelect({
  value,
  onChange,
  disabled = false,
}: {
  value: ApprovalPolicy;
  onChange(value: ApprovalPolicy): void;
  disabled?: boolean;
}) {
  const approvalLabels = { ask: t("Всегда спрашивать"), auto: t("Подтверждать за меня") };
  const Icon = value === "auto" ? ShieldCheck : Shield;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          className="text-muted-foreground"
          aria-label={`${t("Режим подтверждения")} · ${approvalLabels[value]}`}
          title={`${t("Режим подтверждения")} · ${approvalLabels[value]}`}
        >
          <Icon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-80" aria-label={t("Подтверждение изменений")}>
        <DropdownMenuLabel>{t("Подтверждение изменений")}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next === "auto" ? "auto" : "ask")}>
          <DropdownMenuRadioItem value="ask" aria-label={approvalLabels.ask}>
            <span className="grid gap-1">
              <span>{approvalLabels.ask}</span>
              <span className="ui-meta font-normal text-muted-foreground">
                {t("Проверяйте каждое изменение перед применением.")}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="auto" aria-label={approvalLabels.auto}>
            <span className="grid gap-1">
              <span>{approvalLabels.auto}</span>
              <span className="ui-meta font-normal text-muted-foreground">
                {t("ИИ применяет подготовленные изменения без отдельного подтверждения.")}
              </span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <p className="ui-meta px-3 py-2 text-muted-foreground">{t("Для новых запросов в этом диалоге.")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
