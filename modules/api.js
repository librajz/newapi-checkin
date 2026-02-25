import { Utils } from './utils.js';

const REQUEST_TIMEOUT = 15000; // 15秒超时

export const API = {
    // 带超时的 fetch 请求
    async fetchWithTimeout(url, options = {}, timeout = REQUEST_TIMEOUT) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        try {
            const response = await fetch(url, {
                ...options,
                signal: controller.signal
            });
            return response;
        } finally {
            clearTimeout(timeoutId);
        }
    },

    // 清理 Token 中的非法字符
    sanitizeToken(token) {
        if (!token) return '';
        return token
            .trim()
            .replace(/[\u200B-\u200D\uFEFF\u00A0\u2028\u2029\x00-\x1F\x7F]/g, '')
            .replace(/[^\x20-\x7E]/g, '');
    },

    // 查找站点对应的标签页
    async findSiteTab(siteUrl) {
        try {
            const targetHost = new URL(siteUrl).hostname;
            const tabs = await chrome.tabs.query({});
            for (const tab of tabs) {
                if (tab.url) {
                    try {
                        if (new URL(tab.url).hostname === targetHost) {
                            return tab;
                        }
                    } catch {}
                }
            }
        } catch (e) {
            console.error('[NewAPI] 查找标签页失败:', e);
        }
        return null;
    },

    // 通过页面注入执行签到
    async checkInViaTab(site, tab) {
        const baseUrl = Utils.getApiUrl(site);
        const token = this.sanitizeToken(site.credentials?.token || '');
        const userId = site.credentials?.userId || '';

        try {
            // 使用 Promise.race 添加超时控制
            const scriptPromise = chrome.scripting.executeScript({
                target: { tabId: tab.id },
                world: 'MAIN',
                func: async (apiUrl, token, userId, timeout) => {
                    try {
                        const controller = new AbortController();
                        const timeoutId = setTimeout(() => controller.abort(), timeout);

                        const headers = {
                            'Content-Type': 'application/json',
                            'Accept': 'application/json, text/plain, */*'
                        };
                        if (token) headers['Authorization'] = `Bearer ${token}`;
                        if (userId) headers['New-Api-User'] = userId;

                        const response = await fetch(apiUrl, {
                            method: 'POST',
                            headers,
                            credentials: 'include',
                            mode: 'same-origin',
                            signal: controller.signal
                        });
                        clearTimeout(timeoutId);
                        return { status: response.status, text: await response.text() };
                    } catch (e) {
                        return { error: e.name === 'AbortError' ? '请求超时' : e.message };
                    }
                },
                args: [`${baseUrl}/api/user/checkin`, token, userId, REQUEST_TIMEOUT]
            });

            const timeoutPromise = new Promise((_, reject) =>
                setTimeout(() => reject(new Error('脚本执行超时')), REQUEST_TIMEOUT + 5000)
            );

            const results = await Promise.race([scriptPromise, timeoutPromise]);

            if (results?.[0]?.result) {
                const { status, text, error } = results[0].result;
                if (error) {
                    return { success: false, message: `页面请求失败: ${error}` };
                }
                if (status === 401 || status === 403) {
                    return { success: false, message: `认证失败(${status})` };
                }
                return this.parseCheckInResponse(text);
            }
            return { success: false, message: '脚本执行无返回' };
        } catch (e) {
            console.error('[NewAPI] 页面注入失败:', e);
            return { success: false, message: `页面注入失败: ${e.message}` };
        }
    },

    // 构建请求头
    buildHeaders(site) {
        const headers = { 'Content-Type': 'application/json' };
        if (site.credentials?.token) {
            headers['Authorization'] = `Bearer ${this.sanitizeToken(site.credentials.token)}`;
        }
        if (site.credentials?.userId) {
            headers['New-Api-User'] = site.credentials.userId;
        }
        return headers;
    },

    // 解析签到响应
    parseCheckInResponse(text) {
        try {
            const result = JSON.parse(text);
            const msg = (result.message || '').toLowerCase();
            const alreadyCheckedIn = ['已签到', '已经签到', '今日已', 'already', '签过', '重复签到', '请勿重复', 'only once', 'have checked']
                .some(keyword => msg.includes(keyword));

            if (result.success === true) {
                const data = result.data || {};
                // 签到奖励金额
                const quota = data.quota_awarded || data.quota || data.reward || data.amount || data.credit || result.quota || 0;
                // 余额（签到后的总余额，字段名通常是 balance/remain_quota/remaining）
                const balance = data.balance ?? data.remain_quota ?? data.remaining ?? data.current_quota ?? result.balance ?? null;
                return { success: true, message: result.message || '签到成功', quota, balance };
            } else if (alreadyCheckedIn) {
                return { success: true, message: result.message || '今日已签到', quota: 0 };
            }
            return { success: false, message: result.message || '签到失败' };
        } catch {
            return { success: false, message: `响应解析失败: ${text?.substring(0, 50)}` };
        }
    },

    // 执行签到
    async checkIn(site) {
        const baseUrl = Utils.getApiUrl(site);

        // 优先通过页面注入执行
        const tab = await this.findSiteTab(baseUrl);
        if (tab) {
            const result = await this.checkInViaTab(site, tab);
            if (result.success || !result.message?.includes('页面注入失败')) {
                return result;
            }
        }

        // 回退：直接请求（带超时）
        try {
            const response = await this.fetchWithTimeout(`${baseUrl}/api/user/checkin`, {
                method: 'POST',
                headers: this.buildHeaders(site),
                credentials: 'include'
            });

            if (response.status === 401 || response.status === 403) {
                return { success: false, message: `认证失败(${response.status})，请在站点页面登录后重试` };
            }
            if (response.status >= 500) {
                return { success: false, message: `服务器错误(${response.status})` };
            }

            return this.parseCheckInResponse(await response.text());
        } catch (error) {
            console.error('[NewAPI] 签到请求失败:', error);
            const message = error.name === 'AbortError' ? '请求超时' : (error.message || error);
            return { success: false, message: `请求失败: ${message}` };
        }
    },

    // 获取用户信息
    async getUserInfo(site) {
        const baseUrl = Utils.getApiUrl(site);

        try {
            const response = await this.fetchWithTimeout(`${baseUrl}/api/user/self`, {
                method: 'GET',
                headers: this.buildHeaders(site),
                credentials: 'include'
            });

            if (response.status === 401 || response.status === 403) {
                return { success: false, userId: null, balance: null, error: `认证失败(${response.status})` };
            }
            if (response.status >= 400) {
                return { success: false, userId: null, balance: null, error: `请求失败(${response.status})` };
            }

            const result = await response.json();
            if (result.success && result.data) {
                const data = result.data;
                return {
                    success: true,
                    userId: (data.id || data.user_id || '').toString(),
                    balance: data.quota ?? data.balance ?? data.credit ?? data.remain_quota ?? null,
                    error: null
                };
            }
            return { success: false, userId: null, balance: null, error: result.message || '获取用户信息失败' };
        } catch (error) {
            const message = error.name === 'AbortError' ? '请求超时' : error.message;
            return { success: false, userId: null, balance: null, error: `网络请求失败: ${message}` };
        }
    },

    // 查询签到状态
    // 返回: { apiSuccess: true/false, isCheckedIn: true/false/null, message, data }
    // apiSuccess: API 是否成功调用（区分网络错误 vs 服务器明确返回未签到）
    // isCheckedIn: null 表示无法判断（API 失败或响应格式不支持）
    async getCheckInStatus(site) {
        const baseUrl = Utils.getApiUrl(site);

        try {
            const response = await this.fetchWithTimeout(`${baseUrl}/api/user/checkin`, {
                method: 'GET',
                headers: this.buildHeaders(site),
                credentials: 'include'
            });

            // 认证失败，无法判断签到状态
            if (response.status === 401 || response.status === 403) {
                return { apiSuccess: false, isCheckedIn: null, message: `认证失败(${response.status})` };
            }

            // 服务器错误，无法判断
            if (response.status >= 500) {
                return { apiSuccess: false, isCheckedIn: null, message: `服务器错误(${response.status})` };
            }

            // 404/405 可能是不支持该接口
            if (response.status === 404 || response.status === 405) {
                return { apiSuccess: false, isCheckedIn: null, message: '接口不支持' };
            }

            const result = await response.json();
            const data = result.data || {};
            const msg = (result.message || '').toLowerCase();

            // 判断是否已签到：检查多种可能的字段名
            const checkedInByField = data.checked_in === true || data.checkedIn === true ||
                data.is_checked_in === true || data.isCheckedIn === true ||
                result.checked_in === true || result.checkedIn === true;

            // 通过消息判断已签到
            const checkedInByMsg = msg.includes('已签到') || msg.includes('已经签到') ||
                (msg.includes('today') && msg.includes('check'));

            // 明确返回未签到
            const notCheckedInByField = data.checked_in === false || data.checkedIn === false ||
                data.is_checked_in === false || data.isCheckedIn === false ||
                result.checked_in === false || result.checkedIn === false;

            const notCheckedInByMsg = msg.includes('未签到') || msg.includes('尚未签到') ||
                msg.includes('not checked') || msg.includes('haven\'t checked');

            if (checkedInByField || checkedInByMsg) {
                return { apiSuccess: true, isCheckedIn: true, message: result.message || '今日已签到', data };
            }

            if (notCheckedInByField || notCheckedInByMsg) {
                return { apiSuccess: true, isCheckedIn: false, message: result.message || '今日未签到', data };
            }

            // 响应格式不支持，无法判断
            return { apiSuccess: true, isCheckedIn: null, message: result.message || '无法判断签到状态', data };
        } catch (error) {
            const message = error.name === 'AbortError' ? '请求超时' : error.message;
            return { apiSuccess: false, isCheckedIn: null, message: `请求失败: ${message}` };
        }
    }
};
