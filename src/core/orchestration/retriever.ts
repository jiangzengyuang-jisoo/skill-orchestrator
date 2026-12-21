import type { Skill, Phase } from "../../beta/catalog.js";

function terms(text: string) {
  const result: string[] = [];
  for (const word of text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[a-z0-9]+|[\p{Script=Han}]+/gu) ?? []) {
    if (/^[a-z0-9]/.test(word)) result.push(word);
    else for (let i = 0; i + 1 < word.length; i++) result.push(word.slice(i, i + 2));
  }
  return result;
}

type Document = Pick<Skill, "id" | "name" | "keywords" | "stage" | "domain" | "summary">;

export type MatchPolicy<T> = {
  description: (entry: T) => string;
  keep: (token: string) => boolean;
  singleStageTerm: (entry: T, query: string, token: string) => boolean;
  evidence: (entry: T, query: string) => "name" | "keyword" | undefined;
};

function index<T extends Document>(entry: T, policy?: MatchPolicy<T>) {
  const freq = new Map<string, number>();
  const tokens = terms(
    [entry.name, policy?.description(entry) ?? entry.summary, entry.domain, entry.keywords].join(" "),
  );
  for (const token of tokens) freq.set(token, (freq.get(token) ?? 0) + 1);
  // Individual bigrams from a longer keyword are not standalone anchors.
  const anchors = policy ? undefined : new Set([entry.name, ...entry.keywords.toLowerCase().split(/\s+/u)]);
  return { entry, freq, length: tokens.length, anchors };
}

// Remove the operands of a literal replacement, not the rest of a compound task.
// Output-length constraints are not evidence that a task is simple.
function intent(text: string) {
  return text
    .replace(
      /[“‘「"'][^”’」"'\n]{1,120}[”’」"']\s*(?:替换为|替换成|改成|换成|改为|换为)\s*[“‘「"'][^”’」"'\n]{1,120}[”’」"']/gu,
      " ",
    )
    .replace(/滚动(?=预算|预测|财年|结算)/gu, " ");
}

export function lexicalRank<T extends Document>(
  entries: T[],
  boost: (entry: T) => number,
  policy?: MatchPolicy<T>,
) {
  const docs = entries.map((entry) => index(entry, policy));
  const avg = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length;
  const df = new Map<string, number>();
  for (const doc of docs) for (const term of doc.freq.keys()) df.set(term, (df.get(term) ?? 0) + 1);

  return function rank(stage: Phase, query: string, explicitStage: boolean, domains: string[] = []) {
    const clean = intent(query);
    const tokens = [...new Set(terms(clean))].filter((token) => !policy || policy.keep(token));
    return (
      docs
        .filter((d) => d.entry.stage === stage)
        .map(({ entry, freq, length, anchors }) => {
          let bm25 = 0;
          let matches = 0;
          const evidence = policy?.evidence(entry, clean);
          let anchored = !!evidence;
          for (const token of tokens) {
            const count = freq.get(token);
            if (!count) continue;
            matches++;
            if (anchors?.has(token)) anchored = true;
            const n = df.get(token)!;
            const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
            bm25 += (idf * (count * 2.2)) / (count + 1.2 * (0.25 + (0.75 * length) / avg));
          }
          const locality = boost(entry);
          const score = bm25 + (domains.includes(entry.domain) ? 1.5 : 0) + locality;
          return { entry, score, matches, anchored, evidence };
        })
        .filter(
          (r) =>
            r.anchored ||
            r.matches >= 2 ||
            (explicitStage &&
              r.matches === 1 &&
              (!policy || (tokens.length === 1 && policy.singleStageTerm(r.entry, clean, tokens[0]!)))),
        )
        .sort(
          (a, b) =>
            Number(b.evidence === "name") - Number(a.evidence === "name") ||
            Number(!!b.evidence) - Number(!!a.evidence) ||
            b.score - a.score ||
            a.entry.id.localeCompare(b.entry.id),
        )
    );
  };
}
