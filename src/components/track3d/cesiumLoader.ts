// Loads CesiumJS for 3D Track Analysis (docs/track-3d-analysis.md) once per page, on first use: the prebuilt runtime
// scripts/copyCesium.mjs puts in public/cesium/<version>/, by a script tag rather than an import, so Next.js never
// bundles CesiumJS and no page loads it until a 3D view opens. Types come from the cesium package (type imports only).

export type CesiumModule = typeof import('cesium');

declare global {
  interface Window {
    Cesium?: CesiumModule;
    CESIUM_BASE_URL?: string;
  }
}

let loading: Promise<CesiumModule> | null = null;

function addScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.appendChild(script);
  });
}

function addStylesheet(href: string) {
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

export function loadCesium(): Promise<CesiumModule> {
  if (window.Cesium) return Promise.resolve(window.Cesium);
  loading ??= (async () => {
    const res = await fetch('/cesium/version.json');
    if (!res.ok) throw new Error('CesiumJS is not installed (scripts/copyCesium.mjs)');
    const { version } = (await res.json()) as { version: string };
    const base = `/cesium/${encodeURIComponent(version)}/`;
    // Where CesiumJS finds its workers and assets; must be set before it loads
    window.CESIUM_BASE_URL = base;
    addStylesheet(`${base}Widgets/widgets.css`);
    await addScript(`${base}Cesium.js`);
    if (!window.Cesium) throw new Error('CesiumJS did not start');
    return window.Cesium;
  })().catch((error) => {
    loading = null;
    throw error;
  });
  return loading;
}

// Whether this browser can draw WebGL at all (checked before CesiumJS is loaded)
export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') ?? canvas.getContext('webgl'));
  } catch {
    return false;
  }
}
