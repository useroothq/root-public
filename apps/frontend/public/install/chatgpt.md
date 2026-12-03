# Add Root to ChatGPT

Custom MCP servers work on ChatGPT on the web. Business, Enterprise and Edu get the full tool set; on
those plans an admin or owner creates the server and publishes it to the workspace. Pro can use custom
servers for reading only, so the steps that save to Root (audit answers, GTM Brain changes) will not
run there.

1. On ChatGPT on the web, open **Plugins** (chatgpt.com/plugins). Choose **+**, then
   **Add custom MCP server**.
2. Name it Root. Under **Connection**, paste the URL: `https://mcp.useroothq.com/mcp`
3. Choose **OAuth** for authentication, tick **I understand and want to continue**, then choose
   **Create as a plugin**.
4. Sign in to your Root workspace in the browser and choose **Allow**.
5. In a chat, type **@**, pick Root, and send your message.

Then paste this in a new chat, with Root selected:

> Set up Root with me and run our first GTM audit, following https://app.useroothq.com/onboarding.md

Self-hosted Root: use the MCP address your Root shows on its Connect your agent step instead of the one above.
