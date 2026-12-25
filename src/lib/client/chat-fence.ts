// Never grant a background write over a mounted editor. While a commit
// is in flight navigation waits for a new snapshot of the active space.
const commits = new Set<string>();
export function beginCommit(key: string) {
  if (!document.querySelector(".chat-page")) return false;
  commits.add(key);
  return true;
}
export function endCommit(key: string) {
  commits.delete(key);
}
export function committing() {
  return commits.size > 0;
}
