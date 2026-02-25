import { Storage } from './storage.js';
import { API } from './api.js';
import { Utils } from './utils.js';

const CONCURRENT_LIMIT = 3; // 并发限制

export const CheckIn = {
    // 单站点签到
    async checkInSite(site) {
        if (!Utils.hasValidCredentials(site)) {
            return { success: false, message: '未配置认证信息' };
        }

        const result = await API.checkIn(site);

        const updates = {
            lastCheckIn: new Date().toISOString(),
            lastStatus: result.success ? 'success' : 'failed',
            lastMessage: result.message
        };

        if (result.success && result.quota) {
            updates.lastQuota = result.quota;
            updates.totalQuota = (site.totalQuota || 0) + result.quota;
        }

        // 如果签到返回了余额信息，直接更新
        if (result.balance !== undefined && result.balance !== null) {
            updates.balance = result.balance;
            updates.balanceUpdated = new Date().toISOString();
        }

        await Storage.updateSite(site.id, updates);

        // 签到成功后立即刷新余额（确保余额是最新的）
        if (result.success) {
            const quotaStr = result.quota > 0 ? ` (+${Utils.formatQuota(result.quota)})` : '';
            this.notify(`${site.name}: ${result.message}${quotaStr}`);

            // 如果签到响应没有返回余额，单独获取
            if (result.balance === undefined || result.balance === null) {
                await this.refreshBalance(site.id);
            }
        }

        // 重新获取更新后的站点数据
        const updatedSite = await Storage.getSiteById(site.id);
        return { ...updatedSite, result };
    },

    // 批量签到（带进度回调）- 并发优化
    async checkInAllWithProgress(progressCallback) {
        const sites = await Storage.getSites();
        let successCount = 0, failCount = 0, skippedCount = 0;

        const eligibleSites = sites.filter(site => {
            if (!site.enabled || !Utils.hasValidCredentials(site)) return false;
            if (Utils.isCheckedInToday(site.lastCheckIn) && site.lastStatus === 'success') {
                skippedCount++;
                return false;
            }
            return true;
        });

        const total = eligibleSites.length;
        let completed = 0;

        // 并发执行，限制并发数
        const results = await this.runWithConcurrency(eligibleSites, async (site) => {
            const result = await this.checkInSite(site);
            completed++;
            if (progressCallback) {
                progressCallback(completed, total, site.name);
            }
            // 使用 lastStatus 判断，更可靠
            result.lastStatus === 'success' ? successCount++ : failCount++;
            return result;
        }, CONCURRENT_LIMIT);

        if (results.length > 0) {
            this.notify(`签到完成: 成功 ${successCount}, 失败 ${failCount}, 跳过 ${skippedCount}`);
        }

        return results;
    },

    // 批量签到（无进度）
    async checkInAll() {
        return this.checkInAllWithProgress(null);
    },

    // 自动签到
    async autoCheckIn() {
        const settings = await Storage.getSettings();
        if (!settings.autoCheckIn) return;

        const sites = await Storage.getSites();
        const eligibleSites = sites.filter(site => {
            return site.enabled && Utils.hasValidCredentials(site) && !Utils.isCheckedInToday(site.lastCheckIn);
        });

        if (eligibleSites.length === 0) return;

        // 执行签到（checkInSite 内部会自动刷新余额）
        await this.runWithConcurrency(eligibleSites, site => this.checkInSite(site), CONCURRENT_LIMIT);

        // 通知 popup 刷新数据
        chrome.runtime.sendMessage({ type: 'AUTO_CHECKIN_COMPLETE' }).catch(() => {});
    },

    // 刷新余额
    async refreshBalance(siteId) {
        const site = await Storage.getSiteById(siteId);
        if (!site) return { success: false, message: '站点不存在' };

        const result = await API.getUserInfo(site);
        if (result.success) {
            const updates = {
                balance: result.balance,
                balanceUpdated: new Date().toISOString()
            };

            if (result.userId && !site.credentials?.userId) {
                updates.credentials = { ...site.credentials, userId: result.userId };
            }

            await Storage.updateSite(siteId, updates);
            return { success: true, balance: result.balance };
        }

        return { success: false, message: result.error };
    },

    // 刷新所有余额 - 并发优化
    async refreshAllBalances() {
        const sites = await Storage.getSites();
        let successCount = 0, failCount = 0;

        const eligibleSites = sites.filter(site => {
            return site.enabled && Utils.hasValidCredentials(site);
        });

        await this.runWithConcurrency(eligibleSites, async (site) => {
            const result = await this.refreshBalance(site.id);
            result.success ? successCount++ : failCount++;
        }, CONCURRENT_LIMIT);

        return { successCount, failCount };
    },

    // 并发控制工具函数
    async runWithConcurrency(items, fn, limit) {
        const results = [];
        const executing = [];

        for (const item of items) {
            const promise = fn(item).then(result => {
                executing.splice(executing.indexOf(promise), 1);
                return result;
            });
            results.push(promise);
            executing.push(promise);

            if (executing.length >= limit) {
                await Promise.race(executing);
            }
        }

        return Promise.all(results);
    },

    // 检查签到状态
    // 只有当服务器明确返回"未签到"时才重置状态，API 失败或无法判断时保持原状态
    async checkAndUpdateStatus(siteId) {
        const site = await Storage.getSiteById(siteId);
        if (!site) return { checkedIn: false, message: '站点不存在' };

        const result = await API.getCheckInStatus(site);

        // 服务器明确返回已签到
        if (result.isCheckedIn === true) {
            await Storage.updateSite(siteId, {
                lastCheckIn: new Date().toISOString(),
                lastStatus: 'success',
                lastMessage: result.message || '今日已签到'
            });
            return { checkedIn: true, message: result.message || '今日已签到' };
        }

        // 服务器明确返回未签到（API 成功且明确判断为未签到）
        if (result.apiSuccess && result.isCheckedIn === false) {
            const localCheckedToday = Utils.isCheckedInToday(site.lastCheckIn);
            if (localCheckedToday && site.lastStatus === 'success') {
                // 本地显示今日已签到，但服务器明确说未签到，重置状态（跨天场景）
                await Storage.updateSite(siteId, {
                    lastStatus: 'pending',
                    lastMessage: '今日未签到'
                });
            }
            return { checkedIn: false, message: '今日未签到' };
        }

        // API 失败或无法判断签到状态（isCheckedIn === null）
        // 保持原有状态不变，避免误重置
        Utils.log('info', `无法判断签到状态: ${site.name} - ${result.message}`);
        const isLocalCheckedToday = Utils.isCheckedInToday(site.lastCheckIn) && site.lastStatus === 'success';
        return { checkedIn: isLocalCheckedToday, message: result.message || '状态未知' };
    },

    // 刷新所有站点的签到状态（用于 popup 初始化时同步服务器状态）
    async refreshAllCheckInStatus() {
        const sites = await Storage.getSites();
        let updatedCount = 0;

        const eligibleSites = sites.filter(site =>
            site.enabled && Utils.hasValidCredentials(site)
        );

        await this.runWithConcurrency(eligibleSites, async (site) => {
            try {
                const result = await this.checkAndUpdateStatus(site.id);
                if (result.checkedIn) {
                    updatedCount++;
                }
            } catch (error) {
                Utils.log('warn', `刷新签到状态失败: ${site.name}`, error);
            }
        }, CONCURRENT_LIMIT);

        return { updatedCount, total: eligibleSites.length };
    },

    // 发送通知
    notify(message) {
        chrome.notifications.create({
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/icon128.png'),
            title: 'NewAPI 签到助手',
            message
        });
    }
};
