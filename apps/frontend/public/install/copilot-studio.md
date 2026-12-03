# Add Root to Microsoft Copilot Studio

Copilot Studio is the way to give a Microsoft Copilot agent Root's tools. Root signs in with OAuth and
registers itself, so you enter no client ID or secret.

1. In Copilot Studio, open your agent (or create one) and go to **Tools**. Choose **Add a tool**, then
   **New tool**, then **Model Context Protocol**.
2. Server name: Root. Server description: your company's GTM Brain and customer history. Server URL:
   `https://mcp.useroothq.com/mcp`
3. For authentication choose **OAuth 2.0**, type **Dynamic discovery**. Choose **Create**, then
   **Next**.
4. Choose **Create a new connection**, sign in to your Root workspace and choose **Allow**. Then choose
   **Add to agent**.

Then ask your agent:

> Set up Root with me and run our first GTM audit, following https://app.useroothq.com/onboarding.md

Self-hosted Root: use the MCP address your Root shows on its Connect your agent step instead of the one above.
