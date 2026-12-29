// A small, closed formula language for custom investments: numbers, named values, arithmetic,
// comparisons and a fixed set of functions. A formula can't reach files, the network or the app.

export type Vars = Record<string, number>;
export type Formula = (vars: Vars) => number;

export const FUNCTIONS =
  "min, max, abs, round(x, digits), floor, ceil, sqrt, exp, ln, if(test, yes, no), and tier(amount, limit1, rate1, limit2, rate2, ..., rate_above), which adds up the interest on each slice";

const one = (n: number) => n === 1;
const some = (n: number) => n >= 1;
const CALLS: Record<string, [ok: (n: number) => boolean, needs: string, run: (...a: number[]) => number]> = {
  min: [some, "at least 1 value", Math.min],
  max: [some, "at least 1 value", Math.max],
  abs: [one, "1 value", Math.abs],
  round: [
    (n) => n === 1 || n === 2,
    "1 or 2 values",
    (x, digits = 0) => {
      const m = 10 ** Math.round(digits);
      return (Math.sign(x) * Math.round(Math.abs(x) * m)) / m;
    },
  ],
  floor: [one, "1 value", Math.floor],
  ceil: [one, "1 value", Math.ceil],
  sqrt: [one, "1 value", Math.sqrt],
  exp: [one, "1 value", Math.exp],
  ln: [one, "1 value", Math.log],
  if: [(n) => n === 3, "3 values", () => NaN], // handled in call(), so only the chosen side runs
  tier: [
    (n) => n >= 2 && n % 2 === 0,
    "an amount, pairs of limit and rate, then a final rate",
    (amount, ...rest) => {
      let floor = 0,
        sum = 0;
      for (let i = 0; i < rest.length - 1; i += 2) {
        sum += Math.max(Math.min(amount, rest[i]) - floor, 0) * rest[i + 1];
        floor = rest[i];
      }
      return sum + Math.max(amount - floor, 0) * rest.at(-1)!;
    },
  ],
};
/** How tightly each side binds, then what it does. */
const OPS: Record<string, [left: number, right: number, run: (a: number, b: number) => number]> = {
  "<": [1, 2, (a, b) => Number(a < b)],
  "<=": [1, 2, (a, b) => Number(a <= b)],
  ">": [1, 2, (a, b) => Number(a > b)],
  ">=": [1, 2, (a, b) => Number(a >= b)],
  "==": [1, 2, (a, b) => Number(a === b)],
  "!=": [1, 2, (a, b) => Number(a !== b)],
  "+": [3, 4, (a, b) => a + b],
  "-": [3, 4, (a, b) => a - b],
  "*": [5, 6, (a, b) => a * b],
  "/": [5, 6, (a, b) => a / b],
  "^": [8, 7, (a, b) => a ** b],
};

/** Rejects any name not in `known`, so typos fail on save rather than later. */
export function parseFormula(src: string, known: string[]): Formula {
  if (src.length > 2000) throw new Error("the formula is too long");
  const toks = src.match(/[\d.][\d._]*%?|[A-Za-z_]\w*|[<>=!]=|\S/g) ?? [];
  let pos = 0,
    depth = 0;

  const expr = (min: number): Formula => {
    if (++depth > 60) throw new Error("the formula is nested too deeply");
    const tok = toks[pos++];
    let left: Formula;
    if (tok === undefined) throw new Error("the formula ends too early");
    if (/^[\d.]/.test(tok)) {
      const n = Number(tok.replace(/[_%]/g, "")) / (tok.endsWith("%") ? 100 : 1);
      if (Number.isNaN(n)) throw new Error(`'${tok}' is not a number`);
      left = () => n;
    } else if (tok === "-") {
      const of = expr(6); // looser than ^, so -2^2 is -4 as on paper
      left = (v) => -of(v);
    } else if (tok === "(") {
      left = expr(0);
      if (toks[pos++] !== ")") throw new Error("missing a closing bracket");
    } else if (/^\w/.test(tok)) {
      if (toks[pos] === "(") {
        pos++;
        left = call(tok);
      } else if (known.includes(tok)) left = (v) => v[tok];
      else throw new Error(`'${tok}' isn't defined. You can use: ${known.join(", ")}`);
    } else
      throw new Error(
        tok in OPS || tok === ")" || tok === ","
          ? "the formula has an operator or bracket where a value should be"
          : `'${tok}' can't be used in a formula`,
      );
    for (let op = toks[pos]; op !== undefined && Object.hasOwn(OPS, op) && OPS[op][0] >= min; op = toks[pos]) {
      const [, right, run] = OPS[op],
        a = left;
      pos++;
      const b = expr(right);
      left = (v) => run(a(v), b(v));
    }
    depth--;
    return left;
  };

  const call = (name: string): Formula => {
    if (!Object.hasOwn(CALLS, name)) throw new Error(`there is no function called ${name}. Available: ${FUNCTIONS}`);
    const [ok, needs, run] = CALLS[name],
      a: Formula[] = [];
    if (toks[pos] === ")") pos++;
    else
      for (;;) {
        a.push(expr(0));
        const next = toks[pos++];
        if (next === ")") break;
        if (next !== ",") throw new Error(`missing a closing bracket after ${name}(`);
      }
    if (!ok(a.length)) throw new Error(`${name} needs ${needs}, got ${a.length}`);
    return name === "if" ? (v) => (a[0](v) !== 0 ? a[1](v) : a[2](v)) : (v) => run(...a.map((f) => f(v)));
  };

  const f = expr(0);
  if (pos < toks.length) throw new Error("there is unexpected text after the end of the formula");
  return (vars) => {
    const n = f(vars);
    if (!Number.isFinite(n))
      throw new Error("the formula did not produce a number, check for division by zero or a huge exponent");
    return n;
  };
}
