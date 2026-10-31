'use strict';

/*
 * The configured devices: each one's client and the loop that reads it, so that a device that doesn't answer never
 * holds up the others.
 *
 * A device works through the adapter it is given, which needs only setStateAsync, setStateChangedAsync,
 * extendObjectAsync, setTimeout, clearTimeout, log and updateConnection. This module doesn't load adapter-core, so
 * the tests can give it a stand-in adapter.
 */

const { HANblue, IonLanError, SmartRelay } = require('@ionelectricity/lan');
const objects = require('./objects');

/**
 * @typedef {object} AdapterLike
 * @property {(id: string, value: any, ack: boolean) => Promise<any>} setStateAsync
 * @property {(id: string, value: any, ack: boolean) => Promise<any>} setStateChangedAsync
 * @property {(id: string, object: any) => Promise<any>} extendObjectAsync
 * @property {(callback: () => void, ms: number) => any} setTimeout
 * @property {(timer: any) => void} clearTimeout
 * @property {{ info: (text: string) => void, warn: (text: string) => void, error: (text: string) => void }} log
 * @property {() => Promise<void>} updateConnection
 */

class Device {
    /**
     * @param {AdapterLike} adapter
     * @param {import('./config').RelaySettings | import('./config').HANblueSettings} settings
     * @param {'relay' | 'hanblue'} kind
     * @param {'iON Smart Relay' | 'HANblue'} product
     * @param {number} interval seconds between readings
     */
    constructor(adapter, settings, kind, product, interval) {
        this.adapter = adapter;
        this.settings = settings;
        this.product = product;
        this.interval = interval * 1000;
        this.id = objects.deviceId(kind, settings);
        this.label = `${product} "${settings.name}" at ${settings.address}`;
        /** @type {any} the package's client */
        this.client = undefined;
        this.reachable = false;
        /** @type {string | undefined} the error last logged, so that each error is logged once */
        this.problem = undefined;
        /** @type {any} */
        this.timer = undefined;
        this.stopped = false;
        /** @type {Set<string>} the objects made so far */
        this.made = new Set();
    }

    async start() {
        await this.make(objects.deviceObjects(this.id, this.settings, this.product));
        await this.adapter.setStateAsync(`${this.id}.reachable`, false, true);
        await this.loop();
    }

    stop() {
        this.stopped = true;
        if (this.timer) {
            this.adapter.clearTimeout(this.timer);
        }
        this.client?.close();
    }

    async loop() {
        if (this.stopped) {
            return;
        }
        try {
            this.client ??= this.connect();
            await this.poll();
            await this.answered();
        } catch (error) {
            await this.failed(/** @type {Error} */ (error));
        }
        if (!this.stopped) {
            this.timer = this.adapter.setTimeout(() => this.loop(), this.interval);
        }
    }

    /** @returns {any} the package's client */
    connect() {
        throw new Error('not implemented');
    }

    async poll() {
        throw new Error('not implemented');
    }

    /** @param {import('./objects').ObjectDef[]} list */
    async make(list) {
        for (const object of list) {
            if (!this.made.has(object._id)) {
                await this.adapter.extendObjectAsync(object._id, object);
                this.made.add(object._id);
            }
        }
    }

    /** @param {import('./objects').Values} values */
    async write(values) {
        for (const [id, value] of Object.entries(values)) {
            await this.adapter.setStateChangedAsync(id, value, true);
        }
    }

    async answered() {
        if (this.problem !== undefined) {
            this.adapter.log.info(`${this.label}: answers again`);
            this.problem = undefined;
        }
        await this.setReachable(true);
    }

    /** @param {Error} error */
    async failed(error) {
        if (this.stopped) {
            return; // closing the client ends the request it was waiting for
        }
        const message = error instanceof IonLanError ? error.message : `${error.stack || error}`;
        if (message !== this.problem) {
            this.problem = message;
            if (error instanceof IonLanError) {
                this.adapter.log.warn(`${this.label}: ${message}`);
            } else {
                this.adapter.log.error(`${this.label}: ${message}`); // a bug, rather than the device
            }
        }
        await this.setReachable(false);
    }

    /** @param {boolean} reachable */
    async setReachable(reachable) {
        this.reachable = reachable;
        await this.adapter.setStateChangedAsync(`${this.id}.reachable`, reachable, true);
        await this.adapter.updateConnection();
    }
}

class RelayDevice extends Device {
    /** @param {AdapterLike} adapter @param {import('./config').RelaySettings} settings @param {number} interval */
    constructor(adapter, settings, interval) {
        super(adapter, settings, 'relay', 'iON Smart Relay', interval);
        this.relaySettings = settings;
        /** @type {import('@ionelectricity/lan').RelayInfo | undefined} */
        this.info = undefined;
    }

    connect() {
        const { port, https, passcode, caCert, verify, clientCert, clientKey } = this.relaySettings;
        return new SmartRelay(this.settings.address, { port, https, passcode, caCert, verify, clientCert, clientKey });
    }

    async poll() {
        if (!this.info) {
            // Who the relay is, which says which objects it has; again after an error, as it may be other firmware now.
            const info = await this.client.info();
            await this.make(objects.relayObjects(this.id, info));
            await this.write(objects.relayInfoValues(this.id, info));
            this.info = info;
        }
        await this.write(objects.relayValues(this.id, await this.client.read()));
    }

    /** @param {Error} error */
    async failed(error) {
        this.info = undefined;
        await super.failed(error);
    }
}

class HanblueDevice extends Device {
    /** @param {AdapterLike} adapter @param {import('./config').HANblueSettings} settings @param {number} interval */
    constructor(adapter, settings, interval) {
        super(adapter, settings, 'hanblue', 'HANblue', interval);
    }

    connect() {
        return new HANblue(this.settings.address, { port: this.settings.port });
    }

    async poll() {
        const info = await this.client.info(); // each time: it says whether the HANblue is connected to the cloud
        const reading = await this.client.read();
        await this.make(objects.hanblueObjects(this.id, info, reading)); // the meter may report more values later
        await this.write(objects.hanblueValues(this.id, info, reading));
    }
}

module.exports = { RelayDevice, HanblueDevice };
