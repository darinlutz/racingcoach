import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // TelemetryEngine.js is a SimHub script, not a module: its top-level functions are called by name from SimHub
  // formulas and the collector's OverlayEngine (Jint), with SimHub's fixed arguments, so ESLint can't see them used.
  // Unused locals are still reported.
  {
    files: ["scripts/TelemetryEngine.js"],
    languageOptions: { sourceType: "script", parserOptions: { sourceType: "script" } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["warn", { vars: "local", args: "none" }],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Python virtualenv (Streamlit ships huge bundled JS that exhausts ESLint's memory)
    ".venv/**",
    // CesiumJS's prebuilt runtime, copied by scripts/copyCesium.mjs (3D Track Analysis)
    "public/cesium/**",
    // The Stream Deck plugin's build (npm run streamdeck:build)
    "streamdeck-plugin/dist/**",
  ]),
]);

export default eslintConfig;
