const Utils = {
    formatDate(date) {
        if (!date) return '-';
        return new Date(date).toLocaleString('zh-CN', {
            month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    },

    formatQuota(quota) {
        if (!quota || quota === 0) return '-';
        return `$${(quota / 500000).toFixed(2)}`;
    },

    isCheckedInToday(lastCheckIn) {
        if (!lastCheckIn) return false;
        return new Date().toDateString() === new Date(lastCheckIn).toDateString();
    },

    extractDomain(url) {
        try { return new URL(url).hostname; } catch { return url; }
    },

    normalizeUrl(url) {
        if (!url) return '';
        if (!url.startsWith('http')) url = 'https://' + url;
        return url.replace(/\/+$/, '');
    },

    // HTML 转义防止 XSS
    escapeHtml(str) {
        if (!str) return '';
        const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
        return String(str).replace(/[&<>"']/g, char => escapeMap[char]);
    },

    // 检查站点是否有有效凭证
    hasValidCredentials(site) {
        return !!(site?.credentials?.token || site?.credentials?.userId);
    }
};

let currentEditSiteId = null;

const elements = {
    viewList: document.getElementById('view-list'),
    viewEdit: document.getElementById('view-edit'),
    siteList: document.getElementById('site-list'),
    emptyState: document.getElementById('empty-state'),
    btnAdd: document.getElementById('btn-add'),
    btnCheckinAll: document.getElementById('btn-checkin-all'),
    btnRefresh: document.getElementById('btn-refresh'),
    settingAutoCheckin: document.getElementById('setting-auto-checkin'),
    settingTime: document.getElementById('setting-time'),
    summaryBar: document.getElementById('summary-bar'),
    summaryTotal: document.getElementById('summary-total'),
    summaryChecked: document.getElementById('summary-checked'),
    summaryTodayQuota: document.getElementById('summary-today-quota'),
    summaryBalance: document.getElementById('summary-balance'),
    editTitle: document.getElementById('edit-title'),
    btnBack: document.getElementById('btn-back'),
    btnSave: document.getElementById('btn-save'),
    inputName: document.getElementById('input-name'),
    inputUrl: document.getElementById('input-url'),
    inputApiUrl: document.getElementById('input-apiurl'),
    inputToken: document.getElementById('input-token'),
    inputUserId: document.getElementById('input-userid'),
    groupUserId: document.getElementById('group-userid'),
    confirmOverlay: document.getElementById('confirm-overlay'),
    confirmMessage: document.getElementById('confirm-message'),
    confirmCancel: document.getElementById('confirm-cancel'),
    confirmOk: document.getElementById('confirm-ok'),
    toast: document.getElementById('toast'),
    // 新增元素
    progressBar: document.getElementById('progress-bar'),
    progressText: document.getElementById('progress-text'),
    progressCount: document.getElementById('progress-count'),
    progressFill: document.getElementById('progress-fill'),
    btnExport: document.getElementById('btn-export'),
    btnImport: document.getElementById('btn-import'),
    importFile: document.getElementById('import-file')
};

async function init() {
    await loadSites();
    await loadSettings();
    bindEvents();

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && changes.sites) {
            renderSiteList(changes.sites.newValue);
        }
    });

    // 后台异步刷新签到状态（先显示缓存数据，再同步服务器状态）
    refreshCheckInStatusInBackground();
}

// 后台刷新签到状态，更新后自动重新渲染列表
async function refreshCheckInStatusInBackground() {
    try {
        const result = await sendMessage({ type: 'REFRESH_CHECKIN_STATUS' }, 30000);
        if (result && result.updatedCount > 0) {
            // 状态有变化，重新加载站点列表
            await loadSites();
        }
    } catch (error) {
        console.warn('[NewAPI] 刷新签到状态失败:', error);
    }
}

function showListView() {
    elements.viewEdit.classList.remove('active');
    elements.viewList.classList.add('active');
    currentEditSiteId = null;
}

async function showEditView(site = null) {
    currentEditSiteId = site?.id || null;
    elements.editTitle.textContent = site ? '编辑站点' : '添加站点';

    if (site) {
        elements.inputName.value = site.name || '';
        elements.inputUrl.value = site.url || '';
        elements.inputApiUrl.value = site.apiUrl || '';
        elements.inputToken.value = site.credentials?.token || '';
        elements.inputUserId.value = site.credentials?.userId || '';
        elements.groupUserId.style.display = 'block';
    } else {
        const tabInfo = await getCurrentTabInfo();
        const sites = await sendMessage({ type: 'GET_SITES' }) || [];

        // 检查 URL 是否已存在，自动添加序号
        let baseName = tabInfo.name || '';
        let finalName = baseName;
        if (tabInfo.url && baseName) {
            const normalizedUrl = tabInfo.url.replace(/\/+$/, '').toLowerCase();
            const existingSites = sites.filter(s =>
                (s.url || '').replace(/\/+$/, '').toLowerCase() === normalizedUrl
            );
            if (existingSites.length > 0) {
                const existingNames = sites.map(s => s.name);
                let counter = 2;
                finalName = `${baseName} (${existingSites.length + 1})`;
                while (existingNames.includes(finalName)) {
                    finalName = `${baseName} (${counter++})`;
                }
            }
        }

        elements.inputName.value = finalName;
        elements.inputUrl.value = tabInfo.url || '';
        elements.inputApiUrl.value = '';
        elements.inputToken.value = '';

        if (tabInfo.hasCachedCredentials) {
            elements.inputUserId.value = tabInfo.userId || '';
            elements.groupUserId.style.display = 'block';
        } else {
            elements.inputUserId.value = '';
            elements.groupUserId.style.display = 'none';
        }
    }

    elements.viewList.classList.remove('active');
    elements.viewEdit.classList.add('active');
    setTimeout(() => elements.inputName.focus(), 100);
}

async function getCurrentTabInfo() {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url) {
            const url = new URL(tab.url);
            if (url.protocol === 'http:' || url.protocol === 'https:') {
                const origin = url.origin;

                // 优先从缓存获取，如果没有则主动请求
                let credentials = await getCachedCredentials(origin);
                if (!credentials?.userId && tab.id) {
                    credentials = await requestCredentialsFromTab(tab.id);
                }

                return {
                    name: extractSiteName(tab.title, url.hostname),
                    url: origin,
                    userId: credentials?.userId || '',
                    username: credentials?.username || '',
                    balance: credentials?.balance || null,
                    hasCachedCredentials: !!credentials?.userId
                };
            }
        }
    } catch (error) {
        console.warn('[NewAPI] getCurrentTabInfo error:', error.message);
    }
    return { name: '', url: '', userId: '', username: '', balance: null, hasCachedCredentials: false };
}

