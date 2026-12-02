# Trip Kitty

Split trip expenses with the people you travel with. A web app you add to your phone's home screen, hosted free on Cloudflare, signed in with passkeys (Face ID, fingerprint or screen lock; no passwords, no SMS), with a code sent by email as the backup.

- Start a trip, add people by name, share one invite link.
- Log an expense: what it was, who paid, who shared it. Split equally, by exact amounts, by shares or by percent.
- See who owes whom and the fewest payments that settle everything.
- Opens on your latest trip; every other trip, current or finished, is in the drawer.
- Works with no connection. Everything is saved on the phone first and syncs to everyone else's when you're back online.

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

Everything runs on Cloudflare's free plan: 100,000 API requests a day, and 5 million database rows read and 100,000 written a day. Emails go through Resend's free plan, up to 100 a day. While the app is open on screen it checks for changes every 20 seconds, about 180 requests an hour, so the free plan covers roughly 500 hours of the app being open each day across everyone.

Then open the address on your phone and add it to your home screen:

- **iPhone:** open it in Safari, tap Share, then "Add to Home Screen".
- **Android:** open it in Chrome, tap the menu, then "Add to Home screen" or "Install app".

### Before you share it with friends

Passkeys are tied to the web address. If you plan to move the app to your own domain, do it before people create accounts; after a move, everyone has to create a new passkey on the new address.

## How sign-in works

- **Getting in:** tap "Continue with email", type your email, then the 6-digit code we send (the app checks it as soon as all six digits are in). If an account uses that address, you are in. If not, the app asks your name and makes the account. An email address belongs to one account only. A code works once, for 10 minutes, and allows 5 tries. One code goes to an address every 30 seconds, and at most 5 an hour. A code goes out whether or not the address has an account, so asking for one does not reveal who uses the app.
- **From an invite link:** pick which person on the trip you are, then do the same email and code. Your account takes that person's name and you join the trip as them, with the expenses already logged for them.
- **Passkeys:** after signing in with a code, the app offers once to save a passkey on that device, so next time is one tap with Face ID, fingerprint or screen lock ("Sign in with passkey"). You can skip it, and save one later from Account.
- **Another device:** sign in there with an email code. Passkeys also sync on their own within Apple devices (iCloud Keychain) or within Google devices (Google Password Manager). To put a passkey on the other kind, open Account, tap "Another device", create a one-time link, and open it on the other device. It works once, for 15 minutes.
- **Lost every device:** sign in with an email code on the new one.
- **Change your email:** open Account and tap Email. The code goes to the new address.
- **Accounts made before email was required** are asked for an email address, checked with a code, the next time they open the app.

Anyone with a trip's invite link can see the trip's name and who is on it, and can join it. Share it only with the group.

## Using it offline

Once you have signed in on a phone, the app opens and works there with no connection: your trips are kept on the phone, and adding, editing and deleting expenses, recording payments, starting trips and changing who is on them all work offline. Anything not yet sent shows a small orange dot, and so does the menu button. The drawer says whether everything is synced.

When the phone can reach the server again, it sends what changed and picks up what everyone else changed. It also checks when you open the app, when it comes back to the front, and every 20 seconds while it is on screen.

Some things need a connection: creating an account or signing in, joining a trip from an invite link, the Account page, and the invite link of a trip started offline, which is ready once that trip first syncs.

When two phones change the same thing before either syncs:

- Different expenses never clash. Both phones end up with both.
- The same expense edited on both: the edit that reaches the server last is kept.
- An expense edited on one phone and deleted on the other: deleting wins, and the person who edited it is told.
- A person taken off the trip on one phone while another phone logs an expense for them: they stay on the trip, so no money goes missing.
- The same name added on both: both people are kept, and the second is shown as "Rahul 2" so you can rename or remove one.

Signing out erases your trips from that phone. If some changes have not synced yet, it says so and asks first.

## Run it on your computer

Needs Node 22 or newer.

```sh
npm install
npm run dev          # http://localhost:5173, with a local database
```

On your computer no email is sent: the code shows on screen instead, and in the terminal. To send real email while developing, put `RESEND_API_KEY=re_…` and `EMAIL_FROM=…` in a `.dev.vars` file (it is ignored by git).

```sh
npm test             # unit tests for the split and balance maths, and email address checks
npm run test:e2e     # drives the real app in Chrome with a virtual passkey, offline phones included (start npm run dev first)
npm run build        # typecheck and production build
npm run deploy       # log in to Cloudflare, set up the database and deploy
```

## How it is put together

| Folder | What is in it |
|---|---|
| `src/` | The React app (screens in `src/pages`). `data.ts` keeps the trips on the phone and runs the sync |
| `worker/` | The API, a Hono app on Cloudflare Workers: `auth.ts` for passkeys, email sign-in and sessions, `email.ts` for making, sending and checking email codes, `sync.ts` for applying changes from phones, `trips.ts` for reading trips and invite links |
| `shared/` | Code used by both sides: the changes phones send and how they are checked (`sync.ts`) and applied (`apply.ts`), how an expense is split, how balances and settle-up payments are worked out, money formatting, email address checks |
| `migrations/` | Database tables |
| `e2e/` | The browser test |

Money is stored as whole minor units (paise, cents), so sums never pick up rounding errors. When a split does not divide evenly, the leftover paise go to the people who lost the most to rounding, and the parts always add up to the total.

Not built yet: uploading receipts and documents, and more than one currency per trip.
