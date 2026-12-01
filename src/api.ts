import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { ExpenseInput, InvitePreview, SettlementInput, TripDetail, TripSummary, User } from '../shared/types';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('You seem to be offline. Check your connection and try again.', 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(data?.error ?? 'Something went wrong. Try again.', response.status);
  return data as T;
}

/** The phone's passkey sheet was dismissed, or no passkey exists here: not worth an error banner. */
export class PasskeyCancelled extends Error {}

function passkeyError(error: unknown): Error {
  if (error instanceof ApiError) return error;
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'AbortError') return new PasskeyCancelled();
  if (name === 'InvalidStateError') return new Error('This device already has a passkey for your account. Sign in with it instead.');
  if (name === 'NotSupportedError' || name === 'SecurityError') {
    return new Error('This browser cannot create passkeys here. Try Safari or Chrome, with screen lock turned on.');
  }
  return new Error('The passkey did not work. Try again.');
}

type Challenge<T> = { challengeId: string; options: T };

/** Create an account (give a name) or add this device to an existing one (give a link token). */
async function register(input: { name: string } | { linkToken: string }): Promise<User> {
  try {
    const { challengeId, options } = await request<Challenge<Parameters<typeof startRegistration>[0]['optionsJSON']>>(
      'POST',
      '/register/options',
      input,
    );
    const response = await startRegistration({ optionsJSON: options });
    return (await request<{ user: User }>('POST', '/register/verify', { challengeId, response })).user;
  } catch (error) {
    throw passkeyError(error);
  }
}

async function signIn(): Promise<User> {
  try {
    const { challengeId, options } = await request<Challenge<Parameters<typeof startAuthentication>[0]['optionsJSON']>>(
      'POST',
      '/login/options',
      {},
    );
    const response = await startAuthentication({ optionsJSON: options });
    return (await request<{ user: User }>('POST', '/login/verify', { challengeId, response })).user;
  } catch (error) {
    throw passkeyError(error);
  }
}

export const api = {
  me: () => request<{ user: User | null }>('GET', '/me').then((r) => r.user),
  register,
  signIn,
  signOut: () => request('POST', '/logout', {}),
  rename: (name: string) => request<{ user: User }>('PATCH', '/me', { name }).then((r) => r.user),
  createDeviceLink: () => request<{ url: string; minutes: number }>('POST', '/device-links', {}),
  deviceLink: (token: string) => request<{ name: string }>('GET', `/device-links/${token}`),

  trips: () => request<{ trips: TripSummary[] }>('GET', '/trips').then((r) => r.trips),
  trip: (id: string) => request<TripDetail>('GET', `/trips/${id}`),
  createTrip: (input: { name: string; emoji: string; currency: string; people: string[] }) => request<TripDetail>('POST', '/trips', input),
  updateTrip: (id: string, input: { name?: string; emoji?: string; archived?: boolean }) => request<TripDetail>('PATCH', `/trips/${id}`, input),

  addMember: (tripId: string, name: string) => request<TripDetail>('POST', `/trips/${tripId}/members`, { name }),
  renameMember: (tripId: string, memberId: string, name: string) =>
    request<TripDetail>('PATCH', `/trips/${tripId}/members/${memberId}`, { name }),
  removeMember: (tripId: string, memberId: string) => request<TripDetail>('DELETE', `/trips/${tripId}/members/${memberId}`),
  unlinkMember: (tripId: string, memberId: string) => request<TripDetail>('POST', `/trips/${tripId}/members/${memberId}/unlink`, {}),

  addExpense: (tripId: string, input: ExpenseInput) => request<TripDetail>('POST', `/trips/${tripId}/expenses`, input),
  updateExpense: (tripId: string, expenseId: string, input: ExpenseInput) =>
    request<TripDetail>('PUT', `/trips/${tripId}/expenses/${expenseId}`, input),
  deleteExpense: (tripId: string, expenseId: string) => request<TripDetail>('DELETE', `/trips/${tripId}/expenses/${expenseId}`),
  settle: (tripId: string, input: SettlementInput) => request<TripDetail>('POST', `/trips/${tripId}/settlements`, input),

  invite: (token: string) => request<InvitePreview>('GET', `/invites/${token}`),
  join: (token: string, memberId?: string) => request<{ tripId: string }>('POST', `/invites/${token}/join`, memberId ? { memberId } : {}),
};
