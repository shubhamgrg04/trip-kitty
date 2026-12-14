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

// The app limits sign-in codes per network address, and every phone here shares one.
// Each run gets its own made-up address so back-to-back runs stay under the limit.
// (Cloudflare sets this header itself in production, so the real limit is unaffected.)
const octet = () => Math.floor(Math.random() * 250) + 1;
const RUN_IP = `10.${octet()}.${octet()}.${octet()}`;

/** A separate "phone": its own cookies and its own passkey store. */
async function phone({ dark = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: dark ? 'dark' : 'light',
    // The kittens pop up when a card appears; without motion the screenshots catch them sitting still.
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'CF-Connecting-IP': RUN_IP },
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

const tab = (page, name) => page.getByRole('tab', { name }).click();

/** Your own line in the Balances tab, then the trip's total spend. */
async function myBalance(page) {
  await tab(page, 'Balances');
  const mine = await page.getByRole('listitem').filter({ hasText: '(you)' }).innerText();
  const total = await page.getByRole('heading', { name: /spent$/ }).innerText();
  return `${mine}\n${total}`;
}

/** The menu button reads plain "Your trips" once nothing is waiting to sync. */
const synced = (page) => page.getByRole('button', { name: 'Your trips', exact: true }).waitFor({ timeout: 30_000 });

/** Back online, and the app told so (as the phone would when its connection returns). */
async function reconnect(phone) {
  await phone.context.setOffline(false);
  await phone.page.evaluate(() => window.dispatchEvent(new Event('online')));
}

/** The app comes back to the front, which makes it sync. */
const refocus = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

/**
 * One DevTools session per phone for its touchscreen, kept open: closing a second
 * session switches off the phone's virtual passkey, and its next sign-in never finishes.
 */
const touchscreens = new WeakMap();

/** A finger dragged across the screen, sent the way the phone's touchscreen would send it. */
async function drag(page, [fromX, fromY], [toX, toY], steps = 8) {
  if (!touchscreens.has(page)) touchscreens.set(page, await page.context().newCDPSession(page));
  const cdp = touchscreens.get(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: fromX, y: fromY }] });
  for (let i = 1; i <= steps; i++) {
    const point = { x: fromX + ((toX - fromX) * i) / steps, y: fromY + ((toY - fromY) * i) / steps };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] });
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(300);
}
const selectedTab = (page) => page.locator('[role="tab"][aria-selected="true"]').innerText();

/** Titles of the expenses listed (payments are worded from each person's side, so they are left out). */
const expenseTitles = (page) => page.locator('#tab-panel a.row .row-title').allInnerTexts();

