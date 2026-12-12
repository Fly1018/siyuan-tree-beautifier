"use strict";

const {
    Plugin,
    Setting,
    showMessage,
    confirm,
    openInputDialog,
    openColorPicker,
} = require("siyuan");

const STORAGE = "config.json";
const ICON_ID = "iconColorfulDocTree";
const MENU_ID = "colorful-doc-tree-colors";
const GROUP_SIZE = 8;
const HUE_STEP = 45;
const ENSURE_DELAY = 300;
const SAVE_DELAY = 300;
const PAINT_DELAY = 1200;

const DEFAULT_CONFIG = {
    enabled: true,
    layout: "partition",
    colorStyle: "default",
    hueRule: "theme",
    initialHue: 0,
    overrides: {},
};

const LAYOUTS = ["partition", "simple", "card"];
const COLOR_STYLES = ["soft", "default", "vivid"];
const HUE_RULES = ["theme", "fixed", "accent"];

const PALETTE = [
    {key: "red", hex: "#e5484d"},
    {key: "orange", hex: "#f76b15"},
    {key: "yellow", hex: "#f5b800"},
    {key: "green", hex: "#46a758"},
    {key: "teal", hex: "#12a594"},
    {key: "blue", hex: "#0090ff"},
    {key: "violet", hex: "#6e56cf"},
    {key: "pink", hex: "#d6409f"},
    {key: "gray", hex: "#8d8d8d"},
];

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const isNumber = (value) => typeof value === "number" && Number.isFinite(value);

const hexToRgba = (hex, alpha) => {
    const value = HEX_COLOR.test(hex) ? hex.slice(1) : "8d8d8d";
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1)})`;
};

// 结构来自 Neo-Plus 的文档树分组配色（appearance/coloredfolders）：
// 每个笔记本按出现顺序轮转 8 个色相，色相以主题色为基准偏移 45°。
class ColoredDocTree extends Plugin {
    constructor(options) {
        super(options);
        this.config = {...DEFAULT_CONFIG, overrides: {}};
        this.notebookIndex = new Map();
        this.nextIndex = 0;
        this.containerObserver = null;
        this.rootObserver = null;
        this.observedRoots = new Set();
        this.frame = 0;
        this.ensureTimer = null;
        this.saveTimer = null;
        this.paintTimer = null;
        this.dirty = false;
        this.onDocTreeMenu = (event) => this.handleDocTreeMenu(event);
        this.onWsMain = (event) => {
            const cmd = event && event.detail ? event.detail.cmd : "";
            if (["mount", "closeBox", "removeBox", "rename", "notebookIconChanged"].includes(cmd)) {
                this.notebookIndex.clear();
                this.nextIndex = 0;
                this.scheduleEnsure();
                this.schedulePaint();
            }
        };
    }

    async onload() {
        await this.loadConfig();

        this.addIcons(`<symbol id="${ICON_ID}" viewBox="0 0 32 32">
