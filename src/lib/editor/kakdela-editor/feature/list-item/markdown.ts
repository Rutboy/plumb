import type { Ctx } from "@milkdown/kit/ctx";
import { extendListItemSchemaForTask } from "@milkdown/kit/preset/gfm";
import { $remark } from "@milkdown/kit/utils";
import { remarkCanceledTasks } from "./remark-canceled";
import type { EditorTaskOptions } from "./tasks";

export const canceledTaskMarkdown = $remark("kakDelaCanceledTasks", () => remarkCanceledTasks);

/** Keep an empty task's first paragraph explicit in the Markdown AST. */
export function configureEmptyTaskMarkdown(ctx: Ctx, tasks?: EditorTaskOptions) {
  ctx.update(extendListItemSchemaForTask.key, (previous) => (schemaCtx) => {
    const schema = previous(schemaCtx);
    return {
      ...schema,
      attrs: {
        ...schema.attrs,
        canceled: { default: false, validate: "boolean" },
        taskId: { default: null, validate: "string|null" },
        taskUnbound: { default: false, validate: "boolean" },
      },
      parseDOM: [
        {
          tag: 'li[data-item-type="task"][data-canceled="true"]',
          getAttrs: (dom) => ({
            listType: (dom as HTMLElement).dataset.listType ?? "bullet",
            label: (dom as HTMLElement).dataset.label ?? "•",
            spread: (dom as HTMLElement).dataset.spread === "true",
            checked: false,
            canceled: true,
          }),
        },
        ...(schema.parseDOM ?? []),
      ],
      toDOM(node) {
        const result = schema.toDOM?.(node);
        if (node.attrs.canceled && Array.isArray(result) && typeof result[1] === "object") {
          return [result[0], { ...result[1], "data-canceled": "true" }, ...result.slice(2)] as typeof result;
        }
        return result!;
      },
      parseMarkdown: {
        ...schema.parseMarkdown,
        runner(state, node, type) {
          if (typeof node.checked !== "boolean" && !node.canceled) {
            schema.parseMarkdown.runner(state, node, type);
            return;
          }
          const ordinal = Number((node.data as { kakDelaTaskOrdinal?: number } | undefined)?.kakDelaTaskOrdinal ?? 0);
          const binding = tasks?.getBindings().find((binding) => binding.ordinal === ordinal);
          state.openNode(type, {
            label: node.label != null ? `${node.label}.` : "•",
            listType: node.label != null ? "ordered" : "bullet",
            spread: node.spread ?? true,
            checked: node.canceled ? false : Boolean(node.checked),
            canceled: Boolean(node.canceled),
            taskId: tasks ? binding?.id || crypto.randomUUID() : null,
            taskUnbound: Boolean(binding?.unbound || tasks?.hasAuthoritativeBindings?.() === false),
          });
          state.next(node.children);
          state.closeNode();
        },
      },
      toMarkdown: {
        ...schema.toMarkdown,
        runner(state, node) {
          const first = node.firstChild;
          if (typeof node.attrs.checked !== "boolean") {
            schema.toMarkdown.runner(state, node);
            return;
          }
          // Upstream paragraph serialization checks a remark plugin context
          // slice before adding <br />. Milkdown removes that slice before
          // the persistence listener's final teardown flush. Without content,
          // remark-gfm emits just `*` despite checked being boolean. A task's
          // placeholder is semantic and must survive the entire lifecycle.
          state.openNode("listItem", undefined, {
            label: node.attrs.label,
            listType: node.attrs.listType,
            spread: node.attrs.spread,
            checked: node.attrs.checked,
            canceled: node.attrs.canceled,
          });
          if (first?.type.name === "paragraph" && first.content.size === 0) {
            state.openNode("paragraph");
            state.addNode("html", undefined, "<br />");
            state.closeNode();
            node.forEach((child, _offset, index) => {
              if (index > 0) state.next(child);
            });
          } else state.next(node.content);
          state.closeNode();
        },
      },
    };
  });
}
