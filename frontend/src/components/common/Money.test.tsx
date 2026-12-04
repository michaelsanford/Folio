import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { Money, resolveTone } from "./Money";
import { Figures } from "./Figures";
import { Stat, Stats } from "./Stat";
import { DEFAULT_FORMAT_PREFS, FORMAT_PRESETS, setFormatPrefs } from "../../utils/format";

const MINUS = "−";

afterEach(() => {
  cleanup();
  act(() => setFormatPrefs(DEFAULT_FORMAT_PREFS));
});

const money = (container: HTMLElement) => container.querySelector<HTMLElement>(".money")!;

describe("Money", () => {
  it("renders the whole dollars and cents as separate, same-size pieces", () => {
    const { container } = render(<Money value={1234.5} />);
    const el = money(container);
    expect(el.textContent).toBe("$1,234.50");
    expect(el.querySelector(".money-whole")!.textContent).toBe("1,234");
    expect(el.querySelector(".money-cents")!.textContent).toBe(".50");
    expect(el.className).toContain("money");
  });

  it("fades the cents on a plain figure (not toned)", () => {
    const { container } = render(<Money value={42} />);
    const el = money(container);
    expect(el.dataset.tone).toBe("plain");
    expect(el.hasAttribute("data-toned")).toBe(false);
  });

  it("colours negatives as losses with a true minus, and marks the figure toned", () => {
    const { container } = render(<Money value={-62.15} />);
    const el = money(container);
    expect(el.textContent).toBe(`${MINUS}$62.15`);
    expect(el.dataset.tone).toBe("neg");
    expect(el.hasAttribute("data-toned")).toBe(true);
    expect(el.className).toContain("text-negative");
  });

  it("colours signed gains and leaves unsigned positives plain", () => {
    const gain = render(<Money value={2420} signed />);
    expect(money(gain.container).textContent).toBe("+$2,420.00");
    expect(money(gain.container).className).toContain("text-positive");
    cleanup();
    const plain = render(<Money value={2420} />);
    expect(money(plain.container).className).not.toContain("text-positive");
  });

  it("shows a debt as a positive plain amount when the tone is plain", () => {
    const { container } = render(<Money value={-406300} tone="plain" cents={false} />);
    const el = money(container);
    expect(el.textContent).toBe("$406,300");
    expect(el.dataset.tone).toBe("plain");
    expect(el.className).not.toContain("text-negative");
  });

  it("hides cents when asked", () => {
    const { container } = render(<Money value={1234.56} cents={false} />);
    expect(money(container).textContent).toBe("$1,235");
    expect(container.querySelector(".money-cents")).toBeNull();
  });

  it("gives a rate suffix a spoken label and a tooltip, outside the figure's digits", () => {
    const { container } = render(<Money value={12} suffix="per-month" />);
    const suffix = container.querySelector<HTMLElement>(".money-suffix")!;
    expect(suffix.getAttribute("title")).toBe("Per month");
    expect(suffix.querySelector(".sr-only")!.textContent).toBe("per month");
    expect(suffix.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    // The suffix comes after every digit, so it can hang without moving the decimal.
    expect(suffix.previousElementSibling!.className).toBe("money-cents");
  });

  it("pads positives with a hidden bracket in accounting style so decimals align with negatives", () => {
    act(() => setFormatPrefs(FORMAT_PRESETS.accounting.prefs));
    const { container } = render(
      <>
        <Money value={5} />
        <Money value={-5} />
      </>,
    );
    const [pos, neg] = [...container.querySelectorAll<HTMLElement>(".money")];
    expect(pos.querySelector(".money-pad")!.textContent).toBe(")");
    expect(pos.querySelector(".money-pad")!.getAttribute("aria-hidden")).toBe("true");
    expect(neg.querySelector(".money-pad")).toBeNull();
    expect(neg.textContent).toBe("($5.00)");
  });

  it("puts the fr-CA symbol after the cents", () => {
    act(() => setFormatPrefs(FORMAT_PRESETS["fr-CA"].prefs));
    const { container } = render(<Money value={1234.56} />);
    expect(container.querySelector(".money-cents")!.textContent).toBe(",56");
    expect(money(container).textContent!.endsWith("$")).toBe(true);
  });

  it("resolves tones like the design system", () => {
    expect(resolveTone(-1)).toBe("neg");
    expect(resolveTone(1, "auto", true)).toBe("pos");
    expect(resolveTone(1)).toBe("plain");
    expect(resolveTone(-1, "plain")).toBe("plain");
    expect(resolveTone(1, "warn")).toBe("warn");
  });
});

describe("Figures", () => {
  const items = [
    { label: "Net worth", value: 124147.25, strong: true },
    { label: "Assets", value: 530447.25 },
    { label: "Debt", value: 406300 },
  ];

  it("right-aligns every amount in one column", () => {
    const { container } = render(<Figures items={items} />);
    const dds = [...container.querySelectorAll("dd")];
    expect(dds).toHaveLength(3);
    for (const dd of dds) expect(dd.className).toContain("text-right");
    expect(container.querySelector("dl")!.className).toContain("money-stack");
  });

  it("shows cents on every row or on none", () => {
    const withCents = render(<Figures items={items} />);
    expect(withCents.container.querySelectorAll(".money-cents")).toHaveLength(3);
    cleanup();
    const without = render(<Figures items={items} cents={false} />);
    expect(without.container.querySelectorAll(".money-cents")).toHaveLength(0);
  });

  it("names debt in the label, with no icon and no loss colour", () => {
    const { container } = render(<Figures items={items} cents={false} />);
    const debt = [...container.querySelectorAll(".money")][2] as HTMLElement;
    expect(debt.textContent).toBe("$406,300");
    expect(debt.querySelector(".money-suffix")).toBeNull();
    expect(debt.dataset.tone).toBe("plain");
  });

  it("sets the strong row's label in primary text", () => {
    const { container } = render(<Figures items={items} />);
    const dts = [...container.querySelectorAll("dt")];
    expect(dts[0].className).toContain("text-main");
    expect(dts[1].className).toContain("text-sub");
  });
});

describe("Stat", () => {
  it("renders label, figure and caption, with no suffix", () => {
    const { container, getByText } = render(
      <Stats>
        <Stat label="Spent" value={3120.4} caption="47.3% of income" />
        <Stat label="Saved" value={980} />
      </Stats>,
    );
    expect(getByText("Spent")).toBeDefined();
    expect(getByText("47.3% of income")).toBeDefined();
    expect(container.querySelector(".stats")).not.toBeNull();
    expect(container.querySelectorAll(".money-suffix")).toHaveLength(0);
    expect(container.querySelectorAll(".money-l")).toHaveLength(2);
  });

  it("keeps cents consistent across a grid when the caller passes one setting", () => {
    const { container } = render(
      <Stats>
        <Stat label="A" value={1.5} cents={false} />
        <Stat label="B" value={2} cents={false} />
      </Stats>,
    );
    expect(container.querySelectorAll(".money-cents")).toHaveLength(0);
  });
});
