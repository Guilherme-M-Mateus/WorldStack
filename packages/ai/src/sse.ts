// packages/ai/src/sse.ts
export interface SseEvent {
  event: string;
  data: string;
}

/** Returns a feeder: call it with each byte chunk, then with null at the end of the stream. */
export function sseParser(onEvent: (e: SseEvent) => void): (chunk: Uint8Array | null) => void {
  const decoder = new TextDecoder();
  let buffer = '';
  let event = '';
  let data: string[] = [];
  const dispatch = () => {
    if (data.length) onEvent({ event: event || 'message', data: data.join('\n') });
    event = '';
    data = [];
  };
  const line = (l: string) => {
    if (l === '') return dispatch();
    if (l.startsWith(':')) return;
    const colon = l.indexOf(':');
    const field = colon < 0 ? l : l.slice(0, colon);
    let value = colon < 0 ? '' : l.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };
  return (chunk) => {
    buffer += chunk ? decoder.decode(chunk, { stream: true }) : decoder.decode();
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      line(buffer.slice(0, nl).replace(/\r$/, ''));
      buffer = buffer.slice(nl + 1);
    }
    if (chunk === null) {
      if (buffer) line(buffer.replace(/\r$/, ''));
      buffer = '';
      dispatch();
    }
  };
}
