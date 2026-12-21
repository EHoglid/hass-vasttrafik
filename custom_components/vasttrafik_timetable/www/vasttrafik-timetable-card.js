window.__vasttrafikTimetableCardLoaded = true;

class VasttrafikTimetableCard extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: "open" });
        this._pageStartedAt = Date.now();
        this._timer = null;
        this._availableHeight = 0;
        this._chromeHeight = 0;
        this._chromeMeasurementPending = false;
        this._resizeObserver = this._createResizeObserver();
        this._resizeObserver?.observe(this);
        this._observedCard = null;
        this._holdTimer = null;
        this._tapTimer = null;
        this._held = false;
        this._pointerStart = null;
        this._disruptionTap = null;
        this._setupActionHandlers();
    }

    // Listeners live on the host because the shadow DOM is re-rendered every second.
    _setupActionHandlers() {
        this.addEventListener("pointerdown", (event) => {
            if (event.button !== undefined && event.button !== 0) {
                return;
            }
            const disruptionTarget = event.composedPath().find((node) =>
                node instanceof Element && node.hasAttribute("data-disruptions"),
            );
            if (disruptionTarget) {
                // Disruption markers open their own dialog instead of the card action.
                this._cancelPointer();
                this._disruptionTap = {
                    ids: disruptionTarget.getAttribute("data-disruptions"),
                    x: event.clientX,
                    y: event.clientY,
                };
                return;
            }
            this._held = false;
            this._pointerStart = { x: event.clientX, y: event.clientY };
            clearTimeout(this._holdTimer);
            if (this._hasAction("hold_action")) {
                this._holdTimer = setTimeout(() => {
                    this._held = true;
                    this._holdTimer = null;
                }, 500);
            }
        });
        this.addEventListener("pointermove", (event) => {
            const start = this._pointerStart || this._disruptionTap;
            if (
                start &&
                Math.hypot(
                    event.clientX - start.x,
                    event.clientY - start.y,
                ) > 10
            ) {
                this._cancelPointer();
            }
        });
        this.addEventListener("pointercancel", () => this._cancelPointer());
        this.addEventListener("pointerleave", () => this._cancelPointer());
        this.addEventListener("pointerup", () => {
            if (this._disruptionTap) {
                const { ids } = this._disruptionTap;
                this._cancelPointer();
                this._openDisruptions(ids ? ids.split(" ") : []);
                return;
            }
            if (!this._pointerStart) {
                return;
            }
            const held = this._held;
            this._cancelPointer();
            if (held) {
                this._handleAction("hold");
            } else if (this._hasAction("double_tap_action")) {
                if (this._tapTimer) {
                    clearTimeout(this._tapTimer);
                    this._tapTimer = null;
                    this._handleAction("double_tap");
                } else {
                    this._tapTimer = setTimeout(() => {
                        this._tapTimer = null;
                        this._handleAction("tap");
                    }, 250);
                }
            } else {
                this._handleAction("tap");
            }
        });
        this.addEventListener("contextmenu", (event) => {
            if (this._hasAction("hold_action")) {
                event.preventDefault();
            }
        });
        this.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                this._handleAction("tap");
            }
        });
    }

    _cancelPointer() {
        clearTimeout(this._holdTimer);
        this._holdTimer = null;
        this._held = false;
        this._pointerStart = null;
        this._disruptionTap = null;
    }

    _situations() {
        const entityId = this._entityId();
        const situations = entityId && this._hass?.states[entityId]?.attributes?.situations;
        return Array.isArray(situations) ? situations : [];
    }

    _openDisruptions(ids) {
        const all = this._situations();
        const selected = all.filter((situation) => ids.includes(String(situation.id)));
        const situations = this._sortSituations(selected.length ? selected : all);
        if (!situations.length) {
            return;
        }
        const entityId = this._entityId();
        const title = this._config?.title || this._hass.states[entityId]?.attributes.stop_name || "Västtrafik";
        document.querySelector("vasttrafik-disruption-dialog")?.remove();
        const dialog = document.createElement("vasttrafik-disruption-dialog");
        document.body.append(dialog);
        dialog.show(this, title, situations);
    }

    _levelRank(level) {
        return { severe: 2, warning: 1 }[level] || 0;
    }

    _sortSituations(situations) {
        return [...situations].sort((first, second) =>
            this._levelRank(second.level) - this._levelRank(first.level),
        );
    }

    _maxLevel(situations) {
        return situations.reduce(
            (max, situation) => this._levelRank(situation.level) > this._levelRank(max) ? situation.level : max,
            "info",
        );
    }

    _levelIcon(level) {
        return {
            severe: "mdi:alert-octagon",
            warning: "mdi:alert",
        }[level] || "mdi:information";
    }

    _relevantSituations(situations, lineFilter, platformFilter) {
        return situations.filter((situation) => {
            const lines = Array.isArray(situation.lines) ? situation.lines : [];
            const platforms = Array.isArray(situation.platforms) ? situation.platforms : [];
            const lineMatches = lineFilter.length === 0 || lines.length === 0 ||
                lines.some((line) => lineFilter.includes(String(line).toLowerCase().trim()));
            const platformMatches = platformFilter.length === 0 || platforms.length === 0 ||
                platforms.some((platform) => platformFilter.includes(String(platform).toLowerCase().trim()));
            return lineMatches && platformMatches;
        });
    }

    _actionConfig(name) {
        return this._config?.[name] || {
            action: name === "tap_action" ? "more-info" : "none",
        };
    }

    _hasAction(name) {
        return this._actionConfig(name).action !== "none";
    }

    _handleAction(action) {
        if (!this._hass || !this._hasAction(`${action}_action`)) {
            return;
        }
        this.dispatchEvent(new CustomEvent("hass-action", {
            bubbles: true,
            composed: true,
            detail: {
                action,
                config: {
                    entity: this._entityId(),
                    tap_action: this._actionConfig("tap_action"),
                    hold_action: this._actionConfig("hold_action"),
                    double_tap_action: this._actionConfig("double_tap_action"),
                },
            },
        }));
    }

    _createResizeObserver() {
        if (!("ResizeObserver" in window)) {
            return null;
        }

        return new ResizeObserver((entries) => {
            const height = Math.round(Math.max(
                ...entries.map((entry) => entry.contentRect.height),
                0,
            ));
            if (height && height !== this._availableHeight) {
                this._availableHeight = height;
                this._render();
            }
        });
    }

    static getConfigElement() {
        return document.createElement("vasttrafik-timetable-card-editor");
    }

    static getStubConfig() {
        return {};
    }

    setConfig(config) {
        this._config = config;
        this._pageStartedAt = Date.now();
        if (this._hasAction("tap_action")) {
            this.setAttribute("role", "button");
            this.tabIndex = 0;
        } else {
            this.removeAttribute("role");
            this.removeAttribute("tabindex");
        }
    }

    connectedCallback() {
        this._resizeObserver?.observe(this);
        this._ensureTimer();
    }

    set hass(hass) {
        this._hass = hass;
        this._ensureTimer();
        this._render();
    }

    disconnectedCallback() {
        if (this._timer) {
            clearInterval(this._timer);
            this._timer = null;
        }
        this._resizeObserver?.disconnect();
    }

    getCardSize() {
        return 6;
    }

    getGridOptions() {
        return {
            rows: 6,
            columns: 12,
            min_rows: 3,
            min_columns: 6,
        };
    }

    _entityId() {
        if (this._config?.entity) {
            return this._config.entity;
        }

        return Object.keys(this._hass.states).find((entityId) =>
            entityId.startsWith("sensor.") &&
            Array.isArray(this._hass.states[entityId].attributes.departures),
        );
    }

    _minutes(estimatedTime) {
        return Math.max(0, Math.floor((Date.parse(estimatedTime) - Date.now()) / 60000));
    }

    _formatTime(estimatedTime) {
        return new Intl.DateTimeFormat(this._language(), {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
        }).format(new Date(estimatedTime));
    }

    _language() {
        return this._hass.locale?.language || this._hass.language || "en";
    }

    _text(key) {
        const swedish = this._language().toLowerCase().startsWith("sv");
        const labels = {
            next: swedish ? "Nästa (min)" : "Next (min)",
            then: swedish ? "Därefter" : "Then",
            platform: swedish ? "Läge" : "Platform",
            now: swedish ? "Nu" : "Now",
            cancelled: swedish ? "Inställd" : "Cancelled",
            minutes: swedish ? "min" : "min",
            page: swedish ? "Sida" : "Page",
            noDepartures: swedish ? "Inga kommande avgångar." : "No upcoming departures.",
            wheelchair: swedish ? "Visa rullstolsikon" : "Show wheelchair icon",
            platforms: swedish ? "Lägen att visa" : "Platforms to show",
            disruptions: swedish ? "Störningar" : "Disruptions",
            disruptionCount: swedish ? "störningar" : "disruptions",
            close: swedish ? "Stäng" : "Close",
            validFrom: swedish ? "Gäller från" : "Valid from",
            validUntil: swedish ? "Gäller till" : "Valid until",
            valid: swedish ? "Gäller" : "Valid",
            affectedPlatforms: swedish ? "Berörda lägen" : "Affected platforms",
        };
        return labels[key];
    }

    _ensureTimer() {
        if (!this._timer) {
            this._timer = setInterval(() => this._render(), 1000);
        }
    }

    _groupDepartures(departures) {
        const groups = new Map();
        for (const departure of departures) {
            const key = `${departure.line}|${departure.direction}`;
            if (!groups.has(key)) {
                groups.set(key, []);
            }
            groups.get(key).push(departure);
        }
        return [...groups.values()].sort((firstGroup, secondGroup) => {
            const firstLine = String(firstGroup[0]?.line || "");
            const secondLine = String(secondGroup[0]?.line || "");
            const firstNumber = Number.parseInt(firstLine, 10);
            const secondNumber = Number.parseInt(secondLine, 10);
            const firstIsNumeric = /^\d+$/.test(firstLine);
            const secondIsNumeric = /^\d+$/.test(secondLine);

            if (firstIsNumeric && secondIsNumeric) {
                return firstNumber - secondNumber;
            }
            if (firstIsNumeric !== secondIsNumeric) {
                return firstIsNumeric ? -1 : 1;
            }
            return firstLine.localeCompare(secondLine, undefined, {
                numeric: true,
                sensitivity: "base",
            });
        });
    }

    _rowsPerPage(cardSize, showDepartureAfter) {
        const fallback = { xs: 7, s: 6, m: 5, l: 4, xl: 3 }[cardSize];
        if (!this._availableHeight) {
            return fallback;
        }

        const gridUnit = 56;
        const rowUnits = {
            xs: 0.75,
            s: 1,
            m: 1.25,
            l: 1.5,
            xl: 1.5,
        }[cardSize];
        const fallbackChromeUnits = { xs: 1.25, s: 2, m: 2.5, l: 3, xl: 3 }[cardSize];
        const chromeHeight = this._chromeHeight || fallbackChromeUnits * gridUnit;
        const usableHeight = this._availableHeight - chromeHeight;
        const rows = Math.floor(usableHeight / (rowUnits * gridUnit));
        return Math.max(1, rows + (showDepartureAfter ? 0 : 1));
    }

    _render() {
        if (!this._hass) {
            return;
        }

        const entityId = this._entityId();
        const entity = entityId && this._hass.states[entityId];
        const departures = entity?.attributes?.departures || [];
        const sizeAliases = { small: "s", medium: "m", large: "l" };
        const requestedSize = this._config?.size || "xs";
        const cardSize = sizeAliases[requestedSize] || (
            ["xs", "s", "m", "l", "xl"].includes(requestedSize)
                ? requestedSize
                : "m"
        );
        const showDepartureAfter = this._config?.show_departure_after !== false;
        const showWheelchair = this._config?.show_wheelchair_accessible === true;
        const rowsPerPage = this._rowsPerPage(cardSize, showDepartureAfter);
        const pageSeconds = Math.max(
            1,
            Math.min(60, Number(this._config?.page_seconds) || 5),
        );
        const lineFilter = String(this._config?.lines || "")
            .split(",")
            .map((line) => line.trim().toLowerCase())
            .filter(Boolean);
        const platformFilter = String(this._config?.platforms || "")
            .split(",")
            .map((platform) => platform.trim().toLowerCase())
            .filter(Boolean);
        const lineFilteredDepartures = lineFilter.length === 0
            ? departures
            : departures.filter((departure) => {
                const values = [departure.line, departure.line_name]
                    .filter(Boolean)
                    .map((value) => String(value).toLowerCase().trim());
                return lineFilter.some((line) => values.some((value) =>
                    value === line || value.endsWith(` ${line}`),
                ));
            });
        const filteredDepartures = platformFilter.length === 0
            ? lineFilteredDepartures
            : lineFilteredDepartures.filter((departure) => {
                const platform = String(departure.platform || "").toLowerCase().trim();
                return platformFilter.includes(platform);
            });
        const groups = this._groupDepartures(filteredDepartures);
        const showDisruptions = this._config?.show_disruptions !== false;
        const disruptionFooter = this._config?.disruption_display === "footer";
        const situations = showDisruptions
            ? this._relevantSituations(this._situations(), lineFilter, platformFilter)
            : [];
        const situationsById = new Map(situations.map((situation) => [
            String(situation.id),
            situation,
        ]));
        const disruptionChip = situations.length && !disruptionFooter
            ? `<span class="disruption-chip level-${this._maxLevel(situations)}" data-disruptions="" title="${this._escapeAttribute(this._text("disruptions"))}" aria-label="${situations.length} ${this._escapeAttribute(this._text("disruptionCount"))}"><ha-icon icon="${this._levelIcon(this._maxLevel(situations))}"></ha-icon>${situations.length}</span>`
            : "";
        const pageCount = Math.max(1, Math.ceil(groups.length / rowsPerPage));
        const elapsed = (Date.now() - this._pageStartedAt) / 1000;
        const footer = disruptionFooter && situations.length
            ? this._footerHtml(this._sortSituations(situations), Math.floor(elapsed / pageSeconds))
            : "";
        const pageIndex = Math.floor(elapsed / pageSeconds) % pageCount;
        const progress = pageCount === 1
            ? 1
            : (elapsed % pageSeconds) / pageSeconds;
        const pageGroups = groups.slice(
            pageIndex * rowsPerPage,
            (pageIndex + 1) * rowsPerPage,
        );
        const title = this._config?.title || entity?.attributes.stop_name || "Västtrafik";

        if (this._observedCard) {
            this._resizeObserver?.unobserve(this._observedCard);
            this._observedCard = null;
        }
        this.shadowRoot.innerHTML = `
            <style>
                :host { display: block; height: 100%; }
                ha-card.actionable { cursor: pointer; -webkit-tap-highlight-color: transparent; user-select: none; }
                ha-card { background: var(--ha-card-background, var(--card-background-color, #fff)); color: var(--primary-text-color, #212121); display: flex; flex-direction: column; height: 100%; overflow: hidden; }
                ha-card.without-then .columns, ha-card.without-then .departure { grid-template-columns: 24px 48px minmax(0, 1fr) 78px 64px; }
                .header { padding: 8px 16px 6px; font-size: 26px; font-weight: 700; }
                .columns, .departure { display: grid; grid-template-columns: 24px 48px minmax(0, 1fr) 78px 78px 64px; gap: 8px; align-items: center; }
                .columns { padding: 8px 16px 6px; color: var(--secondary-text-color, #5f6368); font-weight: 700; font-size: 12px; }
                .columns .stop-title { grid-column: 1 / 4; justify-self: stretch; align-self: center; display: flex; align-items: center; gap: 8px; min-width: 0; color: var(--primary-text-color, #212121); font-size: 26px; line-height: 1; }
                .columns .stop-name { overflow: hidden; text-overflow: ellipsis; }
                .columns span { white-space: nowrap; }
                .columns .col { justify-self: center; text-align: center; }
                .disruption-chip { --level-color: var(--info-color, #039be5); align-items: center; background: color-mix(in srgb, var(--level-color) 16%, transparent); border-radius: 12px; color: var(--level-color); cursor: pointer; display: inline-flex; flex: none; font-size: 13px; font-weight: 700; gap: 3px; line-height: 1; padding: 3px 8px 3px 5px; }
                .disruption-chip ha-icon { --mdc-icon-size: 16px; }
                .destination-main { align-items: center; display: flex; gap: 4px; min-width: 0; }
                .destination-main strong { flex: 1 1 auto; min-width: 0; }
                .disruption-icon { --level-color: var(--info-color, #039be5); color: var(--level-color); cursor: pointer; display: inline-flex; flex: none; margin: -6px -2px -6px -6px; padding: 6px 2px 6px 6px; }
                .disruption-icon ha-icon { --mdc-icon-size: 18px; }
                .disruption-chip.level-warning, .disruption-icon.level-warning { --level-color: var(--warning-color, #ffa600); }
                .disruption-chip.level-severe, .disruption-icon.level-severe { --level-color: var(--error-color, #db4437); }
                .departure { min-height: 84px; padding: 9px 16px; border-top: 1px solid var(--divider-color, #d7d9dc); box-sizing: border-box; }
                .mode { color: var(--secondary-text-color, #5f6368); text-align: center; }
                .mode ha-icon { --mdc-icon-size: 20px; }
                .line { background: var(--line-background); color: var(--line-foreground); border: 2px solid var(--line-border); border-radius: 5px; padding: 5px 2px; text-align: center; font-size: 18px; font-weight: 800; }
                .destination strong { display: block; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                small, .time span { display: block; color: var(--secondary-text-color, #5f6368); font-size: 11px; }
                .time { text-align: center; } .time strong { font-size: 22px; } .time.missing { color: var(--disabled-text-color, #9e9e9e); }
                .time.cancelled strong { color: var(--error-color, #db4437); font-size: 11px; text-transform: uppercase; white-space: nowrap; }
                .time-main { align-items: center; display: flex; gap: 6px; justify-content: center; }
                .time-main ha-icon { color: var(--secondary-text-color, #5f6368); --mdc-icon-size: 18px; }
                .platform { background: var(--primary-text-color, #212121); border-radius: 50%; color: var(--ha-card-background, var(--card-background-color, #fff)); font-size: 16px; font-weight: 800; height: 30px; justify-self: center; line-height: 30px; text-align: center; width: 30px; }
                .departures { flex: 1 1 auto; min-height: 0; overflow: hidden; }
                .empty { padding: 20px; color: var(--secondary-text-color, #5f6368); }
                .pager { display: flex; align-items: center; justify-content: center; gap: 8px; padding: 8px 12px 10px; color: var(--secondary-text-color, #5f6368); font-size: 11px; }
                .page-progress { background: var(--secondary-background-color, var(--divider-color, #d7d9dc)); border: 2px solid var(--primary-text-color, #212121); border-radius: 8px; box-sizing: border-box; display: block; flex: 0 0 128px; height: 12px; overflow: hidden; width: 128px; }
                .page-progress-fill { background: var(--primary-color, #03a9f4); display: block; height: 100%; transition: width 0.9s linear; width: 0; }
                .dot { border: 2px solid var(--primary-text-color, #212121); border-radius: 50%; box-sizing: border-box; height: 10px; width: 10px; }
                .disruption-footer { --level-color: #0277bd; align-items: center; background: #f1f8fd; border-radius: 8px; color: #111418; cursor: pointer; display: flex; flex: none; gap: 10px; margin: 0 8px 8px; min-height: 44px; overflow: hidden; padding: 6px 12px 6px 8px; box-sizing: border-box; }
                .disruption-footer.level-warning { --level-color: #e65100; background: #fff8ec; }
                .disruption-footer.level-severe { --level-color: #c62828; background: #fff3f2; }
                .footer-indicator { align-items: center; align-self: stretch; display: flex; flex: none; flex-direction: column; gap: 3px; justify-content: center; width: 6px; }
                .footer-indicator span { background: rgba(17, 20, 24, 0.25); border-radius: 3px; height: 6px; transition: height 0.3s; width: 6px; }
                .footer-indicator span.active { background: var(--level-color); height: 14px; }
                .footer-indicator.count { color: rgba(17, 20, 24, 0.6); font-size: 10px; font-weight: 700; line-height: 1.1; text-align: center; width: auto; }
                .footer-message { align-items: center; display: flex; flex: 1 1 auto; gap: 8px; min-width: 0; }
                .footer-message.enter { animation: footer-enter 0.4s ease-out; }
                @keyframes footer-enter { from { opacity: 0; transform: translateY(100%); } to { opacity: 1; transform: translateY(0); } }
                .footer-message > ha-icon { color: var(--level-color); flex: none; --mdc-icon-size: 26px; }
                .footer-lines { display: flex; flex: none; gap: 4px; }
                .footer-line { background: var(--line-background); border: 2px solid var(--line-foreground); border-radius: 4px; color: var(--line-foreground); font-size: 14px; font-weight: 800; line-height: 1.2; min-width: 26px; padding: 1px 4px; text-align: center; }
                .footer-title { flex: 1 1 auto; font-size: 16px; font-weight: 700; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                ha-card.xs .disruption-footer { gap: 6px; margin: 0 6px 6px; min-height: 32px; padding: 3px 8px 3px 6px; }
                ha-card.xs .footer-message > ha-icon { --mdc-icon-size: 20px; }
                ha-card.xs .footer-line { font-size: 12px; }
                ha-card.xs .footer-title { font-size: 13px; }
                ha-card.l .footer-title, ha-card.xl .footer-title { font-size: 20px; }
                ha-card.l .footer-line, ha-card.xl .footer-line { font-size: 17px; }
                ha-card.l .footer-message > ha-icon, ha-card.xl .footer-message > ha-icon { --mdc-icon-size: 30px; }
                @media (max-width: 500px) { .columns, .departure { grid-template-columns: 22px 42px minmax(0, 1fr) 66px 66px 54px; gap: 5px; } .departure { padding: 8px 12px; } .columns { padding-left: 12px; padding-right: 12px; } .columns .stop-title { font-size: 22px; } .header { display: none; } .destination strong { font-size: 14px; } ha-card.without-then .columns, ha-card.without-then .departure { grid-template-columns: 22px 42px minmax(0, 1fr) 66px 54px; } }
                ha-card.xs .header, ha-card.s .header, ha-card.m .header, ha-card.l .header, ha-card.xl .header { display: none; }
                ha-card.xs .columns .stop-title { font-size: 20px; }
                ha-card.xs .columns { padding-left: 8px; padding-right: 8px; }
                ha-card.s .columns .stop-title { font-size: 22px; }
                ha-card.s .columns { padding-left: 12px; padding-right: 12px; }
                ha-card.l .columns .stop-title { font-size: 30px; }
                ha-card.xl .columns .stop-title { font-size: 34px; }
                ha-card.xs .columns, ha-card.xs .departure { grid-template-columns: 18px 34px minmax(0, 1fr) 58px 58px 44px; gap: 4px; }
                ha-card.xs.without-then .columns, ha-card.xs.without-then .departure { grid-template-columns: 18px 34px minmax(0, 1fr) 58px 44px; }
                ha-card.xs .departure { min-height: 42px; padding: 3px 8px; }
                ha-card.xs .line { font-size: 14px; padding: 2px 1px; }
                ha-card.xs .mode ha-icon { --mdc-icon-size: 16px; }
                ha-card.xs .destination strong { font-size: 12px; }
                ha-card.xs .time strong { font-size: 15px; }
                ha-card.xs .time.cancelled strong { font-size: 10px; }
                ha-card.xs .time-main ha-icon { --mdc-icon-size: 15px; }
                ha-card.xs .time small, ha-card.xs .time span { display: none; }
                ha-card.xs .platform { font-size: 13px; height: 24px; line-height: 24px; width: 24px; }
                ha-card.s .columns, ha-card.s .departure { grid-template-columns: 20px 40px minmax(0, 1fr) 68px 68px 52px; gap: 5px; }
                ha-card.s.without-then .columns, ha-card.s.without-then .departure { grid-template-columns: 20px 40px minmax(0, 1fr) 68px 52px; }
                ha-card.s .departure { min-height: 56px; padding: 5px 12px; }
                ha-card.s .line { font-size: 15px; padding: 3px 1px; }
                ha-card.s .mode ha-icon { --mdc-icon-size: 18px; }
                ha-card.s .destination strong { font-size: 13px; }
                ha-card.s .time strong { font-size: 17px; }
                ha-card.s .time.cancelled strong { font-size: 10px; }
                ha-card.s .time-main ha-icon { --mdc-icon-size: 16px; }
                ha-card.s .time small, ha-card.s .time span { display: none; }
                ha-card.s .platform { font-size: 14px; height: 26px; line-height: 26px; width: 26px; }
                ha-card.m .departure { min-height: 70px; }
                ha-card.m .mode ha-icon { --mdc-icon-size: 22px; }
                ha-card.l .header { padding: 10px 20px 7px; font-size: 30px; }
                ha-card.l .columns, ha-card.l .departure { grid-template-columns: 28px 58px minmax(0, 1fr) 90px 90px 76px; gap: 10px; }
                ha-card.l.without-then .columns, ha-card.l.without-then .departure { grid-template-columns: 28px 58px minmax(0, 1fr) 90px 76px; }
                ha-card.l .columns { padding: 12px 24px 10px; }
                ha-card.l .departure { min-height: 84px; padding: 16px 24px; }
                ha-card.l .line { font-size: 22px; padding: 7px 3px; }
                ha-card.l .mode ha-icon { --mdc-icon-size: 26px; }
                ha-card.l .columns { font-size: 13px; }
                ha-card.l .destination strong { font-size: 21px; }
                ha-card.l .destination small, ha-card.l .time small, ha-card.l .time span { font-size: 13px; }
                ha-card.l .time strong { font-size: 29px; }
                ha-card.l .platform { font-size: 19px; height: 36px; line-height: 36px; width: 36px; }
                ha-card.xl .header { padding: 12px 22px 8px; font-size: 34px; }
                ha-card.xl .columns, ha-card.xl .departure { grid-template-columns: 30px 64px minmax(0, 1fr) 98px 98px 84px; gap: 12px; }
                ha-card.xl.without-then .columns, ha-card.xl.without-then .departure { grid-template-columns: 30px 64px minmax(0, 1fr) 98px 84px; }
                ha-card.xl .columns { padding: 14px 28px 12px; }
                ha-card.xl .departure { min-height: 84px; padding: 18px 28px; }
                ha-card.xl .line { font-size: 24px; padding: 8px 4px; }
                ha-card.xl .mode ha-icon { --mdc-icon-size: 30px; }
                ha-card.xl .columns { font-size: 14px; }
                ha-card.xl .destination strong { font-size: 30px; }
                ha-card.xl .destination small, ha-card.xl .time small, ha-card.xl .time span { font-size: 14px; }
                ha-card.xl .time strong { font-size: 32px; }
                ha-card.xl .platform { font-size: 20px; height: 40px; line-height: 40px; width: 40px; }
            </style>
    <ha-card class="${cardSize} ${showDepartureAfter ? "with-then" : "without-then"} ${["tap_action", "hold_action", "double_tap_action"].some((name) => this._hasAction(name)) ? "actionable" : ""}">
        <div class="header">${this._escape(title)}</div>
        <div class="columns"><span class="stop-title"><span class="stop-name">${this._escape(title)}</span>${disruptionChip}</span><span class="col">${this._text("next")}</span>${showDepartureAfter ? `<span class="col">${this._text("then")}</span>` : ""}<span class="col">${this._text("platform")}</span></div>
                <div class="departures">${pageGroups.map((group) => this._row(group, cardSize, showDepartureAfter, showWheelchair, situationsById)).join("") || `<div class="empty">${this._text("noDepartures")}</div>`}</div>
                ${pageCount > 1 ? `<div class="pager" aria-label="${this._text("page")} ${pageIndex + 1} / ${pageCount}">
                    <span>${this._text("page")} ${pageIndex + 1} / ${pageCount}</span>
                    ${Array.from({ length: pageCount }, (_, index) => index === pageIndex
            ? `<span class="page-progress"><span class="page-progress-fill" style="width:${progress * 100}%"></span></span>`
            : `<span class="dot"></span>`).join("")}
                </div>` : ""}
                ${footer}
      </ha-card>
    `;
        const card = this.shadowRoot.querySelector("ha-card");
        if (card) {
            this._resizeObserver?.observe(card);
            this._observedCard = card;
        }
        if (!this._chromeMeasurementPending) {
            this._chromeMeasurementPending = true;
            requestAnimationFrame(() => {
                this._chromeMeasurementPending = false;
                if (!this.isConnected) {
                    return;
                }

                const chromeHeight = [".header", ".columns", ".pager", ".disruption-footer"].reduce(
                    (height, selector) => {
                        const element = this.shadowRoot.querySelector(selector);
                        return height + (element?.getBoundingClientRect().height || 0);
                    },
                    0,
                );
                if (chromeHeight && chromeHeight !== this._chromeHeight) {
                    this._chromeHeight = chromeHeight;
                    this._render();
                }
            });
        }
    }

    _row(group, cardSize, showDepartureAfter, showWheelchair, situationsById = new Map()) {
        const departure = group[0];
        const background = this._color(departure.line_background_color, "#555555");
        const foreground = this._color(departure.line_foreground_color, "#ffffff");
        const border = this._color(departure.line_border_color, background);
        const times = group.slice(0, showDepartureAfter ? 2 : 1);
        const rowSituations = [...new Set(times.flatMap((item) =>
            Array.isArray(item.situation_ids) ? item.situation_ids.map(String) : [],
        ))].map((id) => situationsById.get(id)).filter(Boolean);
        const rowLevel = this._maxLevel(rowSituations);
        const disruptionIcon = rowSituations.length
            ? `<span class="disruption-icon level-${rowLevel}" data-disruptions="${this._escapeAttribute(rowSituations.map((situation) => situation.id).join(" "))}" title="${this._escapeAttribute(rowSituations.map((situation) => situation.title).join("\n"))}"><ha-icon icon="${this._levelIcon(rowLevel)}"></ha-icon></span>`
            : "";
        const direction = String(departure.direction || "");
        const via = direction.includes(" via ")
            ? `<small>${this._escape(direction.split(" via ")[1])}</small>`
            : "";
        const modeIcons = {
            bus: "mdi:bus",
            tram: "mdi:tram",
            train: "mdi:train",
            ferry: "mdi:ferry",
        };
        const modeIcon = modeIcons[departure.transport_mode] || "mdi:transit-connection-variant";

        const timeCells = Array.from({ length: showDepartureAfter ? 2 : 1 }, (_, index) => {
            const item = times[index];
            if (!item) {
                return '<div class="time missing">-</div>';
            }
            const minutes = this._minutes(item.estimated_time);
            const timeValue = item.cancelled
                ? this._text("cancelled")
                : minutes === 0 ? this._text("now") : minutes;
            const wheelchair = showWheelchair && item.is_wheelchair_accessible
                ? '<ha-icon icon="mdi:wheelchair"></ha-icon>'
                : "";
            return `<div class="time ${item.cancelled ? "cancelled" : ""} ${["xs", "s"].includes(cardSize) ? "compact" : ""}"><div class="time-main"><strong>${timeValue}</strong>${wheelchair}</div><span>${this._formatTime(item.estimated_time)}</span></div>`;
        });

        return `<div class="departure">
            <div class="mode"><ha-icon icon="${modeIcon}"></ha-icon></div>
      <div class="line" style="--line-background:${background};--line-foreground:${foreground};--line-border:${border}">${this._escape(departure.line)}</div>
            <div class="destination"><div class="destination-main">${disruptionIcon}<strong>${this._escape(direction.split(" via ")[0])}</strong></div>${via}</div>
      ${timeCells.join("")}
      <div class="platform">${this._escape(departure.platform || "-")}</div>
    </div>`;
    }

    _color(value, fallback) {
        return typeof value === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)
            ? value
            : fallback;
    }

    _escape(value) {
        const element = document.createElement("div");
        element.textContent = String(value ?? "");
        return element.innerHTML;
    }

    _escapeAttribute(value) {
        return String(value ?? "").replace(/[&<>"']/g, (character) => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;",
        })[character]);
    }

    _formatDateTime(value) {
        return new Intl.DateTimeFormat(this._language(), {
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
        }).format(new Date(value));
    }

    _validity(situation) {
        const start = situation.start && !Number.isNaN(Date.parse(situation.start)) ? situation.start : null;
        const end = situation.end && !Number.isNaN(Date.parse(situation.end)) ? situation.end : null;
        if (start && end) {
            return `${this._text("valid")} ${this._formatDateTime(start)} – ${this._formatDateTime(end)}`;
        }
        if (start) {
            return `${this._text("validFrom")} ${this._formatDateTime(start)}`;
        }
        if (end) {
            return `${this._text("validUntil")} ${this._formatDateTime(end)}`;
        }
        return "";
    }

    _footerHtml(situations, step) {
        const index = step % situations.length;
        const situation = situations[index];
        const level = ["severe", "warning"].includes(situation.level) ? situation.level : "info";
        // Animate only when the shown message changes, not on every 1 s re-render.
        const key = `${situation.id}|${situations.length}`;
        const enter = this._footerKey !== undefined && this._footerKey !== key && situations.length > 1;
        this._footerKey = key;
        const lines = (Array.isArray(situation.line_details) ? situation.line_details : []).map((line) => {
            const background = this._color(line.background_color, "#555555");
            const foreground = this._color(line.text_color, "#ffffff");
            return `<span class="footer-line" style="--line-background:${background};--line-foreground:${foreground}">${this._escape(line.designation)}</span>`;
        }).join("");
        const indicator = situations.length <= 1
            ? ""
            : situations.length <= 5
                ? `<div class="footer-indicator">${situations.map((_, dot) => `<span${dot === index ? ' class="active"' : ""}></span>`).join("")}</div>`
                : `<div class="footer-indicator count">${index + 1}<br>${situations.length}</div>`;
        return `<div class="disruption-footer level-${level}" data-disruptions="" role="button" aria-label="${this._escapeAttribute(`${this._text("disruptions")} ${index + 1} / ${situations.length}: ${situation.title}`)}">
            ${indicator}
            <div class="footer-message${enter ? " enter" : ""}">
                <ha-icon icon="${this._levelIcon(level)}"></ha-icon>
                ${lines ? `<span class="footer-lines">${lines}</span>` : ""}
                <span class="footer-title">${this._escape(situation.title)}</span>
            </div>
        </div>`;
    }

    _situationHtml(situation) {
        const level = ["severe", "warning"].includes(situation.level) ? situation.level : "info";
        const lines = (Array.isArray(situation.line_details) ? situation.line_details : []).map((line) => {
            const background = this._color(line.background_color, "#555555");
            const foreground = this._color(line.text_color, "#ffffff");
            return `<span class="line-badge" style="--line-background:${background};--line-foreground:${foreground}">${this._escape(line.designation)}</span>`;
        }).join("");
        const platforms = Array.isArray(situation.platforms) && situation.platforms.length
            ? `<div class="platforms">${this._text("affectedPlatforms")}: ${this._escape(situation.platforms.join(", "))}</div>`
            : "";
        const validity = this._validity(situation);
        return `<article class="situation level-${level}">
            <div class="situation-head"><ha-icon icon="${this._levelIcon(level)}"></ha-icon><h3>${this._escape(situation.title)}</h3></div>
            ${validity ? `<div class="validity">${this._escape(validity)}</div>` : ""}
            ${lines ? `<div class="lines">${lines}</div>` : ""}
            ${situation.description ? `<p class="description">${this._escape(situation.description)}</p>` : ""}
            ${platforms}
        </article>`;
    }
}

