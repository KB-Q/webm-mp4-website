import { createEngine, convert, type LoadedEngine, type ConversionError } from '../engine/convert';
import { DEFAULT_OPTIONS, type ConvertOptions, type ResolutionScale } from '../engine/args';
import { createLimiter, FREE_LIMIT } from '../limiter/limiter';
import { preEstimateSeconds, liveEtaSeconds, buildReferenceTable } from '../estimator/model';
import { formatBytes, formatDuration } from './format';
import { loadTheme, applyTheme, nextTheme, type Theme } from './theme';

const ADSENSE_CLIENT = import.meta.env.VITE_ADSENSE_CLIENT as string | undefined;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  for (const c of children) node.append(c instanceof Node ? c : document.createTextNode(c));
  return node;
}

/** Builds an inline SVG icon from raw inner markup (paths etc.). */
function icon(inner: string, viewBox = '0 0 24 24'): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = inner;
  return svg;
}

const ICONS = {
  logo: '<path d="m22 8-6 4 6 4V8Z"/><rect x="2" y="6" width="14" height="12" rx="2"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
};

function cores(): number {
  return navigator.hardwareConcurrency || 4;
}

function readAdvancedOptions(root: HTMLElement): ConvertOptions {
  const val = (sel: string) => (root.querySelector(sel) as HTMLSelectElement | HTMLInputElement | null)?.value;
  const crf = Number(val('#opt-crf') ?? DEFAULT_OPTIONS.crf);
  const preset = String(val('#opt-preset') ?? DEFAULT_OPTIONS.preset);
  const resolutionScale = (val('#opt-res') ?? 'keep') as ResolutionScale;
  const fpsRaw = val('#opt-fps') ?? 'keep';
  const audioRaw = val('#opt-audio') ?? '128';
  return {
    crf: Number.isFinite(crf) ? crf : DEFAULT_OPTIONS.crf,
    preset,
    resolutionScale,
    fps: fpsRaw === 'keep' ? 'keep' : Number(fpsRaw),
    audio: audioRaw === 'strip' ? 'strip' : Number(audioRaw),
  };
}

