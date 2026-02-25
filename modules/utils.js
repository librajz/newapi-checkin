export const Utils = {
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
        try {
            return new URL(url).hostname;
        } catch {
            return url;
        }
    },

    normalizeUrl(url) {
        if (!url) return '';
        if (!url.startsWith('http')) url = 'https://' + url;
        return url.replace(/\/+$/, '');
    },

    getApiUrl(site) {
        return site.apiUrl || site.url;
    },

    sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    },

    generateId() {
        return 'site_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
    },

    parseCheckInTime(timeStr) {
        const [hours, minutes] = timeStr.split(':').map(Number);
        const target = new Date();
        target.setHours(hours, minutes, 0, 0);

        if (target <= new Date()) {
            target.setDate(target.getDate() + 1);
        }

        return target.getTime();
    },

    // 检查站点是否有有效凭证
    hasValidCredentials(site) {
        return !!(site?.credentials?.token || site?.credentials?.userId);
    },

    // 统一日志函数
    log(level, message, ...args) {
        const prefix = '[NewAPI]';
        const timestamp = new Date().toISOString().slice(11, 19);
        const fullMessage = `${prefix} [${timestamp}] ${message}`;

        switch (level) {
            case 'error':
                console.error(fullMessage, ...args);
                break;
            case 'warn':
                console.warn(fullMessage, ...args);
                break;
            case 'info':
                console.info(fullMessage, ...args);
                break;
            default:
                console.log(fullMessage, ...args);
        }
    },

    // 安全执行异步函数，捕获错误
    async safeAsync(fn, fallback = null, context = '') {
        try {
            return await fn();
        } catch (error) {
            this.log('error', `${context}: ${error.message}`, error);
            return fallback;
        }
    }
};
