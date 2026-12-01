/** Kiosk shell state and window integration. Server authentication remains authoritative. */
export const adminRoutes = { workspace: '/admin', history: '/admin/history', admin: '/admin/templates', luts: '/admin/filters', settings: '/admin/events', health: '/admin/health' };
const kioskStorageKey = 'photobooth.kiosk.locked';

export function kioskLocked()
{
    try { return localStorage.getItem(kioskStorageKey) === '1'; }
    catch { return false; }
}

export function storeKioskLock(ui)
{
    try {
        if (ui === 'admin') localStorage.removeItem(kioskStorageKey);
        else localStorage.setItem(kioskStorageKey, '1');
    } catch { /* The current route still protects reload when storage is unavailable. */ }
}

export function syncShellRoute(user, ui, view)
{
    const path = !user ? (kioskLocked() || ui !== 'admin' ? '/booth' : '/login') : ui === 'admin' ? (adminRoutes[view] || '/admin') : '/booth';
    if (location.pathname !== path) history.replaceState(null, '', path);
}

export async function setFullscreen(enabled, browser = true)
{
    try {
        if (window.boothKiosk) {
            await window.boothKiosk.setFullscreen(enabled);
        } else if (enabled && browser && !document.fullscreenElement && document.documentElement.requestFullscreen) {
            await document.documentElement.requestFullscreen();
        } else if (!enabled && document.fullscreenElement) {
            await document.exitFullscreen();
        }
    } catch { /* Browser fullscreen requires a fresh user gesture; keep the booth usable. */ }
}