export function mountApp(root: HTMLElement): void {
  const limiter = createLimiter(safeLocalStorage());
  let theme: Theme = loadTheme();
  applyTheme(theme);

  let selectedFile: File | null = null;
  let engine: LoadedEngine | null = null;
  let converting = false;

  // ---- Elements ----
  const themeBtn = el('button', {
    className: 'icon-btn',
    id: 'theme-toggle',
    title: 'Toggle light / dark theme',
    ariaLabel: 'Toggle light / dark theme',
  });
  const setThemeIcon = () => themeBtn.replaceChildren(icon(theme === 'light' ? ICONS.moon : ICONS.sun));
  setThemeIcon();

  const fileInput = el('input', { type: 'file', accept: 'video/webm,.webm', id: 'file-input', hidden: true });
  const dropzone = el('div', { className: 'dropzone', id: 'dropzone', tabIndex: 0 }, [
    el('div', { className: 'dz-icon' }, [icon(ICONS.upload)]),
    el('div', { className: 'dz-title', textContent: 'Drop a .webm file here' }),
    el('div', { className: 'dz-sub', textContent: 'or click to browse — nothing leaves your device' }),
  ]);
  const fileInfo = el('p', { className: 'file-info', id: 'file-info' });
  const estimate = el('p', { className: 'muted estimate', id: 'estimate' });
  const convertBtn = el('button', { className: 'btn btn-block', id: 'convert-btn', disabled: true }, [
    icon(ICONS.bolt),
    el('span', { textContent: 'Convert to MP4' }),
  ]);
  const progressBar = el('span');
  const progress = el('div', { className: 'progress', hidden: true }, [progressBar]);
  const status = el('p', { className: 'muted status', id: 'status' });
  const errorBox = el('p', { className: 'error', id: 'error' });
  const result = el('div', { id: 'result' });
  const usage = el('p', { className: 'usage', id: 'usage' });

  const advanced = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Advanced options' }),
    el('div', { className: 'panel' }, [advancedPanel()]),
  ]);

  const refTable = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Expected conversion times' }),
    el('div', { className: 'panel' }, [referenceTableEl(cores())]),
  ]);

  // ---- Layout: left rail · content · right rail ----
  const wrap = el('div', { className: 'wrap' }, [
    el('div', { className: 'topbar' }, [
      el('div', { className: 'brand' }, [
        el('div', { className: 'logo' }, [icon(ICONS.logo)]),
        el('h1', { textContent: 'WebM → MP4' }),
      ]),
      themeBtn,
    ]),
    el('p', { className: 'tagline', textContent: 'Fast, private WebM→MP4 conversion that runs entirely in your browser.' }),
    adSlot('ad-top'),
    el('div', { className: 'card' }, [
      dropzone,
      fileInput,
      fileInfo,
      estimate,
      advanced,
      refTable,
      convertBtn,
      progress,
      status,
      errorBox,
      result,
    ]),
    usage,
    adSlot('ad-bottom'),
  ]);

  const shell = el('div', { className: 'shell' }, [
    railSlot('ad-rail-left'),
    wrap,
    railSlot('ad-rail-right'),
  ]);
  root.replaceChildren(shell);
  refreshUsage();

  // ---- Behavior ----
  themeBtn.addEventListener('click', () => {
    theme = nextTheme(theme);
    applyTheme(theme);
    setThemeIcon();
  });

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    const f = e.dataTransfer?.files?.[0];
    if (f) selectFile(f);
  });
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (f) selectFile(f);
  });
  convertBtn.addEventListener('click', () => void runConversion());

  function selectFile(file: File): void {
    selectedFile = file;
    errorBox.textContent = '';
    result.replaceChildren();
    const isWebm = /\.webm$/i.test(file.name) || file.type === 'video/webm';
    fileInfo.textContent = `${file.name} — ${formatBytes(file.size)}`;
    if (!isWebm) {
      fileInfo.textContent += ' (not a .webm — conversion may fail)';
    }
    const r = preEstimateSeconds(file.size, cores());
    estimate.textContent = `Estimated: ${formatDuration(r.minSec)}–${formatDuration(r.maxSec)} on your ${cores()}-core CPU`;
    convertBtn.disabled = false;
  }

  async function runConversion(): Promise<void> {
    if (!selectedFile || converting) return;
    converting = true;
    convertBtn.disabled = true;
    errorBox.textContent = '';
    result.replaceChildren();
    progress.hidden = false;
    progressBar.style.width = '0%';

    const startedAt = performance.now();
    try {
      status.textContent = 'Loading converter…';
      if (!engine) engine = await createEngine();
      if (engine.mode === 'st') {
        status.textContent = 'Running in compatibility mode (slower)…';
      } else {
        status.textContent = 'Converting…';
      }

      const opts = readAdvancedOptions(root);
      const blob = await convert(engine, selectedFile, opts, (fraction) => {
        progressBar.style.width = `${Math.round(fraction * 100)}%`;
        const elapsed = (performance.now() - startedAt) / 1000;
        const eta = liveEtaSeconds(fraction, elapsed);
        status.textContent = eta == null ? 'Converting…' : `Converting… ~${formatDuration(eta)} left`;
      });

      progressBar.style.width = '100%';
      status.textContent = 'Done!';
      showResult(blob, selectedFile.name);
      limiter.consume();
      refreshUsage();
    } catch (err) {
      const ce = err as ConversionError;
      errorBox.textContent =
        ce.kind === 'oom'
          ? 'This file was too large for your device’s memory. Try a smaller file or lower the resolution in Advanced options.'
          : `Conversion failed: ${ce.message}`;
      status.textContent = '';
    } finally {
      progress.hidden = true;
      converting = false;
      convertBtn.disabled = false;
    }
  }

  function showResult(blob: Blob, sourceName: string): void {
    const url = URL.createObjectURL(blob);
    const outName = sourceName.replace(/\.webm$/i, '') + '.mp4';
    const video = el('video', { className: 'preview', controls: true, src: url });
    (video as HTMLVideoElement).setAttribute('data-testid', 'preview');
    const download = el('a', { className: 'btn btn-secondary', href: url, download: outName }, [
      icon(ICONS.download),
      el('span', { textContent: 'Download MP4' }),
    ]);
    download.setAttribute('data-testid', 'download');
    result.replaceChildren(video, el('div', { className: 'result-actions' }, [download]));
  }

  function refreshUsage(): void {
    const left = limiter.remaining();
    if (limiter.isExhausted()) {
      usage.textContent = 'You’ve used your free conversions. Keep converting with ads — an ad-free option is coming soon.';
    } else {
      usage.textContent = `${left} of ${FREE_LIMIT} free conversions left.`;
    }
  }

  lazyLoadAds();
}

