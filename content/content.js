(function() {
    'use strict';

    // 检查扩展上下文是否有效
    function isExtensionContextValid() {
        try {
            return !!(chrome.runtime && chrome.runtime.id);
        } catch {
            return false;
        }
    }

    // 检测 NewAPI 站点
    function isNewApiSite() {
        try {
            const statusStr = localStorage.getItem('status');
            if (statusStr) {
                const status = JSON.parse(statusStr);
                if (status.system_name || status.server_address || status.version) return true;
            }
        } catch {}

        try {
            const userStr = localStorage.getItem('user');
            if (userStr) {
                const user = JSON.parse(userStr);
                if (user.id && (user.username || user.email || user.display_name)) return true;
            }
        } catch {}

        try {
            const hasApiPath = window.location.pathname.includes('/panel') ||
                              window.location.pathname.includes('/dashboard') ||
                              window.location.pathname.includes('/console');
            if (hasApiPath) {
                const pageContent = document.body?.innerText || '';
                if (pageContent.includes('NewAPI') || pageContent.includes('One API') || pageContent.includes('API 密钥')) {
                    return true;
                }
            }
        } catch {}

        return false;
    }

    // 从本地存储提取凭证
    function extractFromLocalStorage() {
        let userId = '', username = '';

        try {
            const userStr = localStorage.getItem('user');
            if (userStr) {
                const user = JSON.parse(userStr);
                userId = (user.id || user.user_id || user.userId || user.uid || user.ID || '').toString();
                username = user.username || user.display_name || user.name || user.email || '';
            }

            if (!userId) {
                for (let i = 0; i < localStorage.length; i++) {
                    const key = localStorage.key(i);
                    const value = localStorage.getItem(key);
                    if (value?.startsWith('{')) {
                        try {
                            const parsed = JSON.parse(value);
                            if (parsed.id && (parsed.username || parsed.email || parsed.name || parsed.display_name)) {
                                userId = parsed.id.toString();
                                username = parsed.username || parsed.display_name || parsed.name || parsed.email || '';
                                break;
                            }
                        } catch {}
                    }
                }
            }

            if (!userId) {
                for (let i = 0; i < sessionStorage.length; i++) {
                    const key = sessionStorage.key(i);
                    const value = sessionStorage.getItem(key);
                    if (value?.startsWith('{')) {
                        try {
                            const parsed = JSON.parse(value);
                            if (parsed.id && (parsed.username || parsed.email || parsed.name)) {
                                userId = parsed.id.toString();
                                username = parsed.username || parsed.name || parsed.email || '';
                                break;
                            }
                        } catch {}
                    }
                }
            }

            if (!userId && typeof window !== 'undefined') {
                const globalVars = ['user', 'currentUser', 'userInfo', '__user__', '_user'];
                for (const varName of globalVars) {
                    try {
                        const globalUser = window[varName];
                        if (globalUser?.id) {
                            userId = globalUser.id.toString();
                            username = globalUser.username || globalUser.display_name || globalUser.name || '';
                            break;
                        }
                    } catch {}
                }
            }
        } catch {}

        return { userId, username };
    }

    // 通过 API 获取用户信息
    async function fetchUserFromApi() {
        try {
            const response = await fetch(`${window.location.origin}/api/user/self`, {
                method: 'GET',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' }
            });

            if (!response.ok) return { userId: '', username: '', balance: null };

            const result = await response.json();
            if (result.success && result.data) {
                const data = result.data;
                return {
                    userId: (data.id || data.user_id || '').toString(),
                    username: data.username || data.display_name || data.name || data.email || '',
                    balance: data.quota ?? data.balance ?? data.credit ?? data.remain_quota ?? null
                };
            }
        } catch {}

        return { userId: '', username: '', balance: null };
    }

    // 综合提取凭证
    async function extractCredentials() {
        let { userId, username } = extractFromLocalStorage();
        let balance = null;

        const apiResult = await fetchUserFromApi();
        if (!userId) {
            userId = apiResult.userId;
            username = apiResult.username || username;
        }
        if (apiResult.balance !== null) balance = apiResult.balance;
        if (apiResult.username && !username) username = apiResult.username;

        return { userId, username, balance };
    }

    // 向 Background 发送凭证
    function sendCredentials(credentials) {
        if (!credentials.userId) return;
        if (!isExtensionContextValid()) return;

        try {
            chrome.runtime.sendMessage({
                type: 'CREDENTIALS_CAPTURED',
                data: {
                    url: window.location.origin,
                    title: document.title,
                    credentials: { userId: credentials.userId, username: credentials.username },
                    balance: credentials.balance
                }
            });
        } catch {
            // 扩展上下文已失效，静默忽略
        }
    }

    // 主逻辑
    async function main() {
        if (!isExtensionContextValid()) return;
        if (!isNewApiSite()) return;

        setTimeout(async () => {
            if (!isExtensionContextValid()) return;
            const credentials = await extractCredentials();
            if (credentials.userId) sendCredentials(credentials);
        }, 2000);

        window.addEventListener('storage', async (event) => {
            if (event.key === 'user' && event.newValue) {
                setTimeout(async () => {
                    if (!isExtensionContextValid()) return;
                    const credentials = await extractCredentials();
                    if (credentials.userId) sendCredentials(credentials);
                }, 500);
            }
        });

        document.addEventListener('visibilitychange', async () => {
            if (document.visibilityState === 'visible') {
                if (!isExtensionContextValid()) return;
                const credentials = await extractCredentials();
                if (credentials.userId) sendCredentials(credentials);
            }
        });
    }

    // 监听来自 popup 的凭证请求
    chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        if (message.type === 'REQUEST_CREDENTIALS') {
            extractCredentials().then(credentials => {
                sendResponse({
                    success: !!credentials.userId,
                    data: credentials.userId ? {
                        userId: credentials.userId,
                        username: credentials.username,
                        balance: credentials.balance
                    } : null
                });
            });
            return true; // 保持消息通道开放
        }
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', main);
    } else {
        main();
    }
})();
