/** Local-only operator booth. Server revisions, pinned configuration and jobs are authoritative. */
import { BrowserCamera, parseCubeLut, LutCanvasRenderer } from './browser-camera.js';
import { DccCamera } from './dcc-camera.js';
import { createApiClient, sleep, uuid } from './api-client.js';
import { adminRoutes, kioskLocked, storeKioskLock, syncShellRoute, setFullscreen } from './kiosk-shell.js';
const $ = (id) => document.getElementById(id);
const browserMode = document.body.dataset.camera === 'browser';
const dccMode = document.body.dataset.camera === 'digicamcontrol';
const browserCamera = new BrowserCamera($('webcam-video'), $('webcam-status'), $('camera-badge'), $('webcam-device'), updateCropGuide, $('btn-webcam-mirror'), $('webcam-lut-canvas'));
const lutCache = new Map();
const frameLayerCache = new Map();
let thumbLutCanvas = null, thumbLutRenderer = null;
const state = {
    user: null, csrf: null, session: null, step: 1, view: 'workspace', ui: 'admin', busy: false, dashboardEvent: null,
    settings: null, eventPreviews: [], copies: 1, runBranding: null, welcomeError: '', completeTimer: null, unlockSessionId: null, retakeSlot: null,
    layouts: [], templates: [], presets: [], share: null, previewKey: null,
    selectionPreviewKey: null, previewReady: false, renderError: '', job: null, history: [], cursor: null,
    detail: null, print: null, resolve: null, templatePreview: null, sampleGeneration: 0,
    cameraAttempted: false, cameraStarting: null, lutEditor: null, lutQuery: '', captureSlot: null,
};
const api = createApiClient(() => state.csrf);
const dccCamera = dccMode ? new DccCamera($('live-preview-img'), $('camera-badge'), $('dcc-status'), api) : null;
const labels = { NEW: 'Chưa chụp', CAPTURING: 'Đang chụp', CAPTURED: 'Đã chụp', RENDERING: 'Đang ghép ảnh', REVIEW: 'Chờ duyệt', FINALIZED: 'Đã duyệt', CLOSED: 'Đã hoàn tất', CANCELLED: 'Đã hủy' };
const stepTitles = { 1: 'Chọn bố cục ảnh', 3: 'Chọn filter yêu thích', 4: 'Chọn template yêu thích' };
const descriptions = { 1: 'Chọn số lượng và vị trí ảnh trước khi chụp.', 3: 'Chọn màu và làm đẹp cho bộ ảnh vừa chụp.', 4: 'Chọn khung trang trí cho bộ ảnh của bạn.' };
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const code = (id) => `PB-${id.slice(0, 8).toUpperCase()}`;


function toast(message, error = false)
{
    const item = document.createElement('div');
    item.className = `toast${error ? ' error' : ''}`;
    item.textContent = message;
    $('toast-container').append(item);
    setTimeout(() => item.remove(), 5000);
}


async function run(action)
{
    if (state.busy) return;
    state.busy = true;
    render();
    try {
        await action();
    } catch (error) {
        toast(error.message || 'Không kết nối được hệ thống.', true);
        if (error.status === 401) {
            signOut();
        } else if (state.session) {
            try {
                await loadSession(state.session.id);
                if (state.ui === 'booth' && ['CLOSED', 'CANCELLED'].includes(state.session.state)) {
                    resetPhotoSession();
                    setUi('welcome');
                }
            } catch { /* Preserve the error message. */ }
        }
    } finally {
        state.busy = false;
        state.job = null;
        render();
    }
}

async function loadSession(id, restoreStep = false)
{
    const session = await api('GET', `/sessions/${id}`);
    if (state.session?.id !== id) state.share = null;
    if (state.session?.id !== id) state.copies = 1;
    state.session = session;
    if (restoreStep) state.step = session.ui_step;
    return session;
}

function setUi(ui)
{
    state.ui = ui;
    storeKioskLock(ui);
}

function syncRoute()
{
    syncShellRoute(state.user, state.ui, state.view);
}

async function loadDashboardEvent()
{
    try {
        state.dashboardEvent = state.user?.role === 'admin'
            ? await api('GET', '/admin/settings?status=1')
            : { configuration: (await api('GET', '/event/branding')).branding };
    } catch { state.dashboardEvent = null; }
}

async function loadRunBranding()
{
    state.runBranding = await api('GET', '/event/branding');
}

function setBrandImage(id, url)
{
    const image = $(id);
    const valid = typeof url === 'string' && /^data:image\/(png|jpeg);base64,/i.test(url);
    image.hidden = !valid;
    if (valid) {
        if (image.getAttribute('src') !== url) image.src = url;
    } else image.removeAttribute('src');
}

function resetPhotoSession()
{
    clearTimeout(state.completeTimer);
    state.completeTimer = null;
    state.session = null;
    state.step = 1;
    state.templates = [];
    state.share = null;
    state.copies = 1;
    state.print = null;
    state.resolve = null;
    state.detail = null;
    state.unlockSessionId = null;
    state.templatePreview = null;
    state.previewKey = null;
    state.selectionPreviewKey = null;
    state.previewReady = false;
    state.renderError = '';
    state.job = null;
    state.captureSlot = null;
    state.retakeSlot = null;
    state.lutQuery = '';
    state.welcomeError = '';
    state.cameraAttempted = false;
    frameLayerCache.clear();
    const canvas = $('selection-preview');
    canvas.dataset.generation = String(++state.sampleGeneration);
    canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = true;
    $('selection-preview-status').hidden = false;
    $('selection-preview-status').textContent = 'Đang ghép ảnh xem trước…';
    for (const id of ['collage-preview-img', 'modal-qr-img', 'modal-print-thumb']) {
        $(id).removeAttribute('src');
        $(id).hidden = true;
    }
    $('review-placeholder').hidden = false;
    $('modal-qr-url').textContent = '';
    $('modal-qr-expires').textContent = '';
    $('modal-qr-open-link').removeAttribute('href');
    $('modal-qr-open-link').hidden = true;
    for (const id of ['slots-container', 'retake-choices', 'session-prints-list', 'selection-cards', 'modal-history-body', 'toast-container']) $(id).replaceChildren();
    $('filter-search').value = '';
    $('print-copies').value = '1';
    $('modal-print-copies').value = '1';
    $('beauty-advanced').open = false;
    $('capture-camera-tools').open = false;
    $('kiosk-unlock-password').value = '';
    $('kiosk-cancel-active').checked = false;
    document.querySelectorAll('.modal-backdrop').forEach((element) => { element.hidden = true; });
    syncLiveView();
    browserCamera.setFilter(null, 100, 'Gốc');
}

function showWelcome()
{
    clearTimeout(state.completeTimer);
    state.completeTimer = null;
    if (!state.user || state.ui !== 'complete') return;
    setUi('welcome');
    render();
}

function showComplete()
{
    resetPhotoSession();
    setUi('complete');
    state.completeTimer = setTimeout(showWelcome, 3000);
}

async function showAdminView(view)
{
    if (state.ui !== 'admin' || !state.user) return;
    if (['admin', 'luts', 'settings'].includes(view) && state.user.role !== 'admin') return;
    if (view === 'settings' && state.session) return;
    state.view = view;
    if (view === 'history') await loadHistory();
    else if (view === 'admin') await loadAdmin();
    else if (view === 'luts') await loadLuts();
    else if (view === 'settings') await loadSettings();
    else if (view === 'health') await health();
    else if (view === 'workspace') await loadDashboardEvent();
}

function enterBooth()
{
    const opening = state.ui === 'admin';
    setUi(state.session ? 'booth' : 'welcome');
    state.view = 'workspace';
    render();
    if (opening) void setFullscreen(true);
}

async function startBoothRun()
{
    if (state.ui !== 'admin' || !state.user) return;
    const active = (await api('GET', '/sessions/active')).active_session;
    await loadRunBranding();
    resetPhotoSession();
    state.session = active;
    state.step = active?.ui_step || 1;
    await loadSessionTemplates();
    enterBooth();
    if (state.session?.active_job) await waitJob(state.session.active_job.id);
}

async function startPhotoSession()
{
    if (state.ui !== 'welcome' || !state.user) return;
    state.welcomeError = '';
    try {
        if (!state.runBranding) await loadRunBranding();
        const active = (await api('GET', '/sessions/active')).active_session;
        if (!active) {
            const [presets, layouts] = await Promise.all([api('GET', '/presets'), api('GET', '/layouts')]);
            state.presets = presets.presets;
            state.layouts = layouts.items;
        }
        resetPhotoSession();
        state.session = active || await api('POST', '/sessions', {});
        state.step = state.session.ui_step || 1;
        await loadSessionTemplates();
        enterBooth();
        if (state.session.active_job) await waitJob(state.session.active_job.id);
    } catch (error) {
        if (state.ui === 'welcome') state.welcomeError = error.message || 'Không thể bắt đầu lượt chụp. Vui lòng thử lại.';
        throw error;
    }
}

function openKioskUnlock()
{
    if (state.busy || !state.user || state.ui === 'admin') return;
    const session = state.session;
    state.unlockSessionId = session?.id || null;
    const cancellable = Boolean(session && !session.active_job && !session.print_summary?.has_active && !session.print_summary?.has_unknown
        && ['NEW', 'CAPTURED', 'REVIEW'].includes(session.state));
    $('kiosk-unlock-description').textContent = !session
        ? 'Xác thực người vận hành để kết thúc phiên và về bàn vận hành.'
        : cancellable ? 'Đang có lượt chụp chưa hoàn tất. Bạn có thể quay lại hoàn thành, hoặc xác nhận hủy lượt này để kết thúc phiên.'
            : 'Hãy hoàn tất lượt chụp và xử lý tác vụ đang chạy trước khi kết thúc phiên. Không có ảnh hoặc lệnh in nào bị tự động hủy.';
    $('kiosk-cancel-wrap').hidden = !cancellable;
    $('kiosk-cancel-active').checked = false;
    $('btn-kiosk-unlock-submit').disabled = Boolean(session && !cancellable);
    $('kiosk-unlock-username').value = state.user.username;
    $('kiosk-unlock-password').value = '';
    $('kiosk-unlock-error').hidden = true;
    $('modal-kiosk-unlock').hidden = false;
    $('kiosk-unlock-password').focus();
}

async function enter(fromLogin = false)
{
    const [presets, layouts, active] = await Promise.all([
        api('GET', '/presets'), api('GET', '/layouts'), api('GET', '/sessions/active'),
    ]);
    state.presets = presets.presets;
    state.layouts = layouts.items;
    state.session = active.active_session;
    await loadSessionTemplates();
    state.step = state.session?.ui_step || 1;
    state.view = 'workspace';
    const initialPath = location.pathname;
    if (kioskLocked() || state.ui !== 'admin' || (!fromLogin && initialPath === '/booth')) {
        setUi(state.session ? 'booth' : 'welcome');
        // Authentication renewal must resume the run, not expose Admin.
        try { await loadRunBranding(); } catch (error) {
            if (error.status === 401) throw error;
            state.welcomeError = 'Không tải được nhận diện sự kiện. Vui lòng thử lại khi bắt đầu lượt chụp.';
        }
    } else {
        setUi('admin');
        const requested = Object.keys(adminRoutes).find((view) => adminRoutes[view] === initialPath);
        if (!fromLogin && requested) await showAdminView(requested);
        else await loadDashboardEvent();
    }
    render();
    if (state.ui !== 'admin') void setFullscreen(true, false);
    await health();
    if (state.session?.active_job) {
        const jobId = state.session.active_job.id;
        if (state.busy) await waitJob(jobId);
        else await run(() => waitJob(jobId));
    }
}

