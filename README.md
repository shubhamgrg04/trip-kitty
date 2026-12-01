# Trip Kitty

Split trip expenses with the people you travel with. A web app you add to your phone's home screen, hosted free on Cloudflare, signed in with passkeys (Face ID, fingerprint or screen lock; no passwords, no SMS), with a code sent by email as the backup.

- Start a trip, add people by name, share one invite link.
- Log an expense: what it was, who paid, who shared it. Split equally, by exact amounts, by shares or by percent.
- See who owes whom and the fewest payments that settle everything.
- All your current and finished trips in one place.

## Put it online

You need [Node.js](https://nodejs.org) 22 or newer and a free Cloudflare account (you can sign up during the first step). No GitHub account is needed.

The app emails a 6-digit code to check each new account's address, and to sign in without a passkey. It sends them with [Resend](https://resend.com), which needs a domain you own (the `workers.dev` address cannot send email). Before you deploy for the first time:

1. Sign up at [resend.com](https://resend.com). It is free for 100 emails a day and 3,000 a month.
2. Under **Domains**, add your domain and add the DNS records it shows. Wait until it says Verified.
3. Under **API Keys**, create a key with sending access. Keep it handy; it starts with `re_`.

In this folder, run:

```sh
npm install
npm run deploy
```

That one command:

1. Opens Cloudflare in your browser so you can log in (only the first time). If your login has several Cloudflare accounts, it asks which one to use.
2. Creates the database, or reuses the one from last time, and writes its ID into `wrangler.jsonc`.
3. Sets up the database tables.
4. Asks for the sender address (such as `Trip Kitty <codes@yourdomain.com>`) and the Resend API key, only the first time. They are stored as Cloudflare secrets, not in this folder.
5. Builds the app and deploys it, then prints its address: `https://trip-kitty.<your-subdomain>.workers.dev`.

On a brand-new Cloudflare account, step 5 also asks you to pick your `<your-subdomain>` name once.

If the email details are not set and it cannot ask (say, it is not running in a terminal), it stops before deploying, because nobody could create an account without them. In that case set `EMAIL_FROM` and `RESEND_API_KEY` as environment variables for the command. To change one later: `npx wrangler secret put EMAIL_FROM` (or `RESEND_API_KEY`).

Run `npm run deploy` again whenever you want to put changes live; it updates the app and the tables and keeps all the data.

Everything runs on Cloudflare's free plan: 100,000 API requests a day, and 5 million database rows read and 100,000 written a day. Emails go through Resend's free plan, up to 100 a day.

Then open the address on your phone and add it to your home screen:

- **iPhone:** open it in Safari, tap Share, then "Add to Home Screen".
- **Android:** open it in Chrome, tap the menu, then "Add to Home screen" or "Install app".

### Before you share it with friends

Passkeys are tied to the web address. If you plan to move the app to your own domain, do it before people create accounts; after a move, everyone has to create a new passkey on the new address.

## How sign-in works

- **Create account:** type your name and email, type in the 6-digit code we email you, then confirm with your phone's screen lock. That saves a passkey for this site. An email address can belong to one account only.
- **Sign in:** tap "Sign in with passkey" and confirm.
- **No passkey to hand:** tap "Sign in with an email code", type your email, then the code. The app then offers to save a passkey on that device. A code works once, for 10 minutes, and allows 5 tries. One code goes to an address every 30 seconds, and at most 5 an hour. Asking for a code for an address with no account looks the same as for one that has an account, so the screen does not reveal who uses the app.
- **Another device:** sign in there with an email code. Passkeys also sync on their own within Apple devices (iCloud Keychain) or within Google devices (Google Password Manager). To put a passkey on the other kind, open Account, create a one-time link, and open it on the other device. It works once, for 15 minutes.
- **Lost every device:** sign in with an email code on the new one and save a passkey there.
- **Change your email:** open Account and tap "Change email". The code goes to the new address.
- **Accounts made before email was required** are asked for an email address, checked with a code, the next time they open the app.

Anyone with a trip's invite link can see the trip's name and who is on it, and can join it. Share it only with the group.

## Run it on your computer

Needs Node 22 or newer.

```sh
npm install
npm run dev          # http://localhost:5173, with a local database
```

On your computer no email is sent: the code shows on screen instead, and in the terminal. To send real email while developing, put `RESEND_API_KEY=re_…` and `EMAIL_FROM=…` in a `.dev.vars` file (it is ignored by git).

```sh
npm test             # unit tests for the split and balance maths, and email address checks
npm run test:e2e     # drives the real app in Chrome with a virtual passkey (start npm run dev first)
npm run build        # typecheck and production build
npm run deploy       # log in to Cloudflare, set up the database and deploy
```

## How it is put together

| Folder | What is in it |
|---|---|
| `src/` | The React app (screens in `src/pages`) |
| `worker/` | The API, a Hono app on Cloudflare Workers: `auth.ts` for passkeys, email sign-in and sessions, `email.ts` for making, sending and checking email codes, `trips.ts` for trips, people and expenses |
| `shared/` | Code used by both sides: how an expense is split, how balances and settle-up payments are worked out, money formatting, email address checks |
| `migrations/` | Database tables |
| `e2e/` | The browser test |

Money is stored as whole minor units (paise, cents), so sums never pick up rounding errors. When a split does not divide evenly, the leftover paise go to the people who lost the most to rounding, and the parts always add up to the total.

Not built yet: uploading receipts and documents, more than one currency per trip, and using the app with no connection (it needs to be online to load and save).
