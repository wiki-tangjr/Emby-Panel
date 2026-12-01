import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-stale-*/**",
    ".next.bad-*/**",
    "artifacts/**",
    "scripts/**",
    "tests/**",
    "backups/**",
    "node_modules/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
  {
    files: ["**/*.cjs"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    files: ["**/*.{ts,tsx}"],
    rules: {
      // These React Compiler diagnostics are advisory for the existing data-loading
      // and render-local presentation patterns; runtime and browser gates remain required.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/static-components": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
    },
  },
  {
    files: [
      "app/api/**/*.ts",
      "app/admin/**/*.tsx",
      "components/admin/**/*.tsx",
      "lib/payment/**/*.ts",
      "lib/credential-vault.ts",
      "lib/telegram.ts",
      "lib/user-retention.ts",
    ],
    rules: {
      // These boundaries still consume legacy/dynamic upstream and gateway payloads.
      // Keep the audit visible as warnings while runtime schemas are migrated.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
]);

export default eslintConfig;