async function loadSessionTemplates()
{
    frameLayerCache.clear();
    state.copies = 1;
    state.templates = state.session ? (await api('GET', '/templates?session_id=' + state.session.id)).items : [];
}

function signOut()
{
    const resumeRun = kioskLocked() || state.ui !== 'admin';
    closeLutEditor();
    state.user = null;
    state.csrf = null;
    resetPhotoSession();
    state.settings = null;
    state.dashboardEvent = null;
    state.runBranding = null;
    state.ui = resumeRun ? 'welcome' : 'admin';
    state.view = 'workspace';
    if (resumeRun) storeKioskLock('welcome');
    render();
    if (resumeRun) void setFullscreen(true, false);
    else void setFullscreen(false);
}

function layoutFor(session = state.session)
{
    return state.layouts.find((item) => item.id === session?.layout_id);
}

function templateFor(session = state.session)
{
    return session?.template || state.templates.find((item) => item.id === session?.template_id && item.version === session.template_version);
}

function allCaptured()
{
    return state.session && state.session.slots.length === state.session.capture_count && state.session.slots.every((slot) => slot.photo);
}

function printAction(session, finalId)
{
    return session.state === 'CLOSED' || session.print_summary.requests.some((request) =>
        request.final_asset_id === finalId && request.action === 'print' &&
        (request.status !== 'FAILED' || request.resolution_outcome === 'observed_completed')
    ) ? 'reprint' : 'print';
}

function liveViewVisible()
{
    return Boolean(state.user && state.session) && state.ui === 'booth' && state.step === 2;
}

function syncLiveView()
{
    const visible = liveViewVisible();
    $('liveview-panel').hidden = !visible;
    const previewVisible = Boolean(state.user && state.session) && state.ui === 'booth' && [3, 4].includes(state.step);
    $('selection-preview-panel').hidden = !previewVisible;
    $('workspace-stage').classList.toggle('single-column-stage', !visible && !previewVisible);
    if (!visible) {
        $('capture-camera-tools').open = false;
        state.cameraAttempted = false;
        if (browserMode && browserCamera.stream) browserCamera.stop();
        dccCamera?.stop();
        return;
    }
    if (document.body.dataset.mock === 'true' && !$('live-preview-img').hasAttribute('src')) {
        $('live-preview-img').src = '/custom/assets/mock-preview/frame-1.jpg';
    }
    if (state.cameraAttempted || state.cameraStarting || (!browserMode && !dccMode)) return;
    state.cameraAttempted = true;
    state.cameraStarting = (browserMode ? browserCamera.open($('webcam-device').value) : dccCamera.start())
        .then(() => {
            if (!liveViewVisible()) {
                if (browserMode) browserCamera.stop();
                else dccCamera.stop();
                return;
            }
            syncCaptureLut(state.session);
            updateCropGuide();
        })
        .catch((error) => { (dccMode ? $('dcc-status') : $('webcam-status')).textContent = error.message + ' Bấm Bật camera để thử lại.'; })
        .finally(() => { state.cameraStarting = null; render(); });
}

function render()
{
    const loggedIn = Boolean(state.user);
    const session = state.session;
    const admin = loggedIn && state.ui === 'admin';
    const booth = loggedIn && state.ui === 'booth' && Boolean(session);
    const complete = loggedIn && state.ui === 'complete';
    const welcome = loggedIn && state.ui === 'welcome';
    if (session?.configuration_locked && state.step === 1) state.step = 2;
    if (session && !allCaptured() && state.step > 2) state.step = session.configuration_locked ? 2 : 1;
    if (session?.state === 'FINALIZED') state.step = 5;
    document.body.dataset.ui = !loggedIn ? 'login' : admin ? 'admin' : 'booth';
    document.body.dataset.boothScreen = booth && state.step === 2 ? 'capture' : welcome ? 'welcome' : complete ? 'complete' : '';
    const branding = state.runBranding?.branding;
    const eventName = session?.event?.name || branding?.name || '';
    const color = session?.event?.color || branding?.color;
    const validColor = typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
    // A light event color is suitable for decoration but not for white-text buttons.
    document.body.style.setProperty('--event-accent', validColor ? color : '#743C70');
    $('booth-event-brand').textContent = eventName;
    $('booth-event-brand').hidden = !(booth || welcome || complete) || !eventName;
    $('welcome-event-name').textContent = branding?.name || '';
    $('welcome-event-name').hidden = !branding?.name;
    $('welcome-event-footer').textContent = branding?.footer || '';
    $('welcome-event-footer').hidden = !branding?.footer;
    setBrandImage('welcome-logo', welcome ? state.runBranding?.logo_url : null);
    setBrandImage('welcome-banner', welcome ? state.runBranding?.banner_url : null);
    $('welcome-error').textContent = state.welcomeError;
    $('welcome-error').hidden = !state.welcomeError;
    $('btn-start-photo-session').disabled = state.busy;
    $('btn-start-photo-session').textContent = session ? 'TIẾP TỤC LƯỢT CHỤP →' : 'BẮT ĐẦU CHỤP →';
    $('login-purpose').textContent = kioskLocked() ? 'Phiên vận hành đang mở. Người vận hành cần đăng nhập lại để tiếp tục.' : 'Đăng nhập để vận hành photobooth.';
    $('btn-login-submit').disabled = state.busy;
    $('admin-header-label').hidden = !admin;
    $('btn-kiosk-operator').hidden = !(booth || welcome);
    $('btn-kiosk-operator').disabled = state.busy;
    $('btn-kiosk-fullscreen').hidden = !(booth || complete || welcome) || Boolean(window.boothKiosk) || Boolean(document.fullscreenElement);
    syncRoute();
    syncLiveView();
    $('login-view').hidden = loggedIn;
    $('auth-user-bar').hidden = !admin;
    $('complete-view').hidden = !complete;
    $('welcome-view').hidden = !welcome;
    $('workspace-view').hidden = !(booth || (admin && state.view === 'workspace'));
    for (const view of ['history', 'admin', 'luts', 'settings']) $(view + '-view').hidden = !admin || state.view !== view;
    $('health-panel').hidden = !admin || state.view !== 'health';
    $('admin-dashboard').hidden = !admin || state.view !== 'workspace';
    $('workspace-stage').hidden = !booth;
    $('wizard-nav').hidden = !booth;
    for (const id of ['selection-panel', 'capture-panel', 'review-panel', 'wizard-footer']) $(id).hidden = true;
    $('configuration-summary').hidden = !admin || !session?.configuration_locked;
    $('configuration-summary').textContent = session?.configuration_locked ? `Bố cục: ${layoutFor()?.name || session.layout_id} · Filter: ${session.lut?.name || session.selected_lut} (${session.lut_intensity}%) · Khung: ${session.template?.name || session.template_id}` : '';
    if (!loggedIn) return;
    $('current-user-display').textContent = state.user.username;
    $('current-role-badge').textContent = state.user.role === 'admin' ? 'Quản trị viên' : 'Người vận hành';
    $('btn-nav-admin').hidden = state.user.role !== 'admin';
    $('btn-nav-luts').hidden = state.user.role !== 'admin';
    $('btn-nav-settings').hidden = state.user.role !== 'admin';
    $('btn-nav-settings').disabled = state.busy || Boolean(session);
    $('event-settings-fields').disabled = state.busy || Boolean(session) || state.settings?.locked !== false;
    $('settings-lock').hidden = !session && !state.settings?.locked;
    $('btn-import-luts').disabled = state.busy;
    updateLutButtons();
    const navViews = { workspace: 'workspace', history: 'history', admin: 'admin', luts: 'luts', settings: 'settings', health: 'health' };
    for (const [name, view] of Object.entries(navViews)) {
        const button = $('btn-nav-' + name);
        if (admin && state.view === view) button.setAttribute('aria-current', 'page');
        else button.removeAttribute('aria-current');
        if (name !== 'settings') button.disabled = state.busy;
    }
    $('empty-session').hidden = Boolean(session);
    $('dashboard-active').hidden = !session;
    $('btn-new-session').disabled = state.busy || Boolean(session);
    $('btn-resume-session').disabled = state.busy || !session;
    $('btn-restart-session').hidden = !session;
    $('btn-restart-session').disabled = state.busy || Boolean(session?.active_job);
    $('session-code-display').textContent = session ? code(session.id) : 'Chưa có phiên đang mở';
    $('session-state-badge').textContent = session ? `${labels[session.state]} · rev ${session.revision}` : '';
    $('session-event-name').textContent = session?.event?.name || '';
    $('session-event-name').hidden = !session?.event?.name;
    $('dashboard-event-name').textContent = session?.event?.name || state.dashboardEvent?.configuration?.name || 'Sự kiện hiện tại';
    $('dashboard-quota').textContent = quotaLabel(session?.print_quota || state.dashboardEvent?.quota);
    $('btn-complete-return').disabled = state.busy;
    if (!booth) {
        syncCaptureLut(null);
        return;
    }
    const final = session.state === 'FINALIZED';
    const displayStep = final ? 6 : state.step;
    document.querySelectorAll('[data-step]').forEach((button) => {
        const step = Number(button.dataset.step);
        button.disabled = state.busy || (final ? step !== 6 : step === 6 || (step === 1 && session.configuration_locked) || (step >= 3 && !allCaptured()));
        if (step === displayStep) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
        button.classList.toggle('step-complete', step < displayStep);
    });
    $('wizard-footer').hidden = state.step === 5;
    const capturePending = state.step === 2 && (!allCaptured() || state.retakeSlot !== null);
    $('btn-auto-capture-all').hidden = !capturePending;
    $('btn-next').hidden = capturePending;
    $('wizard-progress').textContent = displayStep + ' / 6';
    $('btn-back').disabled = state.busy || state.step === 1 || (state.step === 2 && session.configuration_locked);
    $('btn-next').disabled = state.busy || capturePending;
    $('btn-next').textContent = ({ 1: 'Sang chụp ảnh →', 2: 'Chọn filter →', 3: 'Chọn template →', 4: 'Xem ảnh ghép →' })[state.step] || 'Tiếp tục →';
    if ([1, 3, 4].includes(state.step)) renderSelection();
    else if (state.step === 2) renderCapture();
    else renderReview();
    syncCaptureLut(session);
    updateCropGuide();
}

