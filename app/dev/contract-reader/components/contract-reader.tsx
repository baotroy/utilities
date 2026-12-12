"use client";
import Breadcrumb from "@/components/Breadcrumbs/Breadcrumb";
import Button from "@/components/Input/Button";
import AbiField from "@/components/evm/AbiField";
import ChainRpc from "@/components/evm/ChainRpc";
import { Card, CopyButton, ErrorText, Field, Intro, Tabs } from "@/components/Tool/ui";
import { EVM_CHAINS, formatParamType, getClient, placeholderFor, shortError, tryParseAbi } from "@/common/evmTools";
import { looksLikeJsObject, parseJsonLike } from "@/common/jsonLike";
import { copyToClipboard } from "@/common/utils";
import clsx from "clsx";
import { FC, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MdExpandLess, MdExpandMore, MdLink } from "react-icons/md";
import { AbiFunction, isAddress, toFunctionSelector } from "viem";
import { BlockReader, fmtUtc, nowInputValue, parseTimeInput } from "../../block-timestamp/components/utils";
import {
  BLOCK_TAGS,
  docsFromNatSpec,
  fetchSourcifyAbi,
  formatBlockTime,
  FunctionDocs,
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
type Entry = { key: string; id: string; fn: AbiFunction; write: boolean; signature: string; selector: string };
type Found = { at: ResolvedBlock; note?: string };
type RunState = { loading: boolean; result?: ReadResult; error?: string };

const multiline = (type: string) => type.endsWith("]") || type.startsWith("tuple") || type === "bytes";

/** NatSpec that came with a pasted artifact or compiler output, if any. */
function docsFromPastedAbi(text: string): FunctionDocs {
  try {
    if (!looksLikeJsObject(text.trim())) return {};
    const json = parseJsonLike(text.trim());
    if (Array.isArray(json)) return {};
    const meta = json.metadata ? (typeof json.metadata === "string" ? JSON.parse(json.metadata) : json.metadata) : null;
    return docsFromNatSpec(json.userdoc || meta?.output?.userdoc, json.devdoc || meta?.output?.devdoc);
  } catch {
    return {};
  }
}

const Chip: FC<{ children: ReactNode; mono?: boolean }> = ({ children, mono }) => (
  <span className={clsx("rounded border border-stroke px-1.5 text-xs text-bodydark dark:border-strokedark", mono && "font-mono")}>
    {children}
  </span>
);

const FunctionCard: FC<{
  entry: Entry;
  index: number;
  doc?: string;
  open: boolean;
  onToggle: () => void;
  args: string[];
  onArg: (i: number, v: string) => void;
  self: string;
  state?: RunState;
  onQuery: () => void;
}> = ({ entry, index, doc, open, onToggle, args, onArg, self, state, onQuery }) => {
  const { fn } = entry;
  const result = state?.result;
  const error = state?.error || result?.error;
  // view functions without parameters are read automatically
  const auto = fn.inputs.length === 0 && !entry.write;
  const copyLink = () => copyToClipboard(`${window.location.href.split("#")[0]}#${entry.id}`);

  return (
    <div id={entry.id} className="scroll-mt-24 overflow-hidden rounded-lg border border-stroke dark:border-strokedark">
      <div className="flex items-center gap-2 bg-white px-4 py-3 dark:bg-boxdark">
        <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 text-left" onClick={onToggle}>
          <span className="text-graydark dark:text-white">
            {index + 1}. {fn.name} <span className="text-bodydark dark:text-bodydark2">({entry.selector})</span>
          </span>
          {fn.inputs.map((p, i) => (
            <span key={i} className="rounded border border-stroke px-2 py-0.5 text-sm dark:border-strokedark">
              {p.name || `arg${i}`}
            </span>
          ))}
          {entry.write && (
            <span className="rounded bg-yellow-100 px-2 py-0.5 text-xs text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200">
              write · simulated
            </span>
          )}
        </button>
        <span className="flex shrink-0 items-center gap-3 text-bodydark">
          <CopyButton value={entry.signature} label="Copy signature" size={18} />
          <button type="button" aria-label="Copy link to this function" title="Copy link" className="cursor-pointer hover:text-primary" onClick={copyLink}>
            <MdLink size={20} />
          </button>
          <button type="button" aria-label={open ? "Collapse" : "Expand"} className="cursor-pointer hover:text-primary" onClick={onToggle}>
            {open ? <MdExpandLess size={22} /> : <MdExpandMore size={22} />}
          </button>
        </span>
      </div>
      {open && (
        <div className="border-t border-stroke bg-gray-2 px-4 py-3 text-sm dark:border-strokedark dark:bg-meta-4">
          {doc && <p className="mb-3 text-body dark:text-bodydark2">{doc}</p>}
          {fn.inputs.map((p, i) => {
            const label = p.name || `arg${i}`;
            const example = p.type === "address" ? `0x${"0".repeat(40)}` : placeholderFor(p);
            return (
              <div key={i} className="mb-3">
                <label className="mb-1 flex items-center gap-2">
                  {label} <Chip mono>{formatParamType(p)}</Chip>
                </label>
                <div className="relative max-w-3xl">
                  {multiline(p.type) ? (
                    <textarea
                      rows={2}
                      spellCheck={false}
                      className="custom-input w-full font-mono text-sm"
                      placeholder={`${label} (${formatParamType(p)}) ${example}`}
                      value={args[i] ?? ""}
                      onChange={(e) => onArg(i, e.target.value)}
                    />
                  ) : (
                    <input
                      spellCheck={false}
                      className={clsx("custom-input w-full font-mono text-sm", p.type === "address" && "pr-16")}
                      placeholder={`${label} (${formatParamType(p)}) ex. ${example}`}
                      value={args[i] ?? ""}
                      onChange={(e) => onArg(i, e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && onQuery()}
                    />
                  )}
                  {p.type === "address" && (
                    <button
                      type="button"
                      title={self ? `Use the From address ${self}` : "Fill in From / Self above first"}
                      disabled={!self}
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer rounded bg-gray-2 px-2 py-1 text-sm text-bodydark hover:text-primary disabled:cursor-default disabled:opacity-50 dark:bg-meta-4"
                      onClick={() => onArg(i, self)}
                    >
                      Self
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {!auto && <Button label="Query" type="outline" handleOnClick={onQuery} isLoading={state?.loading} />}
          {auto && state?.loading && !result && <p className="text-bodydark">Reading…</p>}
          {auto && !state && <p className="text-bodydark">Enter the contract address to read this.</p>}
          <ErrorText>{error}</ErrorText>
          {result && !result.error && (
            <div className={clsx("space-y-1", !auto && "mt-3")}>
              {result.outputs.length === 0 && <p className="text-bodydark">Call succeeded, no return value.</p>}
              {result.outputs.map((o, i) => (
                <div key={i} className="flex items-start gap-2">
                  {(fn.outputs.length > 1 || fn.outputs[0]?.name) && <span className="shrink-0 text-bodydark">{o.label}:</span>}
                  <span className="min-w-0 break-all font-mono text-graydark dark:text-white">{o.value}</span>
                  <Chip mono>{o.type}</Chip>
                  <CopyButton value={o.value} size={14} />
                </div>
              ))}
            </div>
          )}
          {auto && state && !state.loading && (
            <button type="button" className="mt-2 cursor-pointer text-xs text-primary hover:underline" onClick={onQuery}>
              Refresh
            </button>
          )}
        </div>
      )}
    </div>
  );
};

const ContractReaderComponent: FC = () => {
  const [rpc, setRpc] = useState(EVM_CHAINS[0].rpc);
  const [address, setAddress] = useState(SAMPLE_ADDRESS);
  const [abiText, setAbiText] = useState(SAMPLE_ABI);
  const [sourcifyDocs, setSourcifyDocs] = useState<FunctionDocs>({});
  const [from, setFrom] = useState("");
  const [args, setArgs] = useState<Record<string, string[]>>({});
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [runs, setRuns] = useState<Record<string, RunState>>({});
  const [blockMode, setBlockMode] = useState<BlockMode>("number");
  const [blockInput, setBlockInput] = useState("");
  const [timeInput, setTimeInput] = useState("");
  const [zone, setZone] = useState<Zone>("Local");
  const [pinned, setPinned] = useState<Found | null>(null);
  const [error, setError] = useState("");
  const [loadingAbi, setLoadingAbi] = useState(false);
  const autoRun = useRef(0);

  const { abi, error: abiError } = useMemo(() => tryParseAbi(abiText), [abiText]);
  const docs = useMemo(() => ({ ...docsFromPastedAbi(abiText), ...sourcifyDocs }), [abiText, sourcifyDocs]);

  // every function in the ABI: reads first, then writes (simulated with eth_call)
  const entries: Entry[] = useMemo(() => {
    const list: Entry[] = [];
    abi.forEach((item, i) => {
      if (item.type !== "function") return;
      const overloaded = abi.filter((x) => x.type === "function" && x.name === item.name).length > 1;
      list.push({
        key: `${i}:${functionSignature(item)}`,
        id: `fn-${item.name}${overloaded ? `-${i}` : ""}`,
        fn: item,
        write: !isReadFunction(item),
        signature: functionSignature(item),
        selector: toFunctionSelector(item),
      });
    });
    return [...list.filter((e) => !e.write), ...list.filter((e) => e.write)];
  }, [abi]);

  const timeTs = parseTimeInput(timeInput, zone);
  const isOpen = (e: Entry) => open[e.key] ?? !e.write;

  /** The block to read at: latest (empty), a number/tag, or the last block mined at or before a time. */
  const pickBlock = useCallback(async (): Promise<Found> => {
    if (blockMode === "number") return { at: await resolveBlock(getClient(rpc), parseBlockRef(blockInput)) };
    if (!timeInput.trim()) throw new Error("Pick a date and time, or switch to Block number");
    if (timeTs === null) throw new Error("Cannot read this date and time");
    const { before, latest } = await new BlockReader(rpc).findByTime(timeTs);
    if (!before) throw new Error("This chain has no block that early");
    const note =
      before.number === latest.number && timeTs > latest.timestamp
        ? "the time is after the latest block, so the latest block is used"
        : "last block mined at or before this time";
    return { at: { number: BigInt(before.number), timestamp: BigInt(before.timestamp), hash: before.hash }, note };
  }, [blockMode, blockInput, rpc, timeInput, timeTs]);

  /** Pin one block, then read the given functions at exactly that block. */
  const run = useCallback(
    async (list: Entry[], currentArgs: Record<string, string[]>, isAuto = false) => {
      if (!list.length) return;
      setError("");
      if (!isAddress(address.trim(), { strict: false })) return setError("Enter the contract address");
      if (from.trim() && !isAddress(from.trim(), { strict: false })) return setError("The From address is not valid");
      // a newer automatic batch replaces an older one still in flight
      const id = isAuto ? ++autoRun.current : 0;
      const stale = () => isAuto && id !== autoRun.current;
      setRuns((r) => ({ ...r, ...Object.fromEntries(list.map((e) => [e.key, { ...r[e.key], loading: true }])) }));
      let found: Found;
      try {
        found = await pickBlock();
      } catch (e) {
        if (stale()) return;
        setError(`Could not get the block: ${shortError(e)}`);
        setRuns((r) => ({ ...r, ...Object.fromEntries(list.map((e) => [e.key, { loading: false }])) }));
        return;
      }
      if (stale()) return;
      setPinned(found);
      const client = getClient(rpc);
      await Promise.all(
        list.map(async (entry) => {
          let next: RunState;
          try {
            const result = await readFunction({
              client,
              abi,
              fn: entry.fn,
              address,
              rawArgs: currentArgs[entry.key] || [],
              block: found.at.number,
              from,
            });
            next = { loading: false, result };
          } catch (e) {
            next = { loading: false, error: shortError(e) };
          }
          if (!stale()) setRuns((r) => ({ ...r, [entry.key]: next }));
        })
      );
    },
    [abi, address, from, pickBlock, rpc]
  );

  // read every view function without parameters as soon as the inputs settle
  const autoEntries = useMemo(() => entries.filter((e) => !e.write && e.fn.inputs.length === 0), [entries]);
  useEffect(() => {
    autoRun.current++;
    setRuns({});
    setPinned(null);
    if (abiError || !autoEntries.length || !isAddress(address.trim(), { strict: false })) return;
    if (blockMode === "time" && timeTs === null) return;
    const t = setTimeout(() => run(autoEntries, {}, true), 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoEntries, address, rpc, blockMode, blockInput, timeTs]);

  // open and scroll to a function linked with #fn-name
  useEffect(() => {
    const hash = decodeURIComponent(window.location.hash.slice(1));
    const target = entries.find((e) => e.id === hash);
    if (!target) return;
    setOpen((o) => ({ ...o, [target.key]: true }));
    setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: "smooth" }), 100);
  }, [entries]);

  const loadSourcify = async () => {
    setError("");
    setLoadingAbi(true);
    try {
      if (!isAddress(address.trim(), { strict: false })) throw new Error("Enter the contract address first");
      const chainId = await getClient(rpc).getChainId();
      const fetched = await fetchSourcifyAbi(chainId, address);
      setAbiText(JSON.stringify(fetched.abi, null, 2));
      setSourcifyDocs(fetched.docs);
    } catch (e) {
      setError(shortError(e));
    } finally {
      setLoadingAbi(false);
    }
  };

  const allOpen = entries.length > 0 && entries.every(isOpen);

  return (
    <>
      <Breadcrumb />
      <div className="max-w-5xl">
        <Intro>
          Paste an ABI to list every function. Functions without parameters are read right away;
          fill in the others and press Query. Reads use eth_call at the latest block, a block
          number, or the block mined at a chosen date and time (old blocks need an archive RPC).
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
                disabled={loadingAbi}
              >
                {loadingAbi ? "Fetching ABI…" : "Fetch verified ABI (Sourcify)"}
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
          <AbiField
            value={abiText}
            onChange={(v) => {
              setAbiText(v);
              setSourcifyDocs({});
            }}
            error={abiError}
            rows={6}
          />
          <Field label="From / Self" hint="(optional msg.sender; the Self buttons fill it in)" className="mb-0">
            <input
              className="custom-input w-full font-mono text-sm"
              value={from}
              spellCheck={false}
              onChange={(e) => setFrom(e.target.value)}
              placeholder="0x… (leave empty for none)"
            />
          </Field>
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
            <Field label="Block number" hint={`(leave empty for the latest block; decimal, 0x hex, or ${BLOCK_TAGS.join(", ")})`} className="mb-2">
              <input
                className="custom-input w-full font-mono text-sm sm:w-80"
                value={blockInput}
                spellCheck={false}
                onChange={(e) => setBlockInput(e.target.value)}
                placeholder="latest"
              />
            </Field>
          ) : (
            <Field label="Date & time" hint={`(in ${zone === "UTC" ? "UTC" : "your time zone"})`} className="mb-2">
              <div className="flex flex-wrap gap-2">
                <input
                  type="datetime-local"
                  step={1}
                  aria-label="Date and time"
                  className="custom-input min-w-0 flex-1 font-mono text-sm sm:max-w-72"
                  value={timeInput}
                  onChange={(e) => setTimeInput(e.target.value)}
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
          {pinned && (
            <p className="font-mono text-xs text-bodydark dark:text-bodydark2">
              Reading at block <span className="font-semibold text-primary">{pinned.at.number.toString()}</span> ·{" "}
              {formatBlockTime(pinned.at.timestamp)}
              {pinned.note ? ` · ${pinned.note}` : ""}
            </p>
          )}
        </Card>

        <ErrorText>{error}</ErrorText>

        {!abiError && (
          <div className="mt-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="font-semibold text-graydark dark:text-white">
                Functions <span className="font-normal text-bodydark">({entries.length})</span>
              </h3>
              {entries.length > 0 && (
                <button
                  type="button"
                  className="cursor-pointer text-sm text-primary hover:underline"
                  onClick={() => setOpen(Object.fromEntries(entries.map((e) => [e.key, !allOpen])))}
                >
                  {allOpen ? "Collapse all" : "Expand all"}
                </button>
              )}
            </div>
            {entries.length === 0 ? (
              <p className="text-sm text-bodydark dark:text-bodydark2">This ABI has no function.</p>
            ) : (
              <div className="space-y-3">
                {entries.map((entry, i) => (
                  <FunctionCard
                    key={entry.key}
                    entry={entry}
                    index={i}
                    doc={docs[entry.signature]}
                    open={isOpen(entry)}
                    onToggle={() => setOpen((o) => ({ ...o, [entry.key]: !isOpen(entry) }))}
                    args={args[entry.key] || []}
                    onArg={(idx, v) =>
                      setArgs((s) => ({ ...s, [entry.key]: Object.assign([...(s[entry.key] || [])], { [idx]: v }) }))
                    }
                    self={from.trim()}
                    state={runs[entry.key]}
                    onQuery={() => run([entry], args)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  );
};

export default ContractReaderComponent;
