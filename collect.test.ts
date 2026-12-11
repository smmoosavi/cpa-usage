import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function waitFor(condition: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for collector");
    await Bun.sleep(5);
  }
}

test("collector retries unavailable endpoint, reset sockets, and HTTP errors, then resumes draining", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cpa-collect-test-"));
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  const child = Bun.spawn(["bun", "run", "collect.ts"], {
    cwd: import.meta.dir,
    env: { ...process.env, MANAGEMENT_PASSWORD: "test-password", CPA_USAGE_URL: `http://127.0.0.1:${port}`, CPA_USAGE_DIR: directory, CPA_USAGE_INTERVAL_MS: "40", HTTP_PROXY: "", HTTPS_PROXY: "", ALL_PROXY: "", http_proxy: "", https_proxy: "", all_proxy: "", NO_PROXY: "*" },
    stdout: "pipe", stderr: "pipe",
  });
  let errors = "", output = "", requests = 0;
  const times: number[] = [];
  const raw = '[ { "model": "test", "tokens": { "total_tokens": 7 } } ]\n';
  async function capture(stream: ReadableStream<Uint8Array>, append: (value: string) => void) {
    for await (const chunk of stream) append(new TextDecoder().decode(chunk));
  }
  const captureErrors = capture(child.stderr, value => { errors += value; });
  const captureOutput = capture(child.stdout, value => { output += value; });
  try {
    await waitFor(() => errors.includes("Retrying in"));
    expect(child.exitCode).toBeNull();
    server.on("request", (request, response) => {
      times.push(Date.now()); requests++;
      if (requests === 1) { request.socket.destroy(); return; }
      if (requests === 2) { response.writeHead(503); response.end("unavailable"); return; }
      response.end(requests === 3 ? raw : "[]");
    });
    await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
    await waitFor(() => output.includes("Queue is empty."));
    await waitFor(() => requests >= 5);
    expect(errors).toContain("HTTP 503");
    expect(errors.match(/Retrying in/g)!.length).toBeGreaterThanOrEqual(3);
    expect(child.exitCode).toBeNull();
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(30);
    expect(times[4] - times[3]).toBeGreaterThanOrEqual(30);
    const files = await readdir(directory);
    const bodies = await Promise.all(files.map(file => readFile(join(directory, file), "utf8")));
    expect(bodies).toContain(raw);
    expect(bodies).toContain("[]");
    expect(bodies).not.toContain("unavailable");
  } finally {
    child.kill();
    await child.exited;
    await Promise.all([captureErrors, captureOutput]);
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
