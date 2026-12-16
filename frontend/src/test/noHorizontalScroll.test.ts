import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Folio never scrolls sideways, at any screen size, and never clips text: content
// wraps, and tables hide or fold columns instead. This guards against a scrolling
// strip, a truncated label or a forced no-wrap creeping back.
const SRC = join(__dirname, "..");

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path);
    return /\.(tsx?|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

// Class tokens are bounded by a quote, backtick, whitespace or a variant colon,
// and are not part of a longer name (`truncate-foo`, `x-truncate`).
const cls = (alternatives: string) => new RegExp(`(?<![\\w-])(?:${alternatives})(?![\\w-])`);

const RULES: { name: string; pattern: RegExp }[] = [
  { name: "truncate", pattern: cls("truncate") },
  { name: "overflow-x class", pattern: cls("overflow-x-(?:auto|scroll|hidden)") },
  { name: "overflow-auto/scroll class", pattern: cls("overflow-(?:auto|scroll)") },
  { name: "overflow-x declaration", pattern: /overflow-x\s*:\s*(auto|scroll|hidden|clip)/ },
  { name: "overflow declaration", pattern: /(?<![\w-])overflow\s*:\s*(auto|scroll)/ },
  { name: "nowrap class", pattern: cls("whitespace-nowrap|text-nowrap") },
  { name: "white-space: nowrap", pattern: /white-space\s*:\s*nowrap/ },
];

// Intentional exceptions, keyed by "file:rule". Anything not listed here fails.
const ALLOWED: Record<string, string> = {
  // The one safety net on the html/body root: a stray overflow is clipped, never scrolled.
  "index.css:overflow-x declaration": "root guard, overflow-x: clip",
  // A money figure never breaks mid-number, so decimals line up; figures are short.
  "index.css:white-space: nowrap": ".money keeps a short figure on one line",
  // Only while the ticker marquee is moving; it is clipped inside its own box.
  // When still, items wrap (break-words) instead.
  "components/investments/QuoteTicker.tsx:nowrap class": "marquee item, only while moving",
};

/** Drops text that is not a class or a declaration: the ECharts `lineOverflow: "truncate"` option and comments. */
const code = (line: string) =>
  line
    .replace(/lineOverflow\s*:\s*["']truncate["']/g, "")
    .replace(/^\s*(\/\/|\*|\/\*).*$/, "")
    .replace(/\/\*.*?\*\//g, "");

const scan = () =>
  files(SRC).flatMap((path) => {
    const rel = relative(SRC, path).split(sep).join("/");
    return readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, i) =>
        RULES.filter((r) => r.pattern.test(code(line))).map((r) => ({
          key: `${rel}:${r.name}`,
          where: `${rel}:${i + 1}: [${r.name}] ${line.trim()}`,
        })),
      );
  });

describe("no horizontal scrolling", () => {
  it("has no sideways scrolling, clipped text or forced no-wrap in the source", () => {
    expect(scan().filter((m) => !(m.key in ALLOWED)).map((m) => m.where)).toEqual([]);
  });

  it("keeps every allowlist entry in use", () => {
    const used = new Set(scan().map((m) => m.key));
    expect(Object.keys(ALLOWED).filter((k) => !used.has(k))).toEqual([]);
  });
});
