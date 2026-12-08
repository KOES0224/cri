"use client";

import { useCallback, useSyncExternalStore } from "react";
import { KOREA_TIME_ZONE, isSupportedTimeZone } from "@/lib/time-zones";

/**
 * A viewer's chosen time zone for interview times, kept in this browser under a key per audience: admissions' choice
 * on the Interviews page (sessionStorage: it lasts until the tab is closed, so a later visit starts in Korea time
 * again), the applicant's on /interview (localStorage). The server renders Korea time; right after hydration the
 * browser switches to the stored choice or, for "device", to the device's own zone (useSyncExternalStore's server
 * snapshot), so the markup never mismatches. Every component using one key shares the value. When storage is blocked
 * (private mode), the choice lasts until the page reloads.
 *
 * The "Interview times" dialog keeps no choice: it opens in Korea time every time (see OfferTimesDialog).
 */

export type ZonePreference = { key: string; storage: "local" | "session" };

/** Admissions' zone on /dashboard/interviews, for the browser tab's session only. */
export const ADMIN_INTERVIEW_ZONE: ZonePreference = { key: "cri-admin-interview-tz", storage: "session" };
/** The applicant's zone on /interview, remembered in this browser. */
export const APPLICANT_INTERVIEW_ZONE: ZonePreference = { key: "cri-interview-tz", storage: "local" };

const chosen = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  // Another tab changed a remembered choice: read it from storage again.
  const onStorage = (event: StorageEvent) => { if (event.key) chosen.delete(event.key); listener(); };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

function storageOf(preference: ZonePreference): Storage {
  return preference.storage === "session" ? window.sessionStorage : window.localStorage;
}

function storedZone(preference: ZonePreference): string | null {
  const own = chosen.get(preference.key);
  if (own) return own;
  try {
    const value = storageOf(preference).getItem(preference.key);
    return isSupportedTimeZone(value) ? value : null;
  } catch { return null; }
}

let device: string | null | undefined;

/** The device's own zone (Intl), or null when the browser gives none this runtime knows. */
export function deviceTimeZone(): string | null {
  if (device === undefined) {
    try {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      device = isSupportedTimeZone(zone) ? zone : null;
    } catch { device = null; }
  }
  return device;
}

const serverZone = () => KOREA_TIME_ZONE;
const serverDevice = () => null;
const unchanging = () => () => {};

/** The device's own zone in a component (null on the server and during hydration). */
export function useDeviceTimeZone(): string | null {
  return useSyncExternalStore(unchanging, deviceTimeZone, serverDevice);
}

/**
 * `zone`: the choice stored for `preference`, else Korea time ("korea") or the device's zone ("device"); Korea time on
 * the server and during hydration. `device`: the device's zone (null on the server). `setZone` stores a new choice.
 */
export function useTimeZonePreference(preference: ZonePreference, fallback: "korea" | "device"): { zone: string; device: string | null; setZone: (zone: string) => void } {
  const zone = useSyncExternalStore(
    subscribe,
    () => storedZone(preference) ?? (fallback === "device" ? deviceTimeZone() : null) ?? KOREA_TIME_ZONE,
    serverZone,
  );
  const own = useDeviceTimeZone();
  const { key } = preference;
  const kind = preference.storage;
  const setZone = useCallback((next: string) => {
    if (!isSupportedTimeZone(next)) return;
    chosen.set(key, next);
    try { storageOf({ key, storage: kind }).setItem(key, next); } catch {}
    for (const listener of Array.from(listeners)) listener();
  }, [key, kind]);
  return { zone, device: own, setZone };
}
