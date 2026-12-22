import { useEffect, useState } from "react";

export type Mode = "light" | "dark";

// Internal preference type that can be "system" (auto-detected from OS)
type PrefMode = "light" | "dark" | "system";

/** Chart colors per mode (from the validated reference palette). SVG attributes
 *  can't reliably resolve CSS vars, so charts read these in JS. */
export const PALETTE = {
  light: {
    surface: "#ffffff", text: "#191919", text2: "#666666", grid: "#e7e7e7",
    series1: "#257de0", series2: "#f47230",
    fixed: "#0aac23", skipped: "#fbb315", pending: "#c8c8c8", progress: "#257de0",
  },
  dark: {
    surface: "#191919", text: "#efefef", text2: "#9c9c9c", grid: "#303030",
    series1: "#338ced", series2: "#e76624",
    fixed: "#0aac23", skipped: "#fbb315", pending: "#4a4a4a", progress: "#338ced",
  },
} as const;

export function useMode(): [Mode, (m: Mode | "system") => void, Mode | "system"] {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const [pref, setPref] = useState<PrefMode>(() => {
    const stored = localStorage.getItem("ns-theme");
    return (stored === "light" || stored === "dark" || stored === "system") ? stored : "system";
  });
  const [sys, setSys] = useState<Mode>(mq.matches ? "dark" : "light");

  useEffect(() => {
    const on = (e: MediaQueryListEvent) => setSys(e.matches ? "dark" : "light");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [mq]);

  const mode = pref === "system" ? sys : (pref as Mode);
  useEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);

  const set = (m: Mode | "system") => {
    if (m === "system") {
      setPref("system");
      localStorage.removeItem("ns-theme");
    } else {
      const safe: Mode = m === "dark" ? "dark" : "light"; // only these two literals are ever stored
      setPref(safe);
      localStorage.setItem("ns-theme", safe);
    }
  };
  return [mode, set, pref];
}
