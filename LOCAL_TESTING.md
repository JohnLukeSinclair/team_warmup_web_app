# Test Dayfold locally

## Start the app

1. Install Node.js 24 LTS and confirm `node --version` begins with `v24.`.
2. Extract the whole ZIP. Open a terminal in the folder containing `server.mjs` and run `node server.mjs`. Keep that terminal open.
3. Open http://127.0.0.1:3000 in a browser. Use the same address consistently during testing.
4. For the private ZIP, use the password supplied privately and the email in [JUDGE_ACCOUNT.txt](JUDGE_ACCOUNT.txt). The **Team handover** list starts with two open items and one done item.
5. In a fresh Git clone, open a second terminal in the same folder and run `node scripts/seed-judge.mjs` while the app is running. It prints new judge credentials against that server.

If port 3000 is occupied, use `$env:PORT = '3001'` in PowerShell or `export PORT=3001` in a Unix shell before starting the server. Open the new port and pass its full origin to the seed command. The local database lives in `data/dayfold.sqlite`. Run from the same directory each time.

## Automated checks

```sh
node --test tests/app.test.mjs
```

These tests start a temporary server and use isolated test databases. They exercise validation, account ownership, session expiry, logout, list and item changes, open counts, server restart and judge data. They can run while the regular local app is open.

The optional browser suite uses Chromium. From the project folder:

```sh
npm install --no-save --package-lock=false playwright@1.56.1
npx playwright install chromium
node tests/browser.mjs
```

On a Linux machine missing Chromium system libraries, use `npx playwright install --with-deps chromium`. To use an installed Chromium browser, set the optional environment variable `DAYFOLD_CHROMIUM` to its executable path. The browser suite creates its own temporary accounts and tests the sign in and list flows at desktop and phone widths.

## Manual acceptance checks

| Check | Action | Expected result |
| --- | --- | --- |
| Signed out | Open the home page or a copied list link in a private window. | The browser opens sign in. |
| Sign up | Try empty fields, a malformed email, and a password shorter than 10 characters. Then submit a valid account. | Invalid fields explain what to fix. A new account opens an empty notebook. |
| Login errors | Sign out. Try the same email on Create account, then enter a wrong password on Sign in. | Duplicate account and incorrect credential messages appear. |
| Create and rename | Create a list named Errands. Rename it Weekend. | Both the title and the list selector update. |
| Edit and complete | Add two items. Edit one, tick it, then reopen it. | The item text updates. Done items move to the Done section and appear struck through. Both open counts update. |
| Delete item | Delete one item and confirm. | The other item remains. |
| Confirm list deletion | Click Delete list and cancel. Repeat and confirm. | Cancel preserves the list. Confirm removes it and its items. |
| Refresh and restart | Add a list, refresh, stop the server with Ctrl+C, then start it again from the same folder. | The account remains signed in within the session lifetime and the list remains present. |
| Separate browser | Sign in with the same account in a different browser. Make a change in the first browser and refresh the second. | Both show the same saved state. For a physical second device, use the public HTTPS deployment. |
| Separate account | Copy a list URL and open it while signed in as another account. | The other account sees only its own lists and an unavailable list message. Its API request for the first list returns 404. |
| Sign out | Sign out and reopen a saved list URL. | The browser returns to sign in. |
| Phone and keyboard | Use a 360 pixel viewport. Use Tab, Enter, Space and Escape on forms, checkboxes and dialogs. | Controls remain usable and focus is visible. |

For a final check of the hosted app, repeat the same steps using its public URL and [hosted judge instructions](HOSTED_JUDGE_ACCOUNT.txt).
