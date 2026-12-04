import { Metadata } from "next";
import JsonDiagramComponent from "./components/json-diagram";

export const metadata: Metadata = {
  title: "JSON to Diagram",
  description: "Paste JSON and see it as an interactive graph of cards and links. Pan, zoom, fold nested objects and export PNG or SVG.",
};

const JsonDiagram = () => <JsonDiagramComponent />;

export default JsonDiagram;
