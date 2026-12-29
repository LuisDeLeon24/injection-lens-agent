export type ApprovalMode = "demo" | "strict";

export function approvalMode(): ApprovalMode {
  const configured = process.env.APPROVAL_MODE?.trim().toLowerCase() ?? "";
  if (configured === "strict") {
    return "strict";
  }
  return "demo";
}
