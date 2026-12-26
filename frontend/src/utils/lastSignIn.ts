/**
 * Who last signed in from this browser, and whether they can use a passkey
 * here, so the sign-in screen can offer it without asking for the email again.
 * Neither detail is secret or lets anyone in.
 */
const EMAIL_ENTRY = "folio:last-email";
const METHOD_ENTRY = "folio:last-sign-in";

export type SignInMethod = "passkey" | "password";

export interface LastSignIn {
  email: string;
  passkey: boolean;
}

export function readLastSignIn(): LastSignIn {
  try {
    const email = localStorage.getItem(EMAIL_ENTRY) ?? "";
    return { email, passkey: Boolean(email.trim()) && localStorage.getItem(METHOD_ENTRY) === "passkey" };
  } catch {
    return { email: "", passkey: false };
  }
}

export function rememberSignIn(email: string, method: SignInMethod): void {
  try {
    localStorage.setItem(EMAIL_ENTRY, email);
    localStorage.setItem(METHOD_ENTRY, method);
  } catch {
    // Private window or blocked storage: the next sign-in asks for the email.
  }
}

/** The person signed in here added a passkey, or no longer has one that works. */
export function rememberPasskey(available: boolean): void {
  try {
    localStorage.setItem(METHOD_ENTRY, available ? "passkey" : "password");
  } catch {
    // As above.
  }
}
