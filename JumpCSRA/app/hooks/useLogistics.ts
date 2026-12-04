import { useEffect, useState } from 'react';
import { defaultLogistics, type Logistics } from '../utils/logistics';

export function useLogistics() {
  const [settings, setSettings] = useState<Logistics>(defaultLogistics);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const response = await fetch('/api/logistics', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('Logistics settings could not be loaded');
        const data = await response.json();
        if (controller.signal.aborted) return;
        setSettings(data);
        setStatus('ready');
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }

    void load();
    window.addEventListener('focus', load);
    return () => {
      request?.abort();
      window.removeEventListener('focus', load);
    };
  }, []);

  return { settings, status };
}

