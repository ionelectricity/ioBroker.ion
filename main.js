'use strict';

/*
 * The iON adapter: iON Smart Relays and HANblue meter readers on the local network, read with the @ionelectricity/lan
 * package. One instance follows every device in its settings, each in a loop of its own (lib/devices.js).
 */

const utils = require('@iobroker/adapter-core');
const { readSettings } = require('./lib/config');
const { HanblueDevice, RelayDevice } = require('./lib/devices');

class Ion extends utils.Adapter {
    /** @param {Partial<utils.AdapterOptions>} [options] */
    constructor(options) {
        super({ ...options, name: 'ion' });
        /** @type {(RelayDevice | HanblueDevice)[]} */
        this.devices = [];
        this.on('ready', this.onReady.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.setState('info.connection', false, true);
        const settings = readSettings(this.config);
        for (const problem of settings.problems) {
            this.log.warn(problem);
        }
        this.devices = [
            ...settings.relays.map(relay => new RelayDevice(this, relay, settings.relayInterval)),
            ...settings.hanblues.map(hanblue => new HanblueDevice(this, hanblue, settings.hanblueInterval)),
        ];
        if (this.devices.length === 0) {
            this.log.warn('No relays or HANblues are configured. Add them in the adapter settings.');
            return;
        }
        this.log.info(`Reading ${count(settings.relays.length, 'relay')} and ${count(settings.hanblues.length,
            'HANblue')}`);
        await Promise.all(this.devices.map(device => device.start()));
    }

    /** info.connection: whether every device answers. */
    async updateConnection() {
        await this.setStateChangedAsync('info.connection', this.devices.every(device => device.reachable), true);
    }

    /** @param {() => void} callback */
    onUnload(callback) {
        try {
            for (const device of this.devices) {
                device.stop();
            }
        } finally {
            callback();
        }
    }
}

/** @param {number} number @param {string} thing */
function count(number, thing) {
    return number === 1 ? `1 ${thing}` : `${number} ${thing}s`;
}

if (require.main !== module) {
    module.exports = (/** @type {Partial<utils.AdapterOptions>} */ options) => new Ion(options);
} else {
    new Ion();
}