function renderSelection()
{
    $('selection-panel').hidden = false;
    $('selection-title').textContent = `✦ ${stepTitles[state.step]}`;
    $('selection-description').textContent = descriptions[state.step];
    $('configuration-note').textContent = state.step === 1 ? 'Bố cục được giữ cố định khi bắt đầu chụp.' : 'Ảnh gốc được giữ nguyên. Lựa chọn áp dụng cho bản ảnh ghép mới.';
    const session = state.session;
    $('filter-search-wrap').hidden = state.step !== 3;
    if (document.activeElement !== $('filter-search')) $('filter-search').value = state.lutQuery;
    let items;
    if (state.step === 3) {
        const available = [...state.presets];
        if (!available.some((item) => item.id === session.selected_lut && item.version === session.lut_version)) available.unshift(session.lut);
        items = available.filter((item) => item.name.toLocaleLowerCase('vi').includes(state.lutQuery.toLocaleLowerCase('vi'))).map((preset) => ({ ...preset, image:preset.sample_url, attr:'data-lut-id', detail:`${preset.intensity}%${preset.readonly ? '' : ` · v${preset.version}`}`, selected:preset.id === session.selected_lut && preset.version === session.lut_version }));
    } else if (state.step === 1) {
        items = state.layouts.filter((layout) => layout.id === session.layout_id || state.templates.some((template) => template.layout_id === layout.id)).map((layout) => ({ id: layout.id, name: layout.name, detail: `${layout.capture_count} ảnh`, image: layout.thumbnail, attr: 'data-layout-id', selected: layout.id === session.layout_id }));
    } else {
        items = state.templates.filter((item) => item.layout_id === session.layout_id).map((item) => ({ ...item, image: item.preview_url, detail: item.text_slots ? '' : 'Khung cố định', attr: 'data-template-id', selected: item.id === session.template_id && item.version === session.template_version }));
    }
    $('selection-cards').className = `selection-cards ${state.step === 1 ? 'layout-cards' : state.step === 4 ? 'template-cards' : 'filter-cards'}`;
    $('selection-cards').innerHTML = items.map((item) => `<button type="button" class="choice-card ${item.selected ? 'selected' : ''}" ${item.attr}="${esc(item.id)}" ${item.version ? `data-version="${esc(item.version)}"` : ''} ${item.style ? `data-style="${esc(item.style)}"` : ''} aria-pressed="${Boolean(item.selected)}" ${state.busy ? 'disabled' : ''}><div class="choice-image"><img src="${esc(item.image)}" alt=""><span class="choice-check" aria-hidden="true">✓</span></div><strong>${esc(item.name)}</strong>${item.detail ? `<small>${esc(item.detail)}</small>` : ''}</button>`).join('');
    $('selection-cards').querySelectorAll('button').forEach((button) => button.addEventListener('click', () => run(async () => {
        const update = button.dataset.lutId ? { lut_id: button.dataset.lutId, lut_version:button.dataset.version } : button.dataset.layoutId ? { layout_id: button.dataset.layoutId } : { template_id: button.dataset.templateId, template_version: button.dataset.version };
        await configure(update);
    })));
    const beautyBox = $('beauty-settings');
    if (beautyBox) {
        beautyBox.hidden = state.step !== 3;
        if (state.step === 3 && session.beauty) {
            const currentPreset = session.beauty.preset || 'natural';
            document.querySelectorAll('.beauty-preset-btn').forEach((btn) => {
                const p = btn.dataset.beautyPreset;
                btn.classList.toggle('active', p === currentPreset);
                btn.disabled = state.busy;
            });
            if ($('val-smooth')) $('val-smooth').textContent = `${session.beauty.smooth}%`;
            if ($('range-smooth')) {
                $('range-smooth').value = session.beauty.smooth;
                $('range-smooth').disabled = state.busy;
            }
            if ($('val-brighten')) $('val-brighten').textContent = `${session.beauty.brighten}%`;
            if ($('range-brighten')) {
                $('range-brighten').value = session.beauty.brighten;
                $('range-brighten').disabled = state.busy;
            }
            if ($('val-tone')) $('val-tone').textContent = `${session.beauty.tone}%`;
            if ($('range-tone')) {
                $('range-tone').value = session.beauty.tone;
                $('range-tone').disabled = state.busy;
            }
        }
    }
    if (!$('selection-preview-panel').hidden) renderCapturedPreview(session);
}

function renderCapturedPreview(session)
{
    const layout = layoutFor(session);
    const template = templateFor(session);
    const key = JSON.stringify([
        session.id, layout?.id, template?.id, template?.version,
        session.selected_lut, session.lut_version, session.lut_intensity,
        session.slots.map((slot) => slot.photo.id),
    ]);
    if (state.selectionPreviewKey === key) return;
    state.selectionPreviewKey = key;
    const preview = $('selection-preview');
    const status = $('selection-preview-status');
    preview.hidden = true;
    status.hidden = false;
    status.textContent = 'Đang ghép ảnh xem trước…';
    paintSample(preview, layout, template, session.lut, session)
        .then((painted) => {
            if (!painted || state.selectionPreviewKey !== key) return;
            preview.hidden = false;
            status.hidden = true;
        })
        .catch(() => {
            if (state.selectionPreviewKey !== key) return;
            state.selectionPreviewKey = null;
            status.textContent = 'Không tải được ảnh xem trước. Hãy thử chọn lại màu hoặc khung.';
        });
}

async function configure(update)
{
    const updated = await api('POST', `/sessions/${state.session.id}/configuration`, { revision: state.session.revision, ...update });
    state.session = updated;
    if (updated.template_fallback) toast('Không có mẫu cùng phong cách. Đã chọn mẫu mặc định cho bố cục mới.');
}

function loadImage(url)
{
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('Không tải được tài nguyên ảnh.'));
        image.src = url;
    });
}

function previewLettering(template, session, frame)
{
    const text = session?.event?.frame || frame;
    if (!template.text_slots || !text || !Object.values(text).some(Boolean)) return null;
    const key = session ? `${session.id}:${template.id}:${template.version}` : null;
    if (key && frameLayerCache.has(key)) return frameLayerCache.get(key);
    const request = { template_id: template.id, template_version: template.version, ...(session ? { session_id: session.id } : { frame }) };
    const pending = api('POST', '/frame-text/preview', request)
        .then((result) => result.url ? loadImage(result.url) : null)
        .catch((error) => { if (key) frameLayerCache.delete(key); throw error; });
    if (key) frameLayerCache.set(key, pending);
    return pending;
}

async function paintSample(canvas, layout, template, lut = 'original', session = null, frame = null)
{
    if (!layout || !template) throw new Error('Chưa có template tương thích.');
    const generation = String(++state.sampleGeneration);
    canvas.dataset.generation = generation;
    const preset = typeof lut === 'string' ? state.presets.find((item) => item.id === lut) : lut;
    const captured = canvas === $('selection-preview');
    const [photos, overlay, background, cube, lettering] = await Promise.all([
        captured ? Promise.all(session.slots.map((slot) => loadImage(slot.photo.url))) : loadImage(preset.sample_url).then((photo) => layout.slots.map(() => photo)),
        loadImage(template.overlay_url),
        template.background_url ? loadImage(template.background_url) : Promise.resolve(null),
        captured ? getCubeLut(session) : Promise.resolve(null),
        previewLettering(template, session, frame),
    ]);
    if (canvas.dataset.generation !== generation) return false;
    if (cube) {
        const filterCanvas = document.createElement('canvas');
        const filter = new LutCanvasRenderer(filterCanvas);
        for (let index = 0; index < photos.length; index++) {
            if (filter.render(photos[index], cube, session.lut_intensity / 100)) {
                const copy = document.createElement('canvas');
                copy.width = filterCanvas.width; copy.height = filterCanvas.height;
                copy.getContext('2d').drawImage(filterCanvas, 0, 0);
                photos[index] = copy;
            }
        }
        // This short-lived renderer is only for the paper preview.
        filter.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0, 0, 1181, 1748);
    if (background) context.drawImage(background, 0, 0, 1181, 1748);
    for (const [index, slot] of layout.slots.entries()) {
        const photo = photos[index];
        const scale = Math.max(slot.width / photo.width, slot.height / photo.height);
        const width = slot.width / scale, height = slot.height / scale;
        context.drawImage(photo, (photo.width - width) / 2, (photo.height - height) / 2, width, height, slot.x, slot.y, slot.width, slot.height);
    }
    context.drawImage(overlay, 0, 0, 1181, 1748);
    if (lettering) context.drawImage(lettering, 0, 0, 1181, 1748);
    return true;
}

function renderCapture()
{
    $('capture-panel').hidden = false;
    const session = state.session;
    const retake = state.retakeSlot;
    $('capture-title').textContent = 'Ảnh';
    $('capture-progress').textContent = retake ? 'Ảnh ' + retake : `${session.accepted_slots} / ${session.capture_count}`;
    $('slots-container').innerHTML = session.slots.map((slot) => `<div class="slot-card${retake === slot.slot ? ' retake-selected' : ''}" data-photo-version="${slot.photo?.version || 0}" aria-label="Ảnh ${slot.slot}: ${slot.photo ? 'đã chụp' : 'chờ chụp'}"><div class="slot-thumb-box">${slot.photo ? `<img src="${esc(slot.photo.url)}" data-raw-src="${esc(slot.photo.url)}" alt="Ảnh ${slot.slot}">` : '<span aria-hidden="true">◎</span>'}</div><div class="slot-label"><strong>${slot.slot}</strong><small>${slot.photo ? '✓ Đã chụp' : 'Chờ chụp'}</small></div></div>`).join('');
    $('btn-auto-capture-all').disabled = state.busy || (!retake && allCaptured()) || Boolean(session.active_job);
    $('btn-auto-capture-all').textContent = retake ? 'Chụp ảnh ' + retake : session.accepted_slots ? 'Chụp ảnh còn lại' : 'Chụp ảnh';
    $('countdown-overlay').hidden = !state.job;
    if (state.job) {
        $('countdown-number').textContent = state.job.phase?.startsWith('countdown-') ? state.job.phase.split('-')[1] : '…';
        $('countdown-label').textContent = state.job.phase?.startsWith('countdown') ? 'Sẵn sàng tạo dáng nhé!' : 'Đang nhận ảnh…';
    }
    for (const id of ['btn-webcam-enable', 'btn-webcam-switch', 'btn-webcam-mirror', 'btn-webcam-stop', 'webcam-device']) $(id).disabled = state.busy;
    for (const id of ['btn-dcc-enable', 'btn-dcc-stop']) $(id).disabled = state.busy;
    updateCropGuide();
}

async function getCubeLut(session)
{
    if (!session || !session.selected_lut || session.selected_lut === 'original' || !session.lut_intensity) return null;
    const key = `${session.selected_lut}/${session.lut_version}/${session.lut?.sha256 || ''}`;
    if (lutCache.has(key)) return lutCache.get(key);
    const promise = fetch(`/custom/api/catalog/luts/${encodeURIComponent(session.selected_lut)}/${encodeURIComponent(session.lut_version)}/filter.cube`, { credentials: 'same-origin' })
        .then((res) => (res.ok ? res.text() : ''))
        .then((text) => (text ? parseCubeLut(text) : null))
        .catch(() => null);
    lutCache.set(key, promise);
    return promise;
}

