import { beforeEach, describe, expect, it } from "vitest";
import { ageGroupFor, getAboutMe, regionFor, setAboutMe, updateAboutMe } from "./aboutMe";
import { clearPersonalPrefs } from "./personalPrefs";

describe("aboutMe", () => {
  beforeEach(() => setAboutMe({}));

  it("puts a birth year in the group for the age reached that year", () => {
    expect(ageGroupFor(1996, 2030)).toBe("under_35");
    expect(ageGroupFor(1995, 2030)).toBe("35_44");
    expect(ageGroupFor(1986, 2030)).toBe("35_44");
    expect(ageGroupFor(1985, 2030)).toBe("45_54");
    expect(ageGroupFor(1975, 2030)).toBe("55_64");
    expect(ageGroupFor(1965, 2030)).toBe("65_plus");
  });

  it("compares with the region chosen, else the postal code's province, else Canada", () => {
    expect(regionFor({ comparison_region: "TORONTO", postal_prefix: "K1A" })).toBe("TORONTO");
    expect(regionFor({ postal_prefix: "K1A" })).toBe("ON");
    expect(regionFor({ postal_prefix: "B3H" })).toBe("NS");
    expect(regionFor({ postal_prefix: "Y1A" })).toBe("CA");
    expect(regionFor({})).toBe("CA");
  });

  it("changes some fields, clears one given as undefined, and forgets everything at sign-out", () => {
    updateAboutMe({ birth_year: 1971, postal_prefix: "K1A" });
    updateAboutMe({ birth_year: undefined, pension_not_counted: true });
    expect(getAboutMe()).toEqual({ postal_prefix: "K1A", pension_not_counted: true });
    expect(JSON.parse(localStorage.getItem("folio.about-me")!)).toEqual(getAboutMe());
    clearPersonalPrefs();
    expect(getAboutMe()).toEqual({});
    expect(localStorage.getItem("folio.about-me")).toBe("{}");
  });
});
