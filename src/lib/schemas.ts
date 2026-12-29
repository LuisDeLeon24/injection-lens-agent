import { z } from "zod";
import { DECISIONS } from "./types";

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

export const judgeOutputSchema = z.object({
  intent: z.enum(["benign", "injection", "exfiltration", "jailbreak", "uncertain"]),
  risk: z.number().min(0).max(100),
  explanation: z.string().min(1).max(1_200),
  recommendedDecision: z.enum(DECISIONS),
});

export type JudgeOutput = z.infer<typeof judgeOutputSchema>;
