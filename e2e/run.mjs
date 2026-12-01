// End-to-end check of the real app in Chrome, with a virtual passkey device so
// no fingerprint is needed. Start the app first (npm run dev), then:
//
//   npm run test:e2e                 against http://localhost:5173
//   BASE_URL=https://… npm run test:e2e
//
// It creates throwaway accounts and trips, so point it at a local or test deploy.
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const BASE = process.env.BASE_URL ?? 'http://localhost:5173';
const SHOTS = new URL('./screenshots/', import.meta.url).pathname;
await mkdir(SHOTS, { recursive: true });

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label}${ok || !detail ? '' : `\n        ${detail}`}`);
  if (!ok) failures++;
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });

/** A separate "phone": its own cookies and its own passkey store. */
async function phone({ dark = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: dark ? 'dark' : 'light',
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  page.on('pageerror', (error) => check(`no page errors (${error.message})`, false));
  return { context, page };
}

const shot = (page, name) => page.screenshot({ path: `${SHOTS}${name}.png`, fullPage: true });
const text = (page) => page.locator('main').innerText();

// Accounts need an email, and each address can only belong to one, so every run uses fresh ones.
const RUN = Date.now().toString(36);
const mail = (who) => `${who}.${RUN}@example.com`;

/** On localhost without email set up, the app shows the code instead of sending it. */
const devCode = (page) => page.locator('.dev-code strong').innerText();

/**
 * Tap the button that emails a code. The app sends one code per address every
 * 30 seconds; when it says to wait, wait and tap again.
 */
async function askForCode(page, button = 'Email me a code') {
  const field = page.getByLabel('Code from the email');
  const waitNote = page.getByRole('alert').filter({ hasText: /Wait \d+ seconds/ });
  for (let tries = 0; tries < 3; tries++) {
    await page.getByRole('button', { name: button }).click();
    await field.or(waitNote).first().waitFor();
    if (await field.isVisible()) return;
    const seconds = Number((await waitNote.innerText()).match(/Wait (\d+) seconds/)[1]);
    await page.waitForTimeout(seconds * 1000 + 500);
  }
  throw new Error('The app kept saying to wait for a new code');
}

/** From the welcome or invite screen: name, email, the code from the email, then the passkey. */
async function createAccount(page, name, email, { shots } = {}) {
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Your email').fill(email);
  if (shots) await shot(page, `${shots}-signup`);
  await askForCode(page);
  await page.getByLabel('Code from the email').fill(await devCode(page));
  if (shots) await shot(page, `${shots}-signup-code`);
  await page.getByRole('button', { name: 'Create passkey' }).click();
}

async function addExpense(page, { amount, what, category, paidBy, split, rows }) {
  await page.getByRole('button', { name: 'Add expense' }).click();
  await page.getByPlaceholder('0').first().fill(amount);
  await page.getByLabel('What was it for').fill(what);
  if (category) await page.getByRole('button', { name: category }).click();
  if (paidBy) await page.getByRole('group', { name: 'Who paid' }).getByRole('button', { name: paidBy, exact: true }).click();
  if (split) await page.getByRole('group', { name: 'How to split' }).getByRole('button', { name: split }).click();
  for (const [label, value] of Object.entries(rows ?? {})) {
    const input = page.getByLabel(label);
    if (value === false) await input.uncheck();
    else await input.fill(value);
  }
}
const save = (page) => page.getByRole('button', { name: 'Add expense' }).click();

try {
  // --- Asha creates an account and a trip -----------------------------------
  const asha = await phone();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: /Who paid for what/ }).waitFor();
  await shot(asha.page, '01-welcome');

  await createAccount(asha.page, 'Asha', mail('asha'), { shots: '01' });
  await asha.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  check('create account with a checked email and a passkey', true);
  await shot(asha.page, '02-trips-empty');

  await asha.page.getByRole('button', { name: 'Start a trip' }).click();
  await asha.page.getByLabel('Trip name').fill('Goa, December');
  for (const name of ['Rohan', 'Meera']) {
    await asha.page.getByLabel('Add a person by name').fill(name);
    await asha.page.getByRole('button', { name: 'Add', exact: true }).click();
  }
  // Left in the box without tapping Add: must still be included.
  await asha.page.getByLabel('Add a person by name').fill('Kabir');
  await shot(asha.page, '03-new-trip');
  await asha.page.getByRole('button', { name: 'Create trip' }).click();
  await asha.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('create a trip with four people', (await text(asha.page)).includes('4 people'));
  await shot(asha.page, '04-trip-empty');

  // --- Expenses, one for each way of splitting ------------------------------
  await addExpense(asha.page, { amount: '3200', what: 'Dinner at the shack' });
  await shot(asha.page, '05-expense-equal');
  await save(asha.page);
  await asha.page.getByText('Dinner at the shack').waitFor();
  check('equal split: Asha lent 2,400 of 3,200', (await text(asha.page)).includes('you lent ₹2,400'));

  await addExpense(asha.page, {
    amount: '1800',
    what: 'Scooters, two days',
    category: 'Transport',
    paidBy: 'Rohan',
    split: 'Shares',
    rows: { 'Asha: shares': '2', 'Rohan: shares': '1', 'Meera: shares': '1', 'Kabir: shares': '0' },
  });
  await shot(asha.page, '06-expense-shares');
  await save(asha.page);
  await asha.page.getByText('Scooters, two days').waitFor();
  check('shares split 2:1:1:0 of 1,800: Asha owes 900', (await text(asha.page)).includes('you owe ₹900'));

  await addExpense(asha.page, {
    amount: '9600',
    what: 'Villa, first night',
    category: 'Stay',
    paidBy: 'Meera',
    split: 'Percent',
    rows: { 'Asha: percent': '40', 'Rohan: percent': '20', 'Meera: percent': '20', 'Kabir: percent': '20' },
  });
  check('percent split shows it adds up', (await text(asha.page)).includes('Adds up to 100%'));
  await shot(asha.page, '07-expense-percent');
  await save(asha.page);
  await asha.page.getByText('Villa, first night').waitFor();
  check('percent split 40% of 9,600: Asha owes 3,840', (await text(asha.page)).includes('you owe ₹3,840'));

  await addExpense(asha.page, {
    amount: '1000.50',
    what: 'Ferry tickets',
    category: 'Activities',
    split: 'Amounts',
    rows: { 'Asha: amount': '400.50', 'Rohan: amount': '300' },
  });
  check('amounts split warns while it does not add up', (await text(asha.page)).includes('₹300 left to assign'));
  await save(asha.page);
  check('and refuses to save until it does', (await text(asha.page)).includes('do not add up'));
  await asha.page.getByLabel('Kabir: amount').fill('300');
  await shot(asha.page, '08-expense-amounts');
  await save(asha.page);
  await asha.page.getByText('Ferry tickets').waitFor();
  check('amounts split: Asha lent 600', (await text(asha.page)).includes('you lent ₹600'));
  await shot(asha.page, '09-trip-expenses');

  // Asha: +2400 -900 -3840 +600 = -1740
  const header = await asha.page.locator('.ticket').innerText();
  check('trip header: total 15,600.50 and Asha owes 1,740', header.includes('₹15,600.50') && header.includes('You owe') && header.includes('₹1,740'), header);

  // --- Edit, then delete ------------------------------------------------------
  await asha.page.getByText('Ferry tickets').click();
  await asha.page.getByRole('heading', { name: 'Edit expense' }).waitFor();
  check('editing restores the typed amounts', (await asha.page.getByLabel('Asha: amount').inputValue()) === '400.5');
  await asha.page.getByLabel('What was it for').fill('Ferry to the island');
  await asha.page.getByRole('button', { name: 'Save changes' }).click();
  await asha.page.getByText('Ferry to the island').waitFor();
  check('edit an expense', true);

  // --- Balances and settling up ----------------------------------------------
  await asha.page.getByRole('tab', { name: 'Balances' }).click();
  await asha.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  const balances = await text(asha.page);
  // Net: Asha -1740, Rohan +1800-800-450-1920-300 = -1670, Meera +9600-800-450-1920 = +6430, Kabir -800-1920-300 = -3020
  check('balances: Meera gets back 6,430', balances.includes('gets back ₹6,430'), balances);
  check('balances: Kabir owes 3,020', balances.includes('owes ₹3,020'));
  check('settle-up suggests three payments to Meera', (balances.match(/Mark as paid/g) ?? []).length === 3);
  await shot(asha.page, '10-balances');

  await asha.page.getByRole('listitem').filter({ hasText: 'You pay Meera' }).getByRole('button', { name: 'Mark as paid' }).click();
  await shot(asha.page, '11-record-payment');
  await asha.page.getByRole('button', { name: 'Record payment' }).click();
  await asha.page.getByText('Payment recorded').waitFor();
  const afterPayment = await asha.page.locator('.ticket').innerText();
  check('recording a payment settles Asha', afterPayment.includes('Settled'), afterPayment);
  check('a payment is not counted as spending', afterPayment.includes('₹15,600.50'));

  // --- People and the invite link --------------------------------------------
  await asha.page.getByRole('tab', { name: 'People' }).click();
  await asha.page.getByRole('heading', { name: 'Invite the group' }).waitFor();
  await shot(asha.page, '12-people');
  const tripId = asha.page.url().split('/trips/')[1].split('?')[0];
  const inviteToken = await asha.page.evaluate(async (id) => (await (await fetch(`/api/trips/${id}`)).json()).inviteToken, tripId);

  // --- Rohan joins from the invite link on his own phone ----------------------
  const rohan = await phone({ dark: true });
  await rohan.page.goto(`${BASE}/join/${inviteToken}`);
  await rohan.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  await shot(rohan.page, '13-invite-dark');
  await createAccount(rohan.page, 'Rohan S', mail('rohan'));
  await rohan.page.getByRole('heading', { name: 'Which one are you?' }).waitFor();
  await rohan.page.getByRole('button', { name: 'I’m Rohan' }).click();
  await rohan.page.getByRole('tab', { name: 'Expenses' }).waitFor();
  const rohanHeader = await rohan.page.locator('.ticket').innerText();
  check('Rohan joins as the existing Rohan and sees his balance', rohanHeader.includes('You owe') && rohanHeader.includes('₹1,670'), rohanHeader);
  await shot(rohan.page, '14-trip-dark');
  await rohan.page.getByRole('tab', { name: 'Balances' }).click();
  await rohan.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  await shot(rohan.page, '15-balances-dark');
  await rohan.page.getByRole('button', { name: 'Add expense' }).click();
  await rohan.page.getByLabel('What was it for').waitFor();
  await shot(rohan.page, '16-expense-dark');

  // Someone who is not on a trip cannot read it.
  const stranger = await phone();
  await stranger.page.goto(BASE);
  await createAccount(stranger.page, 'Stranger', mail('stranger'));
  await stranger.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  const status = await stranger.page.evaluate(async (id) => (await fetch(`/api/trips/${id}`)).status, tripId);
  check('a non-member gets 404 for the trip', status === 404, `status ${status}`);
  const forged = await stranger.page.evaluate(
    async (id) =>
      (
        await fetch(`/api/trips/${id}/expenses`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ description: 'x', amountMinor: 100, paidBy: 'x', splitType: 'equal', category: 'food', spentOn: '2026-12-01', split: [] }),
        })
      ).status,
    tripId,
  );
  check('a non-member cannot add expenses', forged === 404, `status ${forged}`);
  await stranger.context.close();

  // --- Sign out and back in with the passkey ----------------------------------
  await asha.page.goto(`${BASE}/account`);
  await asha.page.getByRole('heading', { name: 'Sign in on another device' }).waitFor();
  await shot(asha.page, '17-account');
  await asha.page.getByRole('button', { name: 'Create one-time link' }).click();
  const link = await asha.page.locator('.link-box').innerText();
  await asha.page.getByRole('button', { name: 'Sign out' }).click();
  await asha.page.getByRole('button', { name: 'Sign in with passkey' }).click();
  await asha.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  check('sign out and sign back in with the passkey', (await text(asha.page)).includes('Goa, December'));
  await shot(asha.page, '18-trips');

  // --- A second device joins the same account through the one-time link ------
  const tablet = await phone();
  await tablet.page.goto(link);
  await tablet.page.getByRole('heading', { name: /Use Asha’s account/ }).waitFor();
  await tablet.page.getByRole('button', { name: 'Create passkey on this device' }).click();
  await tablet.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  check('one-time link adds a second device to the account', (await text(tablet.page)).includes('Goa, December'));
  await tablet.page.goto(link);
  await tablet.page.getByRole('alert').waitFor();
  check('the link cannot be used twice', (await text(tablet.page)).includes('expired or was already used'));

  // --- Backup sign-in: an email code on a device with no passkey ---------------
  const laptop = await phone();
  await laptop.page.goto(BASE);
  await laptop.page.getByRole('button', { name: 'Sign in with an email code' }).click();
  // Typed in capitals: addresses are matched without regard to case.
  await laptop.page.getByLabel('Your email').fill(mail('asha').toUpperCase());
  await askForCode(laptop.page);
  check('a new code cannot be asked for straight away', await laptop.page.getByRole('button', { name: /Send a new code in/ }).isDisabled());
  const code = await devCode(laptop.page);
  await laptop.page.getByLabel('Code from the email').fill(code === '000000' ? '111111' : '000000');
  await laptop.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await laptop.page.getByRole('alert').waitFor();
  check('a wrong code is refused and the tries counted', (await text(laptop.page)).includes('That code is not right. 4 tries left.'));
  await laptop.page.getByLabel('Code from the email').fill(code);
  await shot(laptop.page, '20-email-sign-in');
  await laptop.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await laptop.page.getByRole('button', { name: 'Save a passkey here' }).waitFor();
  await shot(laptop.page, '21-save-passkey');
  await laptop.page.getByRole('button', { name: 'Save a passkey here' }).click();
  await laptop.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  check('sign in with an email code, then save a passkey', (await text(laptop.page)).includes('Goa, December'));
  await laptop.page.goto(`${BASE}/account`);
  await laptop.page.getByRole('button', { name: 'Sign out' }).click();
  await laptop.page.getByRole('button', { name: 'Sign in with passkey' }).click();
  await laptop.page.getByRole('heading', { name: 'Your trips' }).waitFor();
  check('the passkey saved after an email sign-in works', true);
  await laptop.context.close();

  // --- Finish the trip ----------------------------------------------------------
  await asha.page.getByText('Goa, December').click();
  await asha.page.getByRole('tab', { name: 'People' }).click();
  await asha.page.getByRole('button', { name: 'Trip settings' }).click();
  await asha.page.getByRole('button', { name: 'Mark trip as finished' }).click();
  await asha.page.getByText('Trip marked as finished').waitFor();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: 'Finished' }).waitFor();
  check('a finished trip moves to the Finished list', true);
  await shot(asha.page, '19-trips-finished');

  // --- Change email -------------------------------------------------------------
  await asha.page.goto(`${BASE}/account`);
  await asha.page.getByRole('button', { name: 'Change email' }).click();
  await asha.page.getByLabel('New email').fill(mail('asha.new'));
  await askForCode(asha.page);
  await asha.page.getByLabel('Code from the email').fill(await devCode(asha.page));
  await asha.page.getByRole('button', { name: 'Save email' }).click();
  await asha.page.getByRole('button', { name: 'Change email' }).waitFor();
  check('change email with a code sent to the new address', (await text(asha.page)).includes(mail('asha.new')));
  await shot(asha.page, '22-account-email');

  // --- Someone else at the front door --------------------------------------------
  const visitor = await phone();
  await visitor.page.goto(BASE);
  await visitor.page.getByRole('button', { name: 'Sign in with an email code' }).click();
  await visitor.page.getByLabel('Your email').fill(mail('nobody'));
  await askForCode(visitor.page);
  check('an email with no account gets the same code screen', (await text(visitor.page)).includes(`If an account uses ${mail('nobody')}`));
  check('but no code is made for it', (await visitor.page.locator('.dev-code').count()) === 0);
  await visitor.page.getByLabel('Code from the email').fill('123456');
  await visitor.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await visitor.page.getByRole('alert').waitFor();
  check('and no code signs in with it', (await text(visitor.page)).includes('not right'));

  await visitor.page.getByRole('button', { name: 'Use a different email' }).click();
  await visitor.page.getByRole('button', { name: 'Back' }).click();
  await createAccount(visitor.page, 'Copycat', mail('rohan'));
  await visitor.page.getByRole('alert').filter({ hasText: 'already have an account' }).waitFor();
  check('an email already on an account cannot sign up again', true);
  await visitor.context.close();
} catch (error) {
  check(`ran to the end (${error.message.split('\n')[0]})`, false);
  const pages = browser.contexts().flatMap((c) => c.pages());
  await Promise.all(pages.map((p, i) => p.screenshot({ path: `${SHOTS}failure-${i}.png`, fullPage: true }).catch(() => {})));
} finally {
  await browser.close();
}

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed. Screenshots are in e2e/screenshots.`);
process.exit(failures === 0 ? 0 : 1);