async function getCachedCredentials(url) {
    const response = await sendMessage({ type: 'GET_CACHED_CREDENTIALS', url });
    return response?.success ? response.data : null;
}

// 主动向当前标签页请求凭证
async function requestCredentialsFromTab(tabId) {
    try {
        const response = await chrome.tabs.sendMessage(tabId, { type: 'REQUEST_CREDENTIALS' });
        return response?.success ? response.data : null;
    } catch (error) {
        // 页面可能没有加载 content script，静默处理
        console.debug('[NewAPI] requestCredentialsFromTab:', error.message);
        return null;
    }
}

function extractSiteName(title, hostname) {
    if (title) {
        const name = title.replace(/\s*[-|–—]\s*.+$/, '').replace(/\s*\|.+$/, '').trim();
        if (name && name.length > 0 && name.length < 30) return name;
    }
    return hostname.replace(/^www\./, '');
}

async function loadSites() {
    const sites = await sendMessage({ type: 'GET_SITES' });
    renderSiteList(sites || []);
}

async function loadSettings() {
    const settings = await sendMessage({ type: 'GET_SETTINGS' });
    if (settings) {
        elements.settingAutoCheckin.checked = settings.autoCheckIn;
        elements.settingTime.value = settings.checkInTime || '08:00';
    }
}

