import type { AiGatewayEvent } from '@easy-latex/shared-types';

export interface SseFrame {
  event?: string;
  data: string;
}

export function formatSseEvent(event: AiGatewayEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export async function* parseSseStream(body: ReadableStream<Uint8Array>): AsyncGenerator<SseFrame> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): SseFrame | null => {
    if (dataLines.length === 0) {
      currentEvent = undefined;
      return null;
    }
    const frame: SseFrame = {
      ...(currentEvent ? { event: currentEvent } : {}),
      data: dataLines.join('\n')
    };
    currentEvent = undefined;
    dataLines = [];
    return frame;
  };

  const processLine = (rawLine: string): SseFrame | null => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (line === '') return flushFrame();
    if (line.startsWith(':')) return null;
    const colonIndex = line.indexOf(':');
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    const rawValue = colonIndex === -1 ? '' : line.slice(colonIndex + 1);
    const value = rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue;
    if (field === 'event') {
      currentEvent = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
    return null;
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        const frame = processLine(line);
        if (frame) yield frame;
        newlineIndex = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      for (const line of buffer.split('\n')) {
        const frame = processLine(line);
        if (frame) yield frame;
      }
    }
    const trailing = flushFrame();
    if (trailing) yield trailing;
  } finally {
    reader.releaseLock();
  }
}
