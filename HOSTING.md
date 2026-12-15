# Publish Dayfold on Cloudflare

You need a Cloudflare account with Workers and D1 access, Node.js 24 LTS with npm, and the source folder. Run the commands from the folder containing `package.json`. Keep the Worker and its D1 database active throughout judging.

The team deployment is live. The initial production release was published in the Cloudflare dashboard. The repository includes its Worker and database settings in `wrangler.toml`. [team_diagnosis_innovation](https://dayfold-task-notebook-team-diagnosis-innovation.johnlukesinclair.workers.dev)

**To update the existing team deployment**, complete step 1, run `npx wrangler@4 login` with the team Cloudflare account and continue at step 4. The initial SQL migration has already been applied. For the hosted judge instructions, see [HOSTED_JUDGE_ACCOUNT.txt](HOSTED_JUDGE_ACCOUNT.txt) in this private repository.

**To deploy to a separate account**, follow all the steps below in your own checkout.

## 1. Verify the source

```sh
node --test tests/app.test.mjs
node scripts/build.mjs
```

The build produces a single Worker at `dist/server/index.js` with the web assets embedded.

## 2. Sign in and create the database

```sh
npx wrangler@4 login
npx wrangler@4 d1 create dayfold-db
```

Complete Cloudflare sign in in your browser. Copy the database ID the create command prints. If the team already created this database, retrieve its ID with `npx wrangler@4 d1 list` and reuse it.

## 3. Configure the Worker

For a separate deployment, copy the example over the team configuration in your own checkout. In PowerShell use the following command.

```powershell
Copy-Item wrangler.example.toml wrangler.toml
```

On macOS or Linux run:

```sh
cp wrangler.example.toml wrangler.toml
```

Open `wrangler.toml` and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the ID from step 2. Keep the binding name `DB`. Choose an unused Worker name in your account if `dayfold-task-notebook-team-diagnosis-innovation` is already in use. Wrangler handles authentication. Email sign-in works without third-party API keys.

## 4. Apply the schema and deploy

```sh
npx wrangler@4 d1 migrations apply dayfold-db --remote
npx wrangler@4 deploy --keep-vars
```

Review the database name when Wrangler asks for confirmation. Complete the workers.dev subdomain setup if this is your first Worker. Copy the public **HTTPS** URL printed by deploy. Open it in a private browser window. You should reach the Dayfold sign in page. Open `/health` on the same host to check database connectivity.

### Existing dashboard installations

If the original schema was created manually, avoid re-running the initial migration. The built Worker checks for the extra tables on first use of the list API or health route. It runs the idempotent statements from `0001_notebook.sql` only if needed. Existing accounts, sessions, lists and items stay in place. The previous Worker can run with the added tables present. Keep the existing D1 binding and verify the health endpoint and an existing list after deploying.

### Optional GitHub sign-in

Register a dedicated [GitHub OAuth app](https://github.com/settings/applications/new) with your site as its homepage and the site's origin followed by `/auth/github/callback` as the callback. For this deployment use `https://dayfold-task-notebook-team-diagnosis-innovation.johnlukesinclair.workers.dev/auth/github/callback`.

In the Worker settings add `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` as secrets. Deploy the settings and check **Continue with GitHub** on the sign-in page. For local testing use a separate app registered for the loopback URL and set both environment variables before starting Node. Never commit the values.

Email sign-in remains available with or without these settings. GitHub sign-in checks state and PKCE, requests no repository permissions and identifies accounts by GitHub user ID. Dayfold discards the provider token after fetching the profile. It keeps GitHub and email notebooks separate because email addresses on password accounts are unverified. See [GitHub’s OAuth web flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps).

## 5. Create the judge account on the public app

Use the actual URL printed by deploy in place of the example:

```sh
node scripts/seed-judge.mjs https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev
```

This command registers an ordinary account through the public app, creates the **Team handover** list, leaves two items open, marks one done and signs out. It prints a generated email and password. Each run creates a separate account. Send those credentials privately to the judges. The database supplied in the ZIP is for local testing.

## 6. Verify the submission

1. Open the public URL on a phone. Sign in with the hosted judge credentials and check for **2 open · 1 done**.
2. Refresh, edit an item and tick it. Open the same account in a second browser and confirm that the saved change is visible.
3. Restore the original example item and completion state so the judges see the intended mix.
4. Create a separate account and confirm its workspace is empty. Run the full manual checks in [LOCAL_TESTING.md](LOCAL_TESTING.md) against the live URL.
5. Put the verified live URL in the README and submission. Include the repository URL and arrange read access for each judge if the repository is private.

For updates, keep the same database ID, append a new SQL migration when required, apply pending migrations and run deploy again. Copying a local database into Git would expose private account data.

**Provider references** · [D1 setup](https://developers.cloudflare.com/d1/get-started/) · [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)