async function syncCaptureLut(session = state.session)
{
    if (!liveViewVisible()) { $('webcam-lut-canvas').hidden = true; return; }
    const lutData = await getCubeLut(session);
    if (state.session !== session || !liveViewVisible()) return;
    browserCamera.setFilter(lutData, session.lut_intensity, session.lut?.name || session.selected_lut);
    const lutCanvas = $('webcam-lut-canvas');
    if (!browserMode && lutCanvas) {
        lutCanvas.classList.remove('mirrored');
        const mockImg = $('live-preview-img');
        if (lutData && session.lut_intensity > 0 && mockImg && !mockImg.hidden && mockImg.complete && mockImg.naturalWidth > 0) {
            if (browserCamera.lutRenderer?.render(mockImg, lutData, session.lut_intensity / 100)) {
                lutCanvas.hidden = false;
            }
        } else {
            lutCanvas.hidden = true;
        }
    }
    if (lutData && session.lut_intensity > 0) {
        if (!thumbLutCanvas) {
            thumbLutCanvas = document.createElement('canvas');
            thumbLutRenderer = new LutCanvasRenderer(thumbLutCanvas);
        }
        const tag = `${session.selected_lut}:${session.lut_version}:${session.lut_intensity}`;
        $('slots-container').querySelectorAll('img[data-raw-src]').forEach((img) => {
            const applyThumb = () => {
                if (img.dataset.lutApplied === tag || !img.naturalWidth) return;
                if (thumbLutRenderer.render(img, lutData, session.lut_intensity / 100)) {
                    img.dataset.lutApplied = tag;
                    img.src = thumbLutCanvas.toDataURL('image/jpeg', 0.9);
                }
            };
            if (img.complete && img.naturalWidth > 0) applyThumb();
            else img.addEventListener('load', applyThumb, { once: true });
        });
    }
}

function updateCropGuide()
{
    fitBrowserPreview();
    const empty = state.captureSlot || state.retakeSlot || state.session?.slots.find((slot) => !slot.photo)?.slot || 1;
    const slot = layoutFor()?.slots.find((item) => item.slot === empty);
    if (slot) {
        const ratio = slot.width / slot.height;
        const source = browserMode ? $('webcam-video') : $('live-preview-img');
        const sourceWidth = source.videoWidth || source.naturalWidth || 2;
        const sourceHeight = source.videoHeight || source.naturalHeight || 1;
        const box = $('crop-guide').parentElement;
        if (!box.clientWidth || !box.clientHeight) return;
        const scale = Math.min(box.clientWidth / sourceWidth, box.clientHeight / sourceHeight);
        const width = sourceWidth * scale, height = sourceHeight * scale;
        const cropWidth = Math.min(width, height * ratio);
        const cropHeight = Math.min(height, width / ratio);
        $('crop-guide').style.width = `${cropWidth / box.clientWidth * 100}%`;
        $('crop-guide').style.height = `${cropHeight / box.clientHeight * 100}%`;
    }
}

function fitBrowserPreview()
{
    if (!liveViewVisible() || $('workspace-view').hidden) return;
    const box = $('crop-guide').parentElement;
    if (document.body.dataset.boothScreen === 'capture') {
        box.style.removeProperty('--camera-preview-height');
        return;
    }
    if (window.innerWidth <= 800) {
        box.style.removeProperty('--camera-preview-height');
        return;
    }
    const column = box.parentElement;
    if (!column.clientWidth) return;
    const footer = $('wizard-footer');
    const footerStyle = getComputedStyle(footer);
    const workspaceStyle = getComputedStyle($('workspace-view'));
    const boxStyle = getComputedStyle(box);
    const borders = parseFloat(boxStyle.borderTopWidth) + parseFloat(boxStyle.borderBottomWidth);
    const contentWidth = column.clientWidth - parseFloat(boxStyle.borderLeftWidth) - parseFloat(boxStyle.borderRightWidth);
    const source = browserMode ? $('webcam-video') : $('live-preview-img');
    const sourceWidth = source.videoWidth || source.naturalWidth;
    const sourceHeight = source.videoHeight || source.naturalHeight;
    const ratio = sourceWidth && sourceHeight ? sourceWidth / sourceHeight : 16 / 9;
    const fullHeight = contentWidth / ratio + borders;
    const controlsHeight = column.offsetHeight - box.offsetHeight;
    const footerHeight = footer.offsetHeight + parseFloat(footerStyle.marginTop) + parseFloat(footerStyle.marginBottom);
    const panelTop = $('liveview-panel').getBoundingClientRect().top;
    const available = window.innerHeight - panelTop - controlsHeight - footerHeight - parseFloat(workspaceStyle.paddingBottom) - 8;
    // Short or zoomed viewports may scroll; keep a useful viewfinder size.
    const height = Math.max(Math.min(320, fullHeight), Math.min(fullHeight, available));
    box.style.setProperty('--camera-preview-height', `${Math.floor(height)}px`);
}

async function waitJob(id)
{
    const sessionId = state.session.id;
    const limit = state.session.active_job?.type === 'render' ? 800 : 240;
    for (let attempt = 0; attempt < limit; attempt++) {
        let job;
        try {
            job = await api('GET', `/jobs/${id}`);
        } catch (error) {
            if (!(error instanceof TypeError) && ![502, 503, 504].includes(error.status)) throw error;
            await sleep(500);
            continue;
        }
        state.job = job;
        render();
        if (job.status === 'SUCCEEDED' || job.status === 'FAILED') {
            await loadSession(sessionId);
            state.job = null;
            if (job.status === 'FAILED') {
                state.renderError = job.error?.message || 'Tác vụ thất bại.';
                throw new Error(state.renderError);
            }
            return job;
        }
        await sleep(250);
    }
    throw new Error('Chưa nhận được kết quả worker. Tải lại trang để tiếp tục theo dõi, không tự chụp lại.');
}

async function capture(slot)
{
    const source = state.session.slots.find((item) => item.slot === slot);
    const operation = source.photo ? 'retake' : 'capture';
    const sessionId = state.session.id;
    const revision = state.session.revision;
    let payload = { revision };
    state.captureSlot = slot;
    try {
        if (browserMode) {
            if (!browserCamera.ready()) throw new Error('Bật camera và cho phép truy cập trước khi chụp.');
            for (let remaining = Number(document.body.dataset.countdown || 3); remaining > 0; remaining--) {
                if (!browserCamera.ready() || document.hidden) throw new Error('Camera bị ngắt hoặc màn hình đã ẩn. Bật lại camera rồi chụp lại.');
                state.job = { phase: `countdown-${remaining}` };
                render();
                await sleep(1000);
            }
            const blob = await browserCamera.photo();
            payload = new FormData();
            payload.append('revision', String(revision));
            payload.append('file', blob, 'camera.jpg');
        }
    } finally {
        state.job = null;
        state.captureSlot = null;
    }
    const job = await api('POST', `/sessions/${sessionId}/slots/${slot}/${operation}`, payload);
    await loadSession(state.session.id);
    await waitJob(job.job_id);
}

async function renderCollage(retryLkMagic = false)
{
    state.renderError = '';
    state.previewReady = false;
    state.previewKey = null;
    const job = await api('POST', `/sessions/${state.session.id}/render`, { revision: state.session.revision, retry_lkmagic: retryLkMagic });
    await loadSession(state.session.id);
    await waitJob(job.job_id);
}

function renderReview()
{
    $('review-panel').hidden = false;
    const session = state.session;
    const final = session.current_final;
    const renderData = session.current_render;
    const isFinal = session.state === 'FINALIZED' && final;
    const preview = isFinal ? final : renderData;
    const url = isFinal ? final.url : renderData?.preview_url;
    const key = preview ? `${session.id}:${preview.id}:${isFinal ? 'final' : 'review'}` : null;
    if (key !== state.previewKey) {
        state.previewKey = key;
        state.previewReady = false;
        $('collage-preview-img').hidden = true;
        $('review-placeholder').hidden = false;
        if (url) {
            loadImage(url).then((image) => {
                if (state.previewKey !== key) return;
                $('collage-preview-img').src = image.src;
                $('collage-preview-img').hidden = false;
                $('review-placeholder').hidden = true;
                state.previewReady = true;
                updateApproval();
            }).catch(() => {
                if (state.previewKey !== key) return;
                state.renderError = 'Không tải được bản xem trước. Hãy tải lại trang trước khi duyệt.';
                updateApproval();
            });
        }
    }
    $('review-heading').textContent = isFinal ? 'Ảnh của bạn đã sẵn sàng!' : 'Xem lại ảnh của bạn';
    $('review-style-actions').hidden = Boolean(isFinal);
    $('btn-review-filter').disabled = state.busy;
    $('btn-review-template').disabled = state.busy;
    $('session-print-history').hidden = !isFinal;
    $('post-finalize-actions').hidden = !isFinal;
    $('btn-close-session').hidden = !isFinal;
    $('btn-review-retake').disabled = state.busy || session.print_summary.has_active || session.print_summary.has_unknown;
    $('btn-retry-render').hidden = Boolean(preview) || Boolean(session.active_job);
    $('btn-retry-render').disabled = state.busy;
    $('btn-retry-lkmagic').hidden = session.state !== 'REVIEW' || renderData?.beauty_mode !== 'fallback';
    $('btn-retry-lkmagic').disabled = state.busy;
    updatePrintControls(session);
    $('btn-finalize-session').hidden = Boolean(isFinal);
    $('btn-close-session').disabled = state.busy || Boolean(session.active_job);
    renderShare();
    renderPrints(session);
    updateApproval();
}

function updateApproval()
{
    const session = state.session;
    $('btn-finalize-session').disabled = state.busy || !state.previewReady || session?.state !== 'REVIEW' || !session.current_render || Boolean(session.active_job);
    $('review-error').hidden = !state.renderError;
    $('review-error').textContent = state.renderError;
    $('render-status-text').textContent = session?.state === 'FINALIZED' ? 'Ảnh đã duyệt. In và QR dùng đúng ảnh này.' : state.renderError || (state.previewReady ? 'Kiểm tra ảnh rồi nhấn Duyệt ảnh và tạo QR.' : 'Đang chờ bản xem trước…');
    if (session?.current_render?.beauty_mode === 'fallback') $('render-status-text').textContent += ' Bộ ảnh này dùng Beauty dự phòng (MediaPipe).';
    if (!session?.current_render && session?.active_job && session.beauty?.enabled) {
        const progress = state.job?.beauty_progress;
        $('render-status-text').textContent = progress
            ? progress.done === progress.total ? 'Đang ghép ảnh…' : 'Đang làm đẹp ' + progress.done + '/' + progress.total + ' ảnh…'
            : 'Đang làm đẹp và ghép ảnh…';
    }
    if (session?.current_render?.beauty_warnings?.length) $('render-status-text').textContent += ' ⚠ Beauty gặp lỗi ở một số ảnh; đã giữ ảnh nguồn và tiếp tục ghép. Kiểm tra kỹ trước khi duyệt.';
}

async function issueShare(session = state.session)
{
    state.share = await api('POST', `/sessions/${session.id}/shares`, { revision: session.revision, final_asset_id: session.current_final.id });
    await loadSession(session.id);
    renderShare();
}

