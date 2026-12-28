import { ApiError, errorMessage } from "../../services/api";

/** "Couldn't save the transaction." and, when there is one, the server's sentence. */
export const failureText = (lead: string, err: unknown): string =>
  err instanceof ApiError && err.reported ? lead : `${lead} ${errorMessage(err)}`.trim();