function renderSiteList(sites) {
    renderSummary(sites);

    if (!sites || sites.length === 0) {
        elements.siteList.style.display = 'none';
        elements.emptyState.style.display = 'flex';
        elements.summaryBar.style.display = 'none';
        return;
    }

    elements.siteList.style.display = 'block';
    elements.emptyState.style.display = 'none';
    elements.summaryBar.style.display = 'flex';
    elements.siteList.innerHTML = sites.map(site => renderSiteItem(site)).join('');
    bindSiteEvents();
    initDragAndDrop();
}

function renderSummary(sites) {
    if (!sites || sites.length === 0) {
        elements.summaryTotal.textContent = '0';
        elements.summaryChecked.textContent = '0';
        elements.summaryTodayQuota.textContent = '$0.00';
        elements.summaryBalance.textContent = '$0.00';
        return;
    }

    const checkedToday = sites.filter(site => Utils.isCheckedInToday(site.lastCheckIn) && site.lastStatus === 'success').length;
    let todayQuota = 0, totalBalance = 0;

    sites.forEach(site => {
        if (Utils.isCheckedInToday(site.lastCheckIn) && site.lastStatus === 'success' && site.lastQuota > 0) {
            todayQuota += site.lastQuota;
        }
        if (site.balance > 0) totalBalance += site.balance;
    });

    elements.summaryTotal.textContent = sites.length;
    elements.summaryChecked.textContent = checkedToday;
    elements.summaryTodayQuota.textContent = Utils.formatQuota(todayQuota) || '$0.00';
    elements.summaryBalance.textContent = Utils.formatQuota(totalBalance) || '$0.00';
}