function renderShare()
{
    const share = state.share && new Date(state.share.expires_at).getTime() > Date.now() ? state.share : null;
    $('modal-qr-img').hidden = !share;
    $('qr-placeholder').hidden = Boolean(share);
    $('btn-open-qr-modal').textContent = share ? 'Xem mã QR' : 'Tạo mã QR';
    $('btn-open-qr-modal').disabled = state.busy;
    $('btn-revoke-qr').hidden = !share;
    $('btn-revoke-qr').disabled = state.busy;
    $('modal-qr-url').textContent = share?.url || '';
    $('modal-qr-expires').textContent = share ? `Hết hạn: ${new Date(share.expires_at).toLocaleString('vi-VN')}` : '';
    $('modal-qr-open-link').hidden = !share;
    if (share) {
        $('modal-qr-img').src = share.qr_data_uri;
        $('modal-qr-open-link').href = new URL(share.url).pathname;
    }
}

function quotaLabel(quota)
{
    if (!quota) return '';
    const mode = quota.mode === 'mock' ? 'In mô phỏng · ' : '';
    const total = quota.limit === null ? quota.printed : quota.printed + '/' + quota.limit;
    const pending = quota.reserved ? ' · Đang xử lý/đối chiếu ' + quota.reserved : '';
    const remaining = quota.remaining === null ? '' : ' · Còn có thể in ' + quota.remaining;
    return mode + 'Đã in ' + total + ' bản' + pending + remaining;
}

function maxCopies(quota)
{
    return Math.min(10, quota?.remaining ?? 10);
}

function validCopies(copies, quota)
{
    return Number.isInteger(copies) && copies >= 1 && copies <= maxCopies(quota);
}

function updatePrintControls(session)
{
    const quota = session.print_quota;
    const max = maxCopies(quota);
    const copies = state.copies;
    const counter = $('print-quota');
    counter.textContent = quotaLabel(quota);
    counter.classList.toggle('alert', quota?.remaining != null && (quota.remaining <= 10 || quota.remaining <= quota.limit * 0.1));
    const input = $('print-copies');
    input.max = Math.max(1, max);
    input.disabled = state.busy || !max;
    if (document.activeElement !== input) input.value = copies || '';
    $('print-minus').disabled = input.disabled || copies <= 1;
    $('print-plus').disabled = input.disabled || copies >= max;
    const final = session.current_final;
    const action = final && printAction(session, final.id) === 'reprint' ? 'In lại' : 'In ảnh';
    $('btn-open-print-modal').textContent = max ? action : 'Hết lượt in';
    $('btn-open-print-modal').disabled = input.disabled || !validCopies(copies, quota);
}

function renderPrints(session)
{
    $('session-prints-list').innerHTML = session.print_summary.requests.length ? session.print_summary.requests.map((item) => `<div class="print-item"><span>${item.action === 'print' ? 'In' : 'In lại'} · ${item.copies} bản · <strong>${esc(item.status)}</strong>${item.status === 'COMPLETED' && item.completed_copies < item.copies ? ' · Hoàn tất ' + item.completed_copies + ' bản' : ''}${item.status === 'UNKNOWN' ? ' · Cần người vận hành kiểm tra máy in trước khi in lại' : ''}</span></div>`).join('') : '<p class="muted">Chưa có lệnh in.</p>';
}

function updatePrintModal()
{
    const context = state.print;
    if (!context) return;
    const quota = context.session.print_quota;
    $('modal-print-quota').textContent = quotaLabel(quota);
    $('modal-print-copies').max = Math.max(1, maxCopies(quota));
    $('modal-print-action-label').textContent = context.action === 'reprint' ? 'In lại' : 'In lần đầu';
    $('modal-print-title').textContent = 'Xác nhận in' + (context.copies ? ' ' + context.copies + ' bản' : '');
    $('btn-confirm-print-submit').disabled = !validCopies(context.copies, quota) || state.busy;
}

function openPrint(session = state.session, asset = session?.current_final, fromHistory = false)
{
    if (!session || !asset || !['FINALIZED', 'CLOSED'].includes(session.state)) return;
    const copies = fromHistory ? 1 : state.copies;
    state.print = { session, asset, key: uuid(), action: fromHistory ? 'reprint' : printAction(session, asset.id), copies };
    $('modal-print-thumb').src = asset.url;
    $('modal-print-thumb').hidden = false;
    $('modal-print-session-code').textContent = code(session.id);
    $('modal-print-copies').value = copies;
    $('modal-print-copies-wrap').hidden = !fromHistory;
    $('modal-print-unknown-warning').hidden = !session.print_summary.has_unknown;
    $('modal-print-confirm').hidden = false;
    updatePrintModal();
}

async function submitPrint()
{
    const context = state.print;
    if (!context || !validCopies(context.copies, context.session.print_quota)) return;
    state.print = null;
    $('modal-print-confirm').hidden = true;
    const result = await api('POST', '/sessions/' + context.session.id + '/prints', {
        revision: context.session.revision, final_asset_id: context.asset.id,
        copies: context.copies, action: context.action,
    }, context.key);
    // Refresh as soon as the reservation is accepted. The worker may still be printing.
    if (state.session?.id === context.session.id) {
        await loadSession(context.session.id);
        state.copies = 1;
    }
    if (state.view === 'history') await loadHistory();
    toast('Đã gửi lệnh ' + (result.mode === 'mock' ? 'in mô phỏng.' : 'in.'));
}

function updateResolveCopies()
{
    $('resolve-copies-wrap').hidden = $('resolve-outcome').value !== 'observed_completed';
}

function openResolve(session, id)
{
    const request = session.print_summary.requests.find((item) => item.id === id);
    state.resolve = { session, id };
    $('resolve-print-id-display').textContent = id;
    $('resolve-note').value = '';
    $('resolve-outcome').value = 'observed_completed';
    $('resolve-copies').max = request.copies;
    $('resolve-copies').value = request.copies;
    updateResolveCopies();
    $('modal-resolve-unknown').hidden = false;
}

async function loadHistory(append = false)
{
    const result = await api('GET', `/sessions?limit=20${append && state.cursor ? `&cursor=${encodeURIComponent(state.cursor)}` : ''}`);
    state.history = append ? [...state.history, ...result.items] : result.items;
    state.cursor = result.next_cursor;
    $('btn-history-load-more').hidden = !state.cursor;
    $('history-table-body').innerHTML = state.history.map((session) => `<tr><td>${code(session.id)}</td><td>${esc(labels[session.state])}</td><td>${esc(layoutFor(session)?.name || session.layout_id)}</td><td>${session.accepted_slots}/${session.capture_count}</td><td>Đã in: ${session.print_summary.requests.filter((item) => item.status === 'COMPLETED').length}${session.print_summary.has_unknown ? ' · UNKNOWN' : ''}</td><td><button class="btn-history-detail" data-session="${session.id}" type="button">Chi tiết</button></td></tr>`).join('');
    $('history-table-body').querySelectorAll('[data-session]').forEach((button) => button.addEventListener('click', () => run(() => openDetail(button.dataset.session))));
}

async function openDetail(id)
{
    const session = await api('GET', `/sessions/${id}`);
    state.detail = session;
    $('history-detail-title').textContent = `${code(id)} · ${labels[session.state]}`;
    $('modal-history-body').innerHTML = session.final_assets.length ? `<label>Ảnh đã duyệt<select id="history-final-select">${session.final_assets.map((asset) => `<option value="${asset.id}">${esc(new Date(asset.created_at).toLocaleString('vi-VN'))} · ${asset.id.slice(0, 8)}</option>`).join('')}</select></label><img id="history-final-preview" class="print-thumb" src="${esc(session.final_assets[0].url)}" alt="Ảnh cuối trong lịch sử">` : '<p>Phiên chưa có ảnh cuối.</p>';
    const select = $('history-final-select');
    if (select) select.addEventListener('change', () => { $('history-final-preview').src = session.final_assets.find((item) => item.id === select.value).url; });
    const unresolved = session.print_summary.requests.filter((item) => item.status === 'UNKNOWN');
    if (state.user.role === 'admin') {
        for (const request of unresolved) {
            const button = document.createElement('button');
            button.textContent = 'Đối chiếu UNKNOWN';
            button.addEventListener('click', () => openResolve(session, request.id));
            $('modal-history-body').append(button);
        }
    }
    $('btn-detail-reprint').hidden = !session.final_assets.length || !['FINALIZED','CLOSED'].includes(session.state);
    $('btn-detail-share').hidden = $('btn-detail-reprint').hidden;
    $('btn-detail-admin-delete').hidden = state.user.role !== 'admin';
    $('modal-history-detail').hidden = false;
}

function settingsFrame()
{
    return Object.fromEntries(['name', 'date', 'wish'].map((field) => [field, $('event-frame-' + field).value.trim()]));
}

function updateEventPreviews()
{
    const personalized = Object.values(settingsFrame()).some(Boolean);
    const category = $('event-category').value;
    const selector = $('event-preview-template');
    const previous = selector.value;
    state.eventPreviews = state.settingsCatalog[personalized ? 1 : 0]
        .filter((item) => category === 'all' || item.category === category);
    selector.replaceChildren(...state.eventPreviews.map((item) => new Option(item.name + (item.text_slots ? '' : ' · Khung cố định'), item.id)));
    if (state.eventPreviews.some((item) => item.id === previous)) selector.value = previous;
    $('btn-event-preview').disabled = !state.eventPreviews.length;
    $('event-frame-preview').hidden = true;
}

function updateEventLimit()
{
    const unlimited = $('event-no-limit').checked;
    const limit = $('event-print-limit');
    limit.disabled = unlimited;
    limit.required = !unlimited;
}

function showBrandImage(kind, url)
{
    const img = $('event-' + kind + '-preview');
    img.hidden = !url;
    if (url) img.src = url;
    else img.removeAttribute('src');
}

function applySettings(settings)
{
    state.settings = settings;
    const config = settings.configuration;
    for (const field of ['name', 'footer', 'color', 'category']) $('event-' + field).value = config[field];
    for (const field of ['name', 'date', 'wish']) $('event-frame-' + field).value = config.frame[field];
    $('event-ttl').value = config.qr_ttl_hours;
    $('event-no-limit').checked = settings.quota.limit === null;
    $('event-print-limit').value = settings.quota.limit ?? '';
    $('event-quota').textContent = quotaLabel(settings.quota);
    for (const kind of ['logo', 'banner']) {
        $('event-' + kind).value = '';
        $('event-' + kind + '-clear').checked = false;
        showBrandImage(kind, settings[kind + '_url']);
    }
    updateEventLimit();
    updateEventPreviews();
}

async function loadSettings()
{
    const [settings, classic, personalized] = await Promise.all([
        api('GET', '/admin/settings'),
        api('GET', '/templates?category=all'),
        api('GET', '/templates?category=all&personalized=1'),
    ]);
    state.settingsCatalog = [classic.items, personalized.items];
    applySettings(settings);
    state.view = 'settings';
}

function readBrandFile(file)
{
    if (file.size > 512 * 1024 || !['image/png', 'image/jpeg'].includes(file.type)) {
        throw new Error('Logo và banner phải là PNG hoặc JPEG, tối đa 512 KiB.');
    }
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Không đọc được ảnh sự kiện.'));
        reader.readAsDataURL(file);
    });
}

