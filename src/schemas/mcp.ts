import { z } from "zod";
import {
  SkillId,
  Stage,
  Domain,
  Hash,
  ShortText,
  RelativePath,
  AbsolutePath,
  Scope,
  StageHint,
} from "./common.js";

export const StageQueries = z.partialRecord(Stage, z.string().min(1).max(512));

export const SearchSkillsInput = z.strictObject({
  query: z.string().min(1).max(2000),

  stage_queries: StageQueries.optional(),

  domains: z.array(Domain).max(8).optional(),

  cwd: AbsolutePath.optional(),

  limit_per_stage: z.int().min(1).max(5).optional(),
});

export const SkillCandidate = z.strictObject({
  id: SkillId,

  name: z.string().min(1).max(128),

  revision: Hash,

  summary: ShortText,

  scope: Scope,

  loading: z.enum(["managed", "native"]),

  reason: ShortText,

  warnings: z.array(ShortText).max(4),

  complementary_ids: z.array(SkillId).max(5),

  alternative_ids: z.array(SkillId).max(5),
});

export const StageCandidates = z.strictObject({
  stage: Stage,

  candidates: z.array(SkillCandidate).max(5),
});

export const UnavailableSkill = z.strictObject({
  name: z.string().min(1).max(128),

  reason: ShortText,
});

export const SearchSkillsResult = z.strictObject({
  catalog_generation: Hash,

  stages: z.array(StageCandidates).max(7),

  unavailable: z.array(UnavailableSkill).max(5),

  warnings: z.array(ShortText).max(5),
});

export const LoadSkillInput = z.strictObject({
  id: SkillId,

  revision: Hash,

  stage: Stage,

  resource: RelativePath.optional(),

  cwd: AbsolutePath.optional(),

  cursor: z.string().min(1).max(512).optional(),
});

export const AvailableResource = z.strictObject({
  path: RelativePath,

  kind: z.enum(["reference", "script", "asset", "data"]),

  summary: ShortText.optional(),

  readable_via_mcp: z.boolean(),
});

export const LoadSkillResult = z.strictObject({
  id: SkillId,

  name: z.string().min(1).max(128),

  revision: Hash,

  stage: Stage,

  skill_root: AbsolutePath,

  path_policy: z.literal("resolve_from_skill_root"),

  working_directory: z.literal("preserve_project"),

  resource: RelativePath.nullable(),

  content: z.string(),

  user_rules: z.array(z.string().min(1).max(1000)).max(64),

  available_resources: z.array(AvailableResource).max(100),

  next_stage_hints: z.array(StageHint).max(3),

  warnings: z.array(ShortText).max(8),

  next_cursor: z.string().nullable(),
});

export const DoctorError = z.strictObject({
  code: z.enum([
    "INVALID_INPUT",
    "NOT_FOUND",
    "NATIVE_ONLY",
    "ACCESS_DENIED",
    "INVALID_RESOURCE",
    "MISSING_DEPENDENCY",
    "STALE_REVISION",
    "INTEGRITY_FAILED",
    "CATALOG_UNAVAILABLE",
    "INVALID_CURSOR",
    "INTERNAL_ERROR",
  ]),

  message: z.string().max(1000),

  retryable: z.boolean(),
});

const response = <T extends z.ZodType>(data: T) =>
  z.strictObject({
    result: z.discriminatedUnion("ok", [
      z.strictObject({
        ok: z.literal(true),
        data,
      }),

      z.strictObject({
        ok: z.literal(false),
        error: DoctorError,
      }),
    ]),
  });

export const SearchSkillsOutput = response(SearchSkillsResult);

export const LoadSkillOutput = response(LoadSkillResult);

export type SearchInput = z.infer<typeof SearchSkillsInput>;

export type SearchOutput = z.infer<typeof SearchSkillsOutput>;

export type LoadInput = z.infer<typeof LoadSkillInput>;

export type LoadOutput = z.infer<typeof LoadSkillOutput>;
