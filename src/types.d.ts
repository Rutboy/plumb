import "mdast";
declare module "mdast" {
  interface ListItemData {
    hProperties?: Record<string, unknown>;
  }
}
