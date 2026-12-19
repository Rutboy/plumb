import { editorText } from "@/i18n";
import { toast } from "sonner";

/** One bounded, content-free recovery notice across simultaneous imports. */
export function notifyImageUploadInterrupted() {
  toast.info(
    editorText(
      "Вставка изображения отменена после изменения записи или прав. После возврата к редактированию добавьте файл ещё раз.",
    ),
    {
      id: "editor-image-upload-interrupted",
      duration: 10_000,
    },
  );
}
