import { useEffect, useState, type ReactNode } from 'react';
import type { CodePurpose, SentCode, User } from '../../shared/types';
import { api } from '../api';
import { useToast } from '../store';
import { Button, ErrorNote, useAction } from './ui';

export function EmailField({ value, onChange, label = 'Your email', autoFocus }: { value: string; onChange: (value: string) => void; label?: string; autoFocus?: boolean }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="email"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="you@example.com"
        autoComplete="email"
        inputMode="email"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={254}
        autoFocus={autoFocus}
        required
      />
    </label>
  );
}

/** Seconds until another code may be asked for. */
function useCountdown(sent: SentCode): number {
  const [left, setLeft] = useState(sent.resendAfter);
  useEffect(() => {
    const started = Date.now();
    setLeft(sent.resendAfter);
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, sent.resendAfter - Math.floor((Date.now() - started) / 1000));
      setLeft(remaining);
      if (remaining === 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sent]);
  return left;
}

/**
 * Type back the code that was emailed. `submit` gets the current code id, which
 * changes when a new code is asked for.
 */
export function CodeEntry<T>({
  sent: first,
  purpose,
  submitLabel,
  submit,
  onDone,
  onBack,
  note,
}: {
  sent: SentCode;
  purpose: CodePurpose;
  submitLabel: string;
  submit: (codeId: string, code: string) => Promise<T>;
  onDone: (result: T) => void;
  onBack: () => void;
  /** Shown just above the submit button. */
  note?: ReactNode;
}) {
  const [sent, setSent] = useState(first);
  const [code, setCode] = useState('');
  const checking = useAction();
  const resending = useAction();
  const toast = useToast();
  const wait = useCountdown(sent);

  async function check(value = code) {
    if (checking.busy) return;
    const result = await checking.run(() => submit(sent.codeId, value));
    if (result !== undefined) onDone(result);
  }

  async function resend() {
    checking.setError(null);
    const fresh = await resending.run(() => api.sendCode(sent.email, purpose));
    if (fresh) {
      setSent(fresh);
      setCode('');
      toast('New code sent');
    }
  }

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void check();
      }}
    >
      <p className="hint">
        {/* A sign-in code only goes out when an account uses the address, and the screen must not give that away. */}
        {purpose === 'login' ? 'If an account uses ' : 'We sent a 6-digit code to '}
        <strong className="email-value">{sent.email}</strong>
        {purpose === 'login' ? ', we sent it a 6-digit code.' : '.'} It works for {sent.minutes} minutes. If you can’t find it, look in spam.
      </p>
      {sent.devCode && (
        <p className="dev-code">
          Email is not set up on this computer, so nothing was sent. The code is <strong>{sent.devCode}</strong>.
        </p>
      )}
      <label className="field">
        <span>Code from the email</span>
        <input
          className="code-input"
          value={code}
          onChange={(event) => {
            const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(digits);
            // All six digits in, typed or pasted: check straight away, no button to find.
            if (digits.length === 6 && digits !== code) void check(digits);
          }}
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          placeholder="••••••"
          autoFocus
          required
        />
      </label>
      {note}
      <ErrorNote>{checking.error ?? resending.error}</ErrorNote>
      <Button type="submit" busy={checking.busy} disabled={code.length !== 6}>
        {submitLabel}
      </Button>
      <Button variant="quiet" busy={resending.busy} disabled={wait > 0} onClick={resend}>
        {wait > 0 ? `Send a new code in ${wait}s` : 'Send a new code'}
      </Button>
      <Button variant="quiet" onClick={onBack}>
        Use a different email
      </Button>
    </form>
  );
}

/** Add or change the signed-in account's email: type it, then type back the code sent to it. */
export function EmailChange({ hasEmail, onSaved, onCancel }: { hasEmail: boolean; onSaved: (user: User) => void; onCancel?: () => void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState<SentCode | null>(null);
  const { busy, error, run } = useAction();

  async function send() {
    const result = await run(() => api.sendCode(email, 'change'));
    if (result) setSent(result);
  }

  if (sent) {
    return <CodeEntry sent={sent} purpose="change" submitLabel="Save email" submit={api.changeEmail} onDone={onSaved} onBack={() => setSent(null)} />;
  }
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <EmailField value={email} onChange={setEmail} label={hasEmail ? 'New email' : 'Your email'} autoFocus={hasEmail} />
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" busy={busy} disabled={email.trim() === ''}>
        Email me a code
      </Button>
      {onCancel && (
        <Button variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </form>
  );
}
