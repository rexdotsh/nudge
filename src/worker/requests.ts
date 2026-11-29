import { isPushServiceEndpoint } from 'declarative-web-push/server';
import {
  MAX_CHANGES,
  PLATFORMS,
  THEMES,
  type AgentReminder,
  type ApiError,
  type BirthdaysChoice,
  type Change,
  type DeviceInput,
  type DeviceRoute,
  type DeviceRoutes,
  type FollowUpChoice,
  type PublicRoute,
  type PublicRoutes,
  type PushKeys,
  type SyncRequest,
  type ThemeChoice,
  type ZoneChoice,
} from '../shared/api';
import { BASE64URL } from '../shared/encoding';
import { parseFollowUpSetting, parseOp } from '../shared/input';
import { isTimeZone } from '../shared/time';
import { isUlid } from '../shared/ulid';
import { isInteger, isRecord, isText } from '../shared/validate';

export type Handlers<R extends { [K in keyof R]: { request: unknown; response: unknown } }, Context> = {
  [K in keyof R]: (request: R[K]['request'], context: Context) => R[K]['response'] | Promise<R[K]['response']>;
};

export class ApiFailure extends Error {
  constructor(
    readonly code: Exclude<ApiError, 'conflict'>,
    message: string = code,
  ) {
    super(message);
  }
}

export class Conflict extends Error {
  constructor(
    message: string,
    readonly current: AgentReminder,
  ) {
    super(message);
  }
}

export function invalid(message?: string): never {
  throw new ApiFailure('bad_request', message);
}

export function record(value: unknown, message?: string): Record<string, unknown> {
  return isRecord(value) ? value : invalid(message);
}

function isLocale(value: unknown): value is string {
  if (!isText(value, 35, 2)) return false;
  try {
    return Intl.getCanonicalLocales(value).length === 1;
  } catch {
    return false;
  }
}

function base64urlLength(value: unknown, bytes: number): value is string {
  if (!isText(value, 200, 1)) return false;
  try {
    return Uint8Array.fromBase64(value, BASE64URL).length === bytes;
  } catch {
    return false;
  }
}

const isZone = (value: unknown): value is string => isText(value, 64) && isTimeZone(value);

function deviceInput(value: unknown): DeviceInput {
  const { key, label, platform, zone, locale } = record(value);
  const known = PLATFORMS.find((candidate) => candidate === platform);
  if (!isText(key, 64, 22) || !/^[\w-]+$/.test(key)) invalid();
  if (!isText(label, 60, 1) || !known || !isZone(zone) || !isLocale(locale)) invalid();
  return { key, label: label.trim(), platform: known, zone, locale };
}

function enrollment(value: unknown): { code: string; device: DeviceInput } {
  const body = record(value);
  if (!isText(body.code, 64, 1)) invalid();
  return { code: body.code.trim().toUpperCase(), device: deviceInput(body.device) };
}

function pushKeys(value: unknown): PushKeys | null {
  if (value === null) return null;
  const { endpoint, p256dh, auth } = record(value);
  if (!isText(endpoint, 2000) || !isPushServiceEndpoint(endpoint) || !base64urlLength(p256dh, 65)) invalid();
  if (!base64urlLength(auth, 16)) invalid();
  return { endpoint, p256dh, auth };
}

function change(value: unknown): Change {
  const { opId, op, at } = record(value);
  if (!isUlid(opId) || !isInteger(at, 0, Number.MAX_SAFE_INTEGER)) invalid();
  return { opId, op: parseOp(op) ?? invalid(), at };
}

function themeChoice(value: unknown): ThemeChoice | null {
  // Service workers installed before themes existed leave it out, and their notification actions must still land.
  if (value === undefined || value === null) return null;
  const { id, theme, at } = record(value);
  const known = THEMES.find((candidate) => candidate === theme);
  if (!isUlid(id) || !known || !isInteger(at, 0, Number.MAX_SAFE_INTEGER)) invalid();
  return { id, theme: known, at };
}

function zoneChoice(value: unknown): ZoneChoice | null {
  // Bundles from before zones could be fixed leave it out.
  if (value === undefined || value === null) return null;
  const { id, zone, at } = record(value);
  if (!isUlid(id) || !(zone === null || isZone(zone)) || !isInteger(at, 0, Number.MAX_SAFE_INTEGER)) invalid();
  return { id, zone, at };
}

function followUpChoice(value: unknown): FollowUpChoice | null {
  // Bundles from before follow-ups leave it out.
  if (value === undefined || value === null) return null;
  const { id, followUp, at } = record(value);
  const known = parseFollowUpSetting(followUp);
  if (!isUlid(id) || known === null || !isInteger(at, 0, Number.MAX_SAFE_INTEGER)) invalid();
  return { id, followUp: known, at };
}

function birthdaysChoice(value: unknown): BirthdaysChoice | null {
  // Bundles from before birthdays leave it out.
  if (value === undefined || value === null) return null;
  const { id, birthdays, at } = record(value);
  if (!isUlid(id) || typeof birthdays !== 'boolean' || !isInteger(at, 0, Number.MAX_SAFE_INTEGER)) invalid();
  return { id, birthdays, at };
}

function syncRequest(value: unknown): SyncRequest {
  const {
    since,
    zone,
    changes,
    theme,
    zoneChoice: zoned,
    followUpChoice: followUp,
    birthdaysChoice: birthdays,
    birthdaysSince,
  } = record(value);
  if (!isInteger(since, 0, Number.MAX_SAFE_INTEGER) || !isZone(zone)) invalid();
  // Bundles from before birthdays leave it out.
  if (!(birthdaysSince === undefined || birthdaysSince === null || isInteger(birthdaysSince, 0, since))) invalid();
  if (!Array.isArray(changes) || changes.length > MAX_CHANGES) invalid();
  return {
    since,
    zone,
    changes: changes.map(change),
    theme: themeChoice(theme),
    zoneChoice: zoneChoice(zoned),
    followUpChoice: followUpChoice(followUp),
    birthdaysChoice: birthdaysChoice(birthdays),
    birthdaysSince: birthdaysSince ?? null,
  };
}

export const PUBLIC_REQUESTS: { [R in PublicRoute]: (body: unknown) => PublicRoutes[R]['request'] } = {
  setup: enrollment,
  join: enrollment,
};

export const DEVICE_REQUESTS: { [R in DeviceRoute]: (body: unknown) => DeviceRoutes[R]['request'] } = {
  pair: () => null,
  subscribe: pushKeys,
  health: () => null,
  revoke: (body) => {
    const { id } = record(body);
    return isUlid(id) ? { id } : invalid();
  },
  test: (body) => {
    const { id, delay } = record(body);
    return isUlid(id) && isInteger(delay, 0, 3600) ? { id, delay } : invalid();
  },
  receipt: (body) => {
    const { fire } = record(body);
    return isText(fire, 80, 1) ? { fire } : invalid();
  },
  sync: syncRequest,
  agent: (body) => {
    const { id, name } = record(body);
    return isUlid(id) && isText(name, 40) && name.trim() !== '' ? { id, name: name.trim() } : invalid();
  },
};
