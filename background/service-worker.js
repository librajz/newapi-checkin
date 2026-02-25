import { Storage } from '../modules/storage.js';
import { CheckIn } from '../modules/checkin.js';
import { API } from '../modules/api.js';
import { Utils } from '../modules/utils.js';

// 凭证缓存工具（使用 chrome.storage.session 持久化）
const CredentialsCache = {
    CACHE_KEY: 'credentialsCache',

    async get(url) {
        const normalizedUrl = url.replace(/\/+$/, '').toLowerCase();
        const result = await chrome.storage.session.get(this.CACHE_KEY);
        const cache = result[this.CACHE_KEY] || {};
        return cache[normalizedUrl] || null;
    },

    async set(url, data) {
        const normalizedUrl = url.replace(/\/+$/, '').toLowerCase();
        const result = await chrome.storage.session.get(this.CACHE_KEY);
        const cache = result[this.CACHE_KEY] || {};
        cache[normalizedUrl] = data;
        await chrome.storage.session.set({ [this.CACHE_KEY]: cache });
    }
};

// 插件安装时初始化
chrome.runtime.onInstalled.addListener(async (details) => {
    if (details.reason === 'install') {
        await Storage.initDefault();
    }
    await setupAlarms();
});

// 浏览器启动时检查
chrome.runtime.onStartup.addListener(async () => {
    await setupAlarms();
    await checkMissedCheckIns();
});

// 设置定时签到闹钟
async function setupAlarms() {
    const settings = await Storage.getSettings();
    await chrome.alarms.clear('daily-checkin');

    if (!settings.autoCheckIn) return;

    const nextCheckIn = Utils.parseCheckInTime(settings.checkInTime);
    chrome.alarms.create('daily-checkin', {
        when: nextCheckIn,
        periodInMinutes: 24 * 60
    });

    Utils.log('info', `定时签到已设置，下次触发: ${new Date(nextCheckIn).toLocaleString()}`);
}

// 监听闹钟触发
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === 'daily-checkin') {
        Utils.log('info', '定时签到触发');
        await CheckIn.autoCheckIn();
    }
});

// 检查漏签（只在已过设定时间后才补签）
async function checkMissedCheckIns() {
    const settings = await Storage.getSettings();
    if (!settings.autoCheckIn) return;

    // 检查当前时间是否已过今天的设定签到时间
    const [hours, minutes] = (settings.checkInTime || '08:00').split(':').map(Number);
    const todayCheckInTime = new Date();
    todayCheckInTime.setHours(hours, minutes, 0, 0);

    const now = new Date();
    if (now < todayCheckInTime) {
        // 还没到今天的签到时间，等待 alarm 触发
        Utils.log('info', `未到签到时间 ${settings.checkInTime}，等待定时触发`);
        return;
    }

    // 已过签到时间，检查是否有漏签的站点
    const sites = await Storage.getSites();
    const eligibleSites = sites.filter(site =>
        site.enabled && Utils.hasValidCredentials(site) && !Utils.isCheckedInToday(site.lastCheckIn)
    );

    if (eligibleSites.length === 0) {
        Utils.log('info', '无漏签站点');
        return;
    }

    Utils.log('info', `检测到 ${eligibleSites.length} 个漏签站点，开始补签`);

    // 使用并发控制，避免一次性发送过多请求
    const CONCURRENT_LIMIT = 3;
    const executing = [];
    for (const site of eligibleSites) {
        const promise = CheckIn.checkInSite(site).then(() => {
            executing.splice(executing.indexOf(promise), 1);
        });
        executing.push(promise);
        if (executing.length >= CONCURRENT_LIMIT) {
            await Promise.race(executing);
        }
    }
    await Promise.all(executing);

    // 通知 popup 刷新数据
    chrome.runtime.sendMessage({ type: 'AUTO_CHECKIN_COMPLETE' }).catch(() => {});
}

// Service Worker 启动时确保 alarm 存在（放在函数定义之后）
(async () => {
    const alarm = await chrome.alarms.get('daily-checkin');
    if (!alarm) {
        const settings = await Storage.getSettings();
        if (settings.autoCheckIn) {
            Utils.log('info', 'Service Worker 启动，恢复定时签到 alarm');
            await setupAlarms();
        }
    }
})();

// 消息监听
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    handleMessage(message, sender).then(sendResponse);
    return true;
});

