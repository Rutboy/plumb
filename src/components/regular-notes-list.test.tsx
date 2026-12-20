import { setLanguage } from "@/i18n";
import { beforeEach } from "vitest";
beforeEach(() => {
  setLanguage("ru");
});
vi.mock("@/components/journal/shared/journal-controller", () => ({
  useJournalController: () => ({ viewPath: window.location.pathname + window.location.search, router }),
}));
const router = vi.hoisted(() => ({ push: vi.fn() }));
import { RegularNotesList } from "@/components/regular-notes-list";
import type { ClientNoteFolder } from "@/lib/client/note-folders";
import type { RegularNoteSummary } from "@/lib/client/regular-notes";
import { parseSpaceId } from "@/lib/space";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.hasPointerCapture = () => false;
});

const account = { accountId: "account-a", spaces: [], systemSpaceId: "a", defaultSpaceId: "a" };
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.history.replaceState(null, "", "/");
});
const workId = "10000000-0000-4000-8000-000000000001";
const projectId = "20000000-0000-4000-8000-000000000002";
const personalId = "30000000-0000-4000-8000-000000000003";

const folders = [
  { id: workId, parentId: null, name: "Работа", updatedAt: "2026-09-01" },
  { id: projectId, parentId: workId, name: "КакДела", updatedAt: "2026-09-01" },
  { id: personalId, parentId: null, name: "Личное", updatedAt: "2026-09-01" },
].map((f) => ({ ...f, area: "NOTES" as const, filter: null, spaceId: "a" }));

const notes: RegularNoteSummary[] = [
  { id: "root-note", folderId: null, title: "Контакты", preview: "", updatedAt: "2026-09-01" },
  { id: "idea-note", folderId: projectId, title: "Идеи", preview: "", updatedAt: "2026-09-01" },
  { id: "backlog-note", folderId: projectId, title: "Бэклог", preview: "", updatedAt: "2026-09-01" },
];

function renderTree(overrides: Partial<React.ComponentProps<typeof RegularNotesList>> = {}) {
  const props: React.ComponentProps<typeof RegularNotesList> = {
    notes,
    account,
    folders,
    state: "ready",
    selectedId: "idea-note",
    onCreate: vi.fn(),
    onCreateFolder: vi.fn().mockResolvedValue(folders[0]),
    onCreateBoard: vi.fn().mockResolvedValue(folders[0]),
    onRenameFolder: vi.fn().mockResolvedValue(folders[0]),
    onMoveFolder: vi.fn().mockResolvedValue(folders[0]),
    onMoveNote: vi.fn().mockResolvedValue(undefined),
    onDeleteFolder: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { ...render(<RegularNotesList {...props} />), props };
}

function openActions(name: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name }), { button: 0, ctrlKey: false });
}

