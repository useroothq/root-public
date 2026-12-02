# Root release and domain cutover

The product is Root. The npm scope is `@useroothq`, the command is `root`, Python imports use `root_sdk`, environment variables use `ROOT_`, and local credentials live in `~/.root/config.json`.

The website is `https://useroothq.com`. Hosted services use `app.useroothq.com`, `api.useroothq.com`, `mcp.useroothq.com` and `docs.useroothq.com`. A self-hosted deployment keeps the domains its owner configured.

## Upgrade an existing installation

1. Back up the database and deployment environment using the installation's normal backup process.
2. Run `node scripts/migrate-root-config.mjs` to preview local credential migration. Add `--env /path/to/deployment.env` for each deployment environment file, then add `--write` to apply. Original credential stores are retained. Each changed environment file receives a `.before-root` backup. Conflicting aliases stop the migration before any writes.
3. Name the deployment environment file `root.env` and update service-manager and CI references to it. New installs start from `root.env.example`.
4. Apply `supabase/migrations/2026_12_01_root_branding.sql` transactionally before starting the Root services. It renames SQL namespaces and roles in place and updates system-owned source markers and constraints. Historical migrations remain immutable. Fresh installs use the regenerated `supabase/schema.sql`.
5. Update client MCP configuration to the `root` server, `@useroothq/mcp`, and `ROOT_API_KEY` / `ROOT_API_URL`. Reinstall managed automation workflows and update webhook signature header consumers, event names and any CRM field mappings to their Root names before enabling them.
6. Publish the CLI and MCP packages under `@useroothq` and build the Root container images before distributing installation commands that depend on them. Package metadata alone does not publish a release.

## Hosted domain cutover

1. Point the apex and service subdomains at the intended hosts and verify TLS certificates for each host.
2. Add the new origins and callback addresses to authentication, OAuth integrations, billing, mail, webhook and hosting-provider configuration. Keep existing sessions and integrations working during the provider-side transition.
3. Migrate deployment environment files and database state, then deploy the API, worker, MCP, frontend and docs with coordinated versions.
4. Verify login, API-key access, agent connection, integration callbacks, webhook deliveries, repository sync and an account-context read against the new addresses.
5. Redirect the previous public addresses after those checks pass. Browser cookies are origin-scoped, so users may need to sign in on the new app domain.

The source configuration does not provision DNS, issue certificates, publish packages or update external-provider settings. Those are separate release steps and must be verified against the actual deployment.
