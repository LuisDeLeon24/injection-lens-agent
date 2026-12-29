export type ApprovalMode = "demo" | "strict";

function configuredApprovalMode(): string {
  return process.env.APPROVAL_MODE?.trim().toLowerCase() ?? "";
}

export function approvalMode(): ApprovalMode {
  const configured = configuredApprovalMode();
  if (configured === "" || configured === "demo") {
    return "demo";
  }
  return "strict";
}

export function approvalModeWarning(): string | null {
  const configured = configuredApprovalMode();
  if (configured === "" || configured === "demo" || configured === "strict") {
    return null;
  }
  return `Unknown APPROVAL_MODE "${process.env.APPROVAL_MODE?.trim() ?? ""}". Approvals are strict until the value is demo or strict.`;
}
