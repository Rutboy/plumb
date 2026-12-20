import { setLanguage } from "@/i18n";
import type { Ctx } from "@milkdown/kit/ctx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getGroups } from "./config";
import { runBlockInsert } from "../../../commands/block";

// Preserve the language of the original KakDela UI assertions.
beforeEach(() => setLanguage("ru"));
afterEach(() => setLanguage("en"));

vi.mock("../../../commands/block", () => ({
  blockInsertLabels: { divider: "Разделитель", code: "Блок кода", table: "Таблица", image: "Изображение" },
  blockTransformLabels: {
    paragraph: "Обычный текст",
    "heading-1": "Заголовок 1",
    "heading-2": "Заголовок 2",
    "heading-3": "Заголовок 3",
    blockquote: "Цитата",
    callout: "Врезка",
    "bullet-list": "Маркированный список",
    "ordered-list": "Нумерованный список",
    "task-list": "Список задач",
  },
  runBlockInsert: vi.fn(),
  runBlockTransform: vi.fn(),
}));
vi.mock("../../../feature", () => ({ KakDelaFeature: { ImageBlock: "image", Table: "table" } }));
vi.mock("../../../core/slice", () => ({ getKakDelaFeatures: () => ({ get: () => ["image", "table"] }) }));
beforeEach(() => vi.clearAllMocks());

it("defines the canonical groups and command order", () => {
  const model = getGroups("", undefined, {} as Ctx);
  expect(model.groups.map((group) => group.key)).toEqual(["text", "list", "advanced"]);
  expect(model.groups.flatMap((group) => group.items.map((item) => item.key))).toEqual([
    "text",
    "h1",
    "h2",
    "h3",
    "quote",
    "callout",
    "bullet-list",
    "ordered-list",
    "task-list",
    "divider",
    "code",
    "table",
    "image",
    "inline-code",
  ]);
  expect(model.size).toBe(14);
});

it("filters without changing order and rebuilds keyboard indices", () => {
  const model = getGroups("ЗАГ", undefined, {} as Ctx);
  expect(model.groups.flatMap((group) => group.items.map((item) => [item.key, item.index]))).toEqual([
    ["h1", 0],
    ["h2", 1],
    ["h3", 2],
  ]);
  expect(model.size).toBe(3);
  expect(getGroups("no such command", undefined, {} as Ctx).size).toBe(0);
});

it("limits the blog block menu to editorial blocks", () => {
  const model = getGroups("", { showTaskList: false, showHeading1: false }, {} as Ctx);
  const keys = model.groups.flatMap((group) => group.items.map((item) => item.key));
  expect(keys).toContain("callout");
  expect(keys).toContain("table");
  expect(keys).toContain("image");
  expect(keys).not.toContain("task-list");
  expect(keys).not.toContain("h1");
  expect(keys).not.toContain("audio");
});

it.each([false, true])("image remains discoverable; canCreate=%s", (allowed) => {
  const ctx = {} as Ctx;
  const required = vi.fn();
  const item = getGroups("", { canCreateImage: () => allowed, onImageEntitlementRequired: required }, ctx)
    .groups.flatMap((group) => group.items)
    .find((item) => item.key === "image")!;
  expect(item.label).toBe("Изображение");
  expect(item.isPremium?.()).toBe(!allowed);
  item.onRun?.(ctx);
  if (allowed) {
    expect(runBlockInsert).toHaveBeenCalledExactlyOnceWith(ctx, "image", true, undefined);
    expect(required).not.toHaveBeenCalled();
  } else {
    expect(runBlockInsert).not.toHaveBeenCalled();
    expect(required).toHaveBeenCalledOnce();
  }
});

it("checks live entitlement again when an already built item runs", () => {
  let allowed = true;
  const required = vi.fn();
  const ctx = {} as Ctx;
  const item = getGroups("", { canCreateImage: () => allowed, onImageEntitlementRequired: required }, ctx)
    .groups.flatMap((group) => group.items)
    .find((item) => item.key === "image")!;
  allowed = false;
  expect(item.isPremium?.()).toBe(true);
  item.onRun?.(ctx);
  expect(runBlockInsert).not.toHaveBeenCalled();
  expect(required).toHaveBeenCalledOnce();
});
