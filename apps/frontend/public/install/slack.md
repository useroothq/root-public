# Add Root to Claude in Slack

Claude in Slack uses connectors your Claude organization already has, so Root is added in Claude
first. An admin does this once. Claude then acts in Slack as the account that signed in, so everyone in
the channel can reach what that account can see in Root.

1. Add Root to your Claude organization: follow [Claude](https://app.useroothq.com/install/claude.md).
2. In Claude's **Organization settings**, open **Claude in Slack** (Claude Tag), then Claude's access,
   then Claude's connectors. Add a connector of the **MCP Connector** type and pick Root.
3. Sign in to the Root workspace Claude should use and choose **Allow**.
4. Give the channel access: on the channel's page, under Claude's access, add the Root connector.

Then, in the channel, ask Claude what it can reach from there, and once it lists Root:

> @Claude Set up Root with me and run our first GTM audit, following https://app.useroothq.com/onboarding.md

Self-hosted Root: use the MCP address your Root shows on its Connect your agent step instead of the one above.
