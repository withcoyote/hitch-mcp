// MCP tool answers: the JSON text, plus structuredContent when the value is an object. A failure carries a fixed code.
export const toolResult = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], ...(data && typeof data === 'object' && !Array.isArray(data) ? { structuredContent: data } : {}) });
export const failure = (code, more = {}) => ({ ...toolResult({ error: { code, ...more } }), isError: true });
