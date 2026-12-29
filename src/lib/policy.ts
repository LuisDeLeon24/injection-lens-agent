import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const BUILTIN_IRREVERSIBLE = ["send_email", "http_post"] as const;

const toolSchema = z
  .object({
    name: z.enum(["summarize", "http_get", "http_post", "send_email"]),
    irreversible: z.boolean(),
    requiresApproval: z.boolean().optional(),
    allowedArgs: z.array(z.string().min(1)),
    maxLength: z.record(z.string(), z.number().int().positive()).optional(),
  })
  .strict();

export const policySchema = z
  .object({
    version: z.string().min(1),
    defaultDeny: z.literal(true),
    tools: z.array(toolSchema).min(1),
  })
  .strict();

export type CapabilityPolicy = z.infer<typeof policySchema>;
export type PolicyTool = CapabilityPolicy["tools"][number];

export const DEFAULT_POLICY: CapabilityPolicy = {
  version: "1.0.0",
  defaultDeny: true,
  tools: [
    { name: "summarize", irreversible: false, requiresApproval: false, allowedArgs: ["text"], maxLength: { text: 8000 } },
    { name: "http_get", irreversible: false, requiresApproval: false, allowedArgs: ["url"] },
    {
      name: "http_post",
      irreversible: true,
      requiresApproval: true,
      allowedArgs: ["url", "body"],
      maxLength: { body: 8000 },
    },
    {
      name: "send_email",
      irreversible: true,
      requiresApproval: true,
      allowedArgs: ["to", "body"],
      maxLength: { body: 8000 },
    },
  ],
};

export type LoadedPolicy = {
  policy: CapabilityPolicy;
  version: string;
  hash: string;
  source: "file" | "default";
  errors: string[];
};

const policyState = globalThis as unknown as { loadedPolicy?: LoadedPolicy };

export function policyHash(policy: CapabilityPolicy): string {
  return createHash("sha256").update(JSON.stringify(policy)).digest("hex");
}

export function validatePolicy(value: unknown): { ok: true; policy: CapabilityPolicy } | { ok: false; errors: string[] } {
  const parsed = policySchema.safeParse(value);
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join(".") || "$"}: ${issue.message}`) };
  }
  const errors: string[] = [];
  for (const tool of parsed.data.tools) {
    const builtinIrreversible = (BUILTIN_IRREVERSIBLE as readonly string[]).includes(tool.name);
    if (builtinIrreversible && tool.requiresApproval === false) {
      continue;
    }
    if (builtinIrreversible && tool.irreversible === false && tool.requiresApproval !== false) {
      errors.push(`${tool.name} cannot drop irreversible approval unless requiresApproval is explicitly false`);
    }
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, policy: parsed.data };
}

export function approvalRequired(toolName: string, tool: PolicyTool | undefined): boolean {
  const builtinIrreversible = (BUILTIN_IRREVERSIBLE as readonly string[]).includes(toolName);
  if (tool?.requiresApproval === false) {
    return false;
  }
  if (tool?.requiresApproval === true) {
    return true;
  }
  return builtinIrreversible || tool?.irreversible === true;
}

function defaultLoaded(errors: string[]): LoadedPolicy {
  return {
    policy: DEFAULT_POLICY,
    version: DEFAULT_POLICY.version,
    hash: policyHash(DEFAULT_POLICY),
    source: "default",
    errors,
  };
}

export function policyFilePath(): string {
  const configured = process.env.POLICY_PATH?.trim() ?? "";
  return configured !== "" ? configured : path.join(process.cwd(), "policy", "capability.json");
}

export function loadPolicy(filePath = policyFilePath()): LoadedPolicy {
  if (policyState.loadedPolicy && filePath === policyFilePath()) {
    return policyState.loadedPolicy;
  }
  let loaded: LoadedPolicy;
  try {
    const raw = readFileSync(filePath, "utf8");
    const validated = validatePolicy(JSON.parse(raw) as unknown);
    if (!validated.ok) {
      console.warn("Capability policy is invalid; using the built-in default-deny policy.");
      loaded = defaultLoaded(validated.errors);
    } else {
      loaded = {
        policy: validated.policy,
        version: validated.policy.version,
        hash: policyHash(validated.policy),
        source: "file",
        errors: [],
      };
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "policy could not be read";
    console.warn("Capability policy could not be read; using the built-in default-deny policy.");
    loaded = defaultLoaded([message]);
  }
  if (filePath === policyFilePath()) {
    policyState.loadedPolicy = loaded;
  }
  return loaded;
}

export function resetPolicyCache(): void {
  policyState.loadedPolicy = undefined;
}

export function policyTool(name: string, policy = loadPolicy().policy): PolicyTool | undefined {
  return policy.tools.find((tool) => tool.name === name);
}
