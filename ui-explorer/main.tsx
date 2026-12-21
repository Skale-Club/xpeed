import { createRoot } from 'react-dom/client';
import { BrandLogo } from '@/components/BrandLogo';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import './explorer.css';

type Item = {
  id: string;
  name: string;
  group: string;
  kind: 'screen' | 'component';
  file: string;
  scenario?: string;
  fixture?: boolean;
  editable?: boolean;
};
type Token = { name: string; value: string };
type Catalog = {
  name: string;
  key: string;
  revision: string;
  screens: Item[];
  components: Item[];
  files: string[];
  tokens: Token[];
  tokenFile?: string;
  tokenWrite?: boolean;
};
type Source = { file: string; content: string; revision: string; readonly?: boolean };
type Section = 'screens' | 'components' | 'tokens' | 'files';
type View = 'gallery' | 'inspect';
const endpoint = '/__ui-explorer/';
async function request<T>(url: string, body?: unknown, key?: string): Promise<T> {
  const r = await fetch(endpoint + url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json', 'x-ui-explorer-key': key ?? '' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw Error(data.error ?? 'The local workspace could not be reached.');
  return data;
}
const previewUrl = (item: Item) =>
  item.kind === 'screen'
    ? `/ui-explorer/preview.html?scenario=${encodeURIComponent(item.scenario ?? item.id)}`
    : `/ui-explorer/preview.html?name=${encodeURIComponent(item.name)}`;
const canPreview = (item: Item) => !!item.fixture;
const tokenFile = 'src/index.css';
const devices = [
  { name: 'Desktop', width: 1440, height: 900 },
  { name: 'Tablet', width: 768, height: 1024 },
  { name: 'Mobile', width: 390, height: 844 },
] as const;
const tokenSample: Item = {
  id: 'token-sample',
  name: 'Button',
  kind: 'component',
  group: '',
  file: 'src/components/ui/button.tsx',
  fixture: true,
};
const hslNumber = '[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:e[+-]?\\d+)?';
const hslChannels = new RegExp(
  `^(${hslNumber})(deg|turn|rad|grad)?\\s+(${hslNumber})%\\s+(${hslNumber})%(?:\\s*\\/\\s*(${hslNumber}%?))?$`,
  'i',
);
const rgbChannel = `(${hslNumber}%?)`;
const rgbChannels = new RegExp(
  `^${rgbChannel}\\s+${rgbChannel}\\s+${rgbChannel}(?:\\s*\\/\\s*${rgbChannel})?$`,
  'i',
);

function bareHsl(value: string) {
  return hslChannels.test(value);
}

function tokenColor(value: string, original: string) {
  const next = value.trim();
  if (!next || next.length > 200 || /[;{}\\\r\n]/.test(next)) return null;
  const usesChannels = bareHsl(original);
  if (usesChannels ? !bareHsl(next) : !/^(?:#|(?:rgba?|hsla?|oklch)\()/i.test(next)) return null;
  const color = usesChannels ? `hsl(${next})` : next;
  return CSS.supports('color', color) ? color : null;
}

function normalizeColorChannels(channels: string) {
  const legacy = channels.split(/\s*,\s*/);
  if (legacy.length === 1) return channels;
  const alpha = legacy[3] ? ' / ' + legacy[3] : '';
  return legacy.slice(0, 3).join(' ') + alpha;
}

function hslParts(value: string) {
  const full = /^hsla?\((.*)\)$/i.exec(value);
  return hslChannels.exec(full ? normalizeColorChannels(full[1].trim()) : value);
}

function rgbParts(value: string) {
  const full = /^rgba?\((.*)\)$/i.exec(value);
  return full && rgbChannels.exec(normalizeColorChannels(full[1].trim()));
}

const hueDegrees: Record<string, number> = { deg: 1, rad: 180 / Math.PI, grad: 0.9, turn: 360 };
const clampUnit = (value: number) => Math.min(1, Math.max(0, value));
const rgbToHex = (rgb: number[]) =>
  '#' + rgb.map((channel) => Math.round(clampUnit(channel) * 255).toString(16).padStart(2, '0')).join('');

function colorPickerValue(value: string) {
  if (/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(value)) return value.slice(0, 7);
  if (/^#[0-9a-f]{3,4}$/i.test(value))
    return '#' + Array.from(value.slice(1, 4), (digit) => digit + digit).join('');

  const fullRgb = rgbParts(value);
  if (fullRgb) {
    const rgb = fullRgb.slice(1, 4).map((channel) =>
      channel.endsWith('%') ? Number(channel.slice(0, -1)) / 100 : Number(channel) / 255,
    );
    return rgbToHex(rgb);
  }

  const hsl = hslParts(value);
  if (hsl) {
    const [, hue, unit = 'deg', saturation, lightness] = hsl;
    const degrees = (Number(hue) * hueDegrees[unit.toLowerCase()]) % 360;
    const segment = ((degrees + 360) % 360) / 60;
    const s = clampUnit(Number(saturation) / 100);
    const l = clampUnit(Number(lightness) / 100);
    const chroma = (1 - Math.abs(2 * l - 1)) * s;
    const secondary = chroma * (1 - Math.abs((segment % 2) - 1));
    const offset = l - chroma / 2;
    const rgb = [
      [chroma, secondary, 0],
      [secondary, chroma, 0],
      [0, chroma, secondary],
      [0, secondary, chroma],
      [secondary, 0, chroma],
      [chroma, 0, secondary],
    ][Math.floor(segment)];
    if (rgb) return rgbToHex(rgb.map((channel) => channel + offset));
  }
  return null;
}

function pickedTokenValue(hex: string, value: string) {
  const bytes = [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const rgb = rgbParts(value);
  if (rgb) {
    const alpha = rgb[4] ? ' / ' + rgb[4] : '';
    return `rgb(${bytes.join(' ')}${alpha})`;
  }

  const hsl = hslParts(value);
  if (!hsl) {
    if (/^#[0-9a-f]{8}$/i.test(value)) return hex + value.slice(7);
    if (/^#[0-9a-f]{4}$/i.test(value)) return hex + value[4].repeat(2);
    return hex;
  }

  const [red, green, blue] = bytes.map((channel) => channel / 255);
  const low = Math.min(red, green, blue);
  const high = Math.max(red, green, blue);
  const chroma = high - low;
  const l = (low + high) / 2;
  const s = chroma ? chroma / (1 - Math.abs(2 * l - 1)) : 0;
  let segment = 0;
  if (chroma) {
    if (high === red) segment = (green - blue) / chroma;
    else if (high === green) segment = (blue - red) / chroma + 2;
    else segment = (red - green) / chroma + 4;
  }
  const hue = (segment * 60 + 360) % 360;
  const rounded = (number: number) => Number(number.toFixed(4));
  const alpha = hsl[5] ? ' / ' + hsl[5] : '';
  const channels = `${rounded(hue)} ${rounded(s * 100)}% ${rounded(l * 100)}%${alpha}`;
  return bareHsl(value) ? channels : `hsl(${channels})`;
}

function TokenTile({
  token,
  draft,
  busy,
  onChange,
}: {
  token: Token;
  draft?: string;
  busy: boolean;
  onChange: (token: Token, value: string) => void;
}) {
  const value = draft ?? token.value;
  const color = tokenColor(value, token.value);
  const pickerSource = color ? value.trim() : token.value;
  const pickerValue = colorPickerValue(pickerSource);
  const inputId = `ux-token-${token.name}`;
  return (
    <div className="ux-token">
      <span className="ux-swatch" style={{ backgroundColor: color ?? undefined }}>
        {pickerValue && (
          <input
            type="color"
            aria-label={`Pick colour for ${token.name}`}
            value={pickerValue}
            disabled={busy}
            onChange={(event) =>
              onChange(token, pickedTokenValue(event.currentTarget.value, pickerSource))
            }
          />
        )}
      </span>
      <span>
        <label htmlFor={inputId}>{token.name}</label>
        <input
          id={inputId}
          value={value}
          aria-invalid={!color}
          title={
            bareHsl(token.value)
              ? 'HSL channels, for example 224 86% 60%'
              : 'Hex, RGB, HSL or OKLCH colour'
          }
          maxLength={200}
          readOnly={busy}
          spellCheck={false}
          onChange={(event) => onChange(token, event.currentTarget.value)}
        />
      </span>
      {draft !== undefined && <i className="ux-dot" aria-hidden="true" />}
    </div>
  );
}
function Mark({ name, size = 20 }: { name: string; size?: number }) {
  const paths: Record<string, string> = {
    grid: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    component: 'm12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5',
    tokens: 'M12 3C8 8 5 11 5 15a7 7 0 0 0 14 0c0-4-3-7-7-12Z',
    code: 'm8 7-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
    search: 'M20 20l-5-5M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14',
    arrow: 'M5 12h14m-6-6 6 6-6 6',
    desktop: 'M3 4h18v13H3zM8 21h8M12 17v4',
    phone: 'M7 2h10v20H7zM10 18h4',
    check: 'm5 12 4 4L19 6',
    refresh: 'M20 4v6h-6M20 10a8 8 0 1 0-1 7',
    external: 'M14 3h7v7M21 3 10 14M10 3H3v18h18v-7',
  };
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths.component} />
    </svg>
  );
}
function ToolButton({
  children,
  onClick,
  active,
  title,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  active?: boolean;
  title: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={'ux-tool' + (active ? ' is-active' : '')}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
function Thumbnail({
  item,
  device,
  sourceRevision,
  retry,
}: {
  item: Item;
  device: number;
  sourceRevision: string;
  retry: number;
}) {
  const ref = useRef<HTMLDivElement>(null),
    [visible, setVisible] = useState(false),
    [loaded, setLoaded] = useState(false),
    [failed, setFailed] = useState(false);
  const [imageUrl, setImageUrl] = useState(''),
    [captureStatus, setCaptureStatus] = useState('queued'),
    [queuePosition, setQueuePosition] = useState(0);
  useEffect(() => {
    const ob = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '0px' });
    if (ref.current) ob.observe(ref.current);
    return () => ob.disconnect();
  }, []);
  useEffect(() => {
    if (!visible || !canPreview(item)) return;
    const controller = new AbortController(),
      blobs = new Set<string>();
    let timer: ReturnType<typeof setTimeout>,
      seenCapture = '',
      attempts = 0;
    setFailed(false);
    setLoaded(false);
    setImageUrl('');
    setCaptureStatus('queued');
    setQueuePosition(0);
    const again = () => {
      if (attempts++ >= 180) {
        setFailed(true);
        return;
      }
      timer = setTimeout(() => void poll(), 1000);
    };
    const poll = async () => {
      try {
        const r = await fetch(
          `/__ui-explorer/thumbnail?id=${encodeURIComponent(item.id)}&width=${device}&revision=${sourceRevision}`,
          { signal: controller.signal, cache: 'no-store' },
        );
        if (controller.signal.aborted) return;
        if (r.status === 202) {
          const job = await r.json();
          setCaptureStatus(job.status);
          setQueuePosition(job.position ?? 0);
          again();
          return;
        }
        if (!r.ok) throw Error('Preview unavailable');
        const status = r.headers.get('X-UI-Explorer-Preview') ?? 'ready',
          capture = r.headers.get('X-UI-Explorer-Capture') ?? 'current';
        setCaptureStatus(status);
        if (capture !== seenCapture) {
          const blob = await r.blob();
          if (controller.signal.aborted) return;
          const url = URL.createObjectURL(blob);
          blobs.add(url);
          setImageUrl(url);
          seenCapture = capture;
        } else await r.body?.cancel();
        if (status === 'failed') {
          setFailed(true);
          return;
        }
        if (status !== 'ready') again();
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    };
    void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
      blobs.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [visible, item.id, device, sourceRevision, retry]);
  const pendingLabel =
    captureStatus === 'rendering'
      ? 'Rendering preview…'
      : `Queued${queuePosition ? ' · ' + queuePosition : ''}`;
  return (
    <div className={'ux-thumbnail' + (loaded ? ' has-image' : '')} ref={ref} aria-hidden="true">
      <div className="ux-thumb-label">
        <Mark name={item.kind === 'screen' ? 'grid' : 'component'} size={32} />
        <span>{item.name}</span>
        <small>
          {failed
            ? 'Preview unavailable · open to inspect'
            : canPreview(item)
              ? pendingLabel
              : 'Source available'}
        </small>
      </div>
      {imageUrl && (
        <img
          alt=""
          src={imageUrl}
          className={loaded ? 'is-ready' : ''}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
        />
      )}
      {loaded && (failed || captureStatus !== 'ready') && (
        <span className="ux-thumb-status">
          {failed
            ? 'Update failed · previous capture'
            : captureStatus === 'rendering'
              ? 'Updating preview…'
              : 'Update queued'}
        </span>
      )}
    </div>
  );
}
function CompareFrame({
  item,
  device,
  reload,
  onReady,
}: {
  item: Item;
  device: (typeof devices)[number];
  reload: number;
  onReady: () => void;
}) {
  const { name, width, height } = device;
  const root = useRef<HTMLDivElement>(null),
    [scale, setScale] = useState(0.2);
  useEffect(() => {
    const ob = new ResizeObserver(([e]) => setScale(e.contentRect.width / width));
    if (root.current) ob.observe(root.current);
    return () => ob.disconnect();
  }, [width]);
  return (
    <section className="ux-compare-panel">
      <header>
        <b>{name}</b>
        <span>
          {width} × {height}
        </span>
      </header>
      <div ref={root} style={{ height: height * scale }}>
        <iframe
          className="ux-live-frame"
          key={item.id + reload}
          title={`${item.name} ${width} preview`}
          src={previewUrl(item)}
          onLoad={onReady}
          style={{ width, height, transform: `scale(${scale})` }}
        />
      </div>
    </section>
  );
}

function editorText(content: string) {
  return content.replace(/\r\n?/g, '\n');
}

function App() {
  const [catalog, setCatalog] = useState<Catalog | null>(null),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [thumbnailRetry, setThumbnailRetry] = useState(0);
  const [section, setSection] = useState<Section>('screens'),
    [view, setView] = useState<View>('gallery'),
    [query, setQuery] = useState(''),
    [group, setGroup] = useState('All');
  const [selected, setSelected] = useState<Item | null>(null),
    [width, setWidth] = useState(390),
    [zoom, setZoom] = useState(0.8),
    [reload, setReload] = useState(0);
  const [tileSize, setTileSize] = useState(180),
    [tileDevice, setTileDevice] = useState(390),
    [compare, setCompare] = useState(true);
  const [source, setSource] = useState<Source | null>(null),
    [draft, setDraft] = useState(''),
    [sourceOpen, setSourceOpen] = useState(false),
    [sourceBusy, setSourceBusy] = useState(false),
    [saving, setSaving] = useState(false),
    [undo, setUndo] = useState<Source | null>(null);
  const [tokenDraft, setTokenDraft] = useState<Record<string, string>>({}),
    [tokenSource, setTokenSource] = useState<Source | null>(null);
  const search = useRef<HTMLInputElement>(null),
    frame = useRef<HTMLIFrameElement>(null),
    sourceSeq = useRef(0),
    activeHash = useRef<string | null>(null);
  const dirty = !!source && draft !== editorText(source.content),
    tokenDirty = Object.keys(tokenDraft).length > 0;
  const refresh = async () => {
    try {
      setError('');
      const c = await request<Catalog>('catalog');
      setCatalog(c);
      setThumbnailRetry((n) => n + 1);
    } catch (e) {
      setError(String((e as Error).message));
    }
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty || tokenDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', before);
    return () => window.removeEventListener('beforeunload', before);
  }, [dirty, tokenDirty]);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 6500);
    return () => clearTimeout(t);
  }, [notice]);
  const leave = () => !saving && (!dirty || confirm('Discard the unsaved source edits?'));
  const replaceHash = (hash: string) => {
    history.replaceState(null, '', hash);
    activeHash.current = hash;
  };
  const loadSource = async (file: string) => {
    const seq = ++sourceSeq.current;
    setSourceBusy(true);
    setSource(null);
    setDraft('');
    setUndo(null);
    try {
      const s = await request<Source>('source?file=' + encodeURIComponent(file));
      if (seq === sourceSeq.current) {
        setSource(s);
        setDraft(editorText(s.content));
      }
    } catch (e) {
      if (seq === sourceSeq.current) setError((e as Error).message);
    } finally {
      if (seq === sourceSeq.current) setSourceBusy(false);
    }
  };
  const open = (item: Item) => {
    if (!leave()) return;
    setSelected(item);
    setView('inspect');
    setCompare(true);
    setSourceOpen(!canPreview(item));
    void loadSource(item.file);
    replaceHash(`#${section}/${encodeURIComponent(item.id)}`);
  };
  const navigate = (next: Section) => {
    if (!leave()) return;
    setSection(next);
    setView('gallery');
    setQuery('');
    setGroup('All');
    setSelected(null);
    setSource(null);
    setDraft('');
    setSourceOpen(false);
    ++sourceSeq.current;
    replaceHash('#' + next);
  };
  const adopt = () => {
    if (!catalog || activeHash.current === location.hash) return;
    if (activeHash.current !== null && !leave()) {
      replaceHash(activeHash.current || '#screens');
      return;
    }

    const [sectionName, encoded] = (location.hash.slice(1) || 'screens').split('/');
    if (!['screens', 'components', 'tokens', 'files'].includes(sectionName)) return;
    let id = '';
    try {
      id = decodeURIComponent(encoded ?? '');
    } catch {
      return;
    }

    activeHash.current = location.hash;
    setSection(sectionName as Section);
    setQuery('');
    setGroup('All');
    const item =
      sectionName === 'files'
        ? catalog.files.includes(id)
          ? { id, name: id.split('/').pop()!, group: 'Source', kind: 'component' as const, file: id }
          : null
        : (sectionName === 'screens' ? catalog.screens : catalog.components).find(
            (entry) => entry.id === id,
          );
    if (item) {
      setSelected(item);
      setView('inspect');
      setCompare(true);
      setSourceOpen(!canPreview(item));
      void loadSource(item.file);
    } else {
      setView('gallery');
      setSelected(null);
      setSource(null);
      setDraft('');
      ++sourceSeq.current;
    }
  };
  const adoptRef = useRef(adopt);
  useLayoutEffect(() => {
    adoptRef.current = adopt;
  });
  useEffect(() => {
    if (!catalog) return;
    const onHashChange = () => adoptRef.current();
    onHashChange();
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [catalog]);
  useEffect(() => {
    if (section === 'tokens' && !tokenSource)
      void request<Source>('source?file=' + encodeURIComponent(catalog?.tokenFile ?? tokenFile))
        .then(setTokenSource)
        .catch((e) => setError(e.message));
  }, [section, tokenSource, catalog?.tokenFile]);
  const overrides = Object.entries(tokenDraft).filter(([name, value]) => {
    const token = catalog?.tokens.find((candidate) => candidate.name === name);
    return token && tokenColor(value, token.value);
  });
  const applyPreview = () => {
    for (const element of [
      frame.current,
      ...Array.from(document.querySelectorAll<HTMLIFrameElement>('.ux-live-frame')),
    ]) {
      try {
        const doc = element?.contentDocument;
        if (!doc) continue;
        let style = doc.getElementById('ui-explorer-token-preview');
        if (!style) {
          style = doc.createElement('style');
          style.id = 'ui-explorer-token-preview';
          doc.head.appendChild(style);
        }
        style.textContent = ':root{' + overrides.map(([n, v]) => `${n}:${v}!important`).join(';') + '}';
      } catch {
        /* Preview frames are always same-origin. */
      }
    }
  };
  useEffect(applyPreview, [tokenDraft, selected, reload]);
  const saveSource = async () => {
    if (!catalog || !source || source.readonly || saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = await request<Source>(
        'source',
        {
          file: source.file,
          content: source.content.includes('\r\n') ? draft.replaceAll('\n', '\r\n') : draft,
          revision: source.revision,
        },
        catalog.key,
      );
      setUndo(source);
      setSource(saved);
      setDraft(editorText(saved.content));
      void refresh();
      setNotice('Saved to the shared source. Previous content backed up.');
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const undoSave = async () => {
    if (!catalog || !source || source.readonly || !undo || saving) return;
    setSaving(true);
    try {
      const saved = await request<Source>(
        'source',
        { file: source.file, content: undo.content, revision: source.revision },
        catalog.key,
      );
      setSource(saved);
      setDraft(editorText(saved.content));
      setUndo(null);
      void refresh();
      setNotice('Previous source restored.');
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const saveTokens = async () => {
    if (!catalog || catalog.tokenWrite === false || !tokenSource || saving) return;
    setSaving(true);
    setError('');
    try {
      const saved = await request<Source>(
        'tokens',
        { changes: tokenDraft, revision: tokenSource.revision },
        catalog.key,
      );
      setTokenSource(saved);
      setTokenDraft({});
      await refresh();
      setNotice('Shared stylesheet updated. Previous content backed up.');
      setReload((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const updateToken = (token: Token, value: string) =>
    setTokenDraft((old) => {
      const n = { ...old };
      if (value.toLowerCase() === token.value.toLowerCase()) delete n[token.name];
      else n[token.name] = value;
      return n;
    });
  const items = catalog ? (section === 'components' ? catalog.components : catalog.screens) : [];
  const groups = ['All', ...Array.from(new Set(items.map((x) => x.group)))];
  const filtered = items.filter(
    (x) =>
      (group === 'All' || x.group === group) &&
      `${x.name} ${x.group} ${x.file}`.toLowerCase().includes(query.toLowerCase()),
  );
  const tokens =
    catalog?.tokens.filter((x) => `${x.name} ${x.value}`.toLowerCase().includes(query.toLowerCase())) ??
    [];
  const files = catalog?.files.filter((x) => x.toLowerCase().includes(query.toLowerCase())) ?? [];
  const previewHeight = devices.find((device) => device.width === width)?.height ?? 844;
  const galleryDevice = devices.find((device) => device.width === tileDevice) ?? devices[2];
  const headings: Record<Section, string> = {
    screens: 'Screens',
    components: 'Components',
    tokens: 'Colour tokens',
    files: 'Source files',
  };
  return (
    <div className="ux-shell">
      <aside className="ux-sidebar">
        <a className="ux-brand" href="/ui-explorer/" aria-label="UI Explorer home">
          <span>UI Explorer</span>
        </a>
        <div className="ux-project">
          <span className="ux-project-icon"><BrandLogo className="ux-project-brand" /></span>
          <div>
            Xpeed<small>Local workspace</small>
          </div>
          <span className="ux-dot" title="Local development" />
        </div>
        <nav aria-label="Explorer sections">
          {(['screens', 'components', 'tokens', 'files'] as Section[]).map((s, i) => (
            <button
              className={section === s ? 'is-active' : ''}
              key={s}
              disabled={saving}
              aria-current={section === s ? 'page' : undefined}
              onClick={() => navigate(s)}
            >
              <Mark name={['grid', 'component', 'tokens', 'code'][i]} />
              <span>{s[0].toUpperCase() + s.slice(1)}</span>
              <small>
                {catalog
                  ? [
                      catalog.screens.length,
                      catalog.components.length,
                      catalog.tokens.length,
                      catalog.files.length,
                    ][i]
                  : '—'}
              </small>
            </button>
          ))}
        </nav>
      </aside>
      <div className="ux-main">
        <header className="ux-topbar">
          <div className="ux-breadcrumb">
            Workspace <span>/</span> Xpeed <span>/</span>
            <b>{section[0].toUpperCase() + section.slice(1)}</b>
          </div>
          <span className="ux-local">
            <i /> Local only
          </span>
        </header>
        <main>
          {error && (
            <div className="ux-alert" role="alert">
              <span>{error}</span>
              <button
                onClick={() => {
                  setError('');
                  if (!catalog) void refresh();
                }}
              >
                Dismiss{!catalog ? ' & retry' : ''}
              </button>
            </div>
          )}
          {notice && (
            <div className="ux-notice" role="status">
              <Mark name="check" />
              {notice}
            </div>
          )}
          <div className="ux-heading">
            <h1>{view === 'inspect' && selected ? selected.name : headings[section]}</h1>
            {view === 'inspect' && selected && <code>{selected.file}</code>}
          </div>
          <div className="ux-toolbar">
            <label className="ux-search">
              <Mark name="search" />
              <input
                ref={search}
                aria-label="Search library"
                placeholder={`Search ${section}...`}
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
              <kbd>Ctrl K</kbd>
            </label>
            {(section === 'screens' || section === 'components') && (
              <>
                <select
                  aria-label="Filter by group"
                  value={group}
                  onChange={(e) => setGroup(e.currentTarget.value)}
                >
                  {groups.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
                {view === 'gallery' && (
                  <>
                    <select
                      aria-label="Gallery preview device"
                      value={tileDevice}
                      onChange={(e) => setTileDevice(Number(e.currentTarget.value))}
                    >
                      <option value={390}>Mobile · 390</option>
                      <option value={768}>Tablet · 768</option>
                      <option value={1440}>Desktop · 1440</option>
                    </select>
                    <select
                      aria-label="Preview size"
                      value={tileSize}
                      onChange={(e) => setTileSize(Number(e.currentTarget.value))}
                    >
                      <option value={140}>Small</option>
                      <option value={180}>Medium</option>
                      <option value={260}>Large</option>
                    </select>
                  </>
                )}
                <ToolButton
                  title={view === 'gallery' ? 'Refresh catalog' : 'Back to gallery'}
                  onClick={() => {
                    if (view === 'inspect') {
                      if (!leave()) return;
                      setView('gallery');
                      setSelected(null);
                      setSource(null);
                      setDraft('');
                      ++sourceSeq.current;
                      replaceHash('#' + section);
                    } else void refresh();
                  }}
                >
                  <Mark name={view === 'gallery' ? 'refresh' : 'grid'} />
                </ToolButton>
              </>
            )}
          </div>
          {!catalog ? (
            <div className="ux-empty">
              <span className="ux-spinner" />
              <h2>Connecting to the workspace</h2>
              <p>Reading screens, shared components and styles.</p>
            </div>
          ) : view === 'gallery' && (section === 'screens' || section === 'components') ? (
            <>
              <div className="ux-results">
                <span>
                  {filtered.length} {section}
                </span>
                <small>Compare desktop, tablet, and mobile previews · fictional data</small>
              </div>
              {filtered.length ? (
                <div
                  className="ux-grid"
                  style={
                    {
                      '--tile': `${tileSize}px`,
                      '--thumb-ratio': galleryDevice.width + ' / ' + galleryDevice.height,
                    } as CSSProperties
                  }
                >
                  {filtered.map((item) => (
                    <article
                      className={'ux-card' + (!canPreview(item) ? ' is-source' : '')}
                      key={item.id}
                    >
                      <button
                        className="ux-card-open"
                        onClick={() => open(item)}
                        aria-label={`Inspect ${item.name}`}
                        title={`${item.name} · ${item.file}`}
                      >
                        <Thumbnail
                          item={item}
                          device={tileDevice}
                          sourceRevision={catalog.revision}
                          retry={thumbnailRetry}
                        />
                        <div className="ux-card-info">
                          <h2>{item.name}</h2>
                          <small>
                            {item.group}
                            {canPreview(item) ? '' : ' · Source only'}
                          </small>
                        </div>
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="ux-empty">
                  <h2>No matches</h2>
                  <button
                    onClick={() => {
                      setQuery('');
                      setGroup('All');
                    }}
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </>
          ) : section === 'tokens' ? (
            <div className="ux-token-layout">
              <div>
                <div className="ux-results">
                  <span>{tokens.length} active app colours</span>
                  <small>{catalog?.tokenWrite === false ? 'Preview experiments only · approved source is read-only' : `${Object.keys(tokenDraft).length} unsaved changes`}</small>
                </div>
                <div className="ux-token-grid">
                  {tokens.map((token) => (
                    <TokenTile
                      key={token.name}
                      token={token}
                      draft={tokenDraft[token.name]}
                      busy={saving}
                      onChange={updateToken}
                    />
                  ))}
                </div>
                {!tokens.length && <p className="ux-empty">No colour matches.</p>}
              </div>
              <aside className="ux-token-preview">
                <h2>Component preview</h2>
                <p>
                  Experiment with colours here. HSL channel values use the format{' '}
                  <code>224 86% 60%</code>.
                </p>
                <iframe
                  ref={frame}
                  key={reload}
                  title="Token live preview"
                  src={previewUrl(tokenSample)}
                  onLoad={applyPreview}
                />
                {overrides.length !== Object.keys(tokenDraft).length && (
                  <p role="status">Correct the highlighted colour values before saving.</p>
                )}
                <div className="ux-actions">
                  <button
                    className="ux-primary"
                    disabled={
                      catalog?.tokenWrite === false || !tokenDirty ||
                      saving ||
                      !tokenSource ||
                      overrides.length !== Object.keys(tokenDraft).length
                    }
                    onClick={() => void saveTokens()}
                  >
                    {catalog?.tokenWrite === false ? 'Preview only' : saving ? 'Saving…' : 'Save colours'}
                  </button>
                  <button disabled={!tokenDirty || saving} onClick={() => setTokenDraft({})}>
                    Reset preview
                  </button>
                </div>
                <button
                  className="ux-text-button"
                  disabled={tokenDirty || saving}
                  onClick={() => setTokenSource(null)}
                >
                  Reload token revision
                </button>
                <small>
                  Saving updates {catalog.tokenFile ?? tokenFile}. Previous contents are backed up.
                </small>
              </aside>
            </div>
          ) : section === 'files' && view === 'gallery' ? (
            <div className="ux-file-list">
              {files.map((file) => (
                <button
                  key={file}
                  onClick={() =>
                    open({
                      id: file,
                      name: file.split('/').pop()!,
                      group: 'Source',
                      kind: 'component',
                      file,
                    })
                  }
                >
                  <Mark name="code" />
                  <span>{file}</span>
                  <Mark name="arrow" size={18} />
                </button>
              ))}
              {!files.length && <div className="ux-empty">No files match this search.</div>}
            </div>
          ) : selected ? (
            <div className={'ux-inspect' + (sourceOpen ? ' with-source' : '')}>
              <section className="ux-stage-section">
                <div className="ux-stage-tools">
                  <div className="ux-device-controls">
                    <button
                      aria-pressed={compare}
                      className={compare ? 'is-active' : ''}
                      onClick={() => setCompare(true)}
                    >
                      Compare all
                    </button>
                    {[1440, 768, 390].map((w, i) => (
                      <button
                        key={w}
                        aria-pressed={!compare && width === w}
                        className={!compare && width === w ? 'is-active' : ''}
                        onClick={() => {
                          setWidth(w);
                          setCompare(false);
                        }}
                      >
                        <Mark name={i === 0 ? 'desktop' : 'phone'} size={16} />
                        {w}
                      </button>
                    ))}
                  </div>
                  {!compare && (
                    <label className="ux-zoom">
                      Zoom{' '}
                      <select
                        aria-label="Preview zoom"
                        value={zoom}
                        onChange={(e) => setZoom(Number(e.currentTarget.value))}
                      >
                        {[0.25, 0.5, 0.65, 0.8, 1].map((z) => (
                          <option key={z} value={z}>
                            {Math.round(z * 100)}%
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <ToolButton title="Reload preview" onClick={() => setReload((n) => n + 1)}>
                    <Mark name="refresh" size={17} />
                  </ToolButton>
                  <ToolButton
                    title="Edit source"
                    active={sourceOpen}
                    onClick={() => setSourceOpen((x) => !x)}
                  >
                    <Mark name="code" size={17} />
                  </ToolButton>
                  {canPreview(selected) && (
                    <a
                      className="ux-tool"
                      aria-label="Open preview in new tab"
                      href={previewUrl(selected)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <Mark name="external" size={17} />
                    </a>
                  )}
                </div>
                <div className={'ux-stage' + (compare ? ' is-comparison' : '')}>
                  {canPreview(selected) ? (
                    compare ? (
                      <div className="ux-compare-grid">
                        {devices.map((device) => (
                          <CompareFrame
                            key={device.width}
                            item={selected}
                            device={device}
                            reload={reload}
                            onReady={applyPreview}
                          />
                        ))}
                      </div>
                    ) : (
                      <div
                        className="ux-frame-space"
                        style={{ width: width * zoom, height: previewHeight * zoom }}
                      >
                        <iframe
                          ref={frame}
                          className="ux-live-frame"
                          key={selected.id + reload}
                          title={`${selected.name} live preview`}
                          src={previewUrl(selected)}
                          style={{ width, height: previewHeight, transform: `scale(${zoom})` }}
                          onLoad={applyPreview}
                        />
                      </div>
                    )
                  ) : (
                    <div className="ux-empty">
                      <h2>Source available</h2>
                      <p>This module is available for source inspection.</p>
                    </div>
                  )}
                </div>
                <div className="ux-stage-footer">
                  <span>
                    {compare
                      ? 'Desktop · Tablet · Mobile'
                      : `${width} × ${previewHeight} · ${Math.round(zoom * 100)}%`}
                  </span>
                  <span>
                    {selected.kind === 'screen' ? 'Fictional data' : 'Shared component fixture'}
                  </span>
                </div>
              </section>
              {sourceOpen && (
                <aside className="ux-source">
                  <div className="ux-source-header">
                    <span className="ux-overline">SOURCE EDITOR</span>
                    <b>{source?.file ?? selected.file}</b>
                    <p>
                      {source?.readonly ? 'Approved design source is read-only. Color experiments do not change the saved values.' : 'Edits update the isolated worktree file. A revision check protects changes saved by another session.'}
                    </p>
                  </div>
                  {sourceBusy ? (
                    <p>Loading source...</p>
                  ) : source ? (
                    <>
                      <label className="ux-sr" htmlFor="ux-source-text">
                        Source code
                      </label>
                      <textarea
                        id="ux-source-text"
                        value={draft}
                        readOnly={saving || source.readonly || selected.editable === false}
                        onChange={(e) => setDraft(e.currentTarget.value)}
                        spellCheck={false}
                      />
                      <div className="ux-source-status">
                        {dirty ? 'Unsaved changes' : 'Saved revision ' + source.revision.slice(0, 8)} ·{' '}
                        {draft.split('\n').length} lines
                      </div>
                      <div className="ux-actions">
                        <button
                          className="ux-primary"
                          onClick={() => void saveSource()}
                          disabled={!dirty || saving || source.readonly || selected.editable === false}
                        >
                          {saving ? 'Saving...' : 'Save source'}
                        </button>
                        <button
                          disabled={!dirty || saving}
                          onClick={() => setDraft(editorText(source.content))}
                        >
                          Discard edits
                        </button>
                      </div>
                      <div className="ux-actions">
                        <button disabled={dirty || saving} onClick={() => void loadSource(source.file)}>
                          Reload source
                        </button>
                        <button disabled={!undo || dirty || saving} onClick={() => void undoSave()}>
                          Undo last save
                        </button>
                      </div>
                    </>
                  ) : (
                    <p>The selected source is unavailable.</p>
                  )}
                </aside>
              )}
            </div>
          ) : null}
        </main>
      </div>
    </div>
  );
}
createRoot(document.getElementById('ui-explorer')!).render(<App />);

