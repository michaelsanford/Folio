import { afterEach, describe, expect, it, vi } from "vitest";
import {
  base64UrlToUint8Array,
  bufferToBase64Url,
  createPasskeyCredential,
  getPasskeyAssertion,
  isPasskeyCancelledError,
  isPasskeySupported,
} from "./webauthn";

describe("webauthn helpers", () => {
  const originalPkc = window.PublicKeyCredential;
  const originalCreds = navigator.credentials;

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, "PublicKeyCredential", {
      configurable: true,
      writable: true,
      value: originalPkc,
    });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      writable: true,
      value: originalCreds,
    });
  });

  it("roundtrips base64url bytes", () => {
    const raw = new Uint8Array([0, 1, 2, 250, 251, 255]);
    const encoded = bufferToBase64Url(raw);
    expect(encoded).not.toContain("+");
    expect(encoded).not.toContain("/");
    expect(encoded).not.toContain("=");
    expect(Array.from(base64UrlToUint8Array(encoded))).toEqual(Array.from(raw));
  });

  it("detects passkey cancellation errors", () => {
    expect(isPasskeyCancelledError(new DOMException("Cancelled", "NotAllowedError"))).toBe(true);
    expect(isPasskeyCancelledError(new DOMException("Aborted", "AbortError"))).toBe(true);
    expect(isPasskeyCancelledError(new Error("Network failure"))).toBe(false);
    expect(isPasskeyCancelledError(null)).toBe(false);
  });

  it("uses native Level 3 parse/toJSON methods when available", async () => {
    const parsedOptions = { challenge: new Uint8Array([1, 2, 3]) };
    const parseCreation = vi.fn().mockReturnValue(parsedOptions);
    const parseRequest = vi.fn().mockReturnValue(parsedOptions);

    class FakePkc {
      static parseCreationOptionsFromJSON = parseCreation;
      static parseRequestOptionsFromJSON = parseRequest;
    }

    const serializedCreate = { id: "c1", rawId: "c1", type: "public-key", response: {} };
    const serializedGet = { id: "c1", rawId: "c1", type: "public-key", response: { signature: "s" } };
    const create = vi.fn().mockResolvedValue({ toJSON: () => serializedCreate });
    const get = vi.fn().mockResolvedValue({ toJSON: () => serializedGet });

    Object.defineProperty(window, "PublicKeyCredential", {
      configurable: true,
      writable: true,
      value: FakePkc,
    });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create, get },
    });

    expect(isPasskeySupported()).toBe(true);
    const created = await createPasskeyCredential({ challenge: "AQID" });
    expect(parseCreation).toHaveBeenCalledWith({ challenge: "AQID" });
    expect(created).toEqual(serializedCreate);

    const asserted = await getPasskeyAssertion({ challenge: "AQID" });
    expect(parseRequest).toHaveBeenCalledWith({ challenge: "AQID" });
    expect(asserted).toEqual(serializedGet);
  });

  it("falls back to manual base64url conversion while preserving PQC pubKeyCredParams and extensions", async () => {
    class LegacyPkc {}

    const rawId = new Uint8Array([10, 20, 30]).buffer;
    const clientDataJSON = new Uint8Array([40, 50]).buffer;
    const attestationObject = new Uint8Array([60, 70]).buffer;
    const authenticatorData = new Uint8Array([80, 90]).buffer;
    const signature = new Uint8Array([100, 110]).buffer;

    const create = vi.fn().mockResolvedValue({
      id: "ChQe",
      rawId,
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON,
        attestationObject,
        getTransports: () => ["internal", "hybrid"],
      },
      getClientExtensionResults: () => ({ credProps: { rk: true } }),
    });
    const get = vi.fn().mockResolvedValue({
      id: "ChQe",
      rawId,
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON,
        authenticatorData,
        signature,
        userHandle: null,
      },
      getClientExtensionResults: () => ({}),
    });

    Object.defineProperty(window, "PublicKeyCredential", {
      configurable: true,
      writable: true,
      value: LegacyPkc,
    });
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: { create, get },
    });

    const createResult = await createPasskeyCredential({
      challenge: "AQID",
      user: { id: "BAUG", name: "a@b.ca", displayName: "A" },
      pubKeyCredParams: [
        { type: "public-key", alg: -49 },
        { type: "public-key", alg: -7 },
      ],
      excludeCredentials: [{ type: "public-key", id: "Bwg" }],
      extensions: { credProps: true },
    });

    const passedCreateOpts = create.mock.calls[0][0].publicKey;
    expect(passedCreateOpts.pubKeyCredParams).toEqual([
      { type: "public-key", alg: -49 },
      { type: "public-key", alg: -7 },
    ]);
    expect(passedCreateOpts.extensions).toEqual({ credProps: true });
    expect(passedCreateOpts.challenge).toBeInstanceOf(Uint8Array);
    expect(passedCreateOpts.user.id).toBeInstanceOf(Uint8Array);
    expect(passedCreateOpts.excludeCredentials[0].id).toBeInstanceOf(Uint8Array);
    expect(createResult).toEqual({
      id: "ChQe",
      rawId: bufferToBase64Url(rawId),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: bufferToBase64Url(clientDataJSON),
        attestationObject: bufferToBase64Url(attestationObject),
        transports: ["internal", "hybrid"],
      },
      clientExtensionResults: { credProps: { rk: true } },
    });

    const getResult = await getPasskeyAssertion({
      challenge: "AQID",
      allowCredentials: [{ type: "public-key", id: "ChQe" }],
    });
    expect(get.mock.calls[0][0].publicKey.allowCredentials[0].id).toBeInstanceOf(Uint8Array);
    expect(getResult).toEqual({
      id: "ChQe",
      rawId: bufferToBase64Url(rawId),
      type: "public-key",
      authenticatorAttachment: "platform",
      response: {
        clientDataJSON: bufferToBase64Url(clientDataJSON),
        authenticatorData: bufferToBase64Url(authenticatorData),
        signature: bufferToBase64Url(signature),
      },
      clientExtensionResults: {},
    });
  });
});
