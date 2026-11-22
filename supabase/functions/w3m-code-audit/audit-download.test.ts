import { assertEquals } from "jsr:@std/assert@1";
import { readResponseBytesLimited } from "./audit-download.ts";

Deno.test("declared oversized response is rejected and body is cancelled", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([1, 2, 3])); },
    cancel() { cancelled = true; },
  });
  const result = await readResponseBytesLimited(new Response(stream, { headers: { "content-length": "100" } }), 10);
  assertEquals(result.tooLarge, true);
  assertEquals(result.bytes, null);
  assertEquals(cancelled, true);
});

Deno.test("unknown-length response cancels when streamed bytes exceed limit", async () => {
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulls++; controller.enqueue(new Uint8Array(6)); if (pulls > 4) controller.close(); },
    cancel() { cancelled = true; },
  });
  const result = await readResponseBytesLimited(new Response(stream), 10);
  assertEquals(result.tooLarge, true);
  assertEquals(result.bytes, null);
  assertEquals(cancelled, true);
  assertEquals(pulls <= 2, true);
});

Deno.test("response at the byte limit is accepted", async () => {
  const result = await readResponseBytesLimited(new Response(new Uint8Array([1, 2, 3])), 3);
  assertEquals(result.tooLarge, false);
  assertEquals(Array.from(result.bytes || []), [1, 2, 3]);
});

Deno.test("streamed chunks are copied in order without retaining a chunk list", async () => {
  const chunks = [new Uint8Array([1, 2]), new Uint8Array([3]), new Uint8Array([4, 5])];
  const response = new Response(new ReadableStream<Uint8Array>({
    start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); controller.close(); },
  }));
  const result = await readResponseBytesLimited(response, 16);
  assertEquals(result.tooLarge, false);
  assertEquals(Array.from(result.bytes || []), [1, 2, 3, 4, 5]);
});

Deno.test("empty streamed response is accepted at a zero byte limit", async () => {
  const result = await readResponseBytesLimited(new Response(new Uint8Array()), 0);
  assertEquals(result.tooLarge, false);
  assertEquals(Array.from(result.bytes || []), []);
});


Deno.test("non-finite byte limits fail closed instead of disabling the stream cap", async () => {
  for (const limit of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    const result = await readResponseBytesLimited(
      new Response(new Uint8Array([1])),
      limit,
    );
    assertEquals(result.tooLarge, true);
    assertEquals(result.bytes, null);
  }
});