function advancedPanel(): HTMLElement {
  const select = (id: string, options: [string, string][], selected: string) =>
    el(
      'select',
      { id, className: 'control' },
      options.map(([v, label]) =>
        el('option', { value: v, textContent: label, selected: v === selected } as Partial<HTMLOptionElement>),
      ),
    );
  const field = (label: string, control: HTMLElement) =>
    el('label', { className: 'field' }, [el('span', { textContent: label }), control]);
  return el('div', { className: 'grid' }, [
    field('Quality (CRF)', el('input', { id: 'opt-crf', className: 'control', type: 'number', min: '0', max: '51', value: '23' })),
    field('Speed preset', select('opt-preset', [
      ['ultrafast', 'Ultrafast'], ['veryfast', 'Veryfast'], ['medium', 'Medium'], ['slow', 'Slow'],
    ], 'veryfast')),
    field('Resolution', select('opt-res', [
      ['keep', 'Keep original'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'],
    ], 'keep')),
    field('Framerate', select('opt-fps', [
      ['keep', 'Keep original'], ['60', '60 fps'], ['30', '30 fps'], ['24', '24 fps'],
    ], 'keep')),
    field('Audio', select('opt-audio', [
      ['128', '128 kbps'], ['192', '192 kbps'], ['96', '96 kbps'], ['strip', 'No audio'],
    ], '128')),
  ]);
}

function referenceTableEl(userCores: number): HTMLElement {
  // Show the user's core count plus a couple of reference points.
  const coresList = Array.from(new Set([2, userCores, 8])).sort((a, b) => a - b);
  const sizesMB = [25, 100, 500];
  const table = buildReferenceTable(coresList, sizesMB);
  const header = el('tr', {}, [
    el('th', { textContent: 'File size' }),
    ...table.coresList.map((c) =>
      el('th', { textContent: c === userCores ? `${c} cores (you)` : `${c} cores` }),
    ),
  ]);
  const rows = table.rows.map((row) =>
    el('tr', {}, [
      el('td', { textContent: `${row.sizeMB} MB` }),
      ...row.cells.map((cell) =>
        el('td', { textContent: `${formatDuration(cell.minSec)}–${formatDuration(cell.maxSec)}` }),
      ),
    ]),
  );
  return el('table', { className: 'ref' }, [el('thead', {}, [header]), el('tbody', {}, rows)]);
}

/** In-content (top/bottom) ad placeholder; the AdSense unit is injected lazily. */
function adSlot(id: string): HTMLElement {
  return el('div', { className: 'ad-slot', id }, ['Advertisement']);
}

/**
 * Left/right side-rail container. Hidden via CSS below 1200px so no ad request
 * fires on narrow/portrait/mobile screens (AdSense policy-compliant). The inner
 * .ad-unit reserves 300x600 space to prevent layout shift when the ad loads.
 */
function railSlot(id: string): HTMLElement {
  return el('aside', { className: 'rail', id }, [
    el('div', { className: 'ad-unit' }, ['Advertisement']),
  ]);
}

/** Side rails only display at ≥1200px — matches Google's side-rail minimum. */
const RAIL_MEDIA = '(min-width: 1200px)';

function lazyLoadAds(): void {
  if (!ADSENSE_CLIENT) return; // inert until a real ca-pub id is configured
  const s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
  document.head.appendChild(s);

  // In-content units load immediately (always visible).
  pushAd('ad-top', { display: 'block' });
  pushAd('ad-bottom', { display: 'block' });

  // Side rails: only request an ad while the wide breakpoint matches, so a
  // hidden rail never fires an (unviewable) impression. Initialize once when
  // the breakpoint is/ becomes active.
  const mq = window.matchMedia(RAIL_MEDIA);
  let railsInited = false;
  const initRails = () => {
    if (railsInited || !mq.matches) return;
    railsInited = true;
    pushAd('ad-rail-left', { display: 'block', width: '300px', height: '600px' });
    pushAd('ad-rail-right', { display: 'block', width: '300px', height: '600px' });
  };
  initRails();
  mq.addEventListener('change', initRails);
}

/**
 * Injects an `<ins class="adsbygoogle">` unit into the given container and asks
 * AdSense to fill it. Container id doubles as the data-ad-slot lookup; replace
 * with real slot ids when configuring AdSense.
 */
function pushAd(containerId: string, style: Partial<CSSStyleDeclaration>): void {
  const container = document.getElementById(containerId);
  if (!container) return;
  const ins = document.createElement('ins');
  ins.className = 'adsbygoogle';
  ins.style.display = 'block';
  Object.assign(ins.style, style);
  ins.setAttribute('data-ad-client', ADSENSE_CLIENT as string);
  ins.setAttribute('data-ad-slot', containerId);
  ins.setAttribute('data-full-width-responsive', 'true');
  container.replaceChildren(ins);
  try {
    ((window as unknown as { adsbygoogle?: unknown[] }).adsbygoogle ??= []).push({});
  } catch {
    /* AdSense not ready yet; the script will process pushed units on load */
  }
}

function safeLocalStorage(): Storage {
  try {
    const k = '__t';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    return localStorage;
  } catch {
    // Fallback in-memory storage so the limiter never throws.
    const m = new Map<string, string>();
    return {
      getItem: (key) => (m.has(key) ? m.get(key)! : null),
      setItem: (key, v) => void m.set(key, String(v)),
      removeItem: (key) => void m.delete(key),
      clear: () => m.clear(),
      key: (i) => Array.from(m.keys())[i] ?? null,
      get length() { return m.size; },
    } as Storage;
  }
}
