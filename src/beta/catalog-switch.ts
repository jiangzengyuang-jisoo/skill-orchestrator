import { isDeepStrictEqual } from "node:util";
import { toml } from "./files.js";

// Never serialize the user's TOML. Accept a splice only when parsing the whole
// document proves that precisely one setting changed (including inside tables).
const tagged = "include_instructions = false # skill-doctor:catalog";
const conflict = () =>
  Error("无法安全切换技能目录。请检查 config.toml 的 skills.include_instructions 和备份。");
export type Switch = "insert" | "inline" | "replace" | "original";

function valid(text: string, expected: unknown) {
  try {
    return isDeepStrictEqual(structuredClone(toml(text)), structuredClone(expected));
  } catch {
    return false;
  }
}

export function catalogSwitch(text: string, restore?: Switch): { text: string; change: Switch } {
  const doc = toml(text);
  const skills = (doc.skills ?? {}) as Record<string, unknown>;
  const before = skills.include_instructions;
  // When we inherited the value, the user owns subsequent changes.
  if (restore === "original" || (!restore && before === false)) return { text, change: "original" };
  if (restore === "replace" && before === true) return { text, change: restore };
  if (
    (restore === "insert" || restore === "inline") &&
    before === undefined &&
    !text.includes("skill-doctor:catalog")
  )
    return { text, change: restore };
  if (restore && before !== false) throw conflict();
  const expected = { ...doc, skills: { ...skills, include_instructions: !!restore } };
  const tryAt = (start: number, length: number, replacement: string) =>
    text.slice(0, start) + replacement + text.slice(start + length);
  if (restore === "replace" || before === true) {
    for (const m of text.matchAll(/(?:\binclude_instructions\b["']?)[ \t]*=[ \t]*(true|false)\b/g)) {
      const size = m[1]!.length;
      const next = tryAt(m.index + m[0].length - size, size, String(!!restore));
      if (valid(next, expected)) return { text: next, change: "replace" };
    }
    throw conflict();
  }
  const inline = /(?:\bskills\b["']?)[ \t]*=[ \t]*\{[ \t]*/g;
  if (restore === "insert" || restore === "inline") {
    const rest = { ...skills };
    delete rest.include_instructions;
    const withoutKey = { ...doc, skills: rest };
    const withoutTable = { ...doc };
    delete withoutTable.skills;
    const matches = (next: string) =>
      valid(next, withoutKey) || (!Object.keys(rest).length && valid(next, withoutTable));

    // Accept a formatter moving the key between dotted, table and inline forms.
    // Even a matching key in another table, a string or a comment must fail
    // the full-document comparison unless only skills.include_instructions changes.
    const lines =
      /^(\uFEFF?[ \t]*)(?:(?:skills|"skills"|'skills')[ \t]*\.[ \t]*)?(?:include_instructions|"include_instructions"|'include_instructions')[ \t]*=[ \t]*false[ \t]*(#[^\r\n]*)?(\r?\n|$)/gm;
    for (const m of text.matchAll(lines)) {
      const comment = m[2];
      const replacement =
        comment && comment.trim() !== "# skill-doctor:catalog"
          ? m[1]! + comment + m[3]!
          : m[0].startsWith("\uFEFF")
            ? "\uFEFF"
            : "";
      const next = tryAt(m.index, m[0].length, replacement);
      if (matches(next)) return { text: next, change: restore };
    }
    const members =
      /([,{])([ \t]*)(?:include_instructions|"include_instructions"|'include_instructions')[ \t]*=[ \t]*false(?=[ \t]*[,}])/g;
    for (const m of text.matchAll(members)) {
      const end = m.index + m[0].length;
      const comma = /^[ \t]*,[ \t]?/.exec(text.slice(end));
      const start = m[1] === "," && !comma ? m.index : m.index + 1 + m[2]!.length;
      const next = tryAt(start, end - start + (comma?.[0].length ?? 0), "");
      if (matches(next)) return { text: next, change: restore };
    }
    throw conflict();
  }
  if (before !== undefined || text.includes("skill-doctor:catalog")) throw conflict();
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const first = tryAt(text.startsWith("\uFEFF") ? 1 : 0, 0, "skills." + tagged + eol);
  if (valid(first, expected)) return { text: first, change: "insert" };
  for (const m of text.matchAll(inline)) {
    const next = tryAt(
      m.index + m[0].length,
      0,
      "include_instructions = false" + (Object.keys(skills).length ? ", " : ""),
    );
    if (valid(next, expected)) return { text: next, change: "inline" };
  }
  for (const header of text.matchAll(/^[\uFEFF \t]*\[[ \t]*["']?skills["']?[ \t]*\][^\n]*\n/gm)) {
    const next = tryAt(header.index + header[0].length, 0, tagged + eol);
    if (valid(next, expected)) return { text: next, change: "insert" };
  }
  throw conflict();
}
