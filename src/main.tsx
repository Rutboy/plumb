import { TooltipProvider } from "./components/ui/tooltip";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { setLanguage } from "./i18n";
import { systemLanguage } from "./platform";
import "./styles.css";
import "react-day-picker/style.css";
import "./shell.css";
import "./components/navigation/journal-navigation.css";
import "./lib/editor/kakdela-editor/theme/style.css";

const root = createRoot(document.getElementById("root")!);
if (import.meta.env.DEV && location.pathname === "/dev/ui-kit") {
  setLanguage("en");
  void import("./dev/ui-kit").then(({ UiKit }) => {
    root.render(
      <TooltipProvider>
        <UiKit />
      </TooltipProvider>,
    );
  });
} else {
  setLanguage(systemLanguage());
  root.render(
    <TooltipProvider>
      <App />
    </TooltipProvider>,
  );
}
