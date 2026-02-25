import { Utils } from './utils.js';

// 内存缓存，减少重复读取
let sitesCache = null;
let settingsCache = null;
let cacheTimestamp = 0;
const CACHE_TTL = 5000; // 缓存有效期 5 秒

export const Storage = {
    // 检查缓存是否有效
    isCacheValid() {
        return Date.now() - cacheTimestamp < CACHE_TTL;
    },

    // 清除缓存
    invalidateCache() {
        sitesCache = null;
        settingsCache = null;
        cacheTimestamp = 0;
    },

    async getData() {
        // 如果缓存有效，直接返回
        if (this.isCacheValid() && sitesCache !== null && settingsCache !== null) {
            return { sites: sitesCache, settings: settingsCache };
        }

        const result = await chrome.storage.local.get(['sites', 'settings']);
        sitesCache = result.sites || [];
        settingsCache = result.settings || this.getDefaultSettings();
        cacheTimestamp = Date.now();

        return { sites: sitesCache, settings: settingsCache };
    },

    async saveData(data) {
        await chrome.storage.local.set(data);
        this.invalidateCache();
    },

    getDefaultSettings() {
        return {
            autoCheckIn: true,
            checkInTime: '08:00',
            showNotification: true
        };
    },

    async getSites() {
        const data = await this.getData();
        return data.sites;
    },

    async saveSites(sites) {
        await chrome.storage.local.set({ sites });
        // 更新缓存而不是清除，提高性能
        sitesCache = sites;
        cacheTimestamp = Date.now();
    },

    async getSettings() {
        const data = await this.getData();
        return data.settings;
    },

    async saveSettings(settings) {
        const current = await this.getSettings();
        const newSettings = { ...current, ...settings };
        await chrome.storage.local.set({ settings: newSettings });
        // 更新缓存
        settingsCache = newSettings;
        cacheTimestamp = Date.now();
    },

    async initDefault() {
        const data = await this.getData();
        if (data.sites.length === 0) {
            await chrome.storage.local.set({
                sites: [],
                settings: this.getDefaultSettings()
            });
        }
    },

    async addSite(site) {
        const sites = await this.getSites();

        const baseName = site.name;
        let finalName = baseName;
        let counter = 2;

        const existingNames = sites.map(s => s.name);
        while (existingNames.includes(finalName)) {
            finalName = `${baseName} (${counter++})`;
        }

        const newSite = {
            id: Utils.generateId(),
            name: finalName,
            url: site.url,
            apiUrl: site.apiUrl || '',
            enabled: true,
            credentials: {
                session: '',
                userId: site.userId || '',
                token: site.token || ''
            },
            lastCheckIn: null,
            lastStatus: 'pending',
            lastQuota: 0,
            totalQuota: 0,
            lastMessage: '',
            balance: null,
            balanceUpdated: null
        };

        sites.push(newSite);
        await this.saveSites(sites);
        return newSite;
    },

    async isDuplicateSite(url, token, userId) {
        const sites = await this.getSites();
        const normalizedUrl = url.replace(/\/+$/, '').toLowerCase();

        return sites.some(site => {
            const siteUrl = (site.url || '').replace(/\/+$/, '').toLowerCase();
            if (siteUrl !== normalizedUrl) return false;

            if (token && site.credentials?.token === token) return true;
            if (userId && site.credentials?.userId === userId) return true;

            return false;
        });
    },

    async updateSite(siteId, updates) {
        const sites = await this.getSites();
        const index = sites.findIndex(s => s.id === siteId);
        if (index !== -1) {
            sites[index] = { ...sites[index], ...updates };
            await this.saveSites(sites);
            return sites[index];
        }
        return null;
    },

    async deleteSite(siteId) {
        const sites = await this.getSites();
        await this.saveSites(sites.filter(s => s.id !== siteId));
    },

    async getSiteById(siteId) {
        const sites = await this.getSites();
        return sites.find(s => s.id === siteId);
    },

    async findSiteByUrl(url) {
        const sites = await this.getSites();
        const targetHost = Utils.extractDomain(url);

        return sites.find(site => {
            if (Utils.extractDomain(site.url) === targetHost) return true;
            if (site.apiUrl && Utils.extractDomain(site.apiUrl) === targetHost) return true;
            return false;
        });
    },

    async reorderSites(fromId, toId) {
        const sites = await this.getSites();
        const fromIndex = sites.findIndex(s => s.id === fromId);
        const toIndex = sites.findIndex(s => s.id === toId);

        if (fromIndex === -1 || toIndex === -1) return;

        const [movedSite] = sites.splice(fromIndex, 1);
        sites.splice(toIndex, 0, movedSite);

        await this.saveSites(sites);
    }
};
