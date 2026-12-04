/**
 * Read JSON that may have been copied straight from JavaScript / TypeScript
 * code instead of a .json file, e.g.
 *
 *   export const erc20Abi = [
 *     { type: 'function', name: 'transfer', inputs: [...], }, // comment
 *   ] as const;
 *
 * Unquoted keys, single-quoted or backtick strings, trailing commas,
 * comments, `undefined`, a leading `export const x =` / `module.exports =`
 * and a trailing `as const` / `satisfies Abi` / `;` are all accepted. The
 * text is rewritten into JSON by a small tokenizer: nothing is evaluated.
 */

const DECLARATION =
  /^\s*(?:export\s+default\s+|module\.exports\s*=\s*|exports\.[\w$]+\s*=\s*|(?:export\s+)?(?:const|let|var)\s+[\w$]+\s*(?::[^=]+)?=\s*)/;
const TRAILER = /(?:;|\s(?:as|satisfies)\s+[\w$.<>[\]\s]*)\s*$/;

const IDENT_START = /[A-Za-z_$]/;
const IDENT_PART = /[\w$]/;
const NUMBER = /^[-+]?(?:0[xX][0-9a-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|(?:\d[\d_]*)?\.?\d[\d_]*(?:[eE][-+]?\d+)?)n?/;

/** Rewrite a JS object/array literal into a JSON string. Throws on code it cannot read. */
export function jsObjectToJson(text: string): string {
  let src = text.trim().replace(DECLARATION, "");
  for (let prev = ""; prev !== src; ) {
    prev = src;
    src = src.replace(TRAILER, "").trimEnd();
  }

  let out = "";
  let i = 0;
  const n = src.length;

  const fail = (what: string): never => {
    const line = src.slice(0, i).split("\n").length;
    throw new Error(`${what} at line ${line}`);
  };

  // Next character that is not whitespace or a comment
  const skipSpace = (from: number): number => {
    let j = from;
    while (j < n) {
      const c = src[j];
      if (/\s/.test(c)) j++;
      else if (c === "/" && src[j + 1] === "/") {
        while (j < n && src[j] !== "\n") j++;
      } else if (c === "/" && src[j + 1] === "*") {
        const end = src.indexOf("*/", j + 2);
        j = end < 0 ? n : end + 2;
      } else break;
    }
    return j;
  };

  const readString = (quote: string): string => {
    let value = "";
    i++; // opening quote
    while (i < n && src[i] !== quote) {
      const c = src[i];
      if (c === "\\") {
        const next = src[i + 1];
        if (next === "\n") {
          i += 2; // line continuation
          continue;
        }
        if (next === "'" || next === "`") value += next;
        else if (next === "x") {
          value += String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16));
          i += 4;
          continue;
        } else value += c + next; // valid JSON escape, kept as is
        i += 2;
        continue;
      }
      if (quote === "`" && c === "$" && src[i + 1] === "{") fail("Template expressions are not supported");
      if (c === "\n") value += "\\n";
      else if (c === "\r") value += "\\r";
      else if (c === "\t") value += "\\t";
      else if (c === '"') value += '\\"';
      else value += c;
      i++;
    }
    if (i >= n) fail("Unterminated string");
    i++; // closing quote
    return `"${value}"`;
  };

  while (i < n) {
    const start = skipSpace(i);
    if (start > i) {
      out += " ";
      i = start;
      if (i >= n) break;
    }
    const c = src[i];

    if (c === "'" || c === '"' || c === "`") {
      out += readString(c);
    } else if (c === ",") {
      // Drop trailing commas: `,` followed by `]` or `}`
      const next = skipSpace(i + 1);
      if (src[next] !== "]" && src[next] !== "}") out += ",";
      i++;
    } else if ("{}[]:".includes(c)) {
      out += c;
      i++;
    } else if (IDENT_START.test(c)) {
      let j = i + 1;
      while (j < n && IDENT_PART.test(src[j])) j++;
      const word = src.slice(i, j);
      i = j;
      const after = skipSpace(i);
      if (src[after] === ":") out += `"${word}"`; // object key
      else if (word === "true" || word === "false" || word === "null") out += word;
      else if (word === "undefined") out += "null";
      else if (word === "as" || word === "satisfies") {
        // inline cast such as `'function' as const`: skip the type
        i = after;
        while (i < n && !",]}".includes(src[i])) i++;
      } else fail(`Unsupported value "${word}"`);
    } else {
      const m = NUMBER.exec(src.slice(i));
      if (!m || !m[0]) fail(`Unexpected "${c}"`);
      const raw = m![0];
      i += raw.length;
      const isBig = raw.endsWith("n");
      const digits = raw.replace(/_/g, "").replace(/n$/, "");
      const neg = digits.startsWith("-");
      const unsigned = digits.replace(/^[-+]/, "");
      if (isBig || /^0[xXbBoO]/.test(unsigned)) {
        // BigInt and hex/binary/octal literals: a number when it fits, else a decimal string
        const big = BigInt(unsigned) * (neg ? -1n : 1n);
        out += !isBig && Number.isSafeInteger(Number(big)) ? String(Number(big)) : `"${big}"`;
      } else out += String(Number(digits));
    }
  }
  return out.trim();
}

/** Does the text look like a JS literal rather than strict JSON? (cheap test, no parsing) */
export const looksLikeJsObject = (text: string): boolean => {
  const t = text.trim();
  return DECLARATION.test(t) || /^[[{]/.test(t);
};

/**
 * JSON.parse that also accepts JS object literal syntax. Strict JSON is tried
 * first, so valid JSON behaves exactly as before.
 */
export function parseJsonLike<T = any>(text: string): T {
  try {
    return JSON.parse(text);
  } catch (jsonError) {
    if (!looksLikeJsObject(text)) throw jsonError;
    let normalized: string;
    try {
      normalized = jsObjectToJson(text);
    } catch (e) {
      throw new Error(`Not valid JSON or JS object: ${e instanceof Error ? e.message : e}`);
    }
    return JSON.parse(normalized);
  }
}

/** Format text as pretty JSON when it is a JS object literal; undefined when it cannot be read. */
export function toPrettyJson(text: string): string | undefined {
  try {
    return JSON.stringify(parseJsonLike(text), null, 2);
  } catch {
    return undefined;
  }
}
