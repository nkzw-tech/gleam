import { runTool, tools, type ToolScope } from '../agent/tools.ts';

type Message = {
  id?: number | string;
  method?: string;
  params?: { arguments?: unknown; name?: string; protocolVersion?: string };
};

// Claude Code multiplexes an SDK-hosted MCP server over its existing control channel.
export async function mcpReply(message: Message, scope: ToolScope | undefined) {
  const { id, method, params } = message;
  if (id == null) {
    return {};
  }
  const reply = (result: unknown) => ({ mcp_response: { id, jsonrpc: '2.0', result } });
  if (method === 'initialize') {
    return reply({
      capabilities: { tools: {} },
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      serverInfo: { name: 'gleam', version: '1.0.0' },
    });
  }
  if (method === 'ping') {
    return reply({});
  }
  if (method === 'tools/list') {
    return reply({ tools });
  }
  if (method === 'tools/call') {
    const { success, text } = scope
      ? await runTool(scope, params?.name ?? '', params?.arguments ?? {})
      : { success: false, text: 'No active Gleam turn.' };
    return reply({ content: [{ text, type: 'text' }], isError: !success });
  }
  return {
    mcp_response: { error: { code: -32_601, message: 'Method not found' }, id, jsonrpc: '2.0' },
  };
}
