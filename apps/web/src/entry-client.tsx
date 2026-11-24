import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "@fontsource/phudu/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "./styles.css";
import App from "./App.tsx";
import { readClientInitialData } from "./lib/ssr-data.ts";

const container = document.getElementById("root")!;
const initialData = readClientInitialData();

const tree = (
  <StrictMode>
    <App initialData={initialData} />
  </StrictMode>
);

if (!container.hasChildNodes()) {
  createRoot(container).render(tree);
} else {
  hydrateRoot(container, tree);
}
