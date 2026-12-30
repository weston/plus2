'use client';

import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';

type Loaded<T> = { key: string; value?: T; failed?: boolean };

// Each independently retryable section owns one request. Hide previous data
// immediately on a key change, including navigation between two profiles.
export function useResource<T>(key: string | null, request: () => Promise<T>) {
  const load = useRef(request);
  load.current = request;
  const [state, setState] = useState<Loaded<T>>();
  const [revision, setRevision] = useState(0);
  const version = key && key + ':' + revision;
  useEffect(() => {
    if (!version) return;
    let active = true;
    load.current().then(value => {
      if (active) setState({ key: version, value });
    }).catch(() => {
      if (active) setState({ key: version, failed: true });
    });
    return () => { active = false; };
  }, [version]);
  const result = state?.key === version ? state : undefined;
  return {
    data: result?.value,
    loading: !!version && !result,
    failed: !!result?.failed,
    retry: () => setRevision(r => r + 1),
  };
}

export function SectionError({ label, retry }: { label: string; retry: () => void }) {
  return <div role="alert" className="row section-error">
    <span>Couldn’t load {label}.</span>
    <button className="text-link" onClick={retry}><RotateCcw size={14} /> Try again</button>
  </div>;
}

