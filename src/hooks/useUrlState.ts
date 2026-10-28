import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * Drop-in replacement for `useState` for a list page's search/filter
 * value, backed by a URL query param instead of component memory.
 *
 * The problem it solves: React Router unmounts a list page the moment you
 * open a detail record from it, so a plain `useState` search box or
 * filter is gone when you come back - reception was retyping the patient
 * search on every single return trip. A URL-backed value survives that
 * round trip (browser back, a detail page's back button, refresh, a
 * shared link) for free, because the list's history entry carries it.
 *
 * Writes use `replace`, not `push`: typing in a search box must not stack
 * one history entry per keystroke, or the browser Back button would step
 * back through every character before ever leaving the page.
 *
 * Only for serialisable scalar filters. Pagination cursors (Firestore
 * document snapshots) can't live in a URL, so the page number is
 * deliberately left as plain state and resets to 1 on return - losing
 * "page 3" is acceptable; losing the search term was the actual complaint.
 */
// `NoInfer` keeps T from being inferred as the default value's *literal*
// type - without it, useUrlState("q", "") infers T = "" and the setter
// then rejects every real string. T falls back to `string` unless the
// caller narrows it explicitly (e.g. useUrlState<"asc" | "desc">(...)).
export function useUrlState<T extends string = string>(
  key: string,
  defaultValue: NoInfer<T>,
): [T, (next: T) => void] {
  const [searchParams, setSearchParams] = useSearchParams();
  const value = (searchParams.get(key) as T | null) ?? defaultValue;

  const setValue = useCallback(
    (next: T) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);

          // Keep URLs clean: a filter at its default is the same as absent.
          if (next === defaultValue || next === "") params.delete(key);
          else params.set(key, next);

          return params;
        },
        { replace: true },
      );
    },
    [key, defaultValue, setSearchParams],
  );

  return [value, setValue];
}