async function saveSettings(newEvent)
{
    const settings = state.settings;
    const body = {
        id: settings.id, revision: settings.revision, new_event: newEvent,
        name: $('event-name').value, footer: $('event-footer').value, color: $('event-color').value,
        category: $('event-category').value, qr_ttl_hours: $('event-ttl').valueAsNumber, frame: settingsFrame(),
        print_limit: $('event-no-limit').checked ? null : $('event-print-limit').valueAsNumber,
    };
    for (const kind of ['logo', 'banner']) {
        const file = $('event-' + kind).files[0];
        if ($('event-' + kind + '-clear').checked) body[kind] = null;
        else if (file) body[kind] = await readBrandFile(file);
    }
    try {
        applySettings(await api('POST', '/admin/settings', body));
        toast(newEvent ? 'Đã tạo sự kiện mới.' : 'Đã lưu cài đặt sự kiện.');
    } catch (error) {
        if (error.code === 'EVENT_SETTINGS_LOCKED') state.settings.locked = true;
        throw error;
    }
}

async function loadAdmin()
{
    const result = await api('GET', '/admin/templates');
    $('admin-template-list').innerHTML = result.items.map((item, index) => `<article class="panel admin-template"><img src="${esc(item.preview_url)}" alt=""><h2>${esc(item.name)}</h2><p>${esc(layoutFor({ layout_id: item.layout_id })?.name)} · ${esc(item.version)} · ${esc(item.status)}</p><button type="button" data-preview="${index}">Xem thử / kích hoạt</button>${item.status === 'active' ? `<button type="button" data-disable="${index}">Tắt mẫu</button>` : ''}</article>`).join('');
    $('admin-template-list').querySelectorAll('[data-preview]').forEach((button) => button.addEventListener('click', () => run(async () => {
        const item = result.items[Number(button.dataset.preview)];
        state.templatePreview = item;
        $('template-preview-title').textContent = `${item.name} · ${item.layout_id} · ${item.version}`;
        $('modal-template-preview').hidden = false;
        $('btn-activate-template').disabled = true;
        const painted = await paintSample($('admin-preview'), layoutFor({ layout_id: item.layout_id }), item);
        $('btn-activate-template').disabled = !painted;
    })));
    $('admin-template-list').querySelectorAll('[data-disable]').forEach((button) => button.addEventListener('click', () => run(async () => {
        const item = result.items[Number(button.dataset.disable)];
        await api('POST', `/admin/templates/${item.id}/${item.version}/disable`, {});
        await loadAdmin();
        state.templates = (await api('GET', '/templates')).items;
    })));
}

const beautyLabels = {
    lkmagic_native: 'LK Magic native',
    mediapipe: 'MediaPipe',
    fallback: 'MediaPipe dự phòng',
    off: 'Beauty tắt',
    error: 'Beauty lỗi',
    unknown: 'Chưa xác định',
};

function beautyHealth(result)
{
    const beauty = result.beauty_engine;
    const labels = { ready: 'Sẵn sàng', starting: 'Đang khởi động', unavailable: 'Không kết nối được' };
    const dateTime = (value) => value ? new Date(value).toLocaleString('vi-VN') : '';
    const bridge = beauty.bridge;
    $('health-lkmagic').textContent = 'LK Magic: ' + labels[bridge.status] + ' · ' + dateTime(bridge.checked_at);
    const check = beauty.diagnostic;
    diagnosticPending = ['queued', 'running'].includes(check?.status);
    const checkLabel = {
        queued: 'Đang chờ bộ xử lý',
        running: 'Đang chạy',
        passed: 'Đạt',
        failed: 'Thất bại',
    };
    $('health-beauty-test').textContent = 'Ảnh thử: ' + (checkLabel[check?.status] || 'Chưa chạy')
        + (check?.completed_at ? ' · ' + dateTime(check.completed_at) + ' · ' + (check.duration_ms / 1000).toFixed(1) + ' giây' : '')
        + (check?.error ? ' · ' + check.error : '');
    $('btn-beauty-test').disabled = diagnosticPending || diagnosticRequest;
    const last = beauty.last_render;
    $('health-last-beauty').textContent = 'Lần xuất gần nhất: ' + (last
        ? beautyLabels[last.mode] + ' · ' + dateTime(last.completed_at)
        : 'Chưa có lần xuất');
}

let diagnosticPending = false;
let diagnosticRequest = false;

async function health()
{
    if (!state.user) return;
    const csrf = state.csrf;
    try {
        const result = await api('GET', '/health');
        if (csrf !== state.csrf) return;
        $('health-summary').textContent = `Worker: ${result.worker.status} · Camera: ${result.camera.camera_state} · Máy in: ${result.printer.queue_state} · Trống: ${result.disk.free_gib} GiB`;
        $('dashboard-health-summary').textContent = $('health-summary').textContent;
        $('dashboard-warnings').replaceChildren(...result.warnings.map((warning) => { const p = document.createElement('p'); p.textContent = warning; return p; }));
        beautyHealth(result);
        $('health-warnings').replaceChildren(...result.warnings.map((warning) => { const p = document.createElement('p'); p.textContent = warning; return p; }));
    } catch (error) {
        $('health-summary').textContent = error.message;
        $('dashboard-health-summary').textContent = error.message;
        if (error.status === 401 && !state.busy && csrf === state.csrf) signOut();
    }
}

