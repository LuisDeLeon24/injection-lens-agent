export type MemoryEntry = {
  signature: string;
  scope: string;
  decision: "block";
  riskScore: number;
  sourceHash: string;
  createdAt: string;
  expiresAt: string;
};
