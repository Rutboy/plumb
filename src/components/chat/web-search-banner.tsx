import { useRef, useState, type Ref } from "react";
import { Search, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { editorText as t } from "@/i18n";
import { chatRequest } from "@/platform";
import styles from "./web-search-banner.module.css";

// Visibility comes from the same native snapshot as the last run. This
// mutation never resends that run or grants access to the prior question.
export function ChatWebSearchBanner() {
  const banner = useRef<HTMLElement>(null);
  const mutation = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  async function save(enable: boolean) {
    if (mutation.current) return;
    mutation.current = true;
    const composer = banner.current?.parentElement?.querySelector<HTMLElement>(".chat-composer-column");
    setPending(true);
    setError(false);
    try {
      if (enable) await chatRequest({ kind: "web", enabled: true });
      else await chatRequest({ kind: "dismissWeb" });
      if (composer?.isConnected && banner.current) {
        composer.setAttribute("tabindex", "-1");
        composer.focus({ preventScroll: true });
      }
      window.dispatchEvent(new Event("chat-web"));
    } catch {
      setError(true);
    } finally {
      mutation.current = false;
      setPending(false);
    }
  }
  return (
    <ChatWebSearchBannerView
      ref={banner}
      pending={pending}
      error={error}
      onEnable={() => void save(true)}
      onClose={() => void save(false)}
    />
  );
}

export function ChatWebSearchBannerView({
  ref,
  pending = false,
  error = false,
  onEnable,
  onClose,
}: {
  ref?: Ref<HTMLElement>;
  pending?: boolean;
  error?: boolean;
  onEnable: () => void;
  onClose: () => void;
}) {
  return (
    <aside
      ref={ref}
      data-web-search-banner
      className={styles.banner}
      aria-label={t("Знакомство с веб-поиском")}
      aria-busy={pending}
    >
      <div className={styles.icon}>
        <Search aria-hidden="true" />
      </div>
      <div className={styles.content}>
        <h2 className={styles.heading}>{t("Поиск не только по заметкам, но и в интернете")}</h2>
        <p className={styles.copy}>{t("Plumb может использовать веб-поиск, чтобы улучшить качество ответа")}</p>
        <Button className={styles.action} variant="link" disabled={pending} onClick={onEnable}>
          {t("Включить веб-поиск")}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {t("Не удалось сохранить настройки ИИ. Попробуйте ещё раз.")}
          </p>
        )}
      </div>
      <Button
        className={styles.close}
        variant="ghost"
        size="icon"
        disabled={pending}
        aria-label={t("Больше не показывать знакомство с веб-поиском")}
        onClick={onClose}
      >
        <X aria-hidden="true" />
      </Button>
    </aside>
  );
}
