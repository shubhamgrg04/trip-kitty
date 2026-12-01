# Trip Kitty

Split trip expenses with the people you travel with. A web app you add to your phone's home screen, hosted free on Cloudflare, signed in with passkeys (Face ID, fingerprint or screen lock; no passwords, no SMS).

- Start a trip, add people by name, share one invite link.
- Log an expense: what it was, who paid, who shared it. Split equally, by exact amounts, by shares or by percent.
- See who owes whom and the fewest payments that settle everything.
- All your current and finished trips in one place.

## Put it online

You need [Node.js](https://nodejs.org) 22 or newer and a free Cloudflare account (you can sign up during the first step). No GitHub account is needed.

In this folder, run:

```sh
npm install
npm run deploy
```

That one command:

1. Opens Cloudflare in your browser so you can log in (only the first time). If your login has several Cloudflare accounts, it asks which one to use.
2. Creates the database, or reuses the one from last time, and writes its ID into `wrangler.jsonc`.
3. Sets up the database tables.
4. Builds the app and deploys it, then prints its address: `https://trip-kitty.<your-subdomain>.workers.dev`.

On a brand-new Cloudflare account, step 4 also asks you to pick your `<your-subdomain>` name once.

Run `npm run deploy` again whenever you want to put changes live; it updates the app and the tables and keeps all the data.

Everything runs on Cloudflare's free plan: 100,000 API requests a day, and 5 million database rows read and 100,000 written a day.

Then open the address on your phone and add it to your home screen:

- **iPhone:** open it in Safari, tap Share, then "Add to Home Screen".
- **Android:** open it in Chrome, tap the menu, then "Add to Home screen" or "Install app".

### Before you share it with friends

Passkeys are tied to the web address. If you plan to move the app to your own domain, do it before people create accounts; after a move, everyone has to create a new passkey on the new address.

## How sign-in works

- **Create account:** type your name and confirm with your phone's screen lock. That saves a passkey for this site.
- **Sign in:** tap "Sign in with passkey" and confirm.
- **Another device:** passkeys sync on their own within Apple devices (iCloud Keychain) or within Google devices (Google Password Manager). To cross between the two, open Account, create a one-time link, and open it on the other device. It works once, for 15 minutes.
- **Lost every device:** a friend on the trip opens People, taps your name and chooses "Unlink account". Create a new account, open the trip's invite link and pick yourself again. Your expenses stay attached.

Anyone with a trip's invite link can see the trip's name and who is on it, and can join it. Share it only with the group.

## Run it on your computer

Needs Node 22 or newer.

```sh
npm install
npm run dev          # http://localhost:5173, with a local database
```

```sh
npm test             # unit tests for the split and balance maths
npm run test:e2e     # drives the real app in Chrome with a virtual passkey (start npm run dev first)
npm run build        # typecheck and production build
npm run deploy       # log in to Cloudflare, set up the database and deploy
```

## How it is put together

| Folder | What is in it |
|---|---|
| `src/` | The React app (screens in `src/pages`) |
| `worker/` | The API, a Hono app on Cloudflare Workers: `auth.ts` for passkeys and sessions, `trips.ts` for trips, people and expenses |
| `shared/` | Code used by both sides: how an expense is split, how balances and settle-up payments are worked out, money formatting |
| `migrations/` | Database tables |
| `e2e/` | The browser test |

Money is stored as whole minor units (paise, cents), so sums never pick up rounding errors. When a split does not divide evenly, the leftover paise go to the people who lost the most to rounding, and the parts always add up to the total.

Not built yet: uploading receipts and documents, more than one currency per trip, and using the app with no connection (it needs to be online to load and save).
