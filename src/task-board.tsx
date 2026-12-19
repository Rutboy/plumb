import { useState } from "react";
import { Check, MoreHorizontal, Plus } from "lucide-react";
import { Control, dateFormat, Modal } from "./components";
import type { NameForm } from "./app";
import { tFor, type Message } from "./i18n";
import { localDateToDateKey } from "./lib/date";
import { parseMarkdownTasks, setTaskMarkdownStatus } from "./lib/tasks/markdown";
import { uuid } from "./platform";
import { taskMutation, tasksByDate, type TaskDateFilter } from "./task-dates";
import type { Language, Mutation, Note, Recurrence, Snapshot, Task, TaskStatus } from "./model";

const statuses = [["todo", "To do"], ["doing", "In progress"], ["done", "Done"], ["canceled", "Canceled"]] satisfies [TaskStatus, Message][];
const repeats = [["", "Never"], ["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"]] as const;
const taskDates = [["all", "All dates"], ["today", "Today"], ["overdue", "Overdue"], ["upcoming", "Upcoming"], ["undated", "No due date"]] satisfies [TaskDateFilter, Message][];

export function TaskBoard({ data, language, mutate, nameForm, report, openNote, updateChecklist }: {
  data: Snapshot; language: Language; mutate(change: Mutation): Promise<void>;
  nameForm(form: NameForm): void; report(error: unknown): void;
  openNote(id: string): void; updateChecklist(note: Note, markdown: string): Promise<void>;
}) {
  const t = tFor(language);
  const [chosen, setChosen] = useState("");
  const [draft, setDraft] = useState<Task>();
  const [filter, setFilter] = useState<TaskDateFilter>("all");
  const board = data.boards.find(item => item.id === chosen) ?? data.boards[0];
  const onBoard = data.tasks.filter(task => task.boardId === board?.id);
  const visible = tasksByDate(onBoard, filter, localDateToDateKey(new Date()));
  const checklist = data.notes.filter(note => !note.deletedAt && note.area === "notes").flatMap(note =>
    parseMarkdownTasks(note.markdown).map(task => ({ note, task })),
  );
  const formatStatus = (status: TaskStatus) => t(statuses.find(([id]) => id === status)![1]);
  function boardForm(edit: boolean) {
    nameForm({
      title: edit ? "Rename board" : "New board",
      initial: edit ? board?.name : undefined,
      async submit(name) {
        const id = edit && board ? board.id : uuid();
        await mutate({ kind: "board", id, name });
        setChosen(id);
      },
    });
  }
  function move(task: Task, status: TaskStatus) {
    if (task.status !== status) void mutate(taskMutation({ ...task, status }, task)).catch(report);
  }
  return <section className="page">
    <h1>{t("Tasks")}</h1>
    <div className="toolbar">
      {board && <select className="field" aria-label={t("Boards")} value={board.id} onChange={event => setChosen(event.target.value)}>
        {data.boards.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>}
      <Control icon={Plus} tone={board ? "outline" : "primary"} label={t("New board")} onClick={() => boardForm(false)} />
      {board && <>
        <Control icon={Plus} tone="primary" label={t("New task")} onClick={() => setDraft({ id: uuid(), boardId: board.id, title: "", dueDay: null, status: "todo", recurrence: null, repeatAnchor: null })} />
        <select className="field" aria-label={t("Task dates")} value={filter} onChange={event => setFilter(event.target.value as TaskDateFilter)}>
          {taskDates.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}
        </select>
        <details className="menu">
          <summary className="control icon" aria-label={t("Boards")}><MoreHorizontal size={17} /></summary>
          <div className="menu-content" onClick={event => event.currentTarget.closest("details")?.removeAttribute("open")}>
            <Control label={t("Rename board")} onClick={() => boardForm(true)} />
            <Control tone="danger" label={t("Delete")} onClick={() => {
              if (window.confirm(t("Delete board and its tasks?"))) void mutate({ kind: "deleteBoard", id: board.id }).catch(report);
            }} />
          </div>
        </details>
      </>}
    </div>
    {board && <div className="board">{statuses.map(([id, label]) => <section key={id} className="column"
      onDragOver={event => event.preventDefault()} onDrop={event => {
        event.preventDefault();
        const task = onBoard.find(item => item.id === event.dataTransfer.getData("text/plumb-task"));
        if (task) move(task, id);
      }}>
      <h2 className="kanban-title">{t(label)} <span className="muted">{new Intl.NumberFormat(language).format(visible.filter(task => task.status === id).length)}</span></h2>
      {visible.filter(task => task.status === id).map(task => <article className="task" key={task.id}
        draggable onDragStart={event => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plumb-task", task.id); }}>
        <button className="task-title" onClick={() => setDraft(task)}>{task.title}</button>
        {task.dueDay && <span className="muted">{dateFormat(language, task.dueDay, { dateStyle: "medium" })}</span>}
        <select className="field" aria-label={t("Status") + " · " + task.title} value={task.status} onChange={event => move(task, event.target.value as TaskStatus)}>
          {statuses.map(([value]) => <option key={value} value={value}>{formatStatus(value)}</option>)}
        </select>
      </article>)}
    </section>)}</div>}
    <section className="checklist">
      <h2>{t("Note checklists")}</h2>
      {checklist.length === 0 && <p className="muted">{t("No tasks yet")}</p>}
      <ul>{checklist.map(({ note, task }) => <li key={note.id + ":" + task.ordinal}>
        <Control compact icon={Check} label={t(task.status === "DONE" ? "To do" : "Done")} aria-pressed={task.status === "DONE"}
          onClick={() => void updateChecklist(note, setTaskMarkdownStatus(note.markdown, task, task.status === "DONE" ? "OPEN" : "DONE")).catch(report)} />
        <button onClick={() => openNote(note.id)}>{task.text || t("Untitled")}</button>
        <span className="muted">{note.title || note.day || t("Untitled")}</span>
      </li>)}</ul>
    </section>
    {draft && <Modal title={t(data.tasks.some(task => task.id === draft.id) ? "Edit task" : "New task")} t={t} close={() => setDraft(undefined)}>
      <form onSubmit={event => {
        event.preventDefault();
        const previous = data.tasks.find(task => task.id === draft.id);
        if (draft.title.trim()) void mutate(taskMutation(draft, previous)).then(() => setDraft(undefined)).catch(report);
      }}>
        <label>{t("Title")}<input className="field" required autoFocus value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>{t("Status")}<select className="field" value={draft.status} onChange={event => setDraft({ ...draft, status: event.target.value as TaskStatus })}>
          {statuses.map(([value]) => <option key={value} value={value}>{formatStatus(value)}</option>)}
        </select></label>
        <label>{t("Due date")}<input className="field" type="date" required={Boolean(draft.recurrence)} value={draft.dueDay ?? ""} onChange={event => setDraft({ ...draft, dueDay: event.target.value || null })} /></label>
        <label>{t("Repeat")}<select className="field" value={draft.recurrence ?? ""} onChange={event => setDraft({ ...draft, recurrence: (event.target.value || null) as Recurrence | null })}>
          {repeats.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select></label>
        <footer>
          {data.tasks.some(task => task.id === draft.id) && <Control tone="danger" label={t("Delete")} onClick={() => {
            if (window.confirm(t("Delete task?"))) void mutate({ kind: "deleteTask", id: draft.id }).then(() => setDraft(undefined)).catch(report);
          }} />}
          <Control tone="primary" label={t("Save")} type="submit" />
        </footer>
      </form>
    </Modal>}
  </section>;
}

export function JournalTasks({ day, tasks, language, mutate, report }: {
  day: string; tasks: Task[]; language: Language; mutate(change: Mutation): Promise<void>; report(error: unknown): void;
}) {
  const t = tFor(language);
  const due = tasksByDate(tasks, "today", day);
  if (!due.length) return null;
  return <section aria-label={t("Tasks for this day")}>
    <h2 className="sidebar-label">{t("Tasks for this day")}</h2>
    {due.map(task => <div key={task.id} className="nav-row">
      <Control icon={Check} aria-pressed={task.status === "done"} disabled={task.status === "canceled"}
        onClick={() => void mutate(taskMutation({ ...task, status: task.status === "done" ? "todo" : "done" }, task)).catch(report)}>
        <span className="truncate">{task.title}</span>
      </Control>
    </div>)}
  </section>;
}
