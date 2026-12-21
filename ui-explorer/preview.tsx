/// <reference types="vite/client" />

import { Component, Suspense, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { initializeFixtureStorage, isolateBrowserEffects, loadFixtureProviders } from './adapters';
import { configureHarness, fixtureOptions, mockPreviewFetch } from './fixture-data';
import '@/index.css';

declare global {
  interface Window {
    __UI_EXPLORER_READY__?: boolean;
    __UI_EXPLORER_ERROR__?: string;
  }
}

function recordFailure(error: unknown) {
  window.__UI_EXPLORER_READY__ = false;
  window.__UI_EXPLORER_ERROR__ = error instanceof Error ? error.message : String(error);
}

function Failure({ error }: { error: Error }) {
  recordFailure(error);
  return (
    <section className="preview-error" role="alert">
      <h1>Fixture failed</h1>
      <p>{error.message}</p>
    </section>
  );
}

class PreviewBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    return this.state.error ? <Failure error={this.state.error} /> : this.props.children;
  }
}

async function mount() {
  const host = document.getElementById('app')!;
  host.id = 'root';
  const root = createRoot(host);
  window.__UI_EXPLORER_READY__ = false;
  window.addEventListener('error', (event) => recordFailure(event.error ?? event.message));
  window.addEventListener('unhandledrejection', (event) => recordFailure(event.reason));
  const params = new URLSearchParams(location.search);
  const scenario = params.get('scenario');
  const name = params.get('name') ?? '';
  const options = fixtureOptions(params);

  try {
    configureHarness(options);
    window.fetch = mockPreviewFetch(options);
    isolateBrowserEffects();
    await initializeFixtureStorage(options);
    const [{ componentFixtures, FixtureScreen }, { scenarios }, FixtureProviders] = await Promise.all([
      import('./fixtures'),
      import('./catalog.mjs'),
      loadFixtureProviders(options),
    ]);
    const screen = scenarios.find((entry: { id: string; route: string }) => entry.id === scenario);
    if ((scenario && !screen) || (!scenario && !Object.prototype.hasOwnProperty.call(componentFixtures, name))) {
      throw new Error('Unknown fixture.');
    }
    const Fixture: ComponentType | undefined = scenario ? undefined : componentFixtures[name];
    root.render(
      <PreviewBoundary>
        <Suspense fallback={<p className="preview-load" role="status">Loading fixture…</p>}>
          <FixtureProviders route={screen?.route ?? '/'}>
            <header className="preview-header">
              {scenario ? 'Screen preview · fictional data' : 'Component fixture · fictional data'}
            </header>
            {scenario ? <FixtureScreen scenario={scenario} /> : Fixture && <Fixture />}
          </FixtureProviders>
        </Suspense>
      </PreviewBoundary>,
    );
  } catch (error) {
    root.render(<Failure error={error instanceof Error ? error : new Error(String(error))} />);
  }
}

void mount();
