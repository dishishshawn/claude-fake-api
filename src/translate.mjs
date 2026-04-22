import { randomUUID } from 'node:crypto';

export class BadRequestError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BadRequestError';
  }
}

function blockToText(block) {
  if (typeof block === 'string') return block;
  if (block?.type === 'text') return block.text ?? '';
  if (block?.type === 'image') {
    throw new BadRequestError('Image content blocks are not supported in v1 of claude-fake-api.');
  }
  if (block?.type === 'tool_use' || block?.type === 'tool_result') {
    throw new BadRequestError('tool_use / tool_result blocks are not supported in v1 of claude-fake-api.');
  }
  throw new BadRequestError(`Unsupported content block type: ${block?.type}`);
}

function messageToText(msg) {
  if (typeof msg.content === 'string') return msg.content;
  if (!Array.isArray(msg.content)) {
    throw new BadRequestError('message.content must be a string or array of blocks');
  }
  return msg.content.map(blockToText).join('\n');
}

function systemToText(system) {
  if (!system) return undefined;
  if (typeof system === 'string') return system;
  if (Array.isArray(system)) return system.map(blockToText).join('\n');
  throw new BadRequestError('system must be a string or array of text blocks');
}

export function requestToSDKInput(body) {
  if (!body || typeof body !== 'object') {
    throw new BadRequestError('Request body must be a JSON object');
  }
  const { model, messages, system, max_tokens, stream, tools } = body;

  if (!model || typeof model !== 'string') {
    throw new BadRequestError('model is required and must be a string');
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new BadRequestError('messages must be a non-empty array');
  }
  if (tools && tools.length > 0) {
    throw new BadRequestError('tools are not supported in v1 of claude-fake-api.');
  }

  const transcriptParts = [];
  for (const msg of messages) {
    const role = msg.role === 'assistant' ? 'Assistant' : 'Human';
    transcriptParts.push(`${role}: ${messageToText(msg)}`);
  }
  const prompt = transcriptParts.join('\n\n');

  return {
    prompt,
    model,
    systemPrompt: systemToText(system),
    maxTokens: typeof max_tokens === 'number' ? max_tokens : undefined,
    stream: stream === true
  };
}

export function estimateTokens(text) {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 4));
}

export function buildNonStreamResponse({ model, inputPrompt, systemPrompt, outputText }) {
  return {
    id: `msg_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text: outputText }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: {
      input_tokens: estimateTokens(inputPrompt) + estimateTokens(systemPrompt ?? ''),
      output_tokens: estimateTokens(outputText)
    }
  };
}

export function buildStreamEvents({ model, inputPrompt, systemPrompt, outputText }) {
  const id = `msg_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const inputTokens = estimateTokens(inputPrompt) + estimateTokens(systemPrompt ?? '');
  const outputTokens = estimateTokens(outputText);

  const events = [];
  events.push({
    event: 'message_start',
    data: {
      type: 'message_start',
      message: {
        id,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: inputTokens, output_tokens: 0 }
      }
    }
  });
  events.push({
    event: 'content_block_start',
    data: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }
  });
  return { id, inputTokens, outputTokens, startEvents: events };
}

export function buildDeltaEvent(text) {
  return {
    event: 'content_block_delta',
    data: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text }
    }
  };
}

export function buildFinalEvents(outputTokens) {
  return [
    { event: 'content_block_stop', data: { type: 'content_block_stop', index: 0 } },
    {
      event: 'message_delta',
      data: {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: outputTokens }
      }
    },
    { event: 'message_stop', data: { type: 'message_stop' } }
  ];
}

export function formatSSE({ event, data }) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