class VasttrafikDisruptionDialog extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: "open" });
    }

    show(card, title, situations) {
        this.shadowRoot.innerHTML = `
            <style>
                dialog { background: var(--ha-card-background, var(--card-background-color, #fff)); border: none; border-radius: var(--ha-dialog-border-radius, 24px); box-sizing: border-box; color: var(--primary-text-color, #212121); font-family: var(--ha-font-family-body, Roboto, sans-serif); max-height: calc(100vh - 48px); max-width: 560px; padding: 0; width: calc(100vw - 32px); }
                dialog::backdrop { background: rgba(0, 0, 0, 0.5); }
                header { align-items: center; display: flex; gap: 8px; padding: 16px 12px 8px 24px; }
                h2 { flex: 1; font-size: 22px; font-weight: 500; margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
                button { align-items: center; background: none; border: none; border-radius: 50%; color: var(--secondary-text-color, #5f6368); cursor: pointer; display: flex; height: 40px; justify-content: center; padding: 0; width: 40px; }
                button:hover, button:focus-visible { background: var(--secondary-background-color, rgba(0, 0, 0, 0.06)); }
                .list { display: flex; flex-direction: column; gap: 12px; padding: 8px 24px 24px; }
                .situation { --level-color: var(--info-color, #039be5); border-left: 4px solid var(--level-color); border-radius: 4px; background: var(--secondary-background-color, rgba(0, 0, 0, 0.04)); padding: 12px 14px; }
                .level-warning { --level-color: var(--warning-color, #ffa600); }
                .level-severe { --level-color: var(--error-color, #db4437); }
                .situation-head { align-items: flex-start; display: flex; gap: 8px; }
                .situation-head ha-icon { color: var(--level-color); flex: none; --mdc-icon-size: 22px; }
                h3 { font-size: 16px; font-weight: 600; line-height: 22px; margin: 0; }
                .validity, .platforms { color: var(--secondary-text-color, #5f6368); font-size: 13px; margin-top: 6px; }
                .lines { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
                .line-badge { background: var(--line-background); border-radius: 4px; color: var(--line-foreground); font-size: 13px; font-weight: 800; min-width: 22px; padding: 2px 6px; text-align: center; }
                .description { font-size: 14px; line-height: 1.45; margin: 8px 0 0; white-space: pre-line; }
            </style>
            <dialog aria-labelledby="title">
                <header>
                    <h2 id="title">${card._escape(card._text("disruptions"))} · ${card._escape(title)}</h2>
                    <button type="button" aria-label="${card._escapeAttribute(card._text("close"))}"><ha-icon icon="mdi:close"></ha-icon></button>
                </header>
                <div class="list">${situations.map((situation) => card._situationHtml(situation)).join("")}</div>
            </dialog>
        `;
        const dialog = this.shadowRoot.querySelector("dialog");
        this.shadowRoot.querySelector("button").addEventListener("click", () => dialog.close());
        dialog.addEventListener("click", (event) => {
            if (event.target === dialog) {
                dialog.close();
            }
        });
        // Home Assistant's global key handling can swallow the native Escape cancel.
        dialog.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                dialog.close();
            }
        });
        dialog.addEventListener("close", () => this.remove());
        dialog.showModal();
        this.shadowRoot.querySelector("button").focus();
    }
}

