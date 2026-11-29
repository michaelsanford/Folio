/**
 * The drawn avatar families. Each returns SVG markup for a 100×100 box, made
 * only of numbers and theme colours (never user text), from a seeded dealer.
 */
import { avatarTints, mix, type AvatarPalette } from "./palette";
import { between, pick, type Rng } from "./seed";

export type Generator = (P: AvatarPalette, r: Rng) => string;

/** The cards from the Folio icon, shuffled: count, tilt, stripe, chip, wallet and colours. */
const cards: Generator = (P, r) => {
  const T = avatarTints(P);
  const main = pick(r, T);
  const wallet = r() < 0.65;
  const n = r() < 0.5 ? 2 : 3;
  const cy = wallet ? 40 : 50;
  const spread = between(r, 8, 15);
  const paper = "#ece6dd";
  const stone = "#968c80";
  let s = `<circle cx="50" cy="50" r="50" fill="${mix(main, P.surface, 0.84)}"/>`;
  const backs = [stone, pick(r, T), mix(main, "#000000", 0.25)];
  for (let i = 0; i < n; i++) {
    const top = i === n - 1;
    const a = (i - (n - 1) / 2) * spread + between(r, -4, 4);
    const dx = (i - (n - 1) / 2) * between(r, 2, 6);
    const dy = -i * between(r, 1, 3);
    const fill = top ? paper : backs[i];
    const sy = between(r, 5, 13);
    s +=
      `<g transform="rotate(${a.toFixed(1)} 50 ${cy + 10}) translate(${dx.toFixed(1)} ${dy.toFixed(1)})">` +
      `<rect x="24" y="${cy - 16.5}" width="52" height="33" rx="4.5" fill="${fill}" stroke="rgba(0,0,0,.12)" stroke-width=".6"/>` +
      (top ? `<rect x="24" y="${(cy - 16.5 + sy).toFixed(1)}" width="52" height="5.5" fill="${main}"/>` : "") +
      (top && r() < 0.5 ? `<rect x="30" y="${(cy + 2).toFixed(1)}" width="9" height="7" rx="1.5" fill="#d4a72c"/>` : "") +
      `</g>`;
  }
  if (wallet) {
    const w = pick(r, [main, P.accent, mix(main, "#000000", 0.15)]);
    const d = mix(w, "#000000", 0.28);
    s +=
      `<path d="M18 56 H82 V75 a8 8 0 0 1 -8 8 H26 a8 8 0 0 1 -8 -8 Z" fill="${w}"/>` +
      `<rect x="18" y="56" width="64" height="4" fill="${d}"/>` +
      `<rect x="22.5" y="63" width="55" height="16" rx="4" fill="none" stroke="${d}" stroke-width="1.1" stroke-dasharray="3 2.4"/>`;
  }
  return s;
};

/** The engraved spirograph rosette of banknotes and share certificates. */
const guilloche: Generator = (P, r) => {
  const T = avatarTints(P);
  const inks = [P.accent, pick(r, T), P.text2];
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  let s =
    `<circle cx="50" cy="50" r="50" fill="${mix(P.accent, P.surface, 0.9)}"/>` +
    `<circle cx="50" cy="50" r="46" fill="none" stroke="${P.accent}" stroke-width=".6" opacity=".7"/>` +
    `<circle cx="50" cy="50" r="44.5" fill="none" stroke="${P.accent}" stroke-width=".4" opacity=".5"/>`;
  const layers = r() < 0.5 ? 2 : 3;
  for (let l = 0; l < layers; l++) {
    const R = 5 + Math.floor(r() * 8);
    let q = 2 + Math.floor(r() * (R - 2));
    if (R % q === 0) q = Math.max(2, q - 1);
    const d = q * between(r, 0.6, 1.5);
    const period = (2 * Math.PI * q) / gcd(R, q);
    const scale = (41 - l * 7) / (R - q + d);
    const N = 700;
    let path = "";
    for (let i = 0; i <= N; i++) {
      const t = (period * i) / N;
      const x = 50 + scale * ((R - q) * Math.cos(t) + d * Math.cos(((R - q) / q) * t));
      const y = 50 + scale * ((R - q) * Math.sin(t) - d * Math.sin(((R - q) / q) * t));
      path += `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`;
    }
    s += `<path d="${path}" fill="none" stroke="${inks[l]}" stroke-width="${(0.7 - l * 0.12).toFixed(2)}" opacity=".9"/>`;
  }
  return `${s}<circle cx="50" cy="50" r="2.2" fill="${P.accent}"/>`;
};

export interface Candle {
  o: number;
  c: number;
  h: number;
  l: number;
}

/** The candles behind the chart: always flat to strongly up overall. */
export const dealCandles = (r: Rng, n = 9): Candle[] => {
  const trend = between(r, 0, 1.8);
  let price = 0;
  const bars: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = o + trend + (r() - 0.5) * 4.2;
    bars.push({ o, c, h: Math.max(o, c) + between(r, 0.3, 2), l: Math.min(o, c) - between(r, 0.3, 2) });
    price = c + (r() - 0.5) * 0.8;
  }
  const net = bars[n - 1].c - bars[0].o;
  if (net < 0)
    bars.forEach((b, i) => {
      const k = (-net * 1.05 * i) / (n - 1);
      b.o += k;
      b.c += k;
      b.h += k;
      b.l += k;
    });
  return bars;
};

/** Hollow candles: hollow when a candle closes up, red when it closes below the last close. */
const candles: Generator = (P, r) => {
  const T = avatarTints(P);
  const upC = pick(r, T.filter((c) => c !== P.neg && c !== P.text2));
  const dnC = P.neg;
  const bg = mix(upC, P.surface, 0.9);
  const bars = dealCandles(r);
  const hi = Math.max(...bars.map((b) => b.h));
  const lo = Math.min(...bars.map((b) => b.l));
  const y = (v: number) => 80 - ((v - lo) / (hi - lo || 1)) * 56;
  let s = `<circle cx="50" cy="50" r="50" fill="${bg}"/>`;
  for (const gy of [30, 50, 70])
    s += `<line x1="0" x2="100" y1="${gy}" y2="${gy}" stroke="${P.text2}" stroke-width=".4" opacity=".3" stroke-dasharray="1.5 2"/>`;
  bars.forEach((b, i) => {
    const x = 14 + i * 9;
    const hollow = b.c >= b.o;
    const col = (i === 0 ? b.c >= b.o : b.c >= bars[i - 1].c) ? upC : dnC;
    const top = y(Math.max(b.o, b.c));
    const bh = Math.max(y(Math.min(b.o, b.c)) - top, 0.9);
    s +=
      `<line x1="${x}" x2="${x}" y1="${y(b.h).toFixed(2)}" y2="${top.toFixed(2)}" stroke="${col}" stroke-width="1.1"/>` +
      `<line x1="${x}" x2="${x}" y1="${(top + bh).toFixed(2)}" y2="${y(b.l).toFixed(2)}" stroke="${col}" stroke-width="1.1"/>` +
      `<rect x="${x - 2.6}" y="${top.toFixed(2)}" width="5.2" height="${bh.toFixed(2)}" fill="${hollow ? bg : col}" stroke="${col}" stroke-width="1.1"/>`;
  });
  return s;
};

export const GENERATORS = { cards, guilloche, candles } as const;

export type DrawnStyle = keyof typeof GENERATORS;
