'use strict';

/*
 * The iON adapter: iON Smart Relays and HANblue meter readers on the local network, read with the @ionelectricity/lan
 * package. One instance follows every device in its settings, each in a loop of its own, and passes the commands
 * written to a relay's group states to that relay (lib/devices.js).
 */

const utils = require('@iobroker/adapter-core');
const { readSettings } = require('./lib/config');
const { HanblueDevice, RelayDevice } = require('./lib/devices');

/** The relay states that take commands: a group's switch, mode and release button. */
const COMMANDS = ['*.group*.on', '*.group*.mode', '*.group*.release'];

class Ion extends utils.Adapter {
    /** @param {Partial<utils.AdapterOptions>} [options] */
    constructor(options) {
        super({ ...options, name: 'ion' });
        /** @type {(RelayDevice | HanblueDevice)[]} */
        this.devices = [];
        this.on('ready', this.onReady.bind(this));
        this.on('stateChange', this.onStateChange.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.setState('info.connection', false, true);
        const settings = readSettings({ ...this.config, relays: this.relayRows() });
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
        for (const pattern of COMMANDS) {
            await this.subscribeStatesAsync(pattern);
        }
        await Promise.all(this.devices.map(device => device.start()));
    }

    /**
     * The relay rows of the settings, with their passcodes decrypted: the admin page saves them encrypted. A passcode
     * of 8 digits was set some other way, unencrypted, and is used as it is.
     */
    relayRows() {
        const rows = Array.isArray(this.config.relays) ? this.config.relays : [];
        return rows.map(row => {
            const passcode = row && typeof row.passcode === 'string' ? row.passcode : '';
            if (!passcode || /^\d{8}$/.test(passcode)) {
                return row;
            }
            return { ...row, passcode: this.decrypt(passcode) };
        });
    }

    /**
     * A command: a group state written without ack goes to its relay.
     *
     * @param {string} id
     * @param {ioBroker.State | null | undefined} state
     */
    onStateChange(id, state) {
        if (!state || state.ack || !id.startsWith(`${this.namespace}.`)) {
            return;
        }
        const [deviceId, ...rest] = id.slice(this.namespace.length + 1).split('.');
        const device = this.devices.find(found => found.id === deviceId);
        device?.command(rest.join('.'), state.val).catch(error => this.log.error(`${id}: ${error.stack || error}`));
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
