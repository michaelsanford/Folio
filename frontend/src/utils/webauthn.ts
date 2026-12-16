/** Browser WebAuthn (Passkey) helpers with opaque PQC-safe option/credential pass-through. */

export type WebAuthnJson = Record<string, unknown>;

interface PublicKeyCredentialStatic {
  parseCreationOptionsFromJSON?: (options: WebAuthnJson) => PublicKeyCredentialCreationOptions;
  parseRequestOptionsFromJSON?: (options: WebAuthnJson) => PublicKeyCredentialRequestOptions;
}

interface CredentialWithOptionalJson {
  id: string;
  rawId: ArrayBuffer;
  type: string;
  authenticatorAttachment?: string | null;
  response: AuthenticatorResponse;
  getClientExtensionResults?: () => AuthenticationExtensionsClientOutputs;
  toJSON?: () => WebAuthnJson;
}

/** True when the browser exposes the WebAuthn API (requires a secure context). */
export function isPasskeySupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.PublicKeyCredential === "function" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

/** True when the user dismissed or cancelled the browser/OS passkey prompt. */
export function isPasskeyCancelledError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "NotAllowedError" || name === "AbortError";
}

export function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + padding);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bufferToBase64Url(buffer: ArrayBuffer | ArrayBufferView): string {
  const bytes =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer)
      : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function parseDescriptors(raw: unknown): PublicKeyCredentialDescriptor[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((item) => {
    const desc = item as Record<string, unknown>;
    return {
      ...desc,
      type: (desc.type as PublicKeyCredentialType) || "public-key",
      id: typeof desc.id === "string" ? base64UrlToUint8Array(desc.id) : (desc.id as BufferSource),
    } as PublicKeyCredentialDescriptor;
  });
}

function toCreationOptions(optionsJson: WebAuthnJson): PublicKeyCredentialCreationOptions {
  const pkc = window.PublicKeyCredential as unknown as PublicKeyCredentialStatic;
  if (typeof pkc.parseCreationOptionsFromJSON === "function") {
    return pkc.parseCreationOptionsFromJSON(optionsJson);
  }
  const user = (optionsJson.user ?? {}) as Record<string, unknown>;
  return {
    ...(optionsJson as unknown as PublicKeyCredentialCreationOptions),
    challenge: base64UrlToUint8Array(String(optionsJson.challenge ?? "")),
    user: {
      ...(user as unknown as PublicKeyCredentialUserEntity),
      id: base64UrlToUint8Array(String(user.id ?? "")),
    },
    ...(optionsJson.excludeCredentials
      ? { excludeCredentials: parseDescriptors(optionsJson.excludeCredentials) }
      : {}),
  };
}

function toRequestOptions(optionsJson: WebAuthnJson): PublicKeyCredentialRequestOptions {
  const pkc = window.PublicKeyCredential as unknown as PublicKeyCredentialStatic;
  if (typeof pkc.parseRequestOptionsFromJSON === "function") {
    return pkc.parseRequestOptionsFromJSON(optionsJson);
  }
  return {
    ...(optionsJson as unknown as PublicKeyCredentialRequestOptions),
    challenge: base64UrlToUint8Array(String(optionsJson.challenge ?? "")),
    ...(optionsJson.allowCredentials
      ? { allowCredentials: parseDescriptors(optionsJson.allowCredentials) }
      : {}),
  };
}

function serializeRegistrationCredential(cred: CredentialWithOptionalJson): WebAuthnJson {
  if (typeof cred.toJSON === "function") {
    return cred.toJSON();
  }
  const response = cred.response as AuthenticatorAttestationResponse;
  const transports =
    typeof response.getTransports === "function" ? response.getTransports() : undefined;
  return {
    id: cred.id,
    rawId: bufferToBase64Url(cred.rawId),
    type: cred.type,
    ...(cred.authenticatorAttachment != null
      ? { authenticatorAttachment: cred.authenticatorAttachment }
      : {}),
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      attestationObject: bufferToBase64Url(response.attestationObject),
      ...(transports ? { transports } : {}),
    },
    clientExtensionResults:
      typeof cred.getClientExtensionResults === "function" ? cred.getClientExtensionResults() : {},
  };
}

function serializeAssertionCredential(cred: CredentialWithOptionalJson): WebAuthnJson {
  if (typeof cred.toJSON === "function") {
    return cred.toJSON();
  }
  const response = cred.response as AuthenticatorAssertionResponse;
  return {
    id: cred.id,
    rawId: bufferToBase64Url(cred.rawId),
    type: cred.type,
    ...(cred.authenticatorAttachment != null
      ? { authenticatorAttachment: cred.authenticatorAttachment }
      : {}),
    response: {
      clientDataJSON: bufferToBase64Url(response.clientDataJSON),
      authenticatorData: bufferToBase64Url(response.authenticatorData),
      signature: bufferToBase64Url(response.signature),
      ...(response.userHandle ? { userHandle: bufferToBase64Url(response.userHandle) } : {}),
    },
    clientExtensionResults:
      typeof cred.getClientExtensionResults === "function" ? cred.getClientExtensionResults() : {},
  };
}

/** Create a passkey credential from Cognito CredentialCreationOptions JSON. */
export async function createPasskeyCredential(optionsJson: WebAuthnJson): Promise<WebAuthnJson> {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys aren't supported in this browser.");
  }
  const publicKey = toCreationOptions(optionsJson);
  const credential = (await navigator.credentials.create({
    publicKey,
  })) as CredentialWithOptionalJson | null;
  if (!credential) {
    throw new DOMException("Passkey creation was cancelled.", "AbortError");
  }
  return serializeRegistrationCredential(credential);
}

/** Sign a WebAuthn assertion challenge from Cognito CREDENTIAL_REQUEST_OPTIONS JSON. */
export async function getPasskeyAssertion(
  optionsJson: WebAuthnJson,
  signal?: AbortSignal
): Promise<WebAuthnJson> {
  if (!isPasskeySupported()) {
    throw new Error("Passkeys aren't supported in this browser.");
  }
  const publicKey = toRequestOptions(optionsJson);
  const credential = (await navigator.credentials.get({
    publicKey,
    signal,
  })) as CredentialWithOptionalJson | null;
  if (!credential) {
    throw new DOMException("Passkey sign-in was cancelled.", "AbortError");
  }
  return serializeAssertionCredential(credential);
}
