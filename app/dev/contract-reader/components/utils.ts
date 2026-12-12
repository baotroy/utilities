import { formatParamType, formatValue, parseAbiArg, shortError } from "@/common/evmTools";
import {
  Abi,
  AbiFunction,
  BlockTag,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  Hex,
  isHex,
  PublicClient,
} from "viem";

export const BLOCK_TAGS: BlockTag[] = ["latest", "safe", "finalized", "pending", "earliest"];

/** A block to read at: a fixed number or a tag such as "latest". */
export type BlockRef = { number: bigint } | { tag: BlockTag };

/** "latest", "", "19000000", "19_000_000", "0x121eac0" -> BlockRef */
export function parseBlockRef(raw: string): BlockRef {
  const s = raw.trim().toLowerCase().replace(/[_,\s]/g, "");
  if (!s) return { tag: "latest" };
  if ((BLOCK_TAGS as string[]).includes(s)) return { tag: s as BlockTag };
  if (/^0x[0-9a-f]+$/.test(s) || /^\d+$/.test(s)) return { number: BigInt(s) };
  throw new Error(`"${raw}" is not a block number (use a number, 0x hex, or latest)`);
}

export interface ResolvedBlock {
  number: bigint;
  timestamp: bigint;
  hash: string | null;
}

/**
 * Pin the block once (so "latest" means the same block for every read in a
 * batch) and return its number and time.
 */
export async function resolveBlock(client: PublicClient, ref: BlockRef): Promise<ResolvedBlock> {
  const block = "number" in ref
    ? await client.getBlock({ blockNumber: ref.number })
    : await client.getBlock({ blockTag: ref.tag });
  if (!block || block.number === null) throw new Error("The RPC returned no block");
  return { number: block.number, timestamp: block.timestamp, hash: block.hash };
}

export const isReadFunction = (fn: AbiFunction): boolean =>
  fn.stateMutability === "view" || fn.stateMutability === "pure" ||
  // very old ABIs only have `constant: true`
  (fn as { constant?: boolean }).constant === true;

export const functionSignature = (fn: AbiFunction): string =>
  `${fn.name}(${fn.inputs.map(formatParamType).join(",")})`;

export interface OutputRow {
  label: string;
  type: string;
  value: string;
}

export interface ReadResult {
  block: bigint;
  outputs: OutputRow[];
  raw: Hex;
  error: string;
}

/** Find revert data hidden somewhere in a viem error chain. */
function revertData(e: unknown): Hex | undefined {
  let cur = e as { data?: unknown; cause?: unknown } | undefined;
  for (let i = 0; cur && i < 10; i++) {
    if (typeof cur.data === "string" && isHex(cur.data) && cur.data.length >= 10) return cur.data as Hex;
    const nested = (cur.data as { data?: unknown } | undefined)?.data;
    if (typeof nested === "string" && isHex(nested) && nested.length >= 10) return nested as Hex;
    cur = cur.cause as typeof cur;
  }
  return undefined;
}

function describeRevert(abi: Abi, e: unknown): string {
  const data = revertData(e);
  if (data) {
    try {
      const err = decodeErrorResult({ abi, data });
      const args = (err.args || []).map((a) => formatValue(a)).join(", ");
      return `Reverted: ${err.errorName}(${args})`;
    } catch {
      return `Reverted with data ${data}`;
    }
  }
  return shortError(e);
}

/** eth_call one function at a fixed block and decode what it returns. */
export async function readFunction(opts: {
  client: PublicClient;
  abi: Abi;
  fn: AbiFunction;
  address: string;
  rawArgs: string[];
  block: bigint;
  from?: string;
}): Promise<ReadResult> {
  const { client, abi, fn, address, rawArgs, block, from } = opts;
  const args = fn.inputs.map((p, i) => parseAbiArg(p, rawArgs[i] ?? ""));
  const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args });
  let raw: Hex = "0x";
  try {
    const res = await client.call({
      to: getAddress(address.trim().toLowerCase()),
      data,
      blockNumber: block,
      ...(from?.trim() ? { account: getAddress(from.trim().toLowerCase()) } : {}),
    });
    raw = res.data || "0x";
  } catch (e) {
    return { block, outputs: [], raw, error: describeRevert(abi, e) };
  }
  if (fn.outputs.length === 0) return { block, outputs: [], raw, error: "" };
  if (raw === "0x") {
    return {
      block,
      outputs: [],
      raw,
      error: "Empty result: no contract at this address at that block, or the function does not exist",
    };
  }
  try {
    const decoded = decodeFunctionResult({ abi: [fn], functionName: fn.name, data: raw });
    const values = fn.outputs.length === 1 ? [decoded] : (decoded as readonly unknown[]);
    const outputs = fn.outputs.map((o, i) => ({
      label: o.name || (fn.outputs.length === 1 ? "result" : `[${i}]`),
      type: formatParamType(o),
      value: formatValue(values[i]),
    }));
    return { block, outputs, raw, error: "" };
  } catch (e) {
    return { block, outputs: [], raw, error: `Could not decode the result: ${shortError(e)}` };
  }
}

/** Function descriptions from NatSpec, keyed by signature, e.g. "balanceOf(address)". */
export type FunctionDocs = Record<string, string>;

type NatSpec = { methods?: Record<string, { notice?: string; details?: string }> };

/** Merge userdoc notices and devdoc details into one description per function. */
export function docsFromNatSpec(userdoc?: NatSpec, devdoc?: NatSpec): FunctionDocs {
  const out: FunctionDocs = {};
  const sigs = new Set([...Object.keys(userdoc?.methods || {}), ...Object.keys(devdoc?.methods || {})]);
  sigs.forEach((sig) => {
    const parts = [userdoc?.methods?.[sig]?.notice, devdoc?.methods?.[sig]?.details].filter(Boolean) as string[];
    if (parts.length) out[sig] = Array.from(new Set(parts.map((p) => p.trim()))).join(" ");
  });
  return out;
}

/** Verified ABI and NatSpec docs from Sourcify (full or partial match), no API key. */
export async function fetchSourcifyAbi(chainId: number, address: string): Promise<{ abi: Abi; docs: FunctionDocs }> {
  const addr = getAddress(address.trim().toLowerCase());
  const res = await fetch(`https://sourcify.dev/server/v2/contract/${chainId}/${addr}?fields=abi,userdoc,devdoc`);
  if (res.status === 404) throw new Error("This contract is not verified on Sourcify for this chain");
  if (!res.ok) throw new Error(`Sourcify answered HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json?.abi)) throw new Error("Sourcify returned no ABI");
  return { abi: json.abi as Abi, docs: docsFromNatSpec(json.userdoc, json.devdoc) };
}

/** UTC and local time for a unix timestamp. */
export const formatBlockTime = (ts: bigint): string => {
  const d = new Date(Number(ts) * 1000);
  return `${d.toISOString().replace("T", " ").replace(".000Z", " UTC")} (${d.toLocaleString()})`;
};