if (!customElements.get("vasttrafik-disruption-dialog")) {
    customElements.define("vasttrafik-disruption-dialog", VasttrafikDisruptionDialog);
}

if (!customElements.get("vasttrafik-timetable-card")) {
    customElements.define("vasttrafik-timetable-card", VasttrafikTimetableCard);
}

class VasttrafikTimetableCardEditor extends HTMLElement {
    constructor() {
        super();
        this.attachShadow({ mode: "open" });
    }

    setConfig(config) {
        this._config = config;
        this._render();
    }

    set hass(hass) {
        this._hass = hass;
        this._render();
    }

    _labels() {
        const swedish = (this._hass.locale?.language || this._hass.language || "en")
            .toLowerCase().startsWith("sv");
        return swedish
            ? {
                entity: "Hållplats",
                title: "Titel",
                title_helper: "Lämna tomt för att använda hållplatsens namn",
                departures: "Avgångar",
                lines: "Linjer att visa",
                lines_helper: "Kommaseparerad, t.ex. 10, 12, 19. Lämna tomt för alla.",
                platforms: "Lägen att visa",
                platforms_helper: "Kommaseparerad, t.ex. A, C. Lämna tomt för alla.",
                show_departure_after: "Visa avgång därefter",
                show_departure_after_helper: "Visar kolumnen Därefter",
                show_wheelchair_accessible: "Visa rullstolsikon",
                show_wheelchair_accessible_helper: "Markerar tillgänglighetsanpassade avgångar",
                show_disruptions: "Visa störningar",
                show_disruptions_helper: "Markerar störda avgångar; tryck på ikonen för detaljer",
                appearance: "Utseende",
                size: "Kortstorlek",
                disruption_display: "Visa störningar som",
                more_options: "Fler inställningar",
                disruption_display_helper: "Sidfoten roterar meddelandena; tryck för detaljer",
                disruption_display_header: "Ikon vid hållplatsnamnet",
                disruption_display_footer: "Sidfot med meddelanden",
                page_seconds: "Sekunder per sida",
                interactions: "Interaktioner",
                tap_action: "Åtgärd vid tryck",
                hold_action: "Åtgärd vid långt tryck",
                double_tap_action: "Åtgärd vid dubbeltryck",
            }
            : {
                entity: "Departure stop",
                title: "Title",
                title_helper: "Leave empty to use the stop name",
                departures: "Departures",
                lines: "Lines to show",
                lines_helper: "Comma-separated, e.g. 10, 12, 19. Leave empty for all.",
                platforms: "Platforms to show",
                platforms_helper: "Comma-separated, e.g. A, C. Leave empty for all.",
                show_departure_after: "Show departure after",
                show_departure_after_helper: "Adds a Then column",
                show_wheelchair_accessible: "Show wheelchair icon",
                show_wheelchair_accessible_helper: "Marks wheelchair-accessible departures",
                show_disruptions: "Show disruptions",
                show_disruptions_helper: "Marks disrupted departures; tap the icon for details",
                appearance: "Appearance",
                size: "Card size",
                disruption_display: "Show disruptions as",
                more_options: "More options",
                disruption_display_helper: "The footer rotates through messages; tap for details",
                disruption_display_header: "Icon next to the stop name",
                disruption_display_footer: "Footer with messages",
                page_seconds: "Seconds per page",
                interactions: "Interactions",
                tap_action: "Tap behavior",
                hold_action: "Hold behavior",
                double_tap_action: "Double tap behavior",
            };
    }

