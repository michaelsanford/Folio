import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { getAboutMe, setAboutMe } from "../../utils/aboutMe";
import { parseBirthYear, postalPrefix } from "./aboutYou";
import { ProfileModal } from "./ProfileModal";

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Save" }));
const options = () =>
  [...(screen.getByLabelText("Compare with") as HTMLSelectElement).options].map((o) => o.textContent);

const open = () => {
  const onClose = vi.fn();
  render(<ProfileModal isOpen initialTab="about" onClose={onClose} />);
  return onClose;
};

describe("About you", () => {
  beforeEach(() => {
    localStorage.clear();
    setAboutMe({});
  });

  it("opens on its own tab and saves what was entered, keeping three characters of the postal code", () => {
    const onClose = open();
    expect(screen.getByRole("tab", { name: "About you" }).getAttribute("aria-selected")).toBe("true");
    type("Birth year", "1971");
    type("Postal code", "k1a 0b1");
    expect(screen.getByText(/keeps only the first three characters \(K1A\)/)).toBeDefined();
    fireEvent.blur(screen.getByLabelText("Postal code"));
    expect((screen.getByLabelText("Postal code") as HTMLInputElement).value).toBe("K1A");
    type("Compare with", "TORONTO");
    fireEvent.click(screen.getByLabelText("A person living on their own"));
    fireEvent.click(screen.getByLabelText(/I have a workplace pension/));
    expect(getAboutMe()).toEqual({});
    save();
    expect(getAboutMe()).toEqual({
      birth_year: 1971,
      postal_prefix: "K1A",
      comparison_region: "TORONTO",
      family_type: "person",
      pension_not_counted: true,
    });
    expect(localStorage.getItem("folio.about-me")).not.toContain("0B1");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("refuses an unlikely year or postal code, says why and goes to the field", () => {
    const onClose = open();
    type("Birth year", "1871");
    type("Postal code", "90210");
    save();
    expect(screen.getAllByRole("alert").map((a) => a.textContent)).toEqual([
      expect.stringContaining("Enter a year from 1900"),
      expect.stringContaining("Enter a Canadian postal code"),
    ]);
    expect(document.activeElement).toBe(screen.getByLabelText("Birth year"));
    expect(screen.getByLabelText("Postal code").getAttribute("aria-invalid")).toBe("true");
    expect(getAboutMe()).toEqual({});
    expect(onClose).not.toHaveBeenCalled();
  });

  it("offers the province, its cities and Canada, and drops a city of another province", () => {
    setAboutMe({ postal_prefix: "K1A", comparison_region: "TORONTO" });
    open();
    expect(options()).toEqual(["Ontario, from your postal code", "Toronto", "Ottawa–Gatineau", "Canada"]);
    type("Postal code", "V6B");
    expect(options()).toEqual(["British Columbia, from your postal code", "Vancouver", "Canada"]);
    save();
    expect(getAboutMe()).toEqual({ postal_prefix: "V6B" });
  });

  it("clears everything once saved, and leaves the accounts view alone", () => {
    setAboutMe({ birth_year: 1971, postal_prefix: "K1A", pension_not_counted: true, dashboard_accounts_view: "list" });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Clear all of this" }));
    expect(getAboutMe().birth_year).toBe(1971);
    save();
    expect(getAboutMe()).toEqual({ dashboard_accounts_view: "list" });
  });

  it("reads years and postal codes strictly", () => {
    expect(parseBirthYear("", 2030)).toBeNull();
    expect(parseBirthYear("2015", 2030)).toBe(2015);
    expect(parseBirthYear("2016", 2030)).toBeUndefined();
    expect(parseBirthYear("71", 2030)).toBeUndefined();
    expect(postalPrefix(" h0h-0h0 ")).toBe("H0H");
    expect(postalPrefix("K1A0")).toBeUndefined();
    expect(postalPrefix("D1A")).toBeUndefined();
    expect(postalPrefix("  ")).toBeNull();
  });
});
