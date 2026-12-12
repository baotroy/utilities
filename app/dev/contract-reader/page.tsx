import { Metadata } from "next";
import ContractReaderComponent from "./components/contract-reader";

export const metadata: Metadata = {
  title: "Contract Reader",
  description:
    "Call a smart contract's view and pure functions on any EVM chain, at the latest block, a chosen block number, or the block at a date and time.",
};

const ContractReader = () => <ContractReaderComponent />;

export default ContractReader;