    _sections() {
        const labels = this._labels();
        return [
            {
                key: "departures",
                icon: "mdi:bus-clock",
                schema: [
                    { name: "lines", selector: { text: {} } },
                    { name: "platforms", selector: { text: {} } },
                ],
                toggles: [
                    { name: "show_departure_after", icon: "mdi:clock-time-four-outline" },
                    { name: "show_wheelchair_accessible", icon: "mdi:wheelchair-accessibility" },
                    { name: "show_disruptions", icon: "mdi:alert-outline", details: [
                        {
                            name: "disruption_display",
                            required: true,
                            selector: {
                                select: {
                                    mode: "dropdown",
                                    options: [
                                        { value: "header", label: labels.disruption_display_header },
                                        { value: "footer", label: labels.disruption_display_footer },
                                    ],
                                },
                            },
                        },
                    ] },
                ],
            },
            {
                key: "appearance",
                icon: "mdi:palette-outline",
                schema: [
                    {
                        name: "size",
                        required: true,
                        selector: {
                            select: {
                                mode: "dropdown",
                                options: [
                                    { value: "xs", label: "XS (0.75 row)" },
                                    { value: "s", label: "S (1 row)" },
                                    { value: "m", label: "M (1.25 rows)" },
                                    { value: "l", label: "L (1.5 rows)" },
                                    { value: "xl", label: "XL (1.5 rows)" },
                                ],
                            },
                        },
                    },
                    {
                        name: "page_seconds",
                        selector: {
                            number: {
                                min: 1,
                                max: 60,
                                step: 1,
                                mode: "slider",
                                unit_of_measurement: "s",
                            },
                        },
                    },
                ],
            },
            {
                key: "interactions",
                icon: "mdi:gesture-tap",
                schema: [
                    { name: "tap_action", selector: { ui_action: { default_action: "more-info" } } },
                    { name: "hold_action", selector: { ui_action: { default_action: "none" } } },
                    { name: "double_tap_action", selector: { ui_action: { default_action: "none" } } },
                ],
            },
        ];
    }

