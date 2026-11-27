import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { loadAppZoomPreference, loadThemePreference } from "./lib/preferences";
import "./styles/globals.css";

const prefersDark =
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-color-scheme: dark)").matches;
document.documentElement.classList.toggle("dark", loadThemePreference(prefersDark));
document.documentElement.style.fontSize = `${loadAppZoomPreference()}%`;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
