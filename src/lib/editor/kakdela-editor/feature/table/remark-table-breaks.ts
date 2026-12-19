type TreeNode = { type: string; value?: string; children?: TreeNode[] };

/** A narrow, safe Markdown extension: only attribute-free br in GFM cells.
 * Run before Milkdown's empty-line plugin, which otherwise deletes these nodes.
 * No raw HTML rendering is enabled, and code/escaped text is left untouched.
 */
export function remarkTableBreaks() {
  return (tree: TreeNode) => {
    const visit = (node: TreeNode, inCell = false) => {
      const cell = inCell || node.type === "tableCell";
      node.children?.forEach((child, index, children) => {
        if (cell && child.type === "html" && /^<br\s*\/?>$/i.test(child.value ?? "")) {
          // Milkdown used this spelling for legacy empty-cell placeholders.
          if (node.type === "tableCell" && children.length === 1 && child.value === "<br />") return;
          children[index] = { type: "break" };
        } else visit(child, cell);
      });
    };
    visit(tree);
  };
}
