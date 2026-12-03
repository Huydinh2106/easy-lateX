import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/theme.css";
import "./styles/app.css";
import "./features/ai/ai-panel.css";

const root = document.getElementById("root");
if (!root) throw new Error("Renderer root element was not found");

if (window.macMenu) document.documentElement.dataset.platform = "macos";

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
