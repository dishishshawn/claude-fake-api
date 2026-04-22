import { query } from '@anthropic-ai/claude-agent-sdk';

export class SDKAuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'SDKAuthError';
  }
}

function extractTextFromAssistantMessage(msg) {
  const content = msg?.message?.content ?? msg?.content ?? [];
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
}

/**
 * Run a single query and return the full assistant text.
 * onChunk (optional) is called with each newly-appended text chunk.
 */
export async function runQuery({ prompt, model, systemPrompt, maxTokens, onChunk }) {
  const options = {
    model,
    permissionMode: 'bypassPermissions',
    allowedTools: [],
    ...(systemPrompt ? { systemPrompt } : {}),
    ...(maxTokens ? { maxTurns: 1 } : { maxTurns: 1 })
  };

  let collected = '';
  let prevAssistantText = '';

  try {
    const stream = query({ prompt, options });
    for await (const msg of stream) {
      if (msg.type === 'assistant') {
        const fullText = extractTextFromAssistantMessage(msg);
        if (fullText.length > prevAssistantText.length) {
          const delta = fullText.slice(prevAssistantText.length);
          prevAssistantText = fullText;
          collected = fullText;
          if (onChunk && delta) onChunk(delta);
        } else if (fullText && fullText !== prevAssistantText) {
          prevAssistantText = fullText;
          collected = fullText;
          if (onChunk) onChunk(fullText);
        }
      } else if (msg.type === 'result') {
        if (msg.subtype === 'success' && typeof msg.result === 'string' && msg.result.length > collected.length) {
          const delta = msg.result.slice(collected.length);
          collected = msg.result;
          if (onChunk && delta) onChunk(delta);
        }
      }
    }
  } catch (err) {
    const m = String(err?.message ?? err);
    if (/not logged in|unauthor|login|credentials/i.test(m)) {
      throw new SDKAuthError('Claude Code is not logged in. Run `claude login` or open the Claude Code app and sign in.');
    }
    throw err;
  }

  return collected;
}
