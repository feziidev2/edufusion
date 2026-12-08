import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next, and the scratch build caches the
    // QA runs leave behind (.next-cert-qa, .next-exam-*, .next-test, ...).
    ".next/**",
    ".next-*/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Node utilities (schema appliers, seeds, cleanups) - not app code.
    "scripts/**",
    // The mobile app is its own project with its own rules.
    "mobile-app/**",
    // Scratch files: probes, logs and one-off scripts kept out of the app.
    "tmp/**",
  ]),
]);

export default eslintConfig;