<path d="M8 5v22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
<circle cx="8" cy="8" r="2.6" fill="#e5484d"/>
<circle cx="8" cy="16" r="2.6" fill="#0090ff"/>
<circle cx="8" cy="24" r="2.6" fill="#46a758"/>
<path d="M11.4 8h12M11.4 16h9M11.4 24h13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
</symbol>`);

        this.setting = new Setting({
            confirmCallback: () => void this.persist(),
        });
        this.buildSettingItems();

        this.addCommand({
            langKey: "toggleColors",
            execute: () => this.toggleColors(),
        });

        this.eventBus.on("ws-main", this.onWsMain);
        this.eventBus.on("open-menu-doctree", this.onDocTreeMenu);

        this.applyBodyState();
    }

    onLayoutReady() {
        this.startObservers();
        this.ensureRoots();
        // 文档树可能在 layout ready 之后才完成首次渲染，补一次扫描
        this.paintTimer = setTimeout(() => {
            this.paintTimer = null;
            this.ensureRoots();
            this.paintRows();
        }, PAINT_DELAY);
    }

    onunload() {
        this.eventBus.off("ws-main", this.onWsMain);
        this.eventBus.off("open-menu-doctree", this.onDocTreeMenu);

        if (this.containerObserver) {
            this.containerObserver.disconnect();
            this.containerObserver = null;
        }
        if (this.rootObserver) {
            this.rootObserver.disconnect();
            this.rootObserver = null;
        }
        if (this.frame) {
            cancelAnimationFrame(this.frame);
            this.frame = 0;
        }
        if (this.ensureTimer) {
            clearTimeout(this.ensureTimer);
            this.ensureTimer = null;
        }
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (this.paintTimer) {
            clearTimeout(this.paintTimer);
            this.paintTimer = null;
        }
        if (this.dirty) {
            void this.persist();
        }

        this.observedRoots.clear();

        document.body.classList.remove("cdf-on", "cdf-layout-partition", "cdf-layout-simple", "cdf-layout-card",
            "cdf-style-soft", "cdf-style-default", "cdf-style-vivid",
            "cdf-rule-theme", "cdf-rule-fixed", "cdf-rule-accent");
        document.documentElement.style.removeProperty("--cdf-fixed-hue");
        document.querySelectorAll(".file-tree__row[data-cdf]").forEach((row) => this.clearRow(row));
    }

    t(key, fallback) {
        const value = this.i18n ? this.i18n[key] : "";
        return typeof value === "string" && value ? value : fallback;
    }

    // ---------------------------------------------------------------- 配置

    normalizeConfig(raw) {
        const config = {...DEFAULT_CONFIG};
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
            return config;
        }
        if (typeof raw.enabled === "boolean") {
            config.enabled = raw.enabled;
        }
        if (LAYOUTS.includes(raw.layout)) {
            config.layout = raw.layout;
        }
        if (COLOR_STYLES.includes(raw.colorStyle)) {
            config.colorStyle = raw.colorStyle;
        }
        if (HUE_RULES.includes(raw.hueRule)) {
            config.hueRule = raw.hueRule;
        }
        if (isNumber(raw.initialHue)) {
            config.initialHue = Math.round(clamp(raw.initialHue, 0, 360));
        }
        if (raw.overrides && typeof raw.overrides === "object" && !Array.isArray(raw.overrides)) {
            for (const [key, value] of Object.entries(raw.overrides)) {
                if (!key || typeof value !== "string" || !HEX_COLOR.test(value)) {
                    continue;
                }
                config.overrides[key] = value.toLowerCase();
            }
        }
        return config;
    }

    async loadConfig() {
        try {
            const raw = await this.loadData(STORAGE);
            this.config = this.normalizeConfig(raw);
        } catch (error) {
            console.warn("[colorful-doc-tree] load config failed", error);
        }
    }

    scheduleSave() {
        this.dirty = true;
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            void this.persist();
        }, SAVE_DELAY);
    }

    async persist() {
        if (this.saveTimer) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        this.dirty = false;
        try {
            const response = await this.saveData(STORAGE, this.config);
            if (response && response.code !== 0) {
                throw {msg: response.msg || this.t("saveFailed", "Failed to save settings")};
            }
        } catch (error) {
            this.dirty = true;
            showMessage((error && error.msg) || this.t("saveFailed", "Failed to save settings"), 6000, "error");
        }
    }

    // ---------------------------------------------------------------- 设置面板

    buildSettingItems() {
        this.setting.addItem({
            title: this.t("enabledTitle", "Enable colored document tree"),
            description: this.t("enabledDesc", "Color notebooks by their position"),
            createActionElement: () => {
                const checkbox = document.createElement("input");
                checkbox.type = "checkbox";
                checkbox.className = "b3-switch fn__flex-center";
                checkbox.checked = this.config.enabled;
                checkbox.addEventListener("change", () => {
                    this.config.enabled = checkbox.checked;
                    this.applyBodyState();
                    this.scheduleSave();
                });
                return checkbox;
            },
        });

        this.setting.addItem({
            title: this.t("layoutTitle", "Layout"),
            description: this.t("layoutDesc", "Where the notebook color appears"),
            createActionElement: () => this.createSelect(
                LAYOUTS.map((value) => [value, this.t(`layout_${value}`, value)]),
                this.config.layout,
                (value) => {
                    this.config.layout = LAYOUTS.includes(value) ? value : "partition";
                    this.applyBodyState();
                    this.scheduleSave();
                },
            ),
        });

        this.setting.addItem({
            title: this.t("styleTitle", "Color style"),
            description: this.t("styleDesc", "Chroma of the notebook colors"),
            createActionElement: () => this.createSelect(
                COLOR_STYLES.map((value) => [value, this.t(`style_${value}`, value)]),
                this.config.colorStyle,
                (value) => {
                    this.config.colorStyle = COLOR_STYLES.includes(value) ? value : "default";
                    this.applyBodyState();
                    this.scheduleSave();
                },
            ),
        });

        this.setting.addItem({
            title: this.t("ruleTitle", "Initial hue"),
            description: this.t("ruleDesc", "How the first hue is generated"),
            createActionElement: () => this.createSelect(
                HUE_RULES.map((value) => [value, this.t(`rule_${value}`, value)]),
                this.config.hueRule,
                (value) => {
                    this.config.hueRule = HUE_RULES.includes(value) ? value : "theme";
                    this.applyBodyState();
                    this.scheduleSave();
                },
            ),
        });

        this.setting.addItem({
            title: this.t("hueTitle", "Initial hue value"),
            description: this.t("hueDesc", "Used when the initial hue is fixed"),
            createActionElement: () => this.createRange({
                min: 0,
                max: 360,
                step: 1,
                value: this.config.initialHue,
                format: (value) => `${Math.round(value)}°`,
                onChange: (value) => {
                    this.config.initialHue = Math.round(value);
                    this.applyBodyState();
                    this.scheduleSave();
                },
            }),
        });

        this.setting.addItem({
            title: this.t("resetTitle", "Clear manual colors"),
            description: this.t("resetDesc", "Automatic notebook colors are kept"),
            createActionElement: () => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "b3-button b3-button--outline";
                button.textContent = this.t("resetBtn", "Clear");
                button.addEventListener("click", () => this.resetAllColors());
                return button;
            },
        });
    }

    createSelect(options, value, onChange) {
        const select = document.createElement("select");
        select.className = "b3-select fn__size200";
        options.forEach(([optionValue, label]) => {
            const option = document.createElement("option");
            option.value = optionValue;
            option.textContent = label;
            option.selected = optionValue === value;
            select.append(option);
        });
        select.addEventListener("change", () => onChange(select.value));
        return select;
    }

    createRange(options) {
        const wrapper = document.createElement("div");
        wrapper.className = "cdf-range";

        const input = document.createElement("input");
        input.type = "range";
        input.className = "b3-slider";
        input.min = String(options.min);
        input.max = String(options.max);
        input.step = String(options.step);
        input.value = String(options.value);

        const label = document.createElement("span");
        label.className = "cdf-range__value";
        label.textContent = options.format(options.value);

        input.addEventListener("input", () => {
            label.textContent = options.format(Number(input.value));
        });
        input.addEventListener("change", () => {
            options.onChange(Number(input.value));
        });

        wrapper.append(input, label);
        return wrapper;
    }

    toggleColors() {
        this.config.enabled = !this.config.enabled;
        this.applyBodyState();
        this.scheduleSave();
        showMessage(
            this.config.enabled ? this.t("colorsOn", "Colorful document tree: on") : this.t("colorsOff", "Colorful document tree: off"),
            2000,
        );
    }

    resetAllColors() {
        if (Object.keys(this.config.overrides).length === 0) {
            showMessage(this.t("noManualColors", "No manual colors"), 2000);
            return;
        }
        confirm(
            this.t("confirmTitle", "Clear manual colors"),
            this.t("confirmText", "All manual colors will be removed. Notebook colors are kept. Continue?"),
            () => {
                this.config.overrides = {};
                this.paintRows();
                this.scheduleSave();
                showMessage(this.t("resetDone", "Manual colors cleared"), 2000);
            },
            undefined,
            true,
        );
    }

    // ---------------------------------------------------------------- 右键菜单

    handleDocTreeMenu(event) {
        const detail = event && event.detail;
        if (!detail || !detail.menu) {
            return;
        }
        const targets = this.collectTargets(detail);
        if (!targets.length) {
            return;
        }

        const submenu = PALETTE.map((item) => ({
            id: `${this.name}-palette-${item.key}`,
            iconHTML: `<span class="b3-menu__icon cdf-swatch" style="--cdf-swatch:${item.hex}"></span>`,
            label: this.t(`color_${item.key}`, item.key),
            checked: targets.length === 1 && this.config.overrides[targets[0].key] === item.hex,
            click: () => this.setOverride(targets, item.hex),
        }));

        submenu.push({type: "separator"});
        submenu.push({
            id: `${this.name}-palette-custom`,
            iconHTML: `<span class="b3-menu__icon cdf-swatch cdf-swatch--custom"></span>`,
            label: this.t("customColor", "Custom color…"),
            click: () => this.pickCustomColor(targets),
        });
        if (targets.some((target) => this.config.overrides[target.key])) {
            submenu.push({
                id: `${this.name}-palette-auto`,
                label: this.t("autoColor", "Follow notebook color"),
                click: () => this.setOverride(targets, ""),
            });
        }

        detail.menu.addItem({
            id: MENU_ID,
            icon: ICON_ID,
            label: this.t("menuLabel", "Document tree color"),
            type: "submenu",
            submenu,
        });
    }

    collectTargets(detail) {
        const targets = new Map();
        const items = Array.isArray(detail.items) ? detail.items : [];
        const elements = detail.elements ? Array.from(detail.elements) : [];

        elements.forEach((element, index) => {
            if (!(element instanceof HTMLElement)) {
                return;
            }
            const type = element.dataset.type || "";
            const nodeId = element.dataset.nodeId || "";
            const treeKey = element.dataset.treeKey || "";
            const item = items[index] || items.find((candidate) => candidate && candidate.id === nodeId) || {};
            let key = "";

            if (type === "navigation-root" || type === "navigation-closed") {
                const notebookId = treeKey.startsWith("notebook:")
                    ? treeKey.slice("notebook:".length)
                    : nodeId || item.notebookId || "";
                if (notebookId) {
                    key = `notebook:${notebookId}`;
                }
            } else if (nodeId) {
                key = `doc:${nodeId}`;
            } else if (item.id) {
                key = `doc:${item.id}`;
            }

            if (!key || targets.has(key)) {
                return;
            }
            targets.set(key, {
                key,
                name: (element.querySelector(".b3-list-item__text")?.textContent || item.name || item.id || key).trim(),
            });
        });

        if (targets.size === 0) {
            for (const item of items) {
                if (!item || !item.id) {
                    continue;
                }
                const isNotebook = item.id === item.notebookId && !item.path;
                const key = `${isNotebook ? "notebook" : "doc"}:${item.id}`;
                targets.set(key, {key, name: item.name || item.id});
            }
        }

        return Array.from(targets.values());
    }

    setOverride(targets, color) {
        for (const target of targets) {
            if (color) {
                this.config.overrides[target.key] = color;
            } else {
                delete this.config.overrides[target.key];
            }
        }
        this.paintRows();
        this.scheduleSave();
        showMessage(
            color ? this.t("colorApplied", "Color applied") : this.t("colorCleared", "Manual color cleared"),
            2000,
        );
    }

    async pickCustomColor(targets) {
        const ownerElement = document.querySelector(".sy__file") || document.body;
        const current = this.currentColorForTarget(targets[0]);

        if (typeof openColorPicker === "function") {
            try {
                const picker = openColorPicker({
                    value: current,
                    title: this.t("customColor", "Custom color"),
                    ownerPlugin: this,
                    ownerElement,
                });
                const result = await picker.result;
                if (result && result.type === "confirm" && result.value && result.value.hex) {
                    this.setOverride(targets, result.value.hex);
                }
                return;
            } catch (error) {
                console.warn("[colorful-doc-tree] color picker failed", error);
            }
        }

        const dialog = openInputDialog({
            title: this.t("customColor", "Custom color"),
            value: current,
            placeholder: "#0090ff",
            confirmText: this.t("ok", "OK"),
            onConfirm: (value, instance) => {
                const color = String(value || "").trim().toLowerCase();
                if (!HEX_COLOR.test(color)) {
                    showMessage(this.t("invalidColor", "Enter a hex color like #0090ff"), 4000, "error");
                    return;
                }
                this.setOverride(targets, color);
                instance.destroy();
            },
        });
        if (dialog) {
            dialog.bindInput(dialog.element.querySelector("input"), () => {
                dialog.element.querySelector(".b3-button--text")?.click();
            });
        }
    }

    currentColorForTarget(target) {
        if (this.config.overrides[target.key]) {
            return this.config.overrides[target.key];
        }
        const row = this.findRowForTarget(target);
        if (row) {
            const text = row.querySelector(".b3-list-item__text") || row;
            const color = getComputedStyle(text).color;
            if (/^rgba?\(/.test(color)) {
                return color;
            }
        }
        return "#0090ff";
    }

    findRowForTarget(target) {
        if (target.key.startsWith("doc:")) {
            const id = target.key.slice("doc:".length);
            return document.querySelector(`.file-tree__row[data-node-id="${id}"]`);
        }
        const notebookId = target.key.slice("notebook:".length);
        return document.querySelector(`.file-tree__row[data-tree-key="notebook:${notebookId}"]`)
            || document.querySelector(`.file-tree__row[data-type="navigation-root"][data-node-id="${notebookId}"]`);
    }

    // ---------------------------------------------------------------- 应用

    applyBodyState() {
        const body = document.body;
        body.classList.toggle("cdf-on", this.config.enabled);
        LAYOUTS.forEach((layout) => {
            body.classList.toggle(`cdf-layout-${layout}`, this.config.layout === layout);
        });
        COLOR_STYLES.forEach((style) => {
            body.classList.toggle(`cdf-style-${style}`, this.config.colorStyle === style);
        });
        HUE_RULES.forEach((rule) => {
            body.classList.toggle(`cdf-rule-${rule}`, this.config.hueRule === rule);
        });
        document.documentElement.style.setProperty("--cdf-fixed-hue", String(this.config.initialHue));
    }

    groupFor(row) {
        const treeKey = row.dataset.treeKey || "";
        if (treeKey.startsWith("pin:")) {
            return {key: "__pins__", offset: 0};
        }
        if (treeKey.startsWith("notebook:")) {
            const notebookId = treeKey.slice("notebook:".length).split("/")[0];
            if (notebookId) {
                return {key: `notebook:${notebookId}`, offset: this.offsetFor(notebookId)};
            }
        }
        const nodeId = row.dataset.nodeId || "";
        if (nodeId && (row.dataset.type === "navigation-root" || row.dataset.type === "navigation-closed")) {
            return {key: `notebook:${nodeId}`, offset: this.offsetFor(nodeId)};
        }
        return null;
    }

    offsetFor(notebookId) {
        let index = this.notebookIndex.get(notebookId);
        if (index === undefined) {
            index = this.nextIndex++;
            this.notebookIndex.set(notebookId, index);
        }
        return (index % GROUP_SIZE) * HUE_STEP;
    }

    paintRows() {
        const rows = Array.from(document.querySelectorAll(".sy__file .file-tree__row"));
        rows.forEach((row) => {
            if (row.dataset.cdfFirst) {
                delete row.dataset.cdfFirst;
            }
            if (row.dataset.cdfLast) {
                delete row.dataset.cdfLast;
            }
        });

        let previous = null;
        for (const row of rows) {
            const group = this.groupFor(row);
            const info = this.rowKeys(row);
            if (!group || !info) {
                this.clearRow(row);
                previous = null;
                continue;
            }
            const override = this.overrideFor(info);
            const colorKey = override ? `override:${override}` : `group:${group.key}`;
            this.applyRow(row, group, override);
            if (previous && previous.colorKey !== colorKey) {
                previous.row.dataset.cdfLast = "1";
            }
            if (!previous || previous.colorKey !== colorKey) {
                row.dataset.cdfFirst = "1";
            }
            previous = {row, colorKey};
        }
        if (previous) {
            previous.row.dataset.cdfLast = "1";
        }
    }

    rowKeys(row) {
        const treeKey = row.dataset.treeKey || "";
        const nodeId = row.dataset.nodeId || "";
        const type = row.dataset.type || "";

        if (type === "navigation-root" || type === "navigation-closed") {
            const notebookKey = treeKey.startsWith("notebook:")
                ? treeKey
                : nodeId ? `notebook:${nodeId}` : "";
            return notebookKey ? {keys: [notebookKey], notebookKey, docKey: ""} : null;
        }

        const parts = treeKey.split("/").filter(Boolean);
        const keys = [];
        let notebookKey = "";

        if (parts.length && parts[0].startsWith("notebook:")) {
            notebookKey = parts[0];
            keys.push(notebookKey);
            for (let index = 1; index < parts.length; index++) {
                keys.push(`doc:${parts[index]}`);
            }
        } else if (parts.length && parts[0].startsWith("pin:")) {
            keys.push(`doc:${parts[0].slice(4)}`);
            for (let index = 1; index < parts.length; index++) {
                keys.push(`doc:${parts[index]}`);
            }
        }

        const docId = nodeId || (parts.length ? parts[parts.length - 1] : "");
        const docKey = docId ? `doc:${docId}` : "";
        if (docKey && keys[keys.length - 1] !== docKey) {
            keys.push(docKey);
        }
        if (!docKey && !notebookKey) {
            return null;
        }
        return {keys, notebookKey, docKey};
    }

    overrideFor(info) {
        for (let index = info.keys.length - 1; index >= 0; index--) {
            const color = this.config.overrides[info.keys[index]];
            if (color) {
                return color;
            }
        }
        return "";
    }

    applyRow(row, group, override) {
        if (row.dataset.cdf !== "1") {
            row.dataset.cdf = "1";
        }
        if (override) {
            row.dataset.cdfOverride = "1";
            this.applyOverrideVars(row, override);
            if (row.style.getPropertyValue("--cdf-offset")) {
                row.style.removeProperty("--cdf-offset");
            }
            return;
        }

        if (row.dataset.cdfOverride) {
            delete row.dataset.cdfOverride;
        }
        this.clearOverrideVars(row);
        const offset = String(group.offset);
        if (row.style.getPropertyValue("--cdf-offset") !== offset) {
            row.style.setProperty("--cdf-offset", offset);
        }
    }

    applyOverrideVars(row, hex) {
        const values = {
            "--cdf-bg": hexToRgba(hex, 0.12),
            "--cdf-bg-strong": hexToRgba(hex, 0.15),
            "--cdf-line": hexToRgba(hex, 0.36),
            "--cdf-rail": hexToRgba(hex, 0.55),
            "--cdf-text": hex,
            "--cdf-border": hexToRgba(hex, 0.065),
        };
        for (const [name, value] of Object.entries(values)) {
            if (row.style.getPropertyValue(name) !== value) {
                row.style.setProperty(name, value);
            }
        }
    }

    clearOverrideVars(row) {
        ["--cdf-bg", "--cdf-bg-strong", "--cdf-line", "--cdf-rail", "--cdf-text", "--cdf-border"].forEach((name) => {
            if (row.style.getPropertyValue(name)) {
                row.style.removeProperty(name);
            }
        });
    }

    clearRow(row) {
        if (!row) {
            return;
        }
        ["cdf", "cdfFirst", "cdfLast", "cdfOverride"].forEach((name) => {
            if (row.dataset[name]) {
                delete row.dataset[name];
            }
        });
        if (row.style.getPropertyValue("--cdf-offset")) {
            row.style.removeProperty("--cdf-offset");
        }
        this.clearOverrideVars(row);
    }

    schedulePaint() {
        if (this.frame) {
            return;
        }
        this.frame = requestAnimationFrame(() => {
            this.frame = 0;
            this.paintRows();
        });
    }

    // ---------------------------------------------------------------- 观察器

    startObservers() {
        if (!this.containerObserver) {
            this.containerObserver = new MutationObserver(() => this.schedulePaint());
        }

        if (!this.rootObserver) {
            this.rootObserver = new MutationObserver((records) => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (!(node instanceof HTMLElement) || node.closest(".protyle")) {
                            continue;
                        }
                        if (node.matches(".file-tree__items, .file-tree__pins")
                            || node.querySelector(".file-tree__items, .file-tree__pins")) {
                            this.scheduleEnsure();
                            return;
                        }
                    }
                }
            });
            this.rootObserver.observe(document.body, {childList: true, subtree: true});
        }
    }

    ensureRoots() {
        if (!this.containerObserver) {
            return;
        }
        document.querySelectorAll(".file-tree__items, .file-tree__pins").forEach((root) => {
            if (this.observedRoots.has(root)) {
                return;
            }
            this.observedRoots.add(root);
            this.containerObserver.observe(root, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["data-node-id", "data-tree-key"],
            });
            this.schedulePaint();
        });
        for (const root of Array.from(this.observedRoots)) {
            if (!root.isConnected) {
                this.observedRoots.delete(root);
            }
        }
    }

    scheduleEnsure() {
        if (this.ensureTimer) {
            return;
        }
        this.ensureTimer = setTimeout(() => {
            this.ensureTimer = null;
            this.ensureRoots();
        }, ENSURE_DELAY);
    }
}

module.exports = ColoredDocTree;