    _createForm(schema) {
        const form = document.createElement("ha-form");
        form.schema = schema;
        form.addEventListener("value-changed", (event) => {
            event.stopPropagation();
            this._updateConfig(event.detail.value);
        });
        return form;
    }

    _build() {
        this.shadowRoot.innerHTML = `
            <style>
                :host { display: flex; flex-direction: column; gap: 24px; }
                .preload { display: none; }
                ha-expansion-panel {
                    display: block;
                    --expansion-panel-content-padding: 0;
                    border-radius: 6px;
                    --ha-card-border-radius: 6px;
                }
                ha-expansion-panel ha-icon[slot="leading-icon"] { color: var(--secondary-text-color); }
                .content { display: flex; flex-direction: column; gap: 16px; padding: 12px; }
                .toggles {
                    border: 1px solid var(--divider-color);
                    border-radius: 12px;
                    overflow: hidden;
                }
                .toggle-row {
                    align-items: center;
                    cursor: pointer;
                    display: flex;
                    gap: 16px;
                    min-height: 64px;
                    padding: 8px 16px;
                    box-sizing: border-box;
                }
                .toggle-item + .toggle-item { border-top: 1px solid var(--divider-color); }
                .toggle-expand {
                    align-items: center;
                    background: none;
                    border: 0;
                    border-radius: 50%;
                    color: var(--secondary-text-color);
                    cursor: pointer;
                    display: flex;
                    flex: none;
                    height: 40px;
                    justify-content: center;
                    margin: 0 -8px 0 -4px;
                    padding: 0;
                    width: 40px;
                }
                .toggle-expand:is(button):hover { background: rgba(var(--rgb-primary-text-color, 0, 0, 0), 0.06); }
                .toggle-expand:focus-visible { outline: 2px solid var(--primary-color); }
                .toggle-expand ha-icon { transition: transform 0.2s ease; }
                .toggle-expand[aria-expanded="true"] ha-icon { transform: rotate(180deg); }
                .toggle-details { display: block; padding: 0 16px 16px 72px; }
                .toggle-details[hidden] { display: none; }
                .toggle-icon {
                    align-items: center;
                    background: rgba(var(--rgb-primary-color, 3, 169, 244), 0.15);
                    border-radius: 50%;
                    color: var(--primary-color);
                    display: flex;
                    flex: none;
                    height: 40px;
                    justify-content: center;
                    width: 40px;
                }
                .toggle-text { flex: 1; min-width: 0; }
                .toggle-title { color: var(--primary-text-color); font-weight: 500; }
                .toggle-description { color: var(--secondary-text-color); font-size: 14px; }
            </style>
        `;
        // Hidden form forces HA to load the lazily imported switch and expansion panel elements.
        const preload = document.createElement("ha-form");
        preload.className = "preload";
        preload.schema = [
            { name: "preload_boolean", selector: { boolean: {} } },
            { name: "preload_expandable", type: "expandable", title: "", schema: [] },
        ];
        preload.data = {};
        preload.hass = this._hass;
        this.shadowRoot.append(preload);

        this._topForm = this._createForm([
            {
                name: "entity",
                required: true,
                selector: {
                    entity: {
                        filter: {
                            integration: "vasttrafik_timetable",
                            domain: "sensor",
                            device_class: "timestamp",
                        },
                    },
                },
            },
            { name: "title", selector: { text: {} } },
        ]);
        this.shadowRoot.append(this._topForm);

        this._panels = [];
        this._forms = [this._topForm];
        this._toggles = [];
        this._expanded = this._expanded || new Set();
        for (const section of this._sections()) {
            const panel = document.createElement("ha-expansion-panel");
            panel.outlined = true;
            const icon = document.createElement("ha-icon");
            icon.slot = "leading-icon";
            icon.icon = section.icon;
            panel.append(icon);

            const content = document.createElement("div");
            content.className = "content";
            const form = this._createForm(section.schema);
            content.append(form);
            this._forms.push(form);

            if (section.toggles) {
                const list = document.createElement("div");
                list.className = "toggles";
                const hasDetails = section.toggles.some((toggle) => toggle.details);
                for (const toggle of section.toggles) {
                    const item = document.createElement("div");
                    item.className = "toggle-item";
                    const row = document.createElement("div");
                    row.className = "toggle-row";
                    row.innerHTML = `
                        <div class="toggle-icon"><ha-icon icon="${toggle.icon}"></ha-icon></div>
                        <div class="toggle-text">
                            <div class="toggle-title"></div>
                            <div class="toggle-description"></div>
                        </div>
                        <ha-switch></ha-switch>
                        ${toggle.details
                            ? '<button class="toggle-expand" type="button" aria-expanded="false"><ha-icon icon="mdi:chevron-down"></ha-icon></button>'
                            : hasDetails ? '<span class="toggle-expand" aria-hidden="true"></span>' : ""}
                    `;
                    const toggleSwitch = row.querySelector("ha-switch");
                    toggleSwitch.addEventListener("change", (event) => {
                        event.stopPropagation();
                        this._updateConfig({ [toggle.name]: toggleSwitch.checked });
                    });
                    const expandButton = row.querySelector("button.toggle-expand");
                    let detailsForm = null;
                    if (toggle.details) {
                        detailsForm = this._createForm(toggle.details);
                        detailsForm.className = "toggle-details";
                        this._forms.push(detailsForm);
                        expandButton.addEventListener("click", (event) => {
                            event.stopPropagation();
                            if (this._expanded.has(toggle.name)) {
                                this._expanded.delete(toggle.name);
                            } else {
                                this._expanded.add(toggle.name);
                            }
                            this._render();
                        });
                    }
                    row.addEventListener("click", (event) => {
                        if (event.composedPath().includes(toggleSwitch)) {
                            return;
                        }
                        this._updateConfig({ [toggle.name]: !toggleSwitch.checked });
                    });
                    item.append(row);
                    if (detailsForm) {
                        item.append(detailsForm);
                    }
                    list.append(item);
                    this._toggles.push({ ...toggle, row, toggleSwitch, expandButton, detailsForm });
                }
                content.append(list);
            }

            panel.append(content);
            this.shadowRoot.append(panel);
            this._panels.push({ panel, key: section.key });
        }
    }

