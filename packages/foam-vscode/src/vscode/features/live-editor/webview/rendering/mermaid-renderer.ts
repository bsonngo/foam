import mermaid from 'mermaid';
import type { MermaidRenderer } from './mermaid';

let initializedTheme: 'dark' | 'default' | null = null;
let renderQueue: Promise<void> = Promise.resolve();

export const MERMAID_SECURITY_CONFIG = {
  startOnLoad: false,
  securityLevel: 'strict' as const,
  htmlLabels: false,
  suppressErrorRendering: true,
  maxTextSize: 16384,
  maxEdges: 500,
  secure: [
    'secure',
    'securityLevel',
    'startOnLoad',
    'maxTextSize',
    'suppressErrorRendering',
    'maxEdges',
    'htmlLabels',
    'themeCSS',
    'fontFamily',
    'altFontFamily',
  ],
};

function cancelled(): DOMException {
  return new DOMException('The Mermaid render was cancelled.', 'AbortError');
}

function createRenderHost(): HTMLDivElement {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.position = 'absolute';
  host.style.left = '-100000px';
  host.style.top = '0';
  host.style.inlineSize = '100%';
  host.style.visibility = 'hidden';
  host.style.pointerEvents = 'none';
  (document.body ?? document.documentElement).append(host);
  return host;
}

function enqueueRender<T>(job: () => Promise<T>): Promise<T> {
  const result = renderQueue.then(job, job);
  renderQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export const defaultMermaidRenderer: MermaidRenderer = async (
  id,
  code,
  isDark,
  signal
) => {
  return enqueueRender(async () => {
    if (signal?.aborted) throw cancelled();
    const theme = isDark ? 'dark' : 'default';
    if (initializedTheme !== theme) {
      mermaid.initialize({
        ...MERMAID_SECURITY_CONFIG,
        theme,
      });
      initializedTheme = theme;
    }

    const host = createRenderHost();
    try {
      const result = await mermaid.render(id, code, host);
      return { svg: result.svg };
    } finally {
      host.remove();
    }
  });
};