function renderSiteItem(site) {
    const hasToken = !!site.credentials?.token;
    const hasUserId = !!site.credentials?.userId;
    const hasCredentials = hasToken || hasUserId;
    const isToday = Utils.isCheckedInToday(site.lastCheckIn);

    let iconClass, iconEmoji;
    if (hasToken) { iconClass = 'token'; iconEmoji = '&#128273;'; }
    else if (hasUserId) { iconClass = 'userid'; iconEmoji = '&#128100;'; }
    else { iconClass = 'none'; iconEmoji = '&#9898;'; }

    const dotClass = hasCredentials ? 'green' : 'gray';

    let badgeClass, badgeText, badgeTitle;
    if (!hasCredentials) {
        badgeClass = ''; badgeText = '待配置'; badgeTitle = '请配置 Token 或登录站点获取凭证';
    } else if (isToday && site.lastStatus === 'success') {
        badgeClass = 'success'; badgeText = '已签'; badgeTitle = Utils.escapeHtml(site.lastMessage) || '签到成功';
    } else if (isToday && site.lastStatus === 'failed') {
        badgeClass = 'danger'; badgeText = '失败'; badgeTitle = Utils.escapeHtml(site.lastMessage) || '签到失败';
    } else {
        badgeClass = 'warning'; badgeText = '未签'; badgeTitle = '今日尚未签到';
    }

    const quotaDisplay = (isToday && site.lastStatus === 'success' && site.lastQuota > 0)
        ? `+${Utils.formatQuota(site.lastQuota)}` : '';
    const balanceDisplay = site.balance != null ? Utils.formatQuota(site.balance) : '';

    // 转义用户输入防止 XSS
    const safeId = Utils.escapeHtml(site.id);
    const safeName = Utils.escapeHtml(site.name);
    const safeUrl = Utils.escapeHtml(site.url);
    const safeDomain = Utils.escapeHtml(Utils.extractDomain(site.url));

    return `
        <div class="site-item" data-id="${safeId}">
            <div class="drag-handle" title="拖拽排序">&#8942;&#8942;</div>
            <div class="site-icon ${iconClass}">${iconEmoji}<div class="status-dot ${dotClass}"></div></div>
            <div class="site-info">
                <div class="row">
                    <span class="site-name" title="${safeName}">${safeName}</span>
                    <span class="badge ${badgeClass}" title="${badgeTitle}">${badgeText}</span>
                    ${quotaDisplay ? `<span class="quota">${quotaDisplay}</span>` : ''}
                </div>
                <div class="row" style="margin-top: 4px;">
                    <span class="site-url" data-url="${safeUrl}" title="${safeUrl}">${safeDomain}</span>
                    ${balanceDisplay ? `<span class="site-balance">余额: <strong>${balanceDisplay}</strong></span>` : ''}
                </div>
            </div>
            <div class="site-actions">
                ${hasCredentials
                    ? `<button class="btn-icon blue btn-checkin" data-id="${safeId}" title="签到">&#9654;</button>`
                    : `<button class="btn-icon green btn-goto" data-url="${safeUrl}" title="去登录">&#8594;</button>`}
                ${hasCredentials ? `<button class="btn-icon orange btn-refresh-single" data-id="${safeId}" title="刷新余额">$</button>` : ''}
                <button class="btn-icon gray btn-edit" data-id="${safeId}" title="编辑">&#9998;</button>
                <button class="btn-icon red btn-delete" data-id="${safeId}" title="删除">&#10005;</button>
            </div>
        </div>`;
}

function bindEvents() {
    elements.btnAdd.addEventListener('click', () => showEditView());

    elements.btnCheckinAll.addEventListener('click', async () => {
        elements.btnCheckinAll.disabled = true;
        elements.btnCheckinAll.textContent = '签到中...';
        // 批量签到需要更长超时时间（5分钟）
        await sendMessage({ type: 'CHECKIN_ALL_WITH_PROGRESS' }, 300000);
        hideProgress();
        await loadSites();
        elements.btnCheckinAll.disabled = false;
        elements.btnCheckinAll.textContent = '全部签到';
    });

    elements.btnRefresh.addEventListener('click', async () => {
        elements.btnRefresh.disabled = true;
        elements.btnRefresh.textContent = '刷新中...';
        // 批量刷新余额需要更长超时时间（2分钟）
        await sendMessage({ type: 'REFRESH_ALL_BALANCES' }, 120000);
        await loadSites();
        elements.btnRefresh.disabled = false;
        elements.btnRefresh.textContent = '刷新余额';
    });

    elements.settingAutoCheckin.addEventListener('change', async (e) => {
        await sendMessage({ type: 'SAVE_SETTINGS', settings: { autoCheckIn: e.target.checked } });
    });

    elements.settingTime.addEventListener('change', async (e) => {
        await sendMessage({ type: 'SAVE_SETTINGS', settings: { checkInTime: e.target.value } });
    });

    elements.btnBack.addEventListener('click', () => showListView());
    elements.btnSave.addEventListener('click', () => handleSave());

    elements.confirmCancel.addEventListener('click', () => hideConfirm());
    elements.confirmOverlay.addEventListener('click', (e) => {
        if (e.target === elements.confirmOverlay) hideConfirm();
    });
    elements.confirmOk.addEventListener('click', async () => {
        if (confirmCallback) await confirmCallback();
        hideConfirm();
    });

    // 导入导出事件
    elements.btnExport.addEventListener('click', exportData);
    elements.btnImport.addEventListener('click', () => elements.importFile.click());
    elements.importFile.addEventListener('change', (e) => {
        if (e.target.files[0]) {
            importData(e.target.files[0]);
            e.target.value = '';
        }
    });

    // 监听签到进度消息和自动签到完成通知
    chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'CHECKIN_PROGRESS') {
            showProgress(message.current, message.total, message.siteName);
        } else if (message.type === 'AUTO_CHECKIN_COMPLETE' || message.type === 'SITES_UPDATED') {
            // 自动签到完成或站点数据更新，刷新列表
            loadSites();
        }
    });
}

function bindSiteEvents() {
    document.querySelectorAll('.btn-checkin').forEach(btn => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            btn.textContent = '...';
            await sendMessage({ type: 'CHECKIN_SINGLE', siteId: btn.dataset.id });
            await loadSites();
        });
    });

    document.querySelectorAll('.btn-goto').forEach(btn => {
        btn.addEventListener('click', () => chrome.tabs.create({ url: btn.dataset.url }));
    });

    document.querySelectorAll('.btn-refresh-single').forEach(btn => {
        btn.addEventListener('click', async () => {
            btn.disabled = true;
            btn.textContent = '...';
            await sendMessage({ type: 'REFRESH_BALANCE', siteId: btn.dataset.id });
            await loadSites();
        });
    });

    document.querySelectorAll('.btn-edit').forEach(btn => {
        btn.addEventListener('click', async () => {
            const sites = await sendMessage({ type: 'GET_SITES' });
            const site = sites?.find(s => s.id === btn.dataset.id);
            if (site) showEditView(site);
        });
    });

    document.querySelectorAll('.btn-delete').forEach(btn => {
        btn.addEventListener('click', async () => {
            const sites = await sendMessage({ type: 'GET_SITES' });
            const site = sites?.find(s => s.id === btn.dataset.id);
            if (site) {
                showConfirm(`确定要删除站点 "${site.name}" 吗？`, async () => {
                    await sendMessage({ type: 'DELETE_SITE', siteId: site.id });
                    await loadSites();
                });
            }
        });
    });

    document.querySelectorAll('.site-url').forEach(el => {
        el.addEventListener('click', () => {
            if (el.dataset.url) chrome.tabs.create({ url: el.dataset.url });
        });
    });
}

async function handleSave() {
    const name = elements.inputName.value.trim();
    const url = Utils.normalizeUrl(elements.inputUrl.value.trim());
    const apiUrl = elements.inputApiUrl.value.trim() ? Utils.normalizeUrl(elements.inputApiUrl.value.trim()) : '';
    const token = elements.inputToken.value.trim();
    const userId = elements.inputUserId.value.trim();

    if (!name) { showToast('请输入站点名称'); elements.inputName.focus(); return; }
    if (!url || !url.startsWith('http')) { showToast('请输入有效的站点地址'); elements.inputUrl.focus(); return; }

    // 禁用保存按钮，显示加载状态
    elements.btnSave.disabled = true;
    const originalText = elements.btnSave.textContent;
    elements.btnSave.textContent = '保存中...';

    try {
        if (currentEditSiteId) {
            await sendMessage({
                type: 'UPDATE_SITE',
                data: { siteId: currentEditSiteId, updates: { name, url, apiUrl, credentials: { token, userId, session: '' } } }
            });
            showToast('站点已更新', 'success');
        } else {
            const result = await sendMessage({ type: 'ADD_SITE', data: { name, url, apiUrl, token, userId } });
            if (!result?.success) {
                showToast(result?.message || '添加失败');
                return;
            }
            showToast('站点已添加', 'success');
        }

        showListView();
        await loadSites();
    } finally {
        // 恢复保存按钮状态
        elements.btnSave.disabled = false;
        elements.btnSave.textContent = originalText;
    }
}

let confirmCallback = null;

function showConfirm(message, callback) {
    elements.confirmMessage.textContent = message;
    confirmCallback = callback;
    elements.confirmCancel.style.display = 'inline-flex';
    elements.confirmOk.textContent = '确定';
    elements.confirmOk.className = 'btn btn-danger';
    elements.confirmOverlay.style.display = 'flex';
}

function hideConfirm() {
    elements.confirmOverlay.style.display = 'none';
    confirmCallback = null;
}

let toastTimer = null;
function showToast(message, type = 'error', duration = 2500) {
    if (toastTimer) clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.className = 'toast ' + type;
    requestAnimationFrame(() => {
        elements.toast.classList.add('show');
    });
    toastTimer = setTimeout(() => {
        elements.toast.classList.remove('show');
    }, duration);
}

function sendMessage(message, timeout = 10000) {
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            console.warn('[NewAPI] sendMessage timeout:', message.type);
            resolve(null);
        }, timeout);

        chrome.runtime.sendMessage(message, (response) => {
            clearTimeout(timer);
            if (chrome.runtime.lastError) {
                console.warn('[NewAPI] sendMessage error:', chrome.runtime.lastError.message);
                resolve(null);
            } else {
                resolve(response);
            }
        });
    });
}

// ==================== 导入导出功能 ====================
async function exportData() {
    const sites = await sendMessage({ type: 'GET_SITES' }) || [];
    const settings = await sendMessage({ type: 'GET_SETTINGS' }) || {};

    const exportData = {
        version: '1.0.0',
        exportTime: new Date().toISOString(),
        sites: sites.map(site => ({
            name: site.name,
            url: site.url,
            apiUrl: site.apiUrl || '',
            credentials: {
                token: site.credentials?.token || '',
                userId: site.credentials?.userId || ''
            }
        })),
        settings: {
            autoCheckIn: settings.autoCheckIn,
            checkInTime: settings.checkInTime
        }
    };

    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `newapi-checkin-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('配置已导出', 'success');
}

