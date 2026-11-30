import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    fileParallelism: false, // tests share one real Postgres and reset it per file
    testTimeout: 20_000,
    env: { DATABASE_URL: process.env.DATABASE_URL_TEST ?? "postgres://postgres@localhost:5433/talan_test", APP_URL: "https://talan.test", SETUP_TOKEN: "setup-secret-0123456789" },
  },
});