$('login-form').addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
        const result = await api('POST', '/auth/login', { username: $('login-username').value, password: $('login-password').value });
        state.user = result.user;
        state.csrf = result.csrf_token;
        $('login-password').value = '';
        await enter(true);
    });
});
$('btn-logout').addEventListener('click', () => run(async () => { await api('POST', '/auth/logout', {}); signOut(); }));
$('btn-new-session').addEventListener('click', () => run(startBoothRun));
$('btn-resume-session').addEventListener('click', () => run(startBoothRun));
$('btn-start-photo-session').addEventListener('click', () => run(startPhotoSession));
$('btn-restart-session').addEventListener('click', () => {
    if (state.ui !== 'admin' || !state.session || state.busy) return;
    if (!confirm('Bắt đầu phiên mới? Bộ ảnh hiện tại sẽ được giữ trong lịch sử; các lựa chọn mới chỉ áp dụng cho phiên mới.')) return;
    run(async () => {
        await loadRunBranding();
        const next = await api('POST', `/sessions/${state.session.id}/restart`, { revision: state.session.revision, confirm: true });
        resetPhotoSession();
        state.session = next;
        await loadSessionTemplates();
        enterBooth();
    });
});
async function goStep(next)
{
    if (state.ui !== 'booth' || !state.session || next === state.step || next < 1 || next > 5 || state.session.state === 'FINALIZED') return;
    if (next === 1 && state.session.configuration_locked) return;
    if (next >= 3 && !allCaptured()) return;
    if (next < 5 || state.session.current_render) await configure({ ui_step: next });
    if (next !== 2) state.retakeSlot = null;
    state.step = next;
    render();
    if (next === 5 && !state.session.current_render) await renderCollage();
}
$('btn-next').addEventListener('click', () => run(() => goStep(state.step + 1)));
$('btn-back').addEventListener('click', () => run(() => goStep(state.step - 1)));
document.querySelectorAll('[data-step]').forEach((button) => button.addEventListener('click', () => run(() => goStep(Number(button.dataset.step)))));
$('btn-auto-capture-all').addEventListener('click', () => run(async () => {
    if (state.ui !== 'booth' || state.step !== 2 || !state.session || state.session.active_job) return;
    if (state.retakeSlot !== null) {
        await capture(state.retakeSlot);
        state.retakeSlot = null;
        return;
    }
    for (const slot of state.session.slots.map((item) => item.slot)) {
        if (!state.session.slots.find((item) => item.slot === slot).photo) await capture(slot);
    }
}));
$('btn-review-filter').addEventListener('click', () => run(() => goStep(3)));
$('btn-review-template').addEventListener('click', () => run(() => goStep(4)));
$('btn-retry-lkmagic').addEventListener('click', () => run(() => renderCollage(true)));
$('btn-retry-render').addEventListener('click', () => run(renderCollage));
$('btn-finalize-session').addEventListener('click', () => {
    if (!state.previewReady || state.session?.state !== 'REVIEW' || state.busy) return;
    run(async () => {
        await api('POST', `/sessions/${state.session.id}/finalize`, { revision: state.session.revision, render_id: state.session.current_render.id });
        await loadSession(state.session.id);
        await issueShare();
    });
});
$('btn-review-retake').addEventListener('click', () => {
    if (state.busy || !state.session || state.step !== 5 || state.session.print_summary.has_active || state.session.print_summary.has_unknown) return;
    const sessionId = state.session.id;
    $('retake-choices').innerHTML = state.session.slots.filter((slot) => slot.photo).map((slot) =>
        `<button type="button" data-retake-slot="${slot.slot}"><img src="${esc(slot.photo.url)}" alt=""><span>Ảnh ${slot.slot}</span></button>`).join('');
    $('retake-choices').querySelectorAll('[data-retake-slot]').forEach((button) => button.addEventListener('click', () => run(async () => {
        if (state.session?.id !== sessionId || state.step !== 5) return;
        if (state.session.state === 'FINALIZED') {
            if (!confirm('Chụp lại sẽ tạo ảnh cuối mới sau khi duyệt. Ảnh và QR cũ vẫn được giữ.')) return;
            await api('POST', `/sessions/${state.session.id}/reopen`, { revision: state.session.revision });
            await loadSession(sessionId);
        } else {
            await configure({ ui_step: 2 });
        }
        state.retakeSlot = Number(button.dataset.retakeSlot);
        state.step = 2;
        state.share = null;
        $('modal-retake-select').hidden = true;
        $('retake-choices').replaceChildren();
    })));
    $('modal-retake-select').hidden = false;
});
$('btn-close-session').addEventListener('click', () => run(async () => {
    if (state.ui !== 'booth' || state.session?.state !== 'FINALIZED') return;
    await api('POST', `/sessions/${state.session.id}/close`, { revision: state.session.revision });
    showComplete();
}));
$('print-copies').addEventListener('input', () => {
    state.copies = $('print-copies').valueAsNumber;
    updatePrintControls(state.session);
});
for (const [id, delta] of [['print-minus', -1], ['print-plus', 1]]) {
    $(id).addEventListener('click', () => {
        state.copies = Math.max(1, Math.min(maxCopies(state.session.print_quota), (state.copies || 1) + delta));
        updatePrintControls(state.session);
    });
}
$('modal-print-copies').addEventListener('input', () => {
    if (!state.print) return;
    state.print.copies = $('modal-print-copies').valueAsNumber;
    updatePrintModal();
});
$('resolve-outcome').addEventListener('change', updateResolveCopies);
$('btn-open-print-modal').addEventListener('click', () => openPrint());
$('btn-confirm-print-submit').addEventListener('click', () => run(submitPrint));
$('btn-open-qr-modal').addEventListener('click', () => run(async () => {
    if (state.share && new Date(state.share.expires_at).getTime() > Date.now()) {
        renderShare();
        $('modal-qr-img').scrollIntoView({ block: 'nearest' });
        return;
    }
    await issueShare();
}));
$('btn-revoke-qr').addEventListener('click', () => run(async () => {
    await api('POST', `/shares/${state.share.share_id}/revoke`, { revision: state.session.revision });
    state.share = null;
    await loadSession(state.session.id);
}));
$('btn-resolve-unknown-submit').addEventListener('click', () => run(async () => {
    const context = state.resolve;
    const note = $('resolve-note').value.trim();
    if (!note) throw new Error('Vui lòng nhập ghi chú đối chiếu.');
    const completed = $('resolve-outcome').value === 'observed_completed';
    if (completed && !$('resolve-copies').reportValidity()) return;
    await api('POST', '/prints/' + context.id + '/resolve', {
        revision: context.session.revision, outcome: $('resolve-outcome').value, note,
        completed_copies: completed ? $('resolve-copies').valueAsNumber : 0,
    });
    $('modal-resolve-unknown').hidden = true;
    if (state.session?.id === context.session.id) await loadSession(context.session.id);
    if (state.view === 'history') { await loadHistory(); await openDetail(context.session.id); }
}));
$('btn-nav-workspace').addEventListener('click', () => run(() => showAdminView('workspace')));
$('btn-nav-history').addEventListener('click', () => run(() => showAdminView('history')));
$('btn-nav-admin').addEventListener('click', () => run(() => showAdminView('admin')));
$('btn-nav-luts').addEventListener('click', () => run(() => showAdminView('luts')));
$('btn-kiosk-operator').addEventListener('click', openKioskUnlock);
$('btn-complete-return').addEventListener('click', showWelcome);
$('btn-kiosk-fullscreen').addEventListener('click', () => setFullscreen(true));
document.addEventListener('fullscreenchange', () => {
    $('btn-kiosk-fullscreen').hidden = !state.user || state.ui === 'admin' || Boolean(window.boothKiosk) || Boolean(document.fullscreenElement);
});
window.addEventListener('popstate', syncRoute);
$('kiosk-unlock-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (state.busy || !state.user || state.ui === 'admin' || $('btn-kiosk-unlock-submit').disabled) return;
    state.busy = true;
    $('btn-kiosk-unlock-submit').disabled = true;
    $('btn-kiosk-operator').disabled = true;
    $('btn-start-photo-session').disabled = true;
    const cancelRequested = !$('kiosk-cancel-wrap').hidden && $('kiosk-cancel-active').checked;
    const cancelId = state.unlockSessionId;
    $('kiosk-unlock-error').hidden = true;
    try {
        const result = await api('POST', '/auth/login', { username: state.user.username, password: $('kiosk-unlock-password').value });
        state.user = result.user;
        state.csrf = result.csrf_token;
        const active = (await api('GET', '/sessions/active')).active_session;
        if (active) {
            if (!cancelRequested || active.id !== cancelId) throw new Error('Còn lượt chụp đang mở. Hãy hoàn tất hoặc xác nhận hủy đúng lượt này.');
            if (active.active_job || active.print_summary?.has_active || active.print_summary?.has_unknown
                || !['NEW', 'CAPTURED', 'REVIEW'].includes(active.state)) {
                throw new Error('Lượt chụp hoặc lệnh in đang cần xử lý. Không thể tự động hủy.');
            }
            await api('POST', `/sessions/${active.id}/cancel`, { revision: active.revision });
        }
        resetPhotoSession();
        state.runBranding = null;
        state.unlockSessionId = null;
        setUi('admin');
        state.view = 'workspace';
        render();
        await setFullscreen(false);
        await loadDashboardEvent();
    } catch (error) {
        $('kiosk-unlock-error').textContent = error.message || 'Không xác thực được người vận hành.';
        $('kiosk-unlock-error').hidden = false;
    } finally {
        $('kiosk-unlock-password').value = '';
        $('btn-kiosk-unlock-submit').disabled = false;
        state.busy = false;
        render();
    }
});
$('filter-search').addEventListener('input', () => { state.lutQuery = $('filter-search').value; renderSelection(); });
$('btn-beauty-test').addEventListener('click', async () => {
    if (diagnosticRequest || diagnosticPending) return;
    diagnosticRequest = true;
    $('btn-beauty-test').disabled = true;
    try {
        await api('POST', '/health/beauty-test', {});
    } catch (error) {
        toast(error.message, true);
    } finally {
        diagnosticRequest = false;
        await health();
        $('btn-beauty-test').disabled = diagnosticPending;
    }
});
$('btn-nav-settings').addEventListener('click', () => run(() => showAdminView('settings')));
$('event-no-limit').addEventListener('change', updateEventLimit);
$('event-category').addEventListener('change', updateEventPreviews);
$('event-preview-template').addEventListener('change', () => { $('event-frame-preview').hidden = true; });
for (const field of ['name', 'date', 'wish']) $('event-frame-' + field).addEventListener('change', updateEventPreviews);
$('btn-event-preview').addEventListener('click', () => run(async () => {
    const template = state.eventPreviews[$('event-preview-template').selectedIndex];
    if (!template) throw new Error('Chủ đề chưa có template đang hoạt động.');
    const canvas = $('event-frame-preview');
    await paintSample(canvas, state.layouts.find((layout) => layout.id === template.layout_id), template, 'original', null, settingsFrame());
    canvas.hidden = false;
}));
$('event-settings-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const newEvent = event.submitter?.id === 'btn-event-new';
    if (newEvent && !confirm('Tạo sự kiện mới với cấu hình đang nhập và bộ đếm từ 0?')) return;
    run(() => saveSettings(newEvent));
});
for (const kind of ['logo', 'banner']) {
    $('event-' + kind).addEventListener('change', async (event) => {
        const file = event.target.files[0];
        if (!file) return;
        try {
            const url = await readBrandFile(file);
            $('event-' + kind + '-clear').checked = false;
            showBrandImage(kind, url);
        } catch (error) {
            event.target.value = '';
            showBrandImage(kind, state.settings[kind + '_url']);
            toast(error.message, true);
        }
    });
    $('event-' + kind + '-clear').addEventListener('change', (event) => {
        $('event-' + kind).value = '';
        showBrandImage(kind, event.target.checked ? null : state.settings[kind + '_url']);
    });
}
$('btn-nav-health').addEventListener('click', () => run(() => showAdminView(state.view === 'health' ? 'workspace' : 'health')));
$('btn-dashboard-health').addEventListener('click', () => run(() => showAdminView('health')));
document.querySelectorAll('.beauty-preset-btn').forEach((button) => {
    button.addEventListener('click', () => run(async () => {
        if (!state.session) return;
        const preset = button.dataset.beautyPreset;
        await configure({ beauty_preset: preset });
    }));
});
if ($('range-smooth')) {
    $('range-smooth').addEventListener('input', () => {
        $('val-smooth').textContent = `${$('range-smooth').value}%`;
    });
    $('range-smooth').addEventListener('change', () => run(async () => {
        if (!state.session) return;
        await configure({ beauty_smooth: Number($('range-smooth').value) });
    }));
}
if ($('range-brighten')) {
    $('range-brighten').addEventListener('input', () => {
        $('val-brighten').textContent = `${$('range-brighten').value}%`;
    });
    $('range-brighten').addEventListener('change', () => run(async () => {
        if (!state.session) return;
        await configure({ beauty_brighten: Number($('range-brighten').value) });
    }));
}
if ($('range-tone')) {
    $('range-tone').addEventListener('input', () => {
        $('val-tone').textContent = `${$('range-tone').value}%`;
    });
    $('range-tone').addEventListener('change', () => run(async () => {
        if (!state.session) return;
        await configure({ beauty_tone: Number($('range-tone').value) });
    }));
}
$('btn-refresh-history').addEventListener('click', () => run(() => loadHistory()));
$('btn-history-load-more').addEventListener('click', () => run(() => loadHistory(true)));
$('btn-detail-reprint').addEventListener('click', () => {
    const asset = state.detail.final_assets.find((item) => item.id === $('history-final-select').value);
    $('modal-history-detail').hidden = true;
    openPrint(state.detail, asset, true);
});
$('btn-detail-share').addEventListener('click', () => run(async () => {
    const session = state.detail;
    const assetId = $('history-final-select').value;
    const share = await api('POST', `/sessions/${session.id}/shares`, { revision: session.revision, final_asset_id: assetId });
    state.detail = await api('GET', `/sessions/${session.id}`);
    if (state.session?.id === session.id) await loadSession(session.id);
    const old = $('history-qr');
    if (old) old.remove();
    const box = document.createElement('div');
    box.id = 'history-qr';
    const image = document.createElement('img');
    image.src = share.qr_data_uri;
    image.alt = 'QR tải ảnh ghép trong lịch sử';
    image.className = 'print-thumb';
    const link = document.createElement('a');
    link.href = new URL(share.url).pathname;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = 'Mở ảnh đã chia sẻ';
    box.append(image, link);
    $('modal-history-body').append(box);
}));
$('btn-detail-admin-delete').addEventListener('click', () => {
    if (!confirm('Xóa phiên này? Các mã QR sẽ được thu hồi.')) return;
    run(async () => {
        await api('POST', `/sessions/${state.detail.id}/delete`, { revision: state.detail.revision, confirm: true });
        $('modal-history-detail').hidden = true;
        if (state.session?.id === state.detail.id) state.session = null;
        await loadHistory();
    });
});
$('btn-import-template').addEventListener('click', () => run(async () => {
    const file = $('template-zip').files[0];
    if (!file || file.size > 30 * 1024 * 1024) throw new Error('Chọn tệp ZIP tối đa 30 MiB.');
    await api('POST', '/admin/templates/import', file);
    $('template-zip').value = '';
    await loadAdmin();
    toast('Đã nhập bản nháp. Xem thử trước khi kích hoạt.');
}));
$('btn-activate-template').addEventListener('click', () => run(async () => {
    const item = state.templatePreview;
    if (!item || $('btn-activate-template').disabled) return;
    await api('POST', `/admin/templates/${item.id}/${item.version}/activate`, {});
    $('modal-template-preview').hidden = true;
    state.templates = (await api('GET', '/templates')).items;
    await loadAdmin();
    toast('Template đã sẵn sàng cho phiên mới.');
}));
document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => {
    if (state.busy && ['modal-kiosk-unlock', 'modal-retake-select'].includes(button.dataset.close)) return;
    $(button.dataset.close).hidden = true;
    if (button.dataset.close === 'modal-kiosk-unlock') $('kiosk-unlock-password').value = '';
    if (button.dataset.close === 'modal-print-confirm') state.print = null;
    if (button.dataset.close === 'modal-lut-editor') closeLutEditor();
}));

