# Dayfold

Dayfold is a personal task notebook. Sign up with an email address, create a named list and add items. Tick an item to move it to Done. Each list shows its open item count. Accounts can rename lists, edit items, reopen completed work and confirm deletions.

**Source repository** · [JohnLukeSinclair/team_warmup_web_app](https://github.com/JohnLukeSinclair/team_warmup_web_app)

## Using the notebook

* Set an optional due date when adding or editing an item. Open tasks turn overdue after the due date in your local time.
* Drag the dotted handle within Open or Done. With the handle focused, use Up or Down, or press Enter to open the move buttons. On a phone you can also tap the handle.
* Filter by All, Open or Done. Clear completed asks for confirmation and cancels if the set of completed tasks changed.
* To receive a list, choose **My code** and send the code to its owner. To share, choose **Share**, paste the recipient’s code and enter a name you’ll recognise. The recipient sees this list after refreshing. Only the owner can edit it or grant access. Choose **Share** again to revoke access.
* Use the moon button for dark mode. Dayfold remembers your choice in this browser.
* GitHub sign-in opens a separate notebook when configured. Keep using email and password to access an existing email account.

## Judge access

**Live demo** · Open [team_diagnosis_innovation](https://dayfold-task-notebook-team-diagnosis-innovation.johnlukesinclair.workers.dev), choose **Sign in** and use `judge.4795de5f77@example.com` with the password supplied privately. See [HOSTED_JUDGE_ACCOUNT.txt](HOSTED_JUDGE_ACCOUNT.txt) for instructions. No installation is required.

**Local demo** · The original ZIP includes a sample database. Use `judge.e083a82235@example.com` with the password supplied privately. See [JUDGE_ACCOUNT.txt](JUDGE_ACCOUNT.txt) for instructions. A fresh clone requires the setup below.

Open **Team handover**. The sample list starts with two open items and one completed item. Tick an open item, check that the open count drops to one, then reopen the item to restore the list. Sign out when finished.

The hosted and local accounts have separate passwords. Judges receive them privately.

## Run locally

Install Node.js 24 LTS. Extract the ZIP and open a terminal in the folder containing `server.mjs`. From a Git clone, use the repository root.

```sh
node server.mjs
```

Open http://127.0.0.1:3000. Press Ctrl+C in the terminal to stop. The local app uses Node's built in SQLite support and requires no package installation. Data persists in `data/dayfold.sqlite`. For a fresh clone, keep the server running and run `node scripts/seed-judge.mjs` in a second terminal at the repository root. Sign in with the credentials it prints.

## Test and host

* Run `node --test tests/app.test.mjs` to execute the server and database acceptance tests.
* Follow [LOCAL_TESTING.md](LOCAL_TESTING.md) for the judge login, browser checks and the optional Chromium test.
* Follow [HOSTING.md](HOSTING.md) to create a managed database, publish the app over HTTPS, seed a separate hosted judge account and verify the public URL.

## Stack and data

The interface uses HTML, CSS and browser JavaScript. The same request handler runs in a Node.js HTTP server locally and as a Cloudflare Worker in production. The local SQLite database and hosted D1 database use the same SQL schema.

The server stores salted PBKDF2 password hashes and hashes of random session tokens. Sessions last up to seven days. Logging out revokes the current session. The server restricts changes to the owner and permits reads only for the owner and explicitly granted readers. Hosted session cookies use Secure, HttpOnly and SameSite=Lax. List changes and password sign-in require the application origin and JSON content.

GitHub Actions runs the server tests, Worker build and Chromium flows on every push and pull request. See [HOSTING.md](HOSTING.md) for GitHub OAuth setup and upgrades.

## Known limits

The local server listens on loopback for development. Use the hosted deployment for access from another device. Changes made in another browser appear when the list is reopened or the page is refreshed. Email serves as a login identifier. Email verification and password recovery are outside this version.
