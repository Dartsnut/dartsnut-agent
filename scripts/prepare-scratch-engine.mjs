import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const resourceRoot = fileURLToPath(new URL("../src-tauri/resources/scratch-engine", import.meta.url));
const sha256Pattern = /^[a-f0-9]{64}$/;

export function scratchWheelPlatform(env = process.env, hostOS = process.platform, hostArch = process.arch) {
  const triple = env.TAURI_ENV_TARGET_TRIPLE;
  const [arch, , os] = triple ? triple.split("-") : [env.TAURI_ENV_ARCH || hostArch, "", env.TAURI_ENV_PLATFORM || hostOS];
  if (os === "darwin" && (arch === "aarch64" || arch === "arm64")) return "darwin-arm64";
  if ((os === "windows" || os === "win32") && (arch === "x86_64" || arch === "x64")) return "win-x64";
  throw new Error(`Unsupported Scratch engine target ${triple || `${os}/${arch}`}. Use macOS arm64 (aarch64-apple-darwin) or Windows x64 (x86_64-pc-windows-msvc).`);
}

async function fileSha256(file) {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
  return hash.digest("hex");
}

export async function prepareScratchEngine(root, platform, download = fetch) {
  const pin = (await readFile(path.join(root, "SHA256SUMS"), "utf8")).trim();
  const [engineHash, engineWheel] = pin.split(/\s+/);
  if (!sha256Pattern.test(engineHash) || !/^pydartsnut_scratch-\d+\.\d+\.\d+-py3-none-any\.whl$/.test(engineWheel) ||
      await fileSha256(path.join(root, engineWheel)) !== engineHash) {
    throw new Error("The bundled Scratch engine wheel does not match SHA256SUMS. Restore both files from source control.");
  }

  const lock = JSON.parse(await readFile(path.join(root, "dependency-wheels.json"), "utf8"));
  const wheels = lock[platform];
  if (!Array.isArray(wheels) || !wheels.length) throw new Error(`Missing dependency wheel pins for ${platform}`);
  const filenames = new Set();
  for (const { filename, url, sha256 } of wheels) {
    const source = new URL(url);
    if (!/^[\w.+-]+\.whl$/.test(filename) || !sha256Pattern.test(sha256) || filenames.has(filename) ||
        source.origin !== "https://files.pythonhosted.org" || path.posix.basename(source.pathname) !== filename) {
      throw new Error(`Invalid dependency wheel pin for ${platform}: ${filename}`);
    }
    filenames.add(filename);
  }

  const directory = path.join(root, platform);
  // Stage beside the resource tree so interrupted downloads cannot enter the bundle.
  const staging = path.join(root, "..", ".cache");
  await mkdir(directory, { recursive: true });
  for (const { filename, url, sha256 } of wheels) {
    const destination = path.join(directory, filename);
    if (await fileSha256(destination) === sha256) continue;
    await mkdir(staging, { recursive: true });
    const temporary = path.join(staging, `${filename}.${randomUUID()}`);
    try {
      const response = await download(url, { redirect: "error", signal: AbortSignal.timeout(120_000) });
      if (!response.ok || !response.body) throw new Error(`Download failed (HTTP ${response.status})`);
      const hash = createHash("sha256");
      await pipeline(response.body, async function* (chunks) {
        for await (const chunk of chunks) {
          hash.update(chunk);
          yield chunk;
        }
      }, createWriteStream(temporary));
      if (hash.digest("hex") !== sha256) throw new Error("SHA-256 mismatch");
      await rename(temporary, destination);
    } catch (error) {
      throw new Error(`Unable to prepare ${filename}: ${error.message}`, { cause: error });
    } finally {
      await rm(temporary, { force: true });
    }
  }
  for (const filename of await readdir(directory)) {
    if (filename.endsWith(".whl") && !filenames.has(filename)) {
      await rm(path.join(directory, filename), { force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await prepareScratchEngine(resourceRoot, scratchWheelPlatform());
  } catch (error) {
    console.error(`Scratch engine wheel preparation failed. ${error.message}`);
    process.exitCode = 1;
  }
}
