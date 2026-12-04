import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadBuildEnv, parseArgs, parseEnvFile } from "./build-release.mjs";
import { prepareScratchEngine, scratchWheelPlatform } from "./prepare-scratch-engine.mjs";
import { loadLocalBuildEnvironment, resolveUpdaterEndpoint, updaterConfigOverride } from "./run-tauri-build.mjs";

test("the desktop bundle includes Scratch 0.4.1 and an offline wheel lock for each supported target", () => {
  const tauri = new URL("../src-tauri/", import.meta.url);
  const config = JSON.parse(fs.readFileSync(new URL("tauri.conf.json", tauri), "utf8"));
  const resource = Object.keys(config.bundle.resources).find(
    (source) => config.bundle.resources[source] === "scratch-engine",
  );
  assert.ok(resource, "the Scratch engine resource is missing from the bundle");
  const root = new URL(`${resource}/`, tauri);
  const pin = fs.readFileSync(new URL("SHA256SUMS", root), "utf8").trim();
  const [expected, wheel] = pin.split(/\s+/);
  assert.equal(wheel, "pydartsnut_scratch-0.4.1-py3-none-any.whl");
  assert.equal(expected, "6e445f893d9db945d7893dba2ee242b615d65744e27949769b5fbda6e7dc2e53");
  assert.deepEqual(fs.readdirSync(root).filter((name) => name.endsWith(".whl")), [wheel]);
  const actual = createHash("sha256").update(fs.readFileSync(new URL(wheel, root))).digest("hex");
  assert.equal(actual, expected);

  const lock = JSON.parse(fs.readFileSync(new URL("dependency-wheels.json", root), "utf8"));
  assert.deepEqual(Object.keys(lock).sort(), ["darwin-arm64", "win-x64"]);
  for (const [platform, tag] of [["darwin-arm64", "macosx_11_0_arm64"], ["win-x64", "win_amd64"]]) {
    assert.deepEqual(lock[platform].map(({ filename }) => filename).sort(), [
      `cffi-2.0.0-cp314-cp314-${tag}.whl`,
      `miniaudio-1.73-cp314-cp314-${tag}.whl`,
      `numpy-2.5.5-cp314-cp314-${tag}.whl`,
      "pybind11-3.1.0-py3-none-any.whl",
      "pycparser-3.11-py3-none-any.whl",
      "pydartsnut-1.4.0-py3-none-any.whl",
      `skia_python-144.1-cp314-cp314-${tag}.whl`,
    ]);
    for (const { filename, url, sha256 } of lock[platform]) {
      assert.match(sha256, /^[a-f0-9]{64}$/);
      assert.equal(new URL(url).origin, "https://files.pythonhosted.org");
      assert.equal(path.posix.basename(new URL(url).pathname), filename);
    }
  }
});

test("Scratch wheel selection honors the Tauri target and rejects unsupported builds", () => {
  assert.equal(scratchWheelPlatform({}, "darwin", "arm64"), "darwin-arm64");
  assert.equal(scratchWheelPlatform({}, "win32", "x64"), "win-x64");
  assert.equal(scratchWheelPlatform({ TAURI_ENV_TARGET_TRIPLE: "x86_64-pc-windows-msvc" }, "darwin", "arm64"), "win-x64");
  assert.equal(scratchWheelPlatform({ TAURI_ENV_PLATFORM: "darwin", TAURI_ENV_ARCH: "aarch64" }, "win32", "x64"), "darwin-arm64");
  assert.throws(
    () => scratchWheelPlatform({ TAURI_ENV_TARGET_TRIPLE: "universal-apple-darwin" }, "darwin", "arm64"),
    /Unsupported Scratch engine target universal-apple-darwin.*Use macOS arm64.*or Windows x64/,
  );
});

