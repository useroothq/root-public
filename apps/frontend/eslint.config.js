import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["dist"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
  // GET-754, GET-1722: public code never imports Root Cloud's private layer; it reads it through
  // src/lib/hosted.ts. scripts/check-hosted-imports.mjs is the CI gate; this is the editor hint.
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/hosted/**"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{
          group: ["@/hosted", "@/hosted/*", "@clerk/*"],
          message: "Root Cloud's private code (GET-754): read it through @/lib/hosted instead.",
        }],
      }],
    },
  },
);
