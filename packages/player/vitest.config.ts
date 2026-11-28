import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@mahiru/player",
    environment: "node",
    include: ["tests-ts/**/*.test.ts"]
  }
});
