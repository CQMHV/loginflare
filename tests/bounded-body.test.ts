import { expect, it } from 'vitest';
import { readBoundedBytes } from '../src/server/bounded-body';

it('preserves split UTF-8, partial views and empty chunks at the exact byte limit', async () => {
    const text = '登录🔑'.repeat(300);
    const input = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new Uint8Array(0));
            controller.enqueue(input.slice(0, 1));
            for (let i = 1; i < input.length; i++) controller.enqueue(input.subarray(i, i + 1));
            controller.close();
        },
    });
    const bytes = await readBoundedBytes(body, input.byteLength);
    expect(bytes?.byteLength).toBe(input.byteLength);
    expect(new TextDecoder().decode(bytes!)).toBe(text);
    expect(body.locked).toBe(false);
});

it('cancels an over-limit stream without reading to completion and releases the lock', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new Uint8Array(4096));
            controller.enqueue(new Uint8Array(1));
        },
        cancel() { cancelled = true; },
    });
    expect(await readBoundedBytes(body, 4096)).toBeNull();
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
});

it('stops inspecting an oversized clone without blocking or truncating the original response', async () => {
    const original = new Response('a'.repeat(16_385));
    const copy = original.clone();
    expect(await readBoundedBytes(copy.body!, 16_384, 'clone')).toBeNull();
    expect(copy.body!.locked).toBe(false);
    expect(await original.text()).toHaveLength(16_385);
});

it('distinguishes empty streams from overflow and propagates read errors', async () => {
    const empty = new ReadableStream<Uint8Array>({ start(controller) { controller.close(); } });
    expect(await readBoundedBytes(empty, 0)).toHaveLength(0);
    const failed = new ReadableStream<Uint8Array>({ start(controller) { controller.error(new Error('stream failed')); } });
    await expect(readBoundedBytes(failed, 10)).rejects.toThrow('stream failed');
    expect(failed.locked).toBe(false);
});