    _render() {
        if (!this._hass || !this._config) return;
        if (!this._topForm) {
            this._build();
        }
        const labels = this._labels();
        const sizeAliases = { small: "s", medium: "m", large: "l" };
        const data = {
            show_departure_after: true,
            show_wheelchair_accessible: false,
            show_disruptions: true,
            disruption_display: "header",
            page_seconds: 5,
            ...this._config,
            entity: this._config.entity || Object.keys(this._hass.states).find((entityId) =>
                entityId.startsWith("sensor.") &&
                Array.isArray(this._hass.states[entityId].attributes.departures),
            ),
            size: sizeAliases[this._config.size] || this._config.size || "xs",
        };
        for (const form of this._forms) {
            form.hass = this._hass;
            form.data = data;
            form.computeLabel = (schema) => labels[schema.name] || schema.name;
            form.computeHelper = (schema) => labels[`${schema.name}_helper`];
        }
        for (const { panel, key } of this._panels) {
            panel.header = labels[key];
        }
        for (const { name, row, toggleSwitch, expandButton, detailsForm } of this._toggles) {
            row.querySelector(".toggle-title").textContent = labels[name];
            row.querySelector(".toggle-description").textContent = labels[`${name}_helper`];
            toggleSwitch.checked = data[name] === true;
            if (expandButton) {
                const expanded = this._expanded.has(name);
                expandButton.setAttribute("aria-expanded", String(expanded));
                expandButton.setAttribute("aria-label", labels.more_options);
                expandButton.title = labels.more_options;
                detailsForm.hidden = !expanded;
            }
        }
    }

    _updateConfig(value) {
        const config = { ...this._config, ...value };
        for (const [key, item] of Object.entries(config)) {
            if (item === undefined || item === "") {
                delete config[key];
            }
        }
        this.dispatchEvent(new CustomEvent("config-changed", {
            detail: { config },
            bubbles: true,
            composed: true,
        }));
    }
}

if (!customElements.get("vasttrafik-timetale-card")) {
    customElements.define(
        "vasttrafik-timetale-card",
        class extends VasttrafikTimetableCard { },
    );
}
if (!customElements.get("vasttrafik-timetable-card-editor")) {
    customElements.define("vasttrafik-timetable-card-editor", VasttrafikTimetableCardEditor);
}

window.VasttrafikTimetableCardImplementation = VasttrafikTimetableCard;
window.VasttrafikTimetableCardEditorImplementation = VasttrafikTimetableCardEditor;

window.customCards = window.customCards || [];
window.customCards.push({
    type: "vasttrafik-timetable-card",
    name: "Västtrafik departure board",
    description: "Västtrafik avgångstavla / colored departure board.",
    documentationURL: "https://ehoglid.github.io/hass-vasttrafik/",
    preview: true,
});
