"use client";
import Breadcrumb from "@/components/Breadcrumbs/Breadcrumb";
import Button from "@/components/Input/Button";
import AbiField from "@/components/evm/AbiField";
import ChainRpc from "@/components/evm/ChainRpc";
import { Card, ErrorText, Field, Intro, Tabs, ValueRow } from "@/components/Tool/ui";
import { EVM_CHAINS, formatParamType, getClient, placeholderFor, shortError, tryParseAbi } from "@/common/evmTools";
import { FC, useEffect, useMemo, useState } from "react";
import { AbiFunction, isAddress } from "viem";
import { BlockReader, fmtUtc, nowInputValue, parseTimeInput } from "../../block-timestamp/components/utils";
import {
  BLOCK_TAGS,
  fetchSourcifyAbi,
  formatBlockTime,
  functionSignature,
  isReadFunction,
  parseBlockRef,
  readFunction,
  ReadResult,
  ResolvedBlock,
  resolveBlock,
} from "./utils";

const SAMPLE_ABI = `function name() view returns (string)
function symbol() view returns (string)
function decimals() view returns (uint8)
function totalSupply() view returns (uint256)
function balanceOf(address account) view returns (uint256)
function allowance(address owner, address spender) view returns (uint256)`;

// USDC on Ethereum, so the sample works out of the box
const SAMPLE_ADDRESS = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

type BlockMode = "number" | "time";
type Zone = "UTC" | "Local";
type Entry = { key: string; fn: AbiFunction; write: boolean };
type Found = { at: ResolvedBlock; note?: string };

const multiline = (type: string) => type.endsWith("]") || type.startsWith("tuple") || type === "bytes";