async function loadLuts()
{
    const result = await api('GET', '/admin/luts');
    $('admin-lut-list').innerHTML = result.items.map((item, index) => `<article class="panel admin-template lut-card" data-lut-key="${esc(item.id)}/${esc(item.version)}" data-status="${esc(item.status)}"><img src="${esc(item.sample_url)}" alt="Ảnh mẫu filter ${esc(item.name)}"><h2>${esc(item.name)}</h2><p>v${esc(item.version)} · ${item.intensity}% · ${esc(item.status)}</p><button type="button" data-lut-edit="${index}">Xem thử${item.status === 'draft' ? ' / chỉnh nháp' : ''}</button>${item.readonly ? '<p class="muted">Filter đi kèm · giữ nguyên</p>' : `${item.status !== 'draft' ? `<button type="button" data-lut-version="${index}">Tạo phiên bản nháp</button>` : ''}${item.status === 'active' ? `<button type="button" data-lut-disable="${index}">Tắt filter</button>` : ''}`}</article>`).join('');
    $('admin-lut-list').querySelectorAll('[data-lut-edit]').forEach((button) => button.addEventListener('click', () => run(async () => {
        const selected = result.items[Number(button.dataset.lutEdit)];
        const latest = (await api('GET', '/admin/luts')).items.find((item) => item.id === selected.id && item.version === selected.version);
        openLutEditor(latest);
    })));
    $('admin-lut-list').querySelectorAll('[data-lut-version]').forEach((button) => button.addEventListener('click', () => run(async () => {
        const item = result.items[Number(button.dataset.lutVersion)];
        const draft = await api('POST', `/admin/luts/${item.id}/${item.version}/versions`, { revision:item.revision });
        const records = await loadLuts();
        openLutEditor(records.find((item) => item.id === draft.id && item.version === draft.version));
    })));
    $('admin-lut-list').querySelectorAll('[data-lut-disable]').forEach((button) => button.addEventListener('click', () => run(async () => {
        const item = result.items[Number(button.dataset.lutDisable)];
        await api('POST', `/admin/luts/${item.id}/${item.version}/disable`, { revision:item.revision });
        state.presets = (await api('GET', '/presets')).presets;
        await loadLuts();
        toast('Đã tắt filter cho lựa chọn mới. Phiên đã ghim vẫn giữ nguyên.');
    })));
    return result.items;
}

function closeLutEditor()
{
    if (state.lutEditor) clearTimeout(state.lutEditor.timer);
    state.lutEditor = null;
    $('modal-lut-editor').hidden = true;
}

function openLutEditor(item)
{
    closeLutEditor();
    const editor = { item, dirty:false, busy:false, ready:false, timer:null, changes:0 };
    state.lutEditor = editor;
    $('modal-lut-editor').hidden = false;
    $('lut-editor-title').textContent = item.name;
    $('lut-editor-meta').textContent = `v${item.version} · ${item.status} · LUT 3D size 33`;
    $('lut-name').value = item.name;
    $('lut-intensity').value = item.intensity;
    $('lut-amount').textContent = `${item.intensity}%`;
    $('lut-replacement').value = '';
    const editable = item.status === 'draft' && !item.readonly;
    $('lut-name').disabled = !editable;
    $('lut-intensity').disabled = !editable;
    $('lut-replacement-wrap').hidden = !editable;
    showLutPreview(editor);
}

function updateLutButtons()
{
    const editor = state.lutEditor;
    if (!editor) return;
    $('btn-save-lut').hidden = editor.item.status !== 'draft';
    $('btn-save-lut').disabled = editor.busy;
    $('btn-activate-lut').hidden = editor.item.readonly || editor.item.status === 'active';
    $('btn-activate-lut').disabled = state.busy || editor.busy || editor.dirty || !editor.ready;
}

function showLutPreview(editor)
{
    if (state.lutEditor !== editor) return;
    const item = editor.item;
    editor.ready = false;
    $('lut-preview-state').textContent = `Đang tải ảnh mẫu ${item.intensity}%…`;
    const image = new Image();
    image.id = 'lut-after';
    image.alt = `Ảnh mẫu ${item.name}, cường độ ${item.intensity}%`;
    $('lut-after').replaceWith(image);
    image.onload = () => {
        if (state.lutEditor !== editor || editor.item.revision !== item.revision || editor.dirty || $('lut-after') !== image) return;
        editor.ready = true;
        $('lut-preview-state').textContent = `Đã tải đúng ảnh mẫu ${item.intensity}% · v${item.version}.`;
        updateLutButtons();
    };
    image.onerror = () => {
        if (state.lutEditor !== editor || $('lut-after') !== image) return;
        editor.ready = false;
        $('lut-preview-state').textContent = 'Không tải được ảnh mẫu. Hãy thử tải lại trước khi kích hoạt.';
        updateLutButtons();
    };
    image.src = item.sample_url;
    updateLutButtons();
}

function markLutDirty()
{
    const editor = state.lutEditor;
    if (!editor || editor.item.status !== 'draft') return;
    editor.dirty = true;
    editor.ready = false;
    editor.changes++;
    $('lut-amount').textContent = `${$('lut-intensity').value}%`;
    $('lut-preview-state').textContent = 'Đang chờ cập nhật ảnh mẫu…';
    updateLutButtons();
    clearTimeout(editor.timer);
    editor.timer = setTimeout(() => saveLutPreview(editor), 400);
}

async function saveLutPreview(editor)
{
    if (!editor || state.lutEditor !== editor || editor.busy) return;
    clearTimeout(editor.timer);
    if (!editor.dirty) { showLutPreview(editor); return; }
    editor.busy = true;
    updateLutButtons();
    try {
        while (state.lutEditor === editor && editor.dirty) {
            const name = $('lut-name').value.trim();
            const intensity = Number($('lut-intensity').value);
            const replacement = $('lut-replacement').files[0];
            if (!name) throw new Error('Vui lòng đặt tên filter.');
            if (replacement && (!replacement.name.toLowerCase().endsWith('.cube') || replacement.size > 5 * 1024 * 1024)) throw new Error('Chọn file .cube tối đa 5 MiB.');
            const payload = replacement ? new FormData() : { revision:editor.item.revision, name, intensity };
            if (replacement) {
                payload.set('revision', String(editor.item.revision));
                payload.set('name', name);
                payload.set('intensity', String(intensity));
                payload.set('file', replacement);
            }
            editor.dirty = false;
            const item = editor.item;
            const updated = await api('POST', `/admin/luts/${item.id}/${item.version}/draft`, payload);
            if (state.lutEditor !== editor) return;
            editor.item = updated;
            if (replacement && $('lut-replacement').files[0] === replacement) $('lut-replacement').value = '';
            if (!editor.dirty) showLutPreview(editor);
            await loadLuts();
        }
    } catch (error) {
        if (state.lutEditor !== editor) return;
        editor.dirty = true;
        editor.ready = false;
        $('lut-preview-state').textContent = error.message;
        toast(error.message, true);
        if (error.status === 401) signOut();
    } finally {
        editor.busy = false;
        if (state.lutEditor === editor) updateLutButtons();
    }
}

$('btn-import-luts').addEventListener('click', () => run(async () => {
    const files = [...$('lut-files').files];
    if (!files.length || files.length > 30) throw new Error('Chọn từ 1 đến 30 file .cube mỗi lượt.');
    $('lut-import-results').replaceChildren();
    for (const file of files) {
        const row = document.createElement('li');
        row.textContent = `${file.name} — Đang nhập…`;
        $('lut-import-results').append(row);
        try {
            if (!file.name.toLowerCase().endsWith('.cube') || file.size > 5 * 1024 * 1024) throw new Error('Chọn file .cube tối đa 5 MiB.');
            const form = new FormData();
            form.set('file', file);
            const draft = await api('POST', '/admin/luts/import', form);
            row.textContent = `${file.name} — Đã nhập nháp: ${draft.name}`;
        } catch (error) {
            row.textContent = `${file.name} — ${error.message}`;
            row.className = 'import-error';
            if (error.status === 401) throw error;
        }
    }
    $('lut-files').value = '';
    await loadLuts();
}));
$('lut-name').addEventListener('input', markLutDirty);
$('lut-intensity').addEventListener('input', markLutDirty);
$('lut-replacement').addEventListener('change', markLutDirty);
$('btn-save-lut').addEventListener('click', () => saveLutPreview(state.lutEditor));
$('btn-activate-lut').addEventListener('click', () => run(async () => {
    const editor = state.lutEditor;
    if (!editor || editor.dirty || editor.busy || !editor.ready) return;
    const item = editor.item;
    await api('POST', `/admin/luts/${item.id}/${item.version}/activate`, { revision:item.revision, preview_sha256:item.preview_sha256 });
    closeLutEditor();
    state.presets = (await api('GET', '/presets')).presets;
    await loadLuts();
    toast('Filter đã sẵn sàng cho phiên mới.');
}));

async function checkAuthOnBoot()
{
    try {
        const result = await api('GET', '/auth/me');
        state.user = result.user;
        state.csrf = result.csrf_token;
        await enter();
    } catch { signOut(); }
}
setInterval(health, 5000);
let refreshingEvent = false;
setInterval(async () => {
    if (!state.user || state.busy || refreshingEvent) return;
    const current = state.session;
    const print = $('modal-print-confirm').hidden ? null : state.print;
    const target = print?.session || (state.ui === 'booth' && state.step === 5 && current?.current_final ? current : null);
    const settings = state.view === 'settings' ? state.settings : null;
    if (!target && !settings) return;
    refreshingEvent = true;
    try {
        if (settings) {
            const result = await api('GET', '/admin/settings?status=1');
            if (settings !== state.settings || state.busy) return;
            settings.locked = result.locked;
            $('event-quota').textContent = quotaLabel(result.quota);
            render();
        } else {
            const result = await api('GET', '/sessions/' + target.id);
            if (state.busy) return;
            if (current?.id === result.id && state.session?.id === result.id && state.session.revision <= result.revision) {
                state.session = result;
                if (state.step === 5) {
                    updatePrintControls(result);
                    if ($('modal-resolve-unknown').hidden) renderPrints(result);
                }
            }
            if (print && state.print === print) {
                print.session = result;
                if (print.action === 'print') print.action = printAction(result, print.asset.id);
                updatePrintModal();
            }
        }
    } catch { /* The next refresh retries without interrupting the operator. */ }
    finally { refreshingEvent = false; }
}, 1800);
let frame = 1;
$('live-preview-img')?.addEventListener('load', () => {
    if (!browserMode && liveViewVisible()) { syncCaptureLut(state.session); updateCropGuide(); }
});
setInterval(() => {
    if (document.body.dataset.mock === 'true' && liveViewVisible()) {
        frame = frame % 3 + 1;
        $('live-preview-img').src = `/custom/assets/mock-preview/frame-${frame}.jpg`;
    }
}, 1200);
checkAuthOnBoot();

$('btn-webcam-enable').addEventListener('click', () => run(() => browserCamera.open($('webcam-device').value)));
$('btn-webcam-switch').addEventListener('click', () => run(() => browserCamera.open('', true)));
$('btn-webcam-mirror').addEventListener('click', () => browserCamera.toggleMirror());
$('webcam-device').addEventListener('change', () => run(() => browserCamera.open($('webcam-device').value)));
$('btn-webcam-stop').addEventListener('click', () => browserCamera.stop());
window.addEventListener('pagehide', () => browserCamera.stop());
document.getElementById('btn-dcc-enable').addEventListener('click', () => run(() => dccCamera?.start()));
document.getElementById('btn-dcc-stop').addEventListener('click', () => run(() => dccCamera?.stop()));
window.addEventListener('pagehide', () => dccCamera?.stop());
window.addEventListener('resize', updateCropGuide);
document.fonts.ready.then(updateCropGuide);
