import { KEY_PLACEHOLDER, mcpSteps, type Step } from './connectSnippets';

export type HomeMcpClient = 'grokbot' | 'claude' | 'chatgpt' | 'other';
export type ClientSetup = { usesKey: boolean; docs: string; steps: Step[] };

export function mcpClientSetup(client: HomeMcpClient, url: string): ClientSetup {
  switch (client) {
    case 'grokbot':
      return { usesKey: true, docs: 'https://docs.x.ai/grok-bot/computer-and-apps', steps: [
        { label: 'In Grok Bot, open Connect apps and choose Add a custom connector.' },
        { label: 'Name it Root and select Remote HTTPS. Paste this Server URL:', code: url },
        { label: 'Under HTTP headers, add Authorization with the value below. Replace pk_… with your workspace API key.', code: `Bearer ${KEY_PLACEHOLDER}` },
        { label: 'Choose Add plugin. In your next message, attach Root with @ and ask it to list your companies.' },
      ] };
    case 'claude':
      return { usesKey: false, docs: 'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp', steps: [
        { label: 'In Claude, open Customize → Connectors. Choose + Add → Add custom connector.' },
        { label: 'Name it Root, paste this remote MCP URL, then Continue:', code: url },
        { label: 'Choose Sign in now and Register automatically for the OAuth client. Finish adding the connector and authorize your Root workspace.' },
        { label: 'In a chat, open + → Connectors, enable Root, and ask Claude to list your companies.' },
      ] };
    case 'chatgpt':
      return { usesKey: false, docs: 'https://developers.openai.com/api/docs/guides/custom-mcp-server', steps: [
        { label: 'On ChatGPT web, open Plugins. Select + → Add custom MCP server.' },
        { label: 'Name it Root. Under Connection, paste this Server URL:', code: url },
        { label: 'Select OAuth authentication, review the connection, and choose Create as a plugin. Sign in and authorize your Root workspace when prompted.' },
        { label: 'Install the plugin. In a chat, type @, select Root, and ask ChatGPT to list your companies.' },
      ] };
    case 'other':
      return { usesKey: true, docs: 'https://docs.useroothq.com/mcp/introduction', steps: [
        { label: 'In your MCP client, add a remote server named Root using Streamable HTTP.' },
        ...mcpSteps('other', url),
        { label: 'Replace pk_… with your workspace API key. Save the server, reload its tools, and ask your client to list your companies.' },
      ] };
  }
}
