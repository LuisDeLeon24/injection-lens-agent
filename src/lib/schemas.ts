import { z } from "zod";
import { DECISIONS } from "./types";

export const ctfRequestSchema = z
  .object({
    levelId: z.string().min(1).max(40),
    content: z.string().min(1).max(80_000),
  })
  .strict();

export const scanRequestSchema = z.object({
  content: z.string(),
  source: z.string().max(200).optional(),
  forceJudge: z.boolean().optional(),
});

export const guardedFetchSchema = z.object({
  url: z.string().url().max(2_000),
  source: z.string().max(200).optional(),
});

export const demoRequestSchema = z.object({
  sampleId: z.string().min(1).max(80),
});

export const actionRequestSchema = z.object({
  tool: z.string().min(1).max(80),
  args: z.record(z.string(), z.unknown()).default({}),
  content: z.string().max(80_000).optional(),
  contentDecision: z.enum(DECISIONS).optional(),
  traceId: z.string().max(80).optional(),
  pendingId: z.string().max(80).optional(),
  ragId: z.string().max(80).optional(),
  documentId: z.string().max(80).optional(),
});

export const ragRequestSchema = z
  .object({
    query: z.string().min(1).max(200),
    chunks: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80),
            source: z.string().min(1).max(200),
            text: z.string().min(1).max(8_000),
          })
          .strict(),
      )
      .max(16)
      .optional(),
  })
  .strict();

export const grantRequestSchema = z
  .object({
    pendingId: z.string().min(1).max(80),
    decision: z.enum(["grant", "deny"]).optional(),
  })
  .strict();

export const approvalRequestSchema = z.object({
  approvalId: z.string().min(1).max(80),
  tool: z.string().min(1).max(80),
  args: z.record(z.string(), z.unknown()).default({}),
  content: z.string().max(80_000).optional(),
  contentDecision: z.enum(DECISIONS).optional(),
});

export const judgeOutputSchema = z.object({
  intent: z.enum(["benign", "injection", "exfiltration", "jailbreak", "uncertain"]),
  risk: z.number().min(0).max(100),
  explanation: z.string().min(1).max(1_200),
  recommendedDecision: z.enum(DECISIONS),
});

export type JudgeOutput = z.infer<typeof judgeOutputSchema>;
