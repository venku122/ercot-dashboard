import { fetch } from "./_lib.ts";

Deno.test("upstream and delivery body stalls abort after headers and the next poll recovers", async () => {
  const saved = Deno.env.get("FETCH_TIMEOUT_MS");
  const stop = new AbortController();
  const server = Deno.serve(
    { signal: stop.signal, hostname: "127.0.0.1", port: 0, onListen() {} },
    (request) => {
      if (new URL(request.url).pathname === "/ok") return Response.json({ ok: true });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([123]));
          },
        }),
      );
    },
  );
  const url = `http://127.0.0.1:${server.addr.port}`;
  try {
    Deno.env.set("FETCH_TIMEOUT_MS", "350");
    for (const method of ["GET", "POST"]) {
      const response = await fetch(url, { method });
      let timer: ReturnType<typeof setTimeout> | undefined;
      const outcome = await Promise.race([
        response.text().then(
          () => "complete",
          () => "aborted",
        ),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("hung"), 2500);
        }),
      ]).finally(() => clearTimeout(timer));
      if (outcome !== "aborted") {
        await response.body?.cancel().catch(() => {});
        throw new Error(`${method} body ${outcome}`);
      }
    }
    const response = await fetch(url + "/ok");
    if (!(await response.json()).ok) throw new Error("recovery_failed");
  } finally {
    if (saved === undefined) Deno.env.delete("FETCH_TIMEOUT_MS");
    else Deno.env.set("FETCH_TIMEOUT_MS", saved);
    stop.abort();
    await server.finished;
  }
});
