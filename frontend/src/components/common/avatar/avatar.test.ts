import { describe, expect, it } from "vitest";
import { dealCandles, GENERATORS } from "./generators";
import { avatarTints, type AvatarPalette } from "./palette";
import { rngFor } from "./seed";
import { sanitizeAvatar } from "../../../utils/avatarPref";

const P: AvatarPalette = {
  accent: "#f59e0b",
  pos: "#10b981",
  neg: "#f43f5e",
  text: "#f8fafc",
  text2: "#cbd5e1",
  surface: "#11131a",
  dark: true,
};

const STYLES = Object.keys(GENERATORS) as (keyof typeof GENERATORS)[];

describe("drawn avatars", () => {
  it.each(STYLES)("%s draws the same picture for the same email", (style) => {
    const a = GENERATORS[style](P, rngFor(style, "ada@example.com"));
    const b = GENERATORS[style](P, rngFor(style, "  ADA@example.com "));
    expect(a).toBe(b);
    expect(a.length).toBeGreaterThan(100);
  });

  it.each(STYLES)("%s draws different pictures for different emails", (style) => {
    const seen = new Set(
      ["ada@example.com", "grace@example.org", "alan@example.net", "hedy@example.com"].map((e) =>
        GENERATORS[style](P, rngFor(style, e))
      )
    );
    expect(seen.size).toBe(4);
  });

  it("the candle chart never ends below where it starts", () => {
    for (let i = 0; i < 500; i++) {
      const bars = dealCandles(rngFor("candles", `seed${i}`));
      expect(bars[bars.length - 1].c).toBeGreaterThanOrEqual(bars[0].o - 1e-9);
    }
  });

  it("holds only shapes, never script or user text", () => {
    for (const style of STYLES) {
      const svg = GENERATORS[style](P, rngFor(style, "<script>alert(1)</script>"));
      expect(svg).not.toMatch(/script|alert|<text/i);
    }
  });

  it("offers eight tints", () => {
    expect(avatarTints(P)).toHaveLength(8);
    expect(avatarTints({ ...P, dark: false })).toHaveLength(8);
  });
});

describe("sanitizeAvatar", () => {
  it("keeps what the server accepts", () => {
    expect(sanitizeAvatar({ style: "glyph", glyph: "Coins", tint: 7 })).toEqual({ style: "glyph", glyph: "Coins", tint: 7 });
    expect(sanitizeAvatar({ style: "cards", seed: "k3x9" })).toEqual({ style: "cards", seed: "k3x9" });
  });

  it("drops what it would refuse", () => {
    expect(sanitizeAvatar({ style: "selfie" })).toBeNull();
    expect(sanitizeAvatar(null)).toBeNull();
    expect(sanitizeAvatar({ style: "glyph", glyph: "<svg>", tint: 9 })).toEqual({ style: "glyph" });
    expect(sanitizeAvatar({ style: "cards", seed: "Bad-Seed", email: "a@example.com" })).toEqual({ style: "cards" });
  });
});
