import { createHash, timingSafeEqual } from "node:crypto";

export function approverToken(): string {
  return process.env.APPROVER_TOKEN?.trim() ?? "";
}

export function approverEnabled(): boolean {
  return approverToken() !== "";
}

function tokensEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

export function readApproverCredential(request: Request): string {
  const header = request.headers.get("x-injection-lens-approver-token")?.trim() ?? "";
  if (header !== "") {
    return header;
  }
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (authorization.toLowerCase().startsWith("bearer ")) {
    return authorization.slice(7).trim();
  }
  return "";
}

export function approverCredentialMatches(presented: string): boolean {
  const expected = approverToken();
  if (expected === "" || presented === "") {
    return false;
  }
  return tokensEqual(presented, expected);
}
