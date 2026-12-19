import { describe, expect, it } from "vitest";
import { prepareMarkdownForMilkdown } from "@/lib/editor/markdown-compat";

describe("Milkdown Markdown compatibility boundary", () => {
  it("preserves authored inline HTML breaks as Markdown hard breaks", () => {
    expect(prepareMarkdownForMilkdown("до<br>после\n")).toBe("до\\\nпосле\n");
    expect(prepareMarkdownForMilkdown("до<br>\nпосле\n")).toBe("до\\\nпосле\n");
    expect(prepareMarkdownForMilkdown("**до<br />после**\n")).toBe("**до\\\nпосле**\n");
  });

  it("adds placeholders only to bare task markers in list paragraphs", () => {
    expect(prepareMarkdownForMilkdown("- [ ]\n- [x]\n  - [X]\n"))
      .toBe("- [ ] <br />\n- [x] <br />\n  - [X] <br />\n");
    const literal = "[ ]\n\n- `[]`\n- \\[x]\n\n```md\n- [ ]\n```\n";
    expect(prepareMarkdownForMilkdown(literal)).toBe(literal);
    const placeholders = "- [ ] <br />\n- [x] <br />\n- [ ] task\n- [x] task\n";
    expect(prepareMarkdownForMilkdown(placeholders)).toBe(placeholders);
  });

  it("does not rewrite standalone placeholders or code containing br tags", () => {
    const markdown = [
      "<br>",
      "",
      "`<br>`",
      "",
      "```html",
      "<br>",
      "```",
      "",
    ].join("\n");

    expect(prepareMarkdownForMilkdown(markdown)).toBe(markdown);
    expect(prepareMarkdownForMilkdown("| A |\n| - |\n| <br> |\n")).toBe("| A |\n| - |\n| <br> |\n");
  });
});