const ContractReaderComponent: FC = () => {
  const [rpc, setRpc] = useState(EVM_CHAINS[0].rpc);
  const [address, setAddress] = useState(SAMPLE_ADDRESS);
  const [abiText, setAbiText] = useState(SAMPLE_ABI);
  const [from, setFrom] = useState("");
  const [fnKey, setFnKey] = useState("");
  const [args, setArgs] = useState<Record<string, string[]>>({});
  const [blockMode, setBlockMode] = useState<BlockMode>("number");
  const [blockInput, setBlockInput] = useState("");
  const [timeInput, setTimeInput] = useState("");
  const [zone, setZone] = useState<Zone>("Local");
  const [result, setResult] = useState<(ReadResult & Found & { signature: string }) | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState("");

  const { abi, error: abiError } = useMemo(() => tryParseAbi(abiText), [abiText]);

  // every function in the ABI: reads first, then writes (simulated with eth_call)
  const entries: Entry[] = useMemo(() => {
    const list: Entry[] = [];
    abi.forEach((item, i) => {
      if (item.type === "function") list.push({ key: `${i}:${functionSignature(item)}`, fn: item, write: !isReadFunction(item) });
    });
    return [...list.filter((e) => !e.write), ...list.filter((e) => e.write)];
  }, [abi]);

  useEffect(() => {
    if (!entries.find((e) => e.key === fnKey)) setFnKey(entries[0]?.key || "");
  }, [entries, fnKey]);

  const entry = entries.find((e) => e.key === fnKey);
  const fnArgs = args[fnKey] || [];
  const setArg = (i: number, v: string) => setArgs({ ...args, [fnKey]: Object.assign([...fnArgs], { [i]: v }) });

  const timeTs = parseTimeInput(timeInput, zone);

  /** The block to read at: latest (empty), a number/tag, or the last block mined at or before a time. */
  const pickBlock = async (): Promise<Found> => {
    const client = getClient(rpc);
    if (blockMode === "number") return { at: await resolveBlock(client, parseBlockRef(blockInput)) };
    if (!timeInput.trim()) throw new Error("Enter a date and time, or switch to Block number");
    if (timeTs === null) throw new Error("Cannot read this date and time");
    const { before, latest } = await new BlockReader(rpc).findByTime(timeTs);
    if (!before) throw new Error("This chain has no block that early");
    const note =
      before.number === latest.number && timeTs > latest.timestamp
        ? "The time is after the latest block, so the latest block is used"
        : "Last block mined at or before this time";
    return { at: { number: BigInt(before.number), timestamp: BigInt(before.timestamp), hash: before.hash }, note };
  };

  const run = async () => {
    if (!entry) return;
    setError("");
    setResult(null);
    if (!isAddress(address.trim(), { strict: false })) return setError("Enter the contract address");
    if (from.trim() && !isAddress(from.trim(), { strict: false })) return setError("The From address is not valid");
    setLoading("read");
    try {
      const found = await pickBlock();
      const res = await readFunction({
        client: getClient(rpc),
        abi,
        fn: entry.fn,
        address,
        rawArgs: fnArgs,
        block: found.at.number,
        from,
      });
      setResult({ ...res, ...found, signature: functionSignature(entry.fn) });
    } catch (e) {
      setError(shortError(e));
    } finally {
      setLoading("");
    }
  };

  const loadSourcify = async () => {
    setError("");
    setLoading("abi");
    try {
      if (!isAddress(address.trim(), { strict: false })) throw new Error("Enter the contract address first");
      const chainId = await getClient(rpc).getChainId();
      setAbiText(JSON.stringify(await fetchSourcifyAbi(chainId, address), null, 2));
    } catch (e) {
      setError(shortError(e));
    } finally {
      setLoading("");
    }
  };

  const fnLabel = (e: Entry) =>
    `${e.fn.name}(${e.fn.inputs.map((p) => `${formatParamType(p)}${p.name ? ` ${p.name}` : ""}`).join(", ")})` +
    (e.fn.outputs.length ? ` → ${e.fn.outputs.map(formatParamType).join(", ")}` : "") +
    (e.write ? "  [write, simulated]" : "");

  return (
    <>
      <Breadcrumb />
      <div className="max-w-4xl">
        <Intro>
          Pick a function from the ABI, fill in its parameters and read it with eth_call, at the
          latest block, at a block number, or at the block mined at a given date and time. Reading
          old blocks needs an RPC with archive state.
        </Intro>

        <Card title="Contract" className="mb-4">
          <ChainRpc rpc={rpc} onChange={setRpc} />
          <Field
            label="Contract address"
            right={
              <button
                type="button"
                className="cursor-pointer text-sm text-primary hover:underline disabled:opacity-50"
                onClick={loadSourcify}
                disabled={loading === "abi"}
              >
                {loading === "abi" ? "Fetching ABI…" : "Fetch verified ABI (Sourcify)"}
              </button>
            }
          >
            <input
              className="custom-input w-full font-mono text-sm"
              value={address}
              spellCheck={false}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="0x…"
            />
          </Field>
          <AbiField value={abiText} onChange={setAbiText} error={abiError} rows={6} />
          <Field label="From" hint="(optional msg.sender, for functions that read it)" className="mb-0">
            <input
              className="custom-input w-full font-mono text-sm"
              value={from}
              spellCheck={false}
              onChange={(e) => setFrom(e.target.value)}
              placeholder="0x… (leave empty for none)"
            />
          </Field>
        </Card>

        <Card title="Function" className="mb-4">
          {entries.length === 0 ? (
            <p className="text-sm text-bodydark dark:text-bodydark2">
              {abiError ? "Fix the ABI above to see its functions." : "This ABI has no function."}
            </p>
          ) : (
            <>
              <Field label="Function" hint={`(${entries.length} in the ABI)`}>
                <select
                  aria-label="Function"
                  className="custom-input w-full font-mono text-sm"
                  value={fnKey}
                  onChange={(e) => {
                    setFnKey(e.target.value);
                    setResult(null);
                  }}
                >
                  {entries.map((e) => (
                    <option key={e.key} value={e.key}>
                      {fnLabel(e)}
                    </option>
                  ))}
                </select>
              </Field>
              {entry?.write && (
                <p className="mb-4 text-sm text-yellow-700 dark:text-yellow-300">
                  This function changes state. It is only simulated with eth_call; nothing is sent.
                </p>
              )}
              {entry && entry.fn.inputs.length === 0 && (
                <p className="mb-4 text-sm text-bodydark dark:text-bodydark2">This function takes no parameters.</p>
              )}
              {entry?.fn.inputs.map((p, i) => (
                <Field key={`${fnKey}:${i}`} label={p.name || `arg${i}`} hint={<span className="font-mono">{formatParamType(p)}</span>}>
                  {multiline(p.type) ? (
                    <textarea
                      rows={2}
                      spellCheck={false}
                      className="custom-input w-full font-mono text-sm"
                      placeholder={placeholderFor(p)}
                      value={fnArgs[i] ?? ""}
                      onChange={(e) => setArg(i, e.target.value)}
                    />
                  ) : (
                    <input
                      spellCheck={false}
                      className="custom-input w-full font-mono text-sm"
                      placeholder={placeholderFor(p)}
                      value={fnArgs[i] ?? ""}
                      onChange={(e) => setArg(i, e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && run()}
                    />
                  )}
                </Field>
              ))}
            </>
          )}
        </Card>

        <Card title="Block" className="mb-4">
          <Tabs
            value={blockMode}
            onChange={setBlockMode}
            options={[
              { value: "number", label: "Block number" },
              { value: "time", label: "Date & time" },
            ]}
          />
          {blockMode === "number" ? (
            <Field label="Block number" hint={`(leave empty for the latest block; decimal, 0x hex, or ${BLOCK_TAGS.join(", ")})`}>
              <input
                className="custom-input w-full font-mono text-sm sm:w-80"
                value={blockInput}
                spellCheck={false}
                onChange={(e) => setBlockInput(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && run()}
                placeholder="latest"
              />
            </Field>
          ) : (
            <Field label="Date & time" hint={`(in ${zone === "UTC" ? "UTC" : "your time zone"})`}>
              <div className="flex flex-wrap gap-2">
                <input
                  type="datetime-local"
                  step={1}
                  aria-label="Date and time"
                  className="custom-input min-w-0 flex-1 font-mono text-sm sm:max-w-72"
                  value={timeInput}
                  onChange={(e) => setTimeInput(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && run()}
                />
                <select aria-label="Time zone" className="custom-input w-28" value={zone} onChange={(e) => setZone(e.target.value as Zone)}>
                  <option value="Local">Local</option>
                  <option value="UTC">UTC</option>
                </select>
                <Button label="Now" type="secondary" handleOnClick={() => setTimeInput(nowInputValue(zone).replace(" ", "T"))} />
              </div>
              <div className="mt-1 min-h-4 font-mono text-xs text-bodydark dark:text-bodydark2">
                {timeInput.trim() &&
                  (timeTs === null ? <span className="text-red-500">Cannot read this time</span> : <>= {fmtUtc(timeTs)} · {timeTs}</>)}
              </div>
            </Field>
          )}
          <div className="flex justify-end">
            <Button label="Read" handleOnClick={run} isLoading={loading === "read"} disabled={!entry} />
          </div>
        </Card>

        <ErrorText>{error}</ErrorText>

        {result && (
          <Card title="Result" className="mt-4">
            <dl>
              <ValueRow label="Function" value={result.signature} />
              <ValueRow label="Block" value={result.at.number.toString()} />
              <ValueRow label="Block time" value={formatBlockTime(result.at.timestamp)} />
              {result.note && <ValueRow label="Block chosen" value={result.note} />}
            </dl>
            <ErrorText>{result.error}</ErrorText>
            {!result.error && (
              <dl className="mt-3 border-t border-stroke pt-2 dark:border-strokedark">
                {result.outputs.length === 0 && <ValueRow label="Result" value="(no return value, call succeeded)" />}
                {result.outputs.map((o, i) => (
                  <ValueRow
                    key={i}
                    label={
                      <>
                        {o.label} <span className="font-mono text-xs">{o.type}</span>
                      </>
                    }
                    value={o.value}
                    main
                  />
                ))}
                <ValueRow label="Raw return data" value={result.raw} />
              </dl>
            )}
          </Card>
        )}
      </div>
    </>
  );
};

export default ContractReaderComponent;