async function importData(file) {
    try {
        const text = await file.text();
        const data = JSON.parse(text);

        if (!data.sites || !Array.isArray(data.sites)) {
            showToast('无效的配置文件格式');
            return;
        }

        let importedCount = 0;
        for (const site of data.sites) {
            if (!site.name || !site.url) continue;

            const result = await sendMessage({
                type: 'ADD_SITE',
                data: {
                    name: site.name,
                    url: site.url,
                    apiUrl: site.apiUrl || '',
                    token: site.credentials?.token || '',
                    userId: site.credentials?.userId || ''
                }
            });
            if (result?.success) importedCount++;
        }

        if (data.settings) {
            await sendMessage({ type: 'SAVE_SETTINGS', settings: data.settings });
            await loadSettings();
        }

        await loadSites();
        showToast(`成功导入 ${importedCount} 个站点`, 'success');
    } catch (error) {
        showToast('导入失败：文件格式错误');
    }
}

// ==================== 进度条控制 ====================
function showProgress(current, total, siteName) {
    elements.progressBar.style.display = 'block';
    elements.progressText.textContent = `正在签到: ${siteName}`;
    elements.progressCount.textContent = `${current}/${total}`;
    elements.progressFill.style.width = `${(current / total) * 100}%`;
}

function hideProgress() {
    elements.progressBar.style.display = 'none';
    elements.progressFill.style.width = '0%';
}

