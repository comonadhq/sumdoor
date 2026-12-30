import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Node runs this file, because Node runs the Trigger.dev CLI, its tasks and its service.
type Callable = (...args: readonly unknown[]) => unknown;

const isCallable = (value: unknown): value is Callable => typeof value === "function";
const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

const optionalField = (value: unknown, name: string): unknown =>
  isRecord(value) ? value[name] : undefined;

function field(value: unknown, name: string): unknown {
  const found = optionalField(value, name);
  if (found === undefined) throw new Error(`the Trigger.dev CLI gave no ${name}`);
  return found;
}

const [cli = "", jobs = "", output = ""] = process.argv.slice(2);
const modules = join(cli, "node_modules");

// Every deploy flag of the CLI needs a login, so this calls the modules behind `trigger deploy`.
async function load(path: string, name: string): Promise<unknown> {
  const loaded: unknown = await import(pathToFileURL(join(modules, path)).href);
  return field(loaded, name);
}

async function call(path: string, name: string, ...args: readonly unknown[]): Promise<unknown> {
  const found = await load(path, name);
  if (!isCallable(found)) throw new Error(`${name} of the Trigger.dev CLI is no function`);
  return await found(...args);
}

const CLI = "trigger.dev/dist/esm";
const CORE = "@trigger.dev/core/dist/esm/v3/build/index.js";
const destination = join(cli, "bundle");
mkdirSync(destination);

const manifest = await call(`${CLI}/build/buildWorker.js`, "buildWorker", {
  target: "deploy",
  environment: "prod",
  destination,
  resolvedConfig: await call(`${CLI}/config.js`, "loadConfig", { cwd: jobs }),
  forcedExternals: await load(CORE, "alwaysExternal"),
  rewritePaths: false,
  envVars: {},
  plain: true,
});

const layers = {
  image: optionalField(manifest, "image"),
  "build.commands": optionalField(field(manifest, "build"), "commands"),
};
for (const [name, layer] of Object.entries(layers)) {
  if (layer !== undefined) {
    throw new Error(`a build extension adds ${name}, which the PR build does not run`);
  }
}

// The image installs the packages that the bundle leaves out, and then indexes the tasks.
const containerfile = readFileSync(join(destination, "Containerfile"), "utf8");
const install = /^RUN (npm i .*)$/m.exec(containerfile)?.[1];
if (install === undefined) throw new Error("the Containerfile of the CLI installs no package");
const installed = spawnSync(install, { cwd: destination, shell: true, stdio: "inherit" });
if (installed.status !== 0) throw new Error(`${install} exited with code ${installed.status}`);

const runtime = field(manifest, "runtime");
const print = (text: unknown) => process.stderr.write(String(text));
const worker = await call(`${CLI}/indexing/indexWorkerManifest.js`, "indexWorkerManifest", {
  runtime,
  indexWorkerPath: field(manifest, "indexWorkerEntryPoint"),
  buildManifestPath: join(destination, "build.json"),
  nodeOptions: await call(CORE, "execOptionsForRuntime", runtime, manifest),
  env: { PATH: process.env.PATH, NODE_ENV: "production" },
  cwd: destination,
  handleStdout: print,
  handleStderr: print,
});

const zones = Intl.supportedValuesOf("timeZone");
writeFileSync(output, JSON.stringify({ tasks: field(worker, "tasks"), zones }));
process.exit(0);
