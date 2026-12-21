import { z } from "zod";

export const SkillId = z.uuid();

export const Hash = z.string().regex(/^[a-f0-9]{64}$/);

export const Timestamp = z.iso.datetime();

export const ShortText = z.string().min(1).max(240);

export const Domain = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);

export const Stage = z.enum([
  "research",
  "planning",
  "design",
  "implementation",
  "polish",
  "review",
  "delivery",
]);

export const Scope = z.enum(["system", "global", "project"]);

export const Host = z.enum(["codex", "claude-code", "antigravity", "cursor", "generic"]);

export const PackageKind = z.enum(["instruction", "reference", "script", "asset", "hybrid"]);

export const RelativePath = z
  .string()
  .min(1)
  .max(512)
  .regex(/^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\\:/\x00]+(?:\/[^\\:/\x00]+)*$/);

// JSON Schema exports the pattern without RegExp flags. Spell out both cases.
export const AbsolutePath = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^(?:[A-Za-z]:[\\/]|\/|\\\\\?\\[A-Za-z]:\\|\\\\(?:\?\\[Uu][Nn][Cc]\\)?[^.\\/?][^\\/?]*\\[^\\/]+)/);

export const StageHint = z.strictObject({
  stage: Stage,
  query: ShortText,
  when: ShortText.optional(),
});
