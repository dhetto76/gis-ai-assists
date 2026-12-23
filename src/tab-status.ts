/** Shows on the browser tab itself how many requests wait for you, so it can be seen from another tab. */
const APP = 'GIS AI Assist';
const ICON = '/app-icon.png';

/** The count comes first: a narrow tab cuts off the end of its title. */
export const tabTitle = (waiting: number): string => waiting > 0 ? `(${waiting}) Waiting for you · ${APP}` : APP;
/** What fits in the badge on the icon. */
export const badgeText = (waiting: number): string => waiting > 9 ? '9+' : String(waiting);

let icon: Promise<HTMLImageElement> | undefined;
const loadIcon = () => icon ??= new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = ICON; });

/** The app icon with an amber count badge over its lower right corner, as a data URL. */
function badgedIcon(img: HTMLImageElement, waiting: number): string | undefined {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const c = canvas.getContext('2d'); if (!c) return undefined;
  c.drawImage(img, 0, 0, 64, 64);
  c.beginPath(); c.arc(42, 42, 22, 0, Math.PI * 2); c.fillStyle = '#f59e0b'; c.fill();
  const text = badgeText(waiting);
  c.fillStyle = '#111111'; c.font = `bold ${text.length > 1 ? 28 : 36}px sans-serif`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, 42, 44);
  return canvas.toDataURL('image/png');
}

let latest = 0;
export function showOnTab(waiting: number): void {
  latest = waiting;
  document.title = tabTitle(waiting);
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]'); if (!link) return;
  if (waiting <= 0) { link.href = ICON; return; }
  // The count may change while the icon loads; only the latest one is drawn. Without the icon, the title still says it.
  void loadIcon().then((img) => { if (latest === waiting) link.href = badgedIcon(img, waiting) ?? ICON; }).catch(() => undefined);
}