test("Scratch wheel preparation reuses valid wheels and rejects a corrupt replacement", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-scratch-wheels-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, "scratch-engine");
  const platform = "darwin-arm64";
  const wheelhouse = path.join(root, platform);
  const filename = "example-1.0-py3-none-any.whl";
  const cached = path.join(wheelhouse, filename);
  const bytes = "pinned bytes";
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const engine = "pydartsnut_scratch-0.4.1-py3-none-any.whl";
  fs.mkdirSync(wheelhouse, { recursive: true });
  fs.writeFileSync(path.join(root, engine), bytes);
  fs.writeFileSync(path.join(root, "SHA256SUMS"), `${sha256}  ${engine}\n`);
  fs.writeFileSync(path.join(root, "dependency-wheels.json"), JSON.stringify({
    [platform]: [{ filename, sha256, url: `https://files.pythonhosted.org/packages/example/${filename}` }],
  }));
  fs.writeFileSync(cached, bytes);
  fs.writeFileSync(path.join(wheelhouse, "obsolete.whl"), "stale wheel");

  await prepareScratchEngine(root, platform, () => { throw new Error("Unexpected download"); });
  assert.deepEqual(fs.readdirSync(wheelhouse), [filename]);

  fs.writeFileSync(cached, "corrupt cache");
  await assert.rejects(
    prepareScratchEngine(root, platform, async () => new Response("corrupt response")),
    /Unable to prepare example-1\.0-py3-none-any\.whl: SHA-256 mismatch/,
  );
  assert.equal(fs.readFileSync(cached, "utf8"), "corrupt cache");

  await prepareScratchEngine(root, platform, async () => new Response(bytes));
  assert.equal(fs.readFileSync(cached, "utf8"), bytes);
});

