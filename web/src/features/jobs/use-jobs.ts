import { useEffect, useState } from "react";
export function useJobs<T>(path: string) {
  const [state, setState] = useState<{
    path: string;
    value?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    fetch("/api/v1/jobs/" + path, { signal: abort.signal })
      .then(async (response) => {
        const value = await response.json();
        if (!response.ok) throw new Error(value.error || "Request failed");
        if (!abort.signal.aborted) setState({ path, value });
      })
      .catch((err) => {
        if (!abort.signal.aborted) setState({ path, error: err.message });
      });
    return () => abort.abort();
  }, [path]);
  return state?.path === path ? state : undefined;
}
