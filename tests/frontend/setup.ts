// ---------------------------------------------------------------------------
// Front-end test environment.
//
// Registers a DOM (happy-dom) on globalThis so React components can be
// rendered and interacted with under `node --test`.
//
// Import this file FIRST in every front-end test file:
//
//   import './setup.ts';
//   import { render } from '@testing-library/react';
//
// ES module evaluation follows the order of the import declarations, so the
// DOM globals are in place before any component module is evaluated.
//
// happy-dom is used rather than jsdom because it is markedly faster and has
// a smaller dependency tree, and this suite only needs the DOM APIs React
// touches.
// ---------------------------------------------------------------------------

import { GlobalRegistrator } from '@happy-dom/global-registrator';

if (typeof globalThis.document === 'undefined') {
  GlobalRegistrator.register({
    url: 'http://localhost:3000/',
    width: 1280,
    height: 900,
  });
}

// React 19 checks this flag to decide whether it is running inside a test
// renderer. Without it, act() warnings are noisy and some state updates are
// not flushed synchronously.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// ---------------------------------------------------------------------------
// Network
//
// The component tree fetches from the API on mount and there is no server in
// the test environment, so every request is intercepted. By default an
// unmatched API call answers 503, which is the "backend not configured"
// state the UI already handles. Tests override this with `stubFetch`.
// ---------------------------------------------------------------------------

type FetchHandler = (
  url: string,
  init?: RequestInit
) => Response | Promise<Response> | undefined;

const fetchHandlers: FetchHandler[] = [];

const realFetch = globalThis.fetch;

/**
 * Register a handler for API requests. The most recently registered handler
 * that returns a response wins; handlers that return undefined fall through
 * to the next one, and finally to the default 503.
 */
export function stubFetch(handler: FetchHandler): () => void {
  fetchHandlers.push(handler);
  return () => {
    const index = fetchHandlers.lastIndexOf(handler);
    if (index >= 0) fetchHandlers.splice(index, 1);
  };
}

/** Remove every registered handler. */
export function resetFetchStubs(): void {
  fetchHandlers.length = 0;
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : String(input);
  if (url.startsWith('/api/')) {
    for (let i = fetchHandlers.length - 1; i >= 0; i--) {
      const result = await fetchHandlers[i](url, init);
      if (result) return result;
    }
    return new Response(JSON.stringify({ error: 'not stubbed' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  }
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

// ---------------------------------------------------------------------------
// Console
//
// Silence the React "not wrapped in act" noise that interactive tests
// produce, but let everything else through so real warnings stay visible.
// ---------------------------------------------------------------------------

const originalError = console.error;
console.error = (...args: unknown[]) => {
  const first = args[0];
  if (
    typeof first === 'string' &&
    (first.includes('not wrapped in act') ||
      first.includes('Warning: An update to') ||
      first.includes('ReactDOMTestUtils'))
  ) {
    return;
  }
  originalError(...args);
};

export {};