test("resolveUpdaterEndpoint prefers the process environment", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-updater-env-"));
  try {
    const envPath = path.join(root, ".env");
    fs.writeFileSync(envPath, "DARTSNUT_UPDATER_ENDPOINT=https://local.example/latest-{{target}}.json\n");
    assert.equal(
      resolveUpdaterEndpoint({ DARTSNUT_UPDATER_ENDPOINT: "https://ci.example/latest-{{target}}.json" }, envPath),
      "https://ci.example/latest-{{target}}.json"
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("resolveUpdaterEndpoint reads only the updater endpoint from .env", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-updater-env-"));
  try {
    const envPath = path.join(root, ".env");
    fs.writeFileSync(envPath, [
      "DARTSNUT_RELEASE_PASSWORD=do-not-forward",
      "DARTSNUT_UPDATER_ENDPOINT='https://local.example/latest-{{target}}.json'"
    ].join("\n"));
    assert.equal(
      resolveUpdaterEndpoint({}, envPath),
      "https://local.example/latest-{{target}}.json"
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("updaterConfigOverride emits a concrete Tauri config layer", () => {
  const endpoint = "https://updates.example.com/latest-{{target}}.json";
  assert.deepEqual(JSON.parse(updaterConfigOverride(endpoint)), {
    plugins: { updater: { endpoints: [endpoint] } }
  });
  assert.doesNotMatch(updaterConfigOverride(endpoint), /DARTSNUT_UPDATER_ENDPOINT/);
});

test("loadLocalBuildEnvironment loads signing inputs without release credentials", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-direct-build-env-"));
  try {
    const keyPath = path.join(root, "release.key");
    const envPath = path.join(root, ".env");
    fs.writeFileSync(keyPath, "private key contents\n");
    fs.writeFileSync(envPath, [
      "DARTSNUT_UPDATER_ENDPOINT=https://updates.example.com/latest-{{target}}.json",
      "TAURI_SIGNING_PRIVATE_KEY_PATH=release.key",
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD=secret",
      "DARTSNUT_RELEASE_PASSWORD=do-not-forward",
      "DARTSNUT_GOOGLE_DESKTOP_CLIENT_SECRET=do-not-embed"
    ].join("\n"));
    const env = loadLocalBuildEnvironment({}, envPath);
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY, "private key contents");
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "secret");
    assert.equal(env.DARTSNUT_RELEASE_PASSWORD, undefined);
    assert.equal(env.DARTSNUT_GOOGLE_DESKTOP_CLIENT_SECRET, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parseArgs rejects alternate environment files", () => {
  assert.throws(
    () => parseArgs(["--platform", "win", "--env-file", "other.env"], "win32"),
    /Unknown option: --env-file/
  );
});

test("parseArgs accepts package-manager separator after platform", () => {
  assert.deepEqual(parseArgs(["--platform", "mac", "--", "--version", "2.0.0"], "darwin"), {
    help: false,
    platform: "mac",
    version: "2.0.0"
  });
});

test("parseArgs accepts positional version and native host default", () => {
  assert.deepEqual(parseArgs(["1.7.5"], "darwin"), {
    help: false,
    platform: "mac",
    version: "1.7.5"
  });
});

test("parseArgs rejects unsupported host without explicit platform", () => {
  assert.throws(
    () => parseArgs([], "linux"),
    /Platform required on this host/
  );
});

test("parseArgs rejects non-SemVer versions", () => {
  assert.throws(
    () => parseArgs(["--version", "next"], "win32"),
    /Invalid exact SemVer: next/
  );
});

test("parseEnvFile handles comments, export, and quoted values", () => {
  assert.deepEqual(parseEnvFile([
    "# comment",
    "export TAURI_SIGNING_PRIVATE_KEY_PATH='keys/release.key'",
    "TAURI_SIGNING_PRIVATE_KEY_PASSWORD=secret=value",
    "TAURI_SIGNING_PUBLIC_KEY=abc"
  ].join("\n")), {
    TAURI_SIGNING_PRIVATE_KEY_PATH: "keys/release.key",
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "secret=value",
    TAURI_SIGNING_PUBLIC_KEY: "abc"
  });
});

test("loadBuildEnv reads private key path into key content", () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-release-"));
  try {
    const keyPath = path.join(tempRoot, "release.key");
    const envPath = path.join(tempRoot, ".env");
    const publicKey = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"))
      .plugins.updater.pubkey;
    fs.writeFileSync(keyPath, "private key contents\n");
    fs.writeFileSync(envPath, [
      `TAURI_SIGNING_PRIVATE_KEY_PATH=${keyPath}`,
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD=",
      `TAURI_SIGNING_PUBLIC_KEY=${publicKey}`,
      "DARTSNUT_UPDATER_ENDPOINT=https://updates.example.com/latest.json"
    ].join("\n"));

    const { env } = loadBuildEnv("win", {}, envPath);
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY, "private key contents");
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "");
    assert.equal(env.TAURI_SIGNING_PUBLIC_KEY, publicKey);
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("loadBuildEnv uses .env values for signed builds", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-release-root-env-"));
  try {
    const keyPath = path.join(root, "release.key");
    const envPath = path.join(root, ".env");
    const publicKey = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"))
      .plugins.updater.pubkey;
    fs.writeFileSync(keyPath, "private key contents\n");
    fs.writeFileSync(envPath, [
      `TAURI_SIGNING_PRIVATE_KEY_PATH=${keyPath}`,
      "TAURI_SIGNING_PRIVATE_KEY_PASSWORD=secret",
      `TAURI_SIGNING_PUBLIC_KEY=${publicKey}`,
      "DARTSNUT_UPDATER_ENDPOINT=https://updates.example.com/latest.json",
      "DARTSNUT_MACOS_SIGNING_IDENTITY=Test Signing Identity"
    ].join("\n"));

    const { env } = loadBuildEnv("mac", {}, envPath);
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY, "private key contents");
    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD, "secret");
    assert.equal(env.APPLE_SIGNING_IDENTITY, "Test Signing Identity");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("loadBuildEnv supports process-environment values when .env is absent", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dartsnut-release-process-env-"));
  try {
    const publicKey = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"))
      .plugins.updater.pubkey;
    const { env } = loadBuildEnv("win", {
      TAURI_SIGNING_PRIVATE_KEY: "private key contents",
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
      TAURI_SIGNING_PUBLIC_KEY: publicKey,
      DARTSNUT_UPDATER_ENDPOINT: "https://updates.example.com/latest.json"
    }, path.join(root, ".env"));

    assert.equal(env.TAURI_SIGNING_PRIVATE_KEY, "private key contents");
    assert.equal(env.DARTSNUT_UPDATER_ENDPOINT, "https://updates.example.com/latest.json");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
