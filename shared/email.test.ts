import { describe, expect, it } from 'vitest';
import { EMAIL_MAX, normalizeEmail } from './email';

describe('normalizeEmail', () => {
  it('trims and lower-cases', () => {
    expect(normalizeEmail('  Asha.Rao@Example.COM ')).toBe('asha.rao@example.com');
  });

  it('accepts plus addressing and subdomains', () => {
    expect(normalizeEmail('asha+trips@mail.example.co.in')).toBe('asha+trips@mail.example.co.in');
  });

  it.each([
    ['empty', ''],
    ['no @', 'asha.example.com'],
    ['nothing before @', '@example.com'],
    ['no dot in domain', 'asha@localhost'],
    ['two @', 'asha@rao@example.com'],
    ['space inside', 'asha rao@example.com'],
    ['empty domain label', 'asha@example..com'],
    ['trailing dot', 'asha@example.com.'],
  ])('rejects %s', (_label, value) => {
    expect(normalizeEmail(value)).toBeNull();
  });

  it('rejects non-strings', () => {
    expect(normalizeEmail(undefined)).toBeNull();
    expect(normalizeEmail(42)).toBeNull();
  });

  it('rejects addresses longer than the standard allows', () => {
    const local = 'a'.repeat(64);
    const domain = `${'b'.repeat(EMAIL_MAX - local.length - 5)}.com`;
    expect(normalizeEmail(`${local}@${domain}`)).toBe(`${local}@${domain}`);
    expect(normalizeEmail(`${local}a@${domain}`)).toBeNull();
  });
});