it("uses project tooltips for note names and full folder paths instead of native titles", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  try {
    renderTree();
    const folder = screen.getByRole("link", { name: "КакДела" });
    const note = screen.getByRole("link", { name: "Идеи" });
    expect(folder).not.toHaveAttribute("title");
    expect(note).not.toHaveAttribute("title");
    fireEvent.focus(folder);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.blur(folder);
    const folderLabel = folder.querySelector("span:last-child")!;
    const noteLabel = note.querySelector("span:last-child")!;
    for (const label of [folderLabel, noteLabel]) {
      Object.defineProperties(label, { clientWidth: { value: 40 }, scrollWidth: { value: 100 } });
    }
    fireEvent.focus(folder);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Работа / КакДела");
    fireEvent.blur(folder);
    fireEvent.focus(note);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Идеи");
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it.each(["/notes", "/smart/archive", "/smart/templates"])(
  "keeps the source %s rather than the note's physical folder",
  (path) => {
    const spaceId = parseSpaceId("30000000-0000-4000-8000-000000000003");
    const source = `/spaces/${spaceId}${path}?sort=title`;
    window.history.replaceState(null, "", source);
    const area = path.endsWith("archive") ? "ARCHIVE" : path.endsWith("templates") ? "TEMPLATES" : "NOTES";
    renderTree({
      area,
      activeSpace: { id: spaceId, name: "Проект", role: "OWNER", isDefault: false, memberCount: 1 },
      notes: notes.map((note) => ({ ...note, spaceId, area })),
      folders: folders.map((folder) => ({ ...folder, spaceId, area })),
    });
    expect(screen.getByRole("link", { name: "Идеи" })).toHaveAttribute(
      "href",
      `/spaces/${spaceId}/notes/idea-note?returnTo=${encodeURIComponent(source)}`,
    );
  },
);

describe.each(["page", "sidebar"] as const)("RegularNotesList %s creation", (presentation) => {
  it("uses the same three actions when empty", () => {
    const { container } = renderTree({ presentation, notes: [], folders: [] });
    const row = container.querySelector<HTMLElement>(".regular-note-create-actions")!;
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Новая заметка", "Новая папка", "Новая доска"]);
    expect(container.querySelectorAll(".regular-note-create-actions")).toHaveLength(1);
  });

  it.each(["LIST", "BOARD"] as const)(
    "creates a root %s, blocks duplicate submits and preserves the name on failure",
    async (viewMode) => {
      let reject!: (reason: Error) => void;
      const create = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_, rejectPromise) => {
              reject = rejectPromise;
            }),
        )
        .mockResolvedValue(folders[0]);
      const onCreate = vi.fn();
      const otherCreate = vi.fn();
      renderTree({
        presentation,
        onCreate,
        onCreateFolder: viewMode === "LIST" ? create : otherCreate,
        onCreateBoard: viewMode === "BOARD" ? create : otherCreate,
      });
      const name = viewMode === "LIST" ? "Новая папка" : "Новая доска";
      fireEvent.click(screen.getByRole("button", { name }));
      const dialog = screen.getByRole("dialog", { name });
      const submit = within(dialog).getByRole("button", { name: "Создать" });
      expect(submit).toBeDisabled();
      const input = within(dialog).getByRole("textbox", { name: "Название" });
      fireEvent.change(input, { target: { value: "Планы" } });
      fireEvent.click(submit);
      expect(submit).toBeDisabled();
      expect(within(dialog).getByRole("button", { name: "Отмена" })).toBeDisabled();
      fireEvent.click(submit);
      expect(create).toHaveBeenCalledExactlyOnceWith("Планы", null);
      reject(new Error("Не удалось создать. Повторите попытку."));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent("Не удалось создать");
      expect(input).toHaveValue("Планы");
      expect(submit).toBeEnabled();
      fireEvent.click(submit);
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(create).toHaveBeenCalledTimes(2);
      expect(otherCreate).not.toHaveBeenCalled();
      expect(onCreate).not.toHaveBeenCalled();
    },
  );

  it.each(["OWNER", "EDITOR", "VIEWER"] as const)("respects the %s role", (role) => {
    const { container } = renderTree({
      presentation,
      activeSpace: {
        id: parseSpaceId("40000000-0000-4000-8000-000000000004"),
        name: "Проекты",
        role,
        isDefault: false,
      },
    });
    expect(container.querySelectorAll(".regular-note-create-actions button")).toHaveLength(role === "VIEWER" ? 0 : 3);
  });

  it("does not offer board creation without its handler", () => {
    renderTree({ presentation, onCreateBoard: undefined });
    expect(screen.getByRole("button", { name: "Новая заметка" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Новая папка" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Новая доска" })).not.toBeInTheDocument();
  });

  it("keeps creation errors visible and allows retry", () => {
    const onCreate = vi.fn();
    renderTree({ presentation, onCreate, createError: "CREATE_FAILED" });
    expect(screen.getByRole("alert")).toHaveTextContent("Не удалось создать заметку. Попробуйте ещё раз.");
    fireEvent.click(screen.getByRole("button", { name: "Новая заметка" }));
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(null);
  });
});
describe("RegularNotesList folder tree", () => {
  function folderIcon(name: string) {
    const icon = screen.getByRole("link", { name }).querySelector("svg.regular-note-tree-kind-icon");
    expect(icon).not.toBeNull();
    return icon!;
  }

  it("uses FolderOpen/Folder for LIST and keeps Columns3 for BOARD across disclosure changes", () => {
    renderTree({
      folders: folders.map((folder) => ({
        ...folder,
        viewMode: folder.id === projectId ? "BOARD" : "LIST",
        expanded: folder.id !== personalId,
      })),
    });
    expect(folderIcon("Работа")).toHaveClass("lucide-folder-open");
    expect(folderIcon("Личное")).toHaveClass("lucide-folder");
    expect(folderIcon("КакДела")).toHaveClass("lucide-columns-3");
    expect(screen.getByRole("link", { name: "КакДела" })).toHaveAttribute("aria-description", "Открыть доску");
    expect(screen.getByRole("link", { name: "Работа" })).toHaveAttribute("aria-description", "Открыть папку");
    expect(folderIcon("КакДела")).toHaveAttribute("aria-hidden", "true");

    fireEvent.click(screen.getByRole("button", { name: "Свернуть папку «КакДела»" }));
    expect(folderIcon("КакДела")).toHaveClass("lucide-columns-3");
    fireEvent.click(screen.getByRole("button", { name: "Раскрыть папку «КакДела»" }));
    expect(folderIcon("КакДела")).toHaveClass("lucide-columns-3");
  });

  it("follows each nested folder's own mode as saved modes switch without remounting", () => {
    const { rerender, props } = renderTree({
      folders: folders.map((folder) => ({ ...folder, viewMode: folder.id === projectId ? "BOARD" : "LIST" })),
    });
    expect(folderIcon("Работа")).toHaveClass("lucide-folder-open");
    expect(folderIcon("КакДела")).toHaveClass("lucide-columns-3");

    const boardParent = folders.map((folder) => ({
      ...folder,
      viewMode: folder.id === workId ? ("BOARD" as const) : ("LIST" as const),
    }));
    rerender(<RegularNotesList {...props} folders={boardParent} />);
    expect(folderIcon("Работа")).toHaveClass("lucide-columns-3");
    expect(folderIcon("КакДела")).toHaveClass("lucide-folder-open");

    rerender(
      <RegularNotesList {...props} folders={folders.map((folder) => ({ ...folder, viewMode: "LIST" as const }))} />,
    );
    expect(folderIcon("Работа")).toHaveClass("lucide-folder-open");
    expect(folderIcon("КакДела")).toHaveClass("lucide-folder-open");
  });

  it("shows a newly created board with Columns3 in the same mounted tree", async () => {
    const created: ClientNoteFolder = {
      id: "40000000-0000-4000-8000-000000000004" as ClientNoteFolder["id"],
      parentId: null,
      name: "Планы",
      viewMode: "BOARD",
      area: "NOTES",
      filter: null,
      spaceId: "a",
    };
    function Tree() {
      const [items, setItems] = useState<ClientNoteFolder[]>([]);
      return (
        <RegularNotesList
          account={account}
          notes={[]}
          folders={items}
          state="ready"
          onCreate={vi.fn()}
          onCreateBoard={async () => {
            setItems([created]);
            return created;
          }}
        />
      );
    }
    render(<Tree />);
    fireEvent.click(screen.getByRole("button", { name: "Новая доска" }));
    const dialog = screen.getByRole("dialog", { name: "Новая доска" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Название" }), { target: { value: "Планы" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Создать" }));
    await waitFor(() => expect(folderIcon("Планы")).toHaveClass("lucide-columns-3"));
  });

  it("opens a folder independently of its disclosure and uses a Space-aware stable URL", () => {
    const onFolderExpandedChange = vi.fn();
    const onNavigate = vi.fn();
    const { rerender, props } = renderTree({ onFolderExpandedChange, onNavigate });
    const folder = screen.getByRole("link", { name: "Работа" });
    expect(folder).toHaveAttribute("href", `/spaces/00000000-0000-4000-8000-000000000000/notes/folders/${workId}`);
    fireEvent.click(folder);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onFolderExpandedChange).not.toHaveBeenCalled();
    expect(screen.getByRole("treeitem", { name: /Работа/ })).toHaveAttribute("aria-expanded", "true");

    rerender(
      <RegularNotesList
        {...props}
        activeSpace={{
          id: parseSpaceId("40000000-0000-4000-8000-000000000004"),
          name: "Проекты",
          role: "OWNER",
          isDefault: false,
        }}
      />,
    );
    expect(screen.getByRole("link", { name: "Работа" })).toHaveAttribute(
      "href",
      `/spaces/40000000-0000-4000-8000-000000000004/notes/folders/${workId}`,
    );
  });

  it("renders folders before notes, nests arbitrary levels, sorts titles, and marks the active note", async () => {
    renderTree();
    const tree = screen.getByRole("tree", { name: "Дерево заметок" });
    await waitFor(() => expect(within(tree).getByRole("link", { name: "Идеи" })).toBeVisible());
    const items = within(tree).getAllByRole("treeitem");
    const labels = items.map((item) => item.textContent);
    expect(labels.findIndex((label) => label?.includes("Работа"))).toBeLessThan(
      labels.findIndex((label) => label?.includes("Контакты")),
    );
    expect(
      within(tree)
        .getAllByRole("link")
        .filter((link) => link.closest(".regular-note-file-row"))
        .map((link) => link.textContent),
    ).toEqual(["Бэклог", "Идеи", "Контакты"]);
    expect(within(tree).getByRole("link", { name: "Идеи" })).toHaveAttribute("aria-current", "page");
    expect(within(tree).getByRole("treeitem", { name: /КакДела/ })).toHaveAttribute("aria-level", "2");
  });

  it("collapses a folder with keyboard-focusable native controls", async () => {
    renderTree();
    await screen.findByRole("link", { name: "Идеи" });
    const toggle = screen.getByRole("button", { name: "Свернуть папку «Работа»" });
    toggle.focus();
    expect(toggle).toHaveFocus();
    fireEvent.click(toggle);
    expect(screen.queryByRole("link", { name: "Идеи" })).not.toBeInTheDocument();
    expect(screen.getByRole("treeitem", { name: /Работа/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Раскрыть папку «Работа»" })).toBeVisible();
  });

  it("renders saved collapse immediately even for the selected note's ancestors and accepts refetches", () => {
    const onFolderExpandedChange = vi.fn();
    const { props, rerender } = renderTree({
      folders: folders.map((folder) => ({ ...folder, expanded: folder.id !== workId })),
      onFolderExpandedChange,
    });
    expect(screen.queryByRole("link", { name: "Идеи" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Раскрыть папку «Работа»" }));
    expect(onFolderExpandedChange).toHaveBeenCalledWith(workId, true);
    rerender(<RegularNotesList {...props} folders={folders} />);
    expect(screen.getByRole("link", { name: "Идеи" })).toBeVisible();
  });

  it("creates root folders and creates notes directly in a folder", async () => {
    const onCreateFolder = vi.fn().mockResolvedValue(folders[0]);
    const onCreate = vi.fn();
    renderTree({ onCreateFolder, onCreate });

    fireEvent.click(screen.getByRole("button", { name: "Новая папка" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Название" }), { target: { value: "Архив" } });
    fireEvent.click(screen.getByRole("button", { name: "Создать" }));
    await waitFor(() => expect(onCreateFolder).toHaveBeenCalledWith("Архив", null));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Новая папка" })).not.toBeInTheDocument());

    openActions("Действия с папкой «Работа»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Новая заметка" }));
    expect(onCreate).toHaveBeenCalledWith(workId);
  });

  it("offers board creation at root and under a folder without replacing the quick note action", async () => {
    const onCreateBoard = vi.fn().mockResolvedValue(folders[0]);
    const onCreate = vi.fn();
    renderTree({ onCreateBoard, onCreate });
    expect(screen.getByRole("button", { name: "Новая заметка" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Новая доска" })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Новая доска" }));
    const rootDialog = screen.getByRole("dialog", { name: "Новая доска" });
    fireEvent.change(within(rootDialog).getByRole("textbox", { name: "Название" }), { target: { value: "Планы" } });
    fireEvent.click(within(rootDialog).getByRole("button", { name: "Создать" }));
    await waitFor(() => expect(onCreateBoard).toHaveBeenCalledWith("Планы", null));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Новая доска" })).not.toBeInTheDocument());

    openActions("Действия с папкой «Работа»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Новая доска" }));
    const nestedDialog = screen.getByRole("dialog", { name: "Новая доска" });
    fireEvent.change(within(nestedDialog).getByRole("textbox", { name: "Название" }), { target: { value: "Спринт" } });
    fireEvent.click(within(nestedDialog).getByRole("button", { name: "Создать" }));
    await waitFor(() => expect(onCreateBoard).toHaveBeenCalledWith("Спринт", workId));
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each(["page", "sidebar"] as const)(
    "keeps three accessible %s creation actions in order while a note is being created",
    (presentation) => {
      const onCreate = vi.fn();
      const { rerender, props } = renderTree({ presentation, onCreate });
      const row = screen
        .getByRole("button", { name: "Новая заметка" })
        .closest<HTMLElement>(".regular-note-create-actions")!;
      expect(
        within(row)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Новая заметка", "Новая папка", "Новая доска"]);
      expect(within(row).getByRole("button", { name: "Новая заметка" }).querySelector("svg")).toHaveClass(
        "lucide-plus",
      );
      expect(within(row).getByRole("button", { name: "Новая папка" }).querySelector("svg")).toHaveClass(
        "lucide-folder-plus",
      );
      expect(within(row).getByRole("button", { name: "Новая доска" }).querySelector("svg")).toHaveClass(
        "lucide-columns-3",
      );
      expect(screen.queryByRole("button", { name: "Создать папку или доску" })).not.toBeInTheDocument();
      expect(within(row).getByRole("button", { name: "Новая заметка" })).toHaveTextContent("Новая заметка");
      for (const name of ["Новая папка", "Новая доска"]) {
        expect(within(row).getByRole("button", { name }).textContent).toBe("");
        expect(within(row).getByRole("button", { name })).toHaveAttribute("data-size", "icon");
      }
      fireEvent.click(within(row).getByRole("button", { name: "Новая заметка" }));
      expect(onCreate).toHaveBeenCalledExactlyOnceWith(null);
      onCreate.mockClear();

      rerender(<RegularNotesList {...props} creating />);
      expect(
        within(row)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(["Новая заметка", "Новая папка", "Новая доска"]);
      expect(within(row).getByRole("button", { name: "Новая заметка" })).toBeDisabled();
      expect(within(row).getByRole("button", { name: "Новая заметка" }).querySelector("svg")).toHaveClass(
        "lucide-loader-circle",
      );
      expect(within(row).getByText("Новая заметка")).toBeVisible();
      fireEvent.click(within(row).getByRole("button", { name: "Новая заметка" }));
      expect(onCreate).not.toHaveBeenCalled();
    },
  );

  it("offers an accessible full-path move picker and disables cycle destinations", async () => {
    const onMoveNote = vi.fn().mockResolvedValue(undefined);
    const onMoveFolder = vi.fn().mockResolvedValue(folders[0]);
    renderTree({ onMoveNote, onMoveFolder });

    openActions("Действия с заметкой «Контакты»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Переместить…" }));
    const noteDialog = screen.getByRole("dialog", { name: "Переместить «Контакты»" });
    const destination = within(noteDialog).getByRole("combobox", { name: "Новое расположение" });
    fireEvent.keyDown(destination, { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Работа / КакДела" })).toBeVisible();
    fireEvent.click(screen.getByRole("option", { name: "Работа / КакДела" }));
    fireEvent.click(within(noteDialog).getByRole("button", { name: "Переместить" }));
    await waitFor(() => expect(onMoveNote).toHaveBeenCalledWith("root-note", projectId, undefined));

    openActions("Действия с папкой «Работа»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Переместить…" }));
    const folderDialog = screen.getByRole("dialog", { name: "Переместить «Работа»" });
    fireEvent.keyDown(within(folderDialog).getByRole("combobox", { name: "Новое расположение" }), { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Работа / КакДела" })).toHaveAttribute("data-disabled");
  });

  it("moves folders across Spaces using the same Space picker as notes", async () => {
    const first = {
      id: parseSpaceId("60000000-0000-4000-8000-000000000006"),
      name: "Первое",
      isDefault: true,
      role: "OWNER" as const,
    };
    const second = {
      id: parseSpaceId("70000000-0000-4000-8000-000000000007"),
      name: "Второе",
      isDefault: false,
      role: "OWNER" as const,
    };
    const onMoveFolder = vi.fn().mockResolvedValue(folders[0]);
    renderTree({ onMoveFolder, spaces: [first, second], activeSpace: first });
    openActions("Действия с папкой «Работа»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Переместить…" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "Пространство" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Второе" }));
    fireEvent.keyDown(within(dialog).getByRole("combobox", { name: "Новое расположение" }), { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Без папки" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Работа / КакДела" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "Без папки" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Переместить" }));
    await waitFor(() => expect(onMoveFolder).toHaveBeenCalledWith(workId, null, second.id));
  });

  it("shows subtree counts before destructive recursive deletion", async () => {
    const onDeleteFolder = vi.fn().mockResolvedValue(undefined);
    renderTree({ onDeleteFolder });

    openActions("Действия с папкой «Работа»");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Удалить" }));
    const dialog = screen.getByRole("alertdialog", { name: "Удалить папку «Работа»?" });
    expect(dialog).toHaveTextContent("2 заметки и 1 вложенная папка");
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(onDeleteFolder).toHaveBeenCalledWith(workId, true));
  });
});
