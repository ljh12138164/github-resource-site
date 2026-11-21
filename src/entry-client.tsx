import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "@fontsource/phudu/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/600.css";
import "./styles.css";
import App from "./App.tsx";
import { readClientInitialData } from "./lib/ssr-data.ts";

const container = document.getElementById("root")!;
const pathname = window.location.pathname;
const isAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
const initialData = isAdmin ? null : readClientInitialData();

const tree = (
  <StrictMode>
    <App initialData={initialData} />
  </StrictMode>
);

if (isAdmin || !container.hasChildNodes()) {
  createRoot(container).render(tree);
} else {
  hydrateRoot(container, tree);
}
