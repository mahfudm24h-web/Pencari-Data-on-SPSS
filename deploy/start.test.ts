// Tests for deploy/hostinger-start.sh, the start script of the Hostinger compose project.
// The behaviour tests run the real script against a local Git repository holding a tiny stand-in app,
// so they need sh, git, node and npm (run with `npm run test:deploy`).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chownSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const script = path.join(here, "hostinger-start.sh");

test("the compose file carries the start script without its comments", () => {
  const compose = readFileSync(path.join(here, "docker-compose.hostinger.yml"), "utf8");
  const match = compose.match(/<<'SCRIPT'\n([\s\S]*?)\n {8}SCRIPT\n/);
  assert.ok(match, "start script not found in deploy/docker-compose.hostinger.yml");
  // Compose turns $$ into $; the indentation belongs to the YAML block.
  const embedded = match[1]
    .split("\n")
    .map((line) => line.replace(/^ {8}/, "").replaceAll("$$", "$"))
    .join("\n");
  const expected = readFileSync(script, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.trimStart().startsWith("#"))
    .join("\n");
  assert.equal(embedded, expected, "copy deploy/hostinger-start.sh into the compose file again (without comments)");
  // The Hostinger API accepts compose files of up to 8 KB.
  assert.ok(Buffer.byteLength(compose) <= 8192, "deploy/docker-compose.hostinger.yml is larger than 8 KB");
});

// When the tests run as root (some containers), the script runs as `nobody`, as it would after
// dropping privileges on the server.
const asRoot = process.getuid?.() === 0;
const runAs = asRoot ? { uid: 65534, gid: 65534 } : {};

function sh(cwd: string, cmd: string, args: string[]) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8", ...runAs }).trim();
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

/** Writes one version of the stand-in app and commits it. */
function commitVersion(repo: string, version: string, opts: { failChecks?: boolean; crashOnStart?: boolean } = {}) {
  const pkg = {
    name: "standin",
    version: "1.0.0",
    private: true,
    scripts: {
      prebuild: opts.failChecks ? "node -e \"console.error('test failed'); process.exit(1)\"" : "node -e \"\"",
      build: "node build.cjs",
    },
  };
  writeFileSync(path.join(repo, "package.json"), JSON.stringify(pkg, null, 2));
  writeFileSync(
    path.join(repo, "package-lock.json"),
    JSON.stringify({ name: "standin", version: "1.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "standin", version: "1.0.0" } } })
  );
  const server = opts.crashOnStart
    ? `process.exit(3);`
    : `require("node:http").createServer((req, res) => {
         res.setHeader("content-type", "application/json");
         res.end(req.url === "/api/health" ? '{"ok":true}' : JSON.stringify({ version: ${JSON.stringify(version)} }));
       }).listen(Number(process.env.PORT));`;
  writeFileSync(
    path.join(repo, "build.cjs"),
    `const fs = require("node:fs");
     fs.mkdirSync("dist-server", { recursive: true });
     fs.writeFileSync("dist-server/index.js", ${JSON.stringify(server)});`
  );
  sh(repo, "git", ["add", "-A"]);
  sh(repo, "git", ["commit", "-q", "--allow-empty", "-m", version]);
  return sh(repo, "git", ["rev-parse", "HEAD"]);
}

describe("hostinger-start.sh", () => {
  let root = "";
  let repo = "";
  let srv = "";
  let port = 0;
  let running: ChildProcess | null = null;
  let output = "";

  before(async () => {
    root = mkdtempSync(path.join(tmpdir(), "datascout-start-"));
    repo = path.join(root, "repo");
    srv = path.join(root, "srv");
    if (asRoot) chownSync(root, 65534, 65534);
    sh(root, "mkdir", ["-p", repo, srv]);
    sh(repo, "git", ["init", "-q", "-b", "main"]);
    sh(repo, "git", ["config", "user.email", "test@example.com"]);
    sh(repo, "git", ["config", "user.name", "Test"]);
    port = await freePort();
  });

  after(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  function start() {
    output = "";
    running = spawn("sh", [script], {
      cwd: srv,
      ...runAs,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        SRV: srv,
        PORT: String(port),
        HEALTH_WAIT: "10",
        REPO_URL: `file://${repo}`,
        REPO_REF: "main",
      },
    });
    running.stdout!.on("data", (d) => (output += d));
    running.stderr!.on("data", (d) => (output += d));
  }

  async function stop() {
    if (!running) return;
    const child = running;
    running = null;
    if (child.exitCode !== null) return;
    const exited = new Promise((r) => child.once("exit", r));
    child.kill("SIGTERM");
    await exited;
  }

  async function served(): Promise<string | null> {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/version`);
      return ((await res.json()) as { version: string }).version;
    } catch {
      return null;
    }
  }

  /** Waits until the script logged `text`. */
  async function logged(text: string, seconds = 60) {
    for (let i = 0; i < seconds * 5; i++) {
      if (output.includes(text)) return;
      if (running?.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.fail(`expected "${text}" in the output:\n${output}`);
  }

  test("builds and serves the first version", async () => {
    const v1 = commitVersion(repo, "v1");
    start();
    await logged(`now serving ${v1}`);
    assert.equal(await served(), "v1");
    assert.equal(readFileSync(path.join(srv, "app/.built-commit"), "utf8").trim(), v1);
    await stop();
    assert.equal(await served(), null, "the app should stop with the script");
  });

  test("does not rebuild when the branch has no new commit", async () => {
    start();
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(await served(), "v1");
    assert.doesNotMatch(output, /building/);
    await stop();
  });

  test("keeps the current version when the checks of a new commit fail, and does not retry it", async () => {
    const bad = commitVersion(repo, "v2", { failChecks: true });
    start();
    await logged(`build of ${bad} failed; still serving`);
    assert.equal(await served(), "v1");
    assert.equal(readFileSync(path.join(srv, ".failed-commit"), "utf8").trim(), bad);
    assert.ok(!existsSync(path.join(srv, "build")), "the failed build folder should be removed");
    await stop();

    start();
    await logged(`commit ${bad} of main failed before`);
    await new Promise((r) => setTimeout(r, 1000));
    assert.equal(await served(), "v1");
    await stop();
  });

  test("goes back to the previous build when a new build does not answer /api/health", async () => {
    const broken = commitVersion(repo, "v3", { crashOnStart: true });
    start();
    await logged(`new build ${broken} did not answer /api/health`);
    for (let i = 0; i < 25 && (await served()) !== "v1"; i++) await new Promise((r) => setTimeout(r, 200));
    assert.equal(await served(), "v1");
    assert.equal(readFileSync(path.join(srv, ".failed-commit"), "utf8").trim(), broken);
    await stop();
  });

  test("switches to the next good commit and clears the failure mark", async () => {
    const v4 = commitVersion(repo, "v4");
    start();
    await logged(`now serving ${v4}`);
    assert.equal(await served(), "v4");
    assert.ok(!existsSync(path.join(srv, ".failed-commit")));
    assert.ok(existsSync(path.join(srv, "previous/dist-server/index.js")), "the previous build is kept");
    await stop();
  });

  test("never leaves files owned by root behind when run as root", { skip: !asRoot && "only checked when running as root" }, () => {
    const notOwned = readdirSync(srv).filter((name) => statSync(path.join(srv, name)).uid !== 65534);
    assert.deepEqual(notOwned, []);
  });
});
