/** Retain a single buffer even when the stream delivers many tiny chunks. */
export async function readBoundedBytes(body: ReadableStream<Uint8Array>, limit: number, source: 'original' | 'clone' = 'original') {
    const reader = body.getReader();
    let bytes = new Uint8Array(0), length = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) return bytes.subarray(0, length);
            if (!value.byteLength) continue;
            const needed = length + value.byteLength;
            if (needed > limit) {
                // Cancelling a tee branch may wait for the original response to drain.
                if (source === 'clone') void reader.cancel();
                else await reader.cancel();
                return null;
            }
            if (!length && value.buffer instanceof ArrayBuffer && value.byteLength === value.buffer.byteLength) {
                bytes = new Uint8Array(value.buffer);
            } else {
                if (needed > bytes.byteLength) {
                    const next = new Uint8Array(Math.min(limit, Math.max(needed, bytes.byteLength * 2, 1024)));
                    next.set(bytes);
                    bytes = next;
                }
                bytes.set(value, length);
            }
            length = needed;
        }
    } finally {
        reader.releaseLock();
    }
}
