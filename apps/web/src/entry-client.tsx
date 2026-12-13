import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "@fontsource/phudu/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-600.css";
import "./styles.css";
import { extractLocaleFromPathname } from "@openpick/shared/i18n";
import App from "./App.tsx";
import { getClientI18n } from "./i18n/index.ts";
import { loadInitialPage } from "./lib/page-routes.ts";
import { readClientInitialData } from "./lib/ssr-data.ts";

const container = document.getElementById("root")!;
const initialData = readClientInitialData();
const bootLocale = initialData?.locale ?? extractLocaleFromPathname(window.location.pathname).locale;
getClientI18n(bootLocale);

async function start() {
  const initialPage = await loadInitialPage(initialData?.route);
  const tree = (
    <StrictMode>
      <App initialData={initialData} initialPage={initialPage} />
    </StrictMode>
  );

  if (!container.hasChildNodes()) {
    createRoot(container).render(tree);
  } else {
    hydrateRoot(container, tree);
  }
}

void start().catch((error) => console.error("Failed to load the initial page", error));
