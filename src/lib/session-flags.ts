import { sessionHasFlaggedDocument } from "./documents/store";
import { sessionHasFlaggedRetrieval } from "./rag/store";

export async function sessionActionFlags(sessionKey: string): Promise<{
  documentInSession: boolean;
  retrievedFlagged: boolean;
}> {
  const documentInSession = await sessionHasFlaggedDocument(sessionKey);
  const retrievedFlagged = await sessionHasFlaggedRetrieval(sessionKey);
  return { documentInSession, retrievedFlagged };
}
