import { createContext, useContext, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { editorText as t } from "@/i18n";
import { NavigationButton } from "@/components/navigation/navigation-button";
import { NavigationContextPanel, NavigationContextSearch } from "@/components/navigation/navigation-regions";
import { useJournalNavigation } from "@/components/navigation/journal-navigation-state";
import styles from "@/components/navigation/navigation.module.css";
import { ChatHistory } from "./chat-history";
import { ChatConversationDialogs } from "./chat-conversation-dialogs";
import { useChatController, type ChatController, type Guard } from "./use-chat-controller";
import "./chat.css";

const Context = createContext<ChatController | null>(null);
export function useChatSession() {
  const value = useContext(Context);
  if (!value) throw Error("ChatSession");
  return value;
}
export function ChatSession({ children, guard }: { children: ReactNode; guard: Guard }) {
  const chat = useChatController(guard);
  return (
    <Context.Provider value={chat}>
      {children}
      <ChatConversationDialogs chat={chat} />
    </Context.Provider>
  );
}
export function ChatSidebar({
  header,
  footer,
  onCloseSearch,
}: {
  header: ReactNode;
  footer?: ReactNode;
  onCloseSearch(): void;
}) {
  const navigation = useJournalNavigation();
  const chat = useChatSession();
  function open(id?: string) {
    if (navigation.navigate(chat.route(id))) navigation.close();
  }
  return (
    <NavigationContextPanel
      header={
        navigation.searchOpen ? (
          <NavigationContextSearch
            label={t("Найти диалог")}
            value={chat.historyQuery}
            onChange={chat.setHistoryQuery}
            onClose={onCloseSearch}
          />
        ) : (
          header
        )
      }
      footer={footer}
      onKeyDown={(event) => {
        if (navigation.searchOpen && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCloseSearch();
        }
      }}
    >
      <div className={styles.chatContext}>
        <NavigationButton onClick={() => open()}>
          <Plus size={16} aria-hidden />
          {t("Новый диалог")}
        </NavigationButton>
        <ChatHistory
          chat={chat}
          activeConversationId={chat.conversationId}
          onOpenConversation={(row) => open(row.id)}
        />
      </div>
    </NavigationContextPanel>
  );
}
