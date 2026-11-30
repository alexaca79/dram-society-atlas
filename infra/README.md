# Infrastructure as code

Terraform keeps the free-tier plumbing reproducible: the D1 database, the two automation
tokens and the repository settings the workflows read. State lives in a free
[HCP Terraform](https://developer.hashicorp.com/terraform/cloud-docs) workspace (500
managed resources free; this configuration manages 9 or 10). It creates no paid Cloudflare
product. HCP's documentation does not say whether sign-up asks for a payment method. If it
does, stop and ask the owner; the free tier does not need a paid plan.

See [docs/architecture.md](../docs/architecture.md#4-who-owns-what-infrastructure-as-code)
for the ownership diagram.

## What it owns

| Resource | Why |
| --- | --- |
| `cloudflare_d1_database.ledger` | The portal's database. `prevent_destroy` is on, because replacing a D1 database deletes every meeting. |
| `random_password` x2 | `PIPELINE_TOKEN` (snapshot export and status) and `IMPORT_TOKEN` (one-time history import). |
| `github_actions_secret` x2 | `PORTAL_PIPELINE_TOKEN` and `PORTAL_IMPORT_TOKEN`. The portal workflow copies both to the Worker with `wrangler secret bulk`. |
| `github_actions_variable` x4-5 | `CLOUDFLARE_ACCOUNT_ID`, `PORTAL_D1_DATABASE_ID`, `PORTAL_ENABLED`, `LEDGER_DATA_SOURCE`, and `PORTAL_URL` once it is known. |

## What it deliberately does not own

- **The Worker, cron and migrations.** `wrangler` keeps them: `d1 migrations apply --remote`
  needs the explicit database ID in the configuration, and the portal workflow already
  injects it.
- **Secrets a person must create**: `CLOUDFLARE_API_TOKEN`, `TAVILY_API_KEY`, the portal
  password (`scripts/portal_password.py`) and the Worker's `GITHUB_TOKEN`. They stay out of
  Terraform state.
- **Branch protection on `main`.** The ledger workflow pushes to `main` as
  `github-actions[bot]`; a protection rule would break it.
- **GitHub Pages.** The existing workflow already deploys it, and the setting cannot be
  checked without owner access.

## One-time setup

1. Create a free HCP Terraform account, an organisation and a workspace named
   `dram-society-atlas` (**Execution mode: Remote**).
2. In the workspace, add **sensitive environment variables**:
   - `CLOUDFLARE_API_TOKEN`: account-scoped, with **D1 Edit** only.
   - `GITHUB_TOKEN`: a fine-grained token limited to this repository, with **Secrets** and
     **Variables** read and write, nothing else.
3. In the workspace, add the Terraform variable `cloudflare_account_id`. If the database
   already exists, also set `existing_d1_database_id` (the UUID from `wrangler d1 create`),
   once. Set `portal_url` after the first deploy.
4. In the GitHub repository, add the Actions **variables** `TF_CLOUD_ORGANIZATION` and
   `TF_WORKSPACE`, and the Actions **secret** `TF_API_TOKEN` (an HCP team or user token).
5. If you already created some Actions variables by hand, adopt them first so Terraform does
   not try to create them again. For each one that exists:

   ```powershell
   terraform import github_actions_variable.portal_enabled dram-society-atlas:PORTAL_ENABLED
   ```

   The resource names are `cloudflare_account_id`, `d1_database_id`, `portal_enabled`,
   `ledger_data_source` and `portal_url`. The tokens need no import: creating a secret
   overwrites an existing one of the same name.
6. Run **Plan and apply the infrastructure** from the Actions tab with `plan`, read it, then
   run it again with `apply`. The `infrastructure` environment can require your approval.
7. Run the **Validate and deploy the meeting portal** workflow once so the Worker receives
   the new tokens.

## Day to day

- Pull requests that touch `infra/terraform` run `fmt`, `validate` and a speculative plan.
- A weekly run fails if the live settings drifted from the code.
- **Rotate the automation tokens**: change `pipeline_token_rotation`, apply, then run the
  portal workflow. Until it runs, the ledger workflow and the Worker hold different tokens.
- **Switch to the Worker as the data source** after the reviewed history is imported: set
  `ledger_data_source = "worker"` and apply. The next publication also writes the cleaned whisky
  facts back to the database (`publish.py writeback`); nothing else is needed.

## Check it locally

```powershell
terraform -chdir=infra/terraform fmt -check
terraform -chdir=infra/terraform init -backend=false
terraform -chdir=infra/terraform validate
```

`.terraform.lock.hcl` pins the providers for Linux, Windows and macOS. State and `*.tfvars`
are git-ignored.

## What is in state

HCP encrypts state at rest and limits it to organisation members. It holds the two generated
automation tokens. It holds no Cloudflare or GitHub credential, no Tavily key and no portal
password.
