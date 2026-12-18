import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { unzipSync } from "fflate";
import type { Plugin } from "vite";

const entry = "virtual:scratch-paint-fonts";
const virtualModule = `\0${entry}`;
const directory = "/@scratch-paint-fonts/";
const prefix = "pydartsnut_scratch/paint_fonts/";
const filename = /^[\w.-]+\.(?:ttf|otf|ttc|txt|json)$/;

/** The engine wheel is the distribution source of both font binaries and their notices. */
export function scratchPaintFonts(resourceRoot: string): Plugin {
  let cache: Record<string, Uint8Array> | undefined;
  function readFonts() {
    if (cache) return cache;
    const [sha, name] = readFileSync(join(resourceRoot, "SHA256SUMS"), "utf8").trim().split(/\s+/);
    if (!/^[\da-f]{64}$/.test(sha) || !/^pydartsnut_scratch-\d+\.\d+\.\d+-py3-none-any\.whl$/.test(name)) {
      throw new Error("Invalid bundled Scratch engine wheel pin.");
    }
    const bytes = readFileSync(join(resourceRoot, name));
    if (createHash("sha256").update(bytes).digest("hex") !== sha) throw new Error("Scratch engine wheel does not match SHA256SUMS.");
    const archive = unzipSync(bytes, { filter: (file) => file.name.startsWith(prefix) && filename.test(file.name.slice(prefix.length)) });
    const fonts = Object.fromEntries(Object.entries(archive).map(([name, data]) => [name.slice(prefix.length), data]));
    if (!fonts["catalog.json"] || !fonts["NOTICE.txt"]) throw new Error("Bundled Scratch engine wheel is missing paint fonts and notices.");
    const catalog: Record<string, { file: string }> = JSON.parse(new TextDecoder().decode(fonts["catalog.json"]));
    if ([...Object.values(catalog).map(({ file }) => file), "OFL-Noto.txt", "OFL-Noto-CJK.txt", "OFL-kalam.txt", "OFL-pacifico.txt", "OFL-pressstart2p.txt", "LICENSE-permanentmarker.txt"].some((file) => !filename.test(file) || !fonts[file])) {
      throw new Error("Bundled Scratch engine wheel contains an incomplete paint font set.");
    }
    return cache = fonts;
  }
  let dev: boolean;
  return {
    name: "scratch-paint-fonts",
    configResolved(config) { dev = config.command === "serve"; },
    configureServer(server) {
      server.middlewares.use(directory, (request, response, next) => {
        const name = request.url?.slice(1);
        if (!name || !filename.test(name)) return next();
        try {
          const bytes = readFonts()[name];
          if (!bytes) return next();
          response.setHeader("Content-Type", name.endsWith(".json") ? "application/json" : name.endsWith(".txt") ? "text/plain; charset=utf-8" : "application/octet-stream");
          response.end(bytes);
        } catch (error) {
          next(error);
        }
      });
    },
    resolveId(id) { return id === entry ? virtualModule : null; },
    load(id) {
      if (id !== virtualModule) return;
      if (dev) return `export default ${JSON.stringify(`${directory}catalog.json`)};`;
      let catalog: string | undefined;
      for (const [name, source] of Object.entries(readFonts())) {
        const ref = this.emitFile({ type: "asset", fileName: `scratch-paint-fonts/${name}`, source });
        if (name === "catalog.json") catalog = ref;
      }
      return `export default import.meta.ROLLUP_FILE_URL_${catalog};`;
    },
  };
}
