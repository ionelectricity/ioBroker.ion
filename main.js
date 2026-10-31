'use strict';

/*
 * The iON adapter: iON Smart Relays and HANblue meter readers on the local network, read with the
 * @ionelectricity/lan package.
 */

const utils = require('@iobroker/adapter-core');

class Ion extends utils.Adapter {
    /**
     * @param {Partial<utils.AdapterOptions>} [options]
     */
    constructor(options) {
        super({ ...options, name: 'ion' });
        this.on('ready', this.onReady.bind(this));
        this.on('unload', this.onUnload.bind(this));
    }

    async onReady() {
        await this.setState('info.connection', false, true);
        const relays = this.config.relays || [];
        const hanblues = this.config.hanblues || [];
        if (relays.length === 0 && hanblues.length === 0) {
            this.log.warn('No relays or HANblues are configured. Add them in the adapter settings.');
        }
    }

    /**
     * @param {() => void} callback
     */
    onUnload(callback) {
        callback();
    }
}

if (require.main !== module) {
    module.exports = (/** @type {Partial<utils.AdapterOptions>} */ options) => new Ion(options);
} else {
    new Ion();
}
