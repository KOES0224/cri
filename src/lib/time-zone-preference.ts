"use client";

import { useCallback, useSyncExternalStore } from "react";
import { KOREA_TIME_ZONE, isSupportedTimeZone } from "@/lib/time-zones";

/**
 * A viewer's chosen time zone for interview times, kept in this browser (localStorage) under a key per audience:
 * admissions' choice on the Interviews page and in the "Interview times" dialog, the applicant's on /interview.
 * The server renders Korea time; right after hydration the browser switches to the stored choice or, for "device",
 * to the device's own zone (useSyncExternalStore's server snapshot), so the markup never mismatches. Every component
 * using one key shares the value. When storage is blocked (private mode), the choice lasts until the page reloads.
 */

/** Admissions' zone on /dashboard/interviews and in the "Interview times" dialog. */
export const ADMIN_INTERVIEW_ZONE_KEY = "cri-admin-interview-tz";
/** The applicant's zone on /interview. */
export const APPLICANT_INTERVIEW_ZONE_KEY = "cri-interview-tz";

const chosen = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  // Another tab changed a choice: read it from storage again.
  const onStorage = (event: StorageEvent) => { if (event.key) chosen.delete(event.key); listener(); };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(listener); window.removeEventListener("storage", onStorage); };
}

function storedZone(key: string): string | null {
  const own = chosen.get(key);
  if (own) return own;
  try {
    const value = window.localStorage.getItem(key);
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

/**
 * `zone`: the choice stored under `key`, else Korea time ("korea") or the device's zone ("device"); Korea time on the
 * server and during hydration. `device`: the device's zone (null on the server). `setZone` stores a new choice.
 */
export function useTimeZonePreference(key: string, fallback: "korea" | "device"): { zone: string; device: string | null; setZone: (zone: string) => void } {
  const zone = useSyncExternalStore(
    subscribe,
    () => storedZone(key) ?? (fallback === "device" ? deviceTimeZone() : null) ?? KOREA_TIME_ZONE,
    serverZone,
  );
  const own = useSyncExternalStore(subscribe, deviceTimeZone, serverDevice);
  const setZone = useCallback((next: string) => {
    if (!isSupportedTimeZone(next)) return;
    chosen.set(key, next);
    try { window.localStorage.setItem(key, next); } catch {}
    for (const listener of Array.from(listeners)) listener();
  }, [key]);
  return { zone, device: own, setZone };
}