async function handleMessage(message, sender) {
    switch (message.type) {
        case 'GET_SITES':
            return await Storage.getSites();

        case 'GET_SETTINGS':
            return await Storage.getSettings();

        case 'ADD_SITE': {
            const { name, url, apiUrl, token, userId } = message.data;

            if (token || userId) {
                const isDuplicate = await Storage.isDuplicateSite(url, token || '', userId || '');
                if (isDuplicate) {
                    return { success: false, message: '该站点和账户已存在' };
                }
            }

            const newSite = await Storage.addSite({ name, url, apiUrl, token, userId });

            if (token) {
                const userInfo = await API.getUserInfo(newSite);
                if (userInfo.success) {
                    await Storage.updateSite(newSite.id, {
                        credentials: { ...newSite.credentials, userId: userInfo.userId || userId },
                        balance: userInfo.balance,
                        balanceUpdated: new Date().toISOString()
                    });
                }
                await CheckIn.checkAndUpdateStatus(newSite.id);
            } else if (userId) {
                await CheckIn.refreshBalance(newSite.id);
            }

            return { success: true, site: newSite };
        }

        case 'UPDATE_SITE': {
            const { siteId, updates } = message.data;
            const updated = await Storage.updateSite(siteId, updates);
            return { success: !!updated, site: updated };
        }

        case 'DELETE_SITE': {
            await Storage.deleteSite(message.siteId);
            return { success: true };
        }

        case 'SAVE_SETTINGS': {
            await Storage.saveSettings(message.settings);
            await setupAlarms();
            return { success: true };
        }

        case 'CHECKIN_SINGLE': {
            const site = await Storage.getSiteById(message.siteId);
            if (!site) {
                return { success: false, message: '站点不存在' };
            }
            return await CheckIn.checkInSite(site);
        }

        case 'CHECKIN_ALL': {
            const results = await CheckIn.checkInAll();
            return { success: true, results };
        }

        case 'CHECKIN_ALL_WITH_PROGRESS': {
            const results = await CheckIn.checkInAllWithProgress((current, total, siteName) => {
                // 向所有打开的 popup 发送进度消息
                chrome.runtime.sendMessage({
                    type: 'CHECKIN_PROGRESS',
                    current,
                    total,
                    siteName
                }).catch(() => {});
            });
            return { success: true, results };
        }

        case 'REORDER_SITES': {
            await Storage.reorderSites(message.fromId, message.toId);
            return { success: true };
        }

        case 'REFRESH_BALANCE': {
            return await CheckIn.refreshBalance(message.siteId);
        }

        case 'REFRESH_ALL_BALANCES': {
            return await CheckIn.refreshAllBalances();
        }

        case 'REFRESH_CHECKIN_STATUS': {
            return await CheckIn.refreshAllCheckInStatus();
        }

        case 'CHECK_SITE_EXISTS': {
            const site = await Storage.findSiteByUrl(message.url);
            return { exists: !!site, siteId: site?.id || null };
        }

        case 'GET_CACHED_CREDENTIALS': {
            const cachedData = await CredentialsCache.get(message.url);
            if (cachedData) {
                return { success: true, data: cachedData };
            }
            return { success: false, data: null };
        }

        case 'CREDENTIALS_CAPTURED': {
            const { url, title, credentials, balance } = message.data;
            const site = await Storage.findSiteByUrl(url);

            if (site) {
                const updates = {};
                let hasUpdate = false;

                const oldUserId = site.credentials?.userId;
                if (credentials.userId && credentials.userId !== oldUserId) {
                    updates.credentials = { ...site.credentials, userId: credentials.userId };
                    hasUpdate = true;
                }

                if (balance !== null && balance !== undefined) {
                    updates.balance = balance;
                    updates.balanceUpdated = new Date().toISOString();
                    hasUpdate = true;
                }

                if (hasUpdate) {
                    await Storage.updateSite(site.id, updates);
                    return { success: true, message: '站点凭证已更新' };
                }
                return { success: true, message: '无变化' };
            } else {
                await CredentialsCache.set(url, {
                    userId: credentials.userId,
                    username: credentials.username || '',
                    balance: balance,
                    title: title || '',
                    capturedAt: new Date().toISOString()
                });
                return { success: true, message: '凭证已缓存' };
            }
        }

        case 'GET_SITE_COOKIES': {
            const { siteUrl } = message;
            try {
                const url = new URL(siteUrl);
                const cookies = await chrome.cookies.getAll({ domain: url.hostname });
                const sessionCookie = cookies.find(c =>
                    c.name === 'session' || c.name === 'token' || c.name === 'auth'
                );
                return {
                    success: true,
                    session: sessionCookie?.value || '',
                    allCookies: cookies.map(c => `${c.name}=${c.value}`).join('; ')
                };
            } catch (error) {
                return { success: false, error: error.message };
            }
        }

        default:
            return { success: false, message: '未知消息类型' };
    }
}
