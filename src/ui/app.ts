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
  const themeBtn = el('button', { className: 'btn', id: 'theme-toggle', textContent: 'Theme' });
  const fileInput = el('input', { type: 'file', accept: 'video/webm,.webm', id: 'file-input', hidden: true });
  const dropzone = el('div', { className: 'dropzone', id: 'dropzone', tabIndex: 0 }, [
    'Drop a .webm file here, or click to choose',
  ]);
  const fileInfo = el('p', { className: 'muted', id: 'file-info' });
  const estimate = el('p', { className: 'muted', id: 'estimate' });
  const convertBtn = el('button', { className: 'btn', id: 'convert-btn', textContent: 'Convert', disabled: true });
  const progressBar = el('span');
  const progress = el('div', { className: 'progress', hidden: true }, [progressBar]);
  const status = el('p', { className: 'muted', id: 'status' });
  const errorBox = el('p', { className: 'error', id: 'error' });
  const result = el('div', { id: 'result' });
  const usage = el('p', { className: 'muted', id: 'usage' });

  const advanced = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Advanced options' }),
    advancedPanel(),
  ]);

  const refTable = el('details', { className: 'advanced' }, [
    el('summary', { textContent: 'Expected conversion times' }),
    referenceTableEl(cores()),
  ]);

  // ---- Layout ----
  const wrap = el('div', { className: 'wrap' }, [
    el('div', { className: 'topbar' }, [
      el('h1', { textContent: 'WebM → MP4' }),
      themeBtn,
    ]),
    el('p', { className: 'muted', textContent: 'Converts in your browser. Your file never leaves your device.' }),
    adSlot('ad-top'),
    dropzone,
    fileInput,
    fileInfo,
    advanced,
    refTable,
    estimate,
    convertBtn,
    progress,
    status,
    errorBox,
    result,
    usage,
    adSlot('ad-bottom'),
  ]);
  root.replaceChildren(wrap);
  refreshUsage();

  // ---- Behavior ----
  themeBtn.addEventListener('click', () => {
    theme = nextTheme(theme);
    applyTheme(theme);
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
    const download = el('a', { className: 'btn', href: url, download: outName, textContent: 'Download MP4' });
    download.setAttribute('data-testid', 'download');
    result.replaceChildren(video, el('div', {}, [download]));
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
      { id },
      options.map(([v, label]) =>
        el('option', { value: v, textContent: label, selected: v === selected } as Partial<HTMLOptionElement>),
      ),
    );
  return el('div', { className: 'grid' }, [
    el('label', {}, ['Quality (CRF) ', el('input', { id: 'opt-crf', type: 'number', min: '0', max: '51', value: '23' })]),
    el('label', {}, ['Speed preset ', select('opt-preset', [
      ['ultrafast', 'ultrafast'], ['veryfast', 'veryfast'], ['medium', 'medium'], ['slow', 'slow'],
    ], 'veryfast')]),
    el('label', {}, ['Resolution ', select('opt-res', [
      ['keep', 'Keep original'], ['1080p', '1080p'], ['720p', '720p'], ['480p', '480p'],
    ], 'keep')]),
    el('label', {}, ['Framerate ', select('opt-fps', [
      ['keep', 'Keep original'], ['60', '60'], ['30', '30'], ['24', '24'],
    ], 'keep')]),
    el('label', {}, ['Audio ', select('opt-audio', [
      ['128', '128 kbps'], ['192', '192 kbps'], ['96', '96 kbps'], ['strip', 'No audio'],
    ], '128')]),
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

function adSlot(id: string): HTMLElement {
  return el('div', { className: 'ad-slot', id }, ['Advertisement']);
}

function lazyLoadAds(): void {
  if (!ADSENSE_CLIENT) return; // inert until a real ca-pub id is configured
  const s = document.createElement('script');
  s.async = true;
  s.crossOrigin = 'anonymous';
  s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT}`;
  document.head.appendChild(s);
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