// ==================== 拖拽排序 ====================
let draggedItem = null;

function initDragAndDrop() {
    const siteItems = document.querySelectorAll('.site-item');

    siteItems.forEach(item => {
        const handle = item.querySelector('.drag-handle');

        // 只有按住拖拽图标才能拖拽
        handle.addEventListener('mousedown', () => {
            item.setAttribute('draggable', 'true');
        });

        item.addEventListener('dragstart', (e) => {
            // 确保是从拖拽图标触发
            if (!item.getAttribute('draggable')) {
                e.preventDefault();
                return;
            }
            draggedItem = item;
            item.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
        });

        item.addEventListener('dragend', () => {
            item.classList.remove('dragging');
            item.setAttribute('draggable', 'false');
            document.querySelectorAll('.site-item').forEach(el => el.classList.remove('drag-over'));
            draggedItem = null;
        });

        item.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (draggedItem && draggedItem !== item) {
                item.classList.add('drag-over');
            }
        });

        item.addEventListener('dragleave', () => {
            item.classList.remove('drag-over');
        });

        item.addEventListener('drop', async (e) => {
            e.preventDefault();
            item.classList.remove('drag-over');

            if (!draggedItem || draggedItem === item) return;

            const fromId = draggedItem.dataset.id;
            const toId = item.dataset.id;

            await sendMessage({ type: 'REORDER_SITES', fromId, toId });
            await loadSites();
        });
    });
}

document.addEventListener('DOMContentLoaded', init);
