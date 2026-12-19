import { beforeEach, describe, expect, test, vi } from 'vitest';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaidMock }));

import { defaultMermaidRenderer } from './mermaid-renderer';

interface TestHost {
  removed: boolean;
  style: Record<string, string>;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

function installDocument(): TestHost[] {
  const hosts: TestHost[] = [];
  const body = {
    append(host: TestHost) {
      hosts.push(host);
    },
  };
  vi.stubGlobal('document', {
    body,
    createElement() {
      const host: TestHost = {
        removed: false,
        style: {},
        setAttribute: () => {},
        remove() {
          this.removed = true;
        },
      };
      return host;
    },
  });
  return hosts;
}

describe('default Mermaid renderer', () => {
  beforeEach(() => {
    mermaidMock.initialize.mockReset();
    mermaidMock.render.mockReset();
    mermaidMock.render.mockResolvedValue({ svg: '<svg />' });
    vi.unstubAllGlobals();
  });

  test('uses locked security limits and an offscreen render host', async () => {
    const hosts = installDocument();

    await defaultMermaidRenderer('diagram-1', 'flowchart TD\nA-->B', false);

    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        securityLevel: 'strict',
        htmlLabels: false,
        startOnLoad: false,
        suppressErrorRendering: true,
        maxTextSize: 16384,
        maxEdges: 500,
        secure: expect.arrayContaining(['htmlLabels', 'themeCSS']),
      })
    );
    expect(mermaidMock.render).toHaveBeenCalledWith(
      'diagram-1',
      'flowchart TD\nA-->B',
      expect.anything()
    );
    expect(hosts).toHaveLength(1);
    expect(hosts[0].removed).toBe(true);
  });

  test('serializes initialization and rendering and recovers after failure', async () => {
    const hosts = installDocument();
    let releaseFirst!: (value: { svg: string }) => void;
    mermaidMock.render
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            releaseFirst = resolve;
          })
      )
      .mockRejectedValueOnce(new Error('first render failed'))
      .mockResolvedValueOnce({ svg: '<svg />' });

    const first = defaultMermaidRenderer(
      'diagram-1',
      'flowchart TD\nA-->B',
      false
    );
    const second = defaultMermaidRenderer(
      'diagram-2',
      'flowchart TD\nA-->B',
      true
    );
    await Promise.resolve();
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);

    releaseFirst({ svg: '<svg />' });
    await first;
    await expect(second).rejects.toThrow('first render failed');

    await defaultMermaidRenderer('diagram-3', 'flowchart TD\nA-->B', false);
    expect(mermaidMock.render).toHaveBeenCalledTimes(3);
    expect(hosts.every(host => host.removed)).toBe(true);
  });

  test('skips a cancelled queued render while leaving the active render intact', async () => {
    installDocument();
    let releaseActive!: (value: { svg: string }) => void;
    mermaidMock.render.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          releaseActive = resolve;
        })
    );
    const render = defaultMermaidRenderer as unknown as (
      id: string,
      code: string,
      dark: boolean,
      signal: AbortSignal
    ) => Promise<{ svg: string }>;
    const activeController = new AbortController();
    const queuedController = new AbortController();

    const active = render(
      'active',
      'flowchart TD\nA-->B',
      false,
      activeController.signal
    );
    const queued = render(
      'queued-stale',
      'flowchart TD\nA-->C',
      false,
      queuedController.signal
    );
    await Promise.resolve();
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);

    activeController.abort();
    queuedController.abort();
    releaseActive({ svg: '<svg id="active" />' });

    await expect(active).resolves.toEqual({ svg: '<svg id="active" />' });
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
    expect(mermaidMock.render).toHaveBeenCalledTimes(1);
  });
});
