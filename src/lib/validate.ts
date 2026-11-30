/** Server-side input checks for the admin. Messages are shown to the owner as-is. */
export class InputError extends Error {}

export const fail = (msg: string): never => {
  throw new InputError(msg);
};

export function int(v: unknown, label: string, min: number, max: number): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return n as number;
}

export function text(v: unknown, label: string, min: number, max: number): string {
  if (typeof v !== 'string') fail(`${label} is missing.`);
  const t = (v as string).replace(/\r\n?/g, '\n').trim();
  if (t.length < min) fail(min === 1 ? `Please enter a ${label.toLowerCase()}.` : `${label} must be at least ${min} characters.`);
  if (t.length > max) fail(`${label} is too long (${max} characters max).`);
  return t;
}

export function bool(v: unknown, label: string): boolean {
  if (typeof v !== 'boolean') fail(`${label} must be on or off.`);
  return v as boolean;
}

export function email(v: unknown, label: string): string {
  const t = text(v, label, 1, 200);
  if (!/^[^\s@<>()",;]+@[^\s@<>()",;]+\.[A-Za-z]{2,}$/.test(t)) fail(`${label} doesn't look like an email address.`);
  return t;
}
