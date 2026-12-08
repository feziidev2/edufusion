"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/**
 * Selected-campus context (PRD module 38: "Campus switch filters all screens").
 *
 * The choice lives in localStorage so it survives reloads, and is mirrored to a
 * cookie so API routes can read the same value without a round trip. It is read
 * through useSyncExternalStore rather than effect-driven state: localStorage is
 * an external store, and this avoids a cascading render on every mount.
 *
 * Default is "" = "All Campuses", so no data is silently hidden until the user
 * explicitly narrows the view.
 */
const STORAGE_KEY = "ef_campus";
const EVENT_NAME = "ef-campus-change";
/** Fired when the registry itself changes (create/update/archive). */
const LIST_EVENT_NAME = "ef-campus-list-change";
export const ALL_CAMPUSES = "";

/** Campus name currently selected, or "" meaning "all campuses". */
export function getCampus(): string {
  if (typeof window === "undefined") return ALL_CAMPUSES;
  return window.localStorage.getItem(STORAGE_KEY) ?? ALL_CAMPUSES;
}

export function setCampus(name: string) {
  if (typeof window === "undefined") return;
  if (name) window.localStorage.setItem(STORAGE_KEY, name);
  else window.localStorage.removeItem(STORAGE_KEY);
  // Mirror for server-side consumers; 1 year, same-site.
  document.cookie = `${STORAGE_KEY}=${encodeURIComponent(name)}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: name }));
}

/**
 * Tell every mounted switcher to re-read the registry. Call this after a
 * campus is created, renamed or archived so the topbar list stays current
 * without a full page reload.
 */
export function notifyCampusListChanged() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(LIST_EVENT_NAME));
}

function subscribeToCampus(onChange: () => void) {
  window.addEventListener(EVENT_NAME, onChange);
  // "storage" fires in *other* tabs, keeping them in sync for free.
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT_NAME, onChange);
    window.removeEventListener("storage", onChange);
  };
}

const readServerCampus = () => ALL_CAMPUSES;

/**
 * Subscribe to just the selected campus name — no network work.
 *
 * Use this when a component only needs to react to a campus change (for
 * example keying a view so it re-reads its data). Anything that also needs the
 * list of campuses should use useCampus() instead.
 */
export function useCampusValue() {
  return useSyncExternalStore(subscribeToCampus, getCampus, readServerCampus);
}

/** Subscribe to the selected campus plus the active-campus list. */
export function useCampus() {
  const campus = useCampusValue();

  const [campuses, setCampuses] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const load = () =>
      fetch("/api/campuses")
        .then((res) => (res.ok ? res.json() : Promise.reject(new Error("Campuses could not be loaded."))))
        .then(({ campuses: names }: { campuses: string[] }) => {
          if (!active) return;
          setCampuses(names);
          // Drop a stored campus that has since been archived.
          const current = getCampus();
          if (current && !names.includes(current)) setCampus(ALL_CAMPUSES);
        })
        .catch(() => {
          // Switcher degrades to a static list; screens fall back to "all".
        })
        .finally(() => {
          if (active) setLoading(false);
        });

    load();
    // Re-read whenever the registry changes so a newly added campus is
    // selectable immediately rather than after a reload.
    window.addEventListener(LIST_EVENT_NAME, load);

    return () => {
      active = false;
      window.removeEventListener(LIST_EVENT_NAME, load);
    };
  }, []);

  const select = useCallback((name: string) => setCampus(name), []);

  return { campus, campuses, loading, select };
}
