import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const skillsDirectory = ".agents/skills";
const rootInstructions = "AGENTS.md";
const packageScripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
const instructions = [rootInstructions, "src-tauri/AGENTS.md"];
const problems = [];
const rootText = readFileSync(join(root, rootInstructions), "utf8");

for (const entry of readdirSync(join(root, skillsDirectory), { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const file = `${skillsDirectory}/${entry.name}/SKILL.md`;
  instructions.push(file);
  if (!rootText.includes(`](${file})`)) problems.push(`${file}: missing from the root instructions`);
}

for (const file of instructions) {
  const absolute = join(root, file);
  if (!existsSync(absolute)) {
    problems.push(`${file}: missing instruction file`);
    continue;
  }
  const source = readFileSync(absolute, "utf8");
  if (!source.trim()) problems.push(`${file}: empty instruction file`);
  if (file.endsWith("/SKILL.md")) {
    const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/)?.[1] ?? "";
    const name = frontmatter.match(/^name: ([a-z0-9]+(?:-[a-z0-9]+)*)\r?$/m)?.[1];
    if (name !== file.split("/").at(-2) || name.length > 64 || !/^description: \S/m.test(frontmatter)) {
      problems.push(`${file}: expected a matching skill name and a description in frontmatter`);
    }
  }

  for (const [, target] of source.matchAll(/\]\(([^\s)#]+)(?:#[^\s)]*)?\)/g)) {
    if (/^https?:\/\//i.test(target)) continue;
    const path = resolve(dirname(absolute), target);
    const fromRoot = relative(root, path);
    if (isAbsolute(target) || /^[a-z][a-z\d+.-]*:/i.test(target) || /^\.\.(?:[\\/]|$)/.test(fromRoot)) {
      problems.push(`${file}: use a repository-relative link for ${target}`);
    } else if (!existsSync(path)) {
      problems.push(`${file}: missing link target ${target}`);
    }
  }

  for (const [, name] of source.matchAll(/\bnpm run ([\w:-]+)/g)) {
    if (!Object.hasOwn(packageScripts, name)) problems.push(`${file}: unknown npm script ${name}`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(
    `Verified ${instructions.length} project instruction files and their links, skill names and npm scripts.`,
  );
}
