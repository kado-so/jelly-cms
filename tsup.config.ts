import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    authoring: "src/authoring.ts",
    delivery: "src/delivery.ts",
    drizzle: "src/drizzle.ts",
    storage: "src/storage.ts",
    skills: "src/skills.ts",
  },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "node22",
  splitting: true,
  treeshake: true,
  external: [
    "drizzle-orm",
    "drizzle-orm/pg-core",
    "drizzle-orm/sqlite-core",
    "sharp",
    "zod",
    "@jsquash/jpeg",
    "@jsquash/png",
    "@jsquash/resize",
    "@jsquash/webp",
    "@resvg/resvg-wasm",
  ],
});