try {
  // --- Asha creates an account and a trip -----------------------------------
  const asha = await phone();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: /Who paid for what/ }).waitFor();
  await shot(asha.page, '01-welcome');

  await createAccount(asha.page, 'Asha', mail('asha'), { shots: '01' });
  await asha.page.getByRole('heading', { name: 'No trips yet' }).waitFor();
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
  const aboveTabs = await asha.page.locator('main > *').first().innerText();
  const secondRole = await asha.page.locator('main > *').nth(1).getAttribute('role');
  check('the trip shows only its name above the tabs', aboveTabs.trim() === 'Goa, December' && secondRole === 'tablist', aboveTabs);
  await shot(asha.page, '04-trip-empty');

  // --- Expenses, one for each way of splitting ------------------------------
  await addExpense(asha.page, { amount: '3200', what: 'Dinner at the shack' });
  check('create a trip with four people', (await text(asha.page)).includes('Split between 4 people'));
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
  await synced(asha.page);
  check('changes reach the server', (await asha.page.locator('.sync-dot').count()) === 0);
  await shot(asha.page, '09-trip-expenses');
  const todayHeading = await asha.page.getByRole('heading', { name: /^Today/ }).innerText();
  check('a day shows what was spent on it', todayHeading.includes('₹15,600.50'), todayHeading);

  // Asha: +2400 -900 -3840 +600 = -1740
  const header = await myBalance(asha.page);
  check('balances: total 15,600.50 spent and Asha owes 1,740', header.includes('₹15,600.50 spent') && header.includes('owes ₹1,740'), header);

  // --- Edit, then delete ------------------------------------------------------
  await tab(asha.page, 'Expenses');
  await asha.page.getByText('Ferry tickets').click();
  await asha.page.getByRole('heading', { name: 'Edit expense' }).waitFor();
  check('editing restores the typed amounts', (await asha.page.getByLabel('Asha: amount').inputValue()) === '400.5');
  await asha.page.getByLabel('What was it for').fill('Ferry to the island');
  await asha.page.getByRole('button', { name: 'Save changes' }).click();
  await asha.page.getByText('Ferry to the island').waitFor();
  check('edit an expense', true);

  // --- Balances and settling up ----------------------------------------------
  await tab(asha.page, 'Balances');
  await asha.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  const balances = await text(asha.page);
  // Net: Asha -1740, Rohan +1800-800-450-1920-300 = -1670, Meera +9600-800-450-1920 = +6430, Kabir -800-1920-300 = -3020
  check('balances: Meera gets back 6,430', balances.includes('gets back ₹6,430'), balances);
  check('balances: Kabir owes 3,020', balances.includes('owes ₹3,020'));
  check('settle-up suggests three payments to Meera', (balances.match(/Mark as paid/g) ?? []).length === 3);
  await shot(asha.page, '10-balances');

  await asha.page.getByRole('button', { name: /^Transport/ }).click();
  const transport = asha.page.getByRole('dialog', { name: 'Transport' });
  await transport.waitFor();
  const transportText = await transport.innerText();
  check(
    'tapping a category lists its expenses by day',
    transportText.includes('Scooters, two days') && transportText.includes('Today') && !transportText.includes('Villa, first night'),
    transportText,
  );
  await shot(asha.page, '10b-category');
  await transport.getByRole('button', { name: 'Close' }).click();

  await asha.page.getByRole('listitem').filter({ hasText: 'You pay Meera' }).getByRole('button', { name: 'Mark as paid' }).click();
  await shot(asha.page, '11-record-payment');
  await asha.page.getByRole('button', { name: 'Record payment' }).click();
  await asha.page.getByText('Payment recorded').waitFor();
  const afterPayment = await myBalance(asha.page);
  check('recording a payment settles Asha', afterPayment.includes('settled'), afterPayment);
  check('a payment is not counted as spending', afterPayment.includes('₹15,600.50 spent'));

  // --- People and the invite link --------------------------------------------
  await tab(asha.page, 'People');
  await asha.page.getByRole('heading', { name: 'On this trip' }).waitFor();
  check('people: the invite link and trip settings are plain rows', await asha.page.getByRole('button', { name: /Share invite link/ }).isEnabled());
  await synced(asha.page);
  await shot(asha.page, '12-people');
  const tripId = asha.page.url().split('/trips/')[1].split('?')[0];
  const inviteToken = await asha.page.evaluate(async (id) => (await (await fetch(`/api/trips/${id}`)).json()).inviteToken, tripId);

  // --- Swiping between tabs -----------------------------------------------------
  // Started on the list of people, not the box for typing a name, which swipes leave alone.
  const rohanRow = await asha.page.getByRole('button', { name: /^Rohan/ }).boundingBox();
  const rowY = rohanRow.y + rohanRow.height / 2;
  await drag(asha.page, [320, rowY], [70, rowY]);
  check('swiping left on the last tab stays there', (await selectedTab(asha.page)) === 'People');
  check('and does not open the person it started on', (await asha.page.getByRole('dialog').count()) === 0);
  await drag(asha.page, [70, rowY], [320, rowY]);
  await asha.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  check('swiping right goes to the tab before', (await selectedTab(asha.page)) === 'Balances' && asha.page.url().includes('tab=balances'));
  await drag(asha.page, [70, 500], [320, 500]);
  await asha.page.getByText('Ferry to the island').waitFor();
  check('and again, to Expenses', (await selectedTab(asha.page)) === 'Expenses');
  const ferry = await asha.page.getByText('Ferry to the island').boundingBox();
  await drag(asha.page, [330, ferry.y + ferry.height / 2], [80, ferry.y + ferry.height / 2]);
  await asha.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  check('a swipe that starts on an expense switches tab rather than opening it', !asha.page.url().includes('/expenses/'));
  await drag(asha.page, [200, 500], [170, 500], 3);
  check('a short drag springs back', (await selectedTab(asha.page)) === 'Balances');
  await drag(asha.page, [200, 650], [230, 300]);
  check('a mostly up-and-down drag scrolls instead', (await selectedTab(asha.page)) === 'Balances');
  await asha.page.getByRole('tab', { name: 'Balances' }).focus();
  await asha.page.keyboard.press('ArrowRight');
  check('the arrow keys move between tabs too', (await selectedTab(asha.page)) === 'People');

  // --- Rohan joins from the invite link on his own phone ----------------------
  const rohan = await phone({ dark: true });
  await rohan.page.goto(`${BASE}/join/${inviteToken}`);
  await rohan.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  await shot(rohan.page, '13-invite-dark');
  await createAccount(rohan.page, 'Rohan S', mail('rohan'));
  await rohan.page.getByRole('heading', { name: 'Which one are you?' }).waitFor();
  await rohan.page.getByRole('button', { name: 'I’m Rohan' }).click();
  await rohan.page.getByRole('tab', { name: 'Expenses' }).waitFor();
  await rohan.page.getByText('Ferry to the island').waitFor();
  await shot(rohan.page, '14-trip-dark');
  const rohanHeader = await myBalance(rohan.page);
  check('Rohan joins as the existing Rohan and sees his balance', rohanHeader.includes('Rohan') && rohanHeader.includes('owes ₹1,670'), rohanHeader);
  await rohan.page.getByRole('heading', { name: 'Settle up' }).waitFor();
  await shot(rohan.page, '15-balances-dark');
  await rohan.page.getByRole('button', { name: 'Add expense' }).click();
  await rohan.page.getByLabel('What was it for').waitFor();
  await shot(rohan.page, '16-expense-dark');
  await rohan.page.getByRole('button', { name: 'Back' }).click();
  await tab(rohan.page, 'Expenses');

  // Someone who is not on a trip cannot read it or change it.
  const stranger = await phone();
  await stranger.page.goto(BASE);
  await createAccount(stranger.page, 'Stranger', mail('stranger'));
  await stranger.page.getByRole('heading', { name: 'No trips yet' }).waitFor();
  const status = await stranger.page.evaluate(async (id) => (await fetch(`/api/trips/${id}`)).status, tripId);
  check('a non-member gets 404 for the trip', status === 404, `status ${status}`);
  // A fresh device id each run: the server ties each one to the first account that uses it.
  const forged = await stranger.page.evaluate(
    async ({ id, device }) =>
      (
        await fetch('/api/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clientId: device,
            versions: {},
            mutations: [
              {
                id: 1,
                at: Date.now(),
                name: 'addExpense',
                args: {
                  tripId: id,
                  expenseId: `${device}_expense`,
                  input: { description: 'x', amountMinor: 100, paidBy: 'x', splitType: 'equal', category: 'food', spentOn: '2026-12-01', split: [] },
                },
              },
            ],
          }),
        })
      ).json(),
    { id: tripId, device: `stranger_${RUN}`.padEnd(16, '_') },
  );
  check('a non-member cannot add expenses', forged.rejected?.length === 1 && !forged.tripIds?.includes(tripId), JSON.stringify(forged));
  await stranger.context.close();

  // --- Two phones offline at once, then back online one after the other ----------
  // Each adds an expense; Asha edits two, one of which Rohan deletes at the same time.
  await asha.context.setOffline(true);
  await rohan.context.setOffline(true);
  await tab(asha.page, 'Expenses');

  await addExpense(asha.page, { amount: '700', what: 'Taxi to the airport', category: 'Transport' });
  await save(asha.page);
  await asha.page.getByText('Taxi to the airport').waitFor();
  check('offline: a new expense shows straight away', true);
  check('offline: it is marked as waiting to sync', (await asha.page.locator('.sync-dot').count()) === 1);
  const menu = await asha.page.locator('.menu-btn').getAttribute('aria-label');
  check('offline: the menu says a change is waiting', menu.includes('Offline') && menu.includes('1 change'), menu);
  await asha.page.getByText('Scooters, two days').click();
  await asha.page.getByLabel('What was it for').fill('Scooters, three days');
  await asha.page.getByRole('button', { name: 'Save changes' }).click();
  await asha.page.getByText('Scooters, three days').waitFor();
  await asha.page.getByText('Dinner at the shack').click();
  await asha.page.getByLabel('What was it for').fill('Dinner at the beach shack');
  await asha.page.getByRole('button', { name: 'Save changes' }).click();
  await asha.page.getByText('Dinner at the beach shack').waitFor();
  await shot(asha.page, '17-offline');

  await addExpense(rohan.page, { amount: '450', what: 'Breakfast', category: 'Food', paidBy: 'You' });
  await save(rohan.page);
  await rohan.page.getByText('Breakfast').waitFor();
  await rohan.page.getByText('Dinner at the shack').click();
  await rohan.page.getByRole('button', { name: 'Delete expense' }).click();
  await rohan.page.getByRole('dialog').getByRole('button', { name: 'Delete expense' }).click();
  await rohan.page.getByText('Expense deleted').waitFor();
  check('offline: deleting works too', !(await expenseTitles(rohan.page)).includes('Dinner at the shack'));

  // Rohan reconnects first, so his delete reaches the server before Asha's edit.
  await reconnect(rohan);
  await synced(rohan.page);
  await reconnect(asha);
  await synced(asha.page);
  await asha.page.getByText(/deleted “Dinner at the shack”/).waitFor();
  check('an edit to an expense deleted on another phone is turned down, and the editor is told', true);
  await refocus(rohan.page);
  await rohan.page.getByText('Taxi to the airport').waitFor();
  await asha.page.getByText('Breakfast').waitFor();
  const ashaTitles = await expenseTitles(asha.page);
  const rohanTitles = await expenseTitles(rohan.page);
  check('both phones end up with the same expenses', JSON.stringify(ashaTitles) === JSON.stringify(rohanTitles), `${ashaTitles} | ${rohanTitles}`);
  check('each has the other’s offline changes', ashaTitles.includes('Breakfast') && rohanTitles.includes('Taxi to the airport') && rohanTitles.includes('Scooters, three days'));
  check('deleting wins over an edit made at the same time', !ashaTitles.some((t) => t.includes('Dinner')));
  await shot(asha.page, '18-after-sync');
  await tab(asha.page, 'Balances');
  await tab(rohan.page, 'Balances');
  const standings = (page) => page.locator('.row-effect').allInnerTexts();
  check('both phones agree on who owes whom', JSON.stringify(await standings(asha.page)) === JSON.stringify(await standings(rohan.page)));

  // --- Sign out and back in with the passkey ----------------------------------
  await asha.page.goto(`${BASE}/account`);
  await asha.page.getByRole('heading', { name: 'Sign in on another device' }).waitFor();
  await shot(asha.page, '19-account');
  await asha.page.getByRole('button', { name: 'Create one-time link' }).click();
  const link = await asha.page.locator('.link-box').innerText();
  await asha.page.getByRole('button', { name: 'Sign out' }).click();
  await asha.page.getByRole('button', { name: 'Sign in with passkey' }).click();
  await asha.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('sign out, sign back in with the passkey, and land on the trip', (await text(asha.page)).includes('Taxi to the airport'));

  // --- A second device joins the same account through the one-time link ------
  const tablet = await phone();
  await tablet.page.goto(link);
  await tablet.page.getByRole('heading', { name: /Use Asha’s account/ }).waitFor();
  await tablet.page.getByRole('button', { name: 'Create passkey on this device' }).click();
  await tablet.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('one-time link adds a second device to the account, which opens the trip', true);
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
  await laptop.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('sign in with an email code, then save a passkey', true);

  // Signing out with a change still on the phone asks first.
  await laptop.context.setOffline(true);
  await addExpense(laptop.page, { amount: '120', what: 'Water bottles' });
  await save(laptop.page);
  await laptop.page.getByText('Water bottles').waitFor();
  await laptop.page.goto(`${BASE}/account`).catch(() => {});
  await laptop.context.setOffline(false);
  await laptop.page.goto(`${BASE}/account`);
  await laptop.page.getByRole('heading', { name: 'Sign in on another device' }).waitFor();
  await laptop.page.getByRole('button', { name: 'Sign out' }).click();
  await laptop.page.getByRole('button', { name: 'Sign in with passkey' }).waitFor();
  check('a change made offline survives a reload and syncs before signing out', true);
  await asha.page.goto(BASE);
  await asha.page.getByText('Water bottles').waitFor({ timeout: 30_000 });
  check('and reaches the other devices', true);
  await laptop.page.getByRole('button', { name: 'Sign in with passkey' }).click();
  await laptop.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('the passkey saved after an email sign-in works', true);
  await laptop.context.close();

  // --- The latest trip opens first; the others are in the drawer ------------------
  await asha.page.getByRole('button', { name: 'Your trips', exact: true }).click();
  const drawer = asha.page.getByRole('dialog', { name: 'Your trips' });
  check('the drawer says everything is synced', (await drawer.innerText()).includes('Everything is synced.'));
  await shot(asha.page, '22-drawer');
  await drawer.getByRole('button', { name: 'Start a trip' }).click();
  await asha.page.getByLabel('Trip name').fill('Pune weekend');
  await asha.page.getByRole('button', { name: 'Create trip' }).click();
  await asha.page.getByRole('heading', { name: 'Pune weekend' }).waitFor();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: 'Pune weekend' }).waitFor();
  check('the app opens on the trip you had open last', true);
  await asha.page.getByRole('button', { name: 'Your trips', exact: true }).click();
  await drawer.getByRole('link', { name: /Goa, December/ }).click();
  await asha.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: 'Goa, December' }).waitFor();
  check('switching trips from the drawer changes which one opens first', true);

  // --- Trip dates: how long it was, in the drawer --------------------------------
  await tab(asha.page, 'People');
  await asha.page.getByRole('button', { name: 'Trip settings' }).click();
  await asha.page.getByLabel('Starts (optional)').fill('2026-12-01');
  await asha.page.getByLabel('Ends (optional)').fill('2026-12-05');
  await shot(asha.page, '22b-trip-dates');
  await asha.page.getByRole('button', { name: 'Save trip' }).click();
  await asha.page.getByText('Trip saved').waitFor();
  await asha.page.getByRole('button', { name: 'Your trips', exact: true }).click();
  const goaRow = await drawer.getByRole('link', { name: /Goa, December/ }).innerText();
  check('the drawer shows what was spent, how many days and how many people', /spent · 5 days · \d+ people/.test(goaRow), goaRow);
  await shot(asha.page, '22c-drawer-trip-facts');
  await asha.page.keyboard.press('Escape');

  // --- Finish the trip ----------------------------------------------------------
  await asha.page.getByRole('button', { name: 'Trip settings' }).click();
  await asha.page.getByRole('button', { name: 'Mark trip as finished' }).click();
  await asha.page.getByText('Trip marked as finished').waitFor();
  await asha.page.goto(BASE);
  await asha.page.getByRole('heading', { name: 'Pune weekend' }).waitFor();
  await asha.page.getByRole('button', { name: /Your trips/ }).click();
  await drawer.getByRole('heading', { name: 'Finished' }).waitFor();
  check('a finished trip moves to the Finished part of the drawer', (await drawer.innerText()).includes('Goa, December'));
  await shot(asha.page, '23-drawer-finished');
  await asha.page.keyboard.press('Escape');

  // --- Change email -------------------------------------------------------------
  await asha.page.goto(`${BASE}/account`);
  await asha.page.getByRole('button', { name: 'Change email' }).click();
  await asha.page.getByLabel('New email').fill(mail('asha.new'));
  await askForCode(asha.page);
  await asha.page.getByLabel('Code from the email').fill(await devCode(asha.page));
  await asha.page.getByRole('button', { name: 'Save email' }).click();
  await asha.page.getByRole('button', { name: 'Change email' }).waitFor();
  check('change email with a code sent to the new address', (await text(asha.page)).includes(mail('asha.new')));
  await shot(asha.page, '24-account-email');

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
