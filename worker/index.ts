import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { auth } from './auth';
import { push } from './push';
import { sync } from './sync';
import { trips } from './trips';
import type { AppEnv } from './util';

const app = new Hono<AppEnv>().basePath('/api');

// The session cookie is SameSite=Lax; this closes the remaining gap by refusing
// any change that does not come from our own pages.
app.use(async (c, next) => {
  if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) {
      throw new HTTPException(403, { message: 'That request did not come from this app.' });
    }
  }
  await next();
  c.header('Cache-Control', 'no-store');
});

app.route('/', auth);
app.route('/', trips);
app.route('/', sync);
app.route('/', push);

app.notFound((c) => c.json({ error: 'Not found.' }, 404));

app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  console.error(error);
  return c.json({ error: 'Something went wrong on our side. Try again.' }, 500);
});

export default app;
