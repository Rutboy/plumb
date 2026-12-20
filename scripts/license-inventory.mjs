import { createHash } from "node:crypto";

export function lockfileHeader(file, source) {
  const hash = createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex");
  return `# ${file} SHA-256 ${hash}`;
}
