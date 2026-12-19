import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    ignores: ["**/dist/", "test-results/", "playwright-report/", ".wrangler/"],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // node:test's test() and describe() return promises the runner itself awaits.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              package: "node:test",
              name: ["test", "describe", "it", "suite"],
            },
          ],
        },
      ],
    },
  },
  {
    // The browser code never turns a string into HTML or code: names and messages come from strangers
    // (ARCHITECTURE.md, "The pages"). The page's Trusted Types policy refuses these too.
    files: ["packages/*/src/**/*.ts"],
    rules: {
      "no-eval": "error",
      "no-new-func": "error",
      "no-restricted-globals": [
        "error",
        { name: "DOMParser", message: "Build elements with dom.ts." },
      ],
      "no-restricted-properties": [
        "error",
        ...[
          "innerHTML",
          "outerHTML",
          "insertAdjacentHTML",
          "createContextualFragment",
          "setHTMLUnsafe",
          "parseHTMLUnsafe",
          "srcdoc",
          "writeln",
        ].map((property) => ({
          property,
          message: "Build elements with dom.ts.",
        })),
        {
          object: "document",
          property: "write",
          message: "Build elements with dom.ts.",
        },
      ],
    },
  },
  { files: ["**/*.js"], extends: [tseslint.configs.disableTypeChecked] },
);
