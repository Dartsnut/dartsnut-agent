import { resolve } from "node:path";
import { defineConfig } from "vitest/config";
import { scratchPaintFonts } from "./scripts/scratch-paint-fonts";

export default defineConfig({
  plugins: [scratchPaintFonts(resolve(__dirname, "src-tauri/resources/scratch-engine"))],
  test: {
    server: {
      deps: {
        inline: []
      }
    },
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    exclude: ["node_modules", "src-tauri/**"]
  }
});
