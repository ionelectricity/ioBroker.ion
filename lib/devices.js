'use strict';

/*
 * The configured devices: each one's client, the loop that reads it, so that a device that doesn't answer never holds
 * up the others, and, for a relay, the commands that the group states take.
 *
 * A device works through the adapter it is given, which needs only the members of AdapterLike below. This module
 * doesn't load adapter-core, so the tests can give it a stand-in adapter.
 */

const {
    COMMAND_TIMEOUT_SECONDS, CommandTimeoutError, GroupError, HANblue, IonLanError, RelayLockedError, RelayMode,
    RelayModeError, SmartRelay,
} = require('@ionelectricity/lan');
const objects = require('./objects');

/**
 * @typedef {object} AdapterLike
 * @property {string} namespace such as ion.0
 * @property {(id: string, value: any, ack: boolean) => Promise<any>} setStateAsync
 * @property {(id: string, value: any, ack: boolean) => Promise<any>} setStateChangedAsync
 * @property {(id: string, object: any) => Promise<any>} extendObjectAsync
 * @property {(id: string, options: { recursive: boolean }) => Promise<any>} delObjectAsync
 * @property {(device: string) => Promise<{ _id: string }[]>} getChannelsOfAsync
 * @property {(callback: () => void, ms: number) => any} setTimeout
 * @property {(timer: any) => void} clearTimeout
 * @property {{ debug: (text: string) => void, info: (text: string) => void, warn: (text: string) => void,
 *     error: (text: string) => void }} log
 * @property {() => Promise<void>} updateConnection
 * @typedef {import('@ionelectricity/lan').RelayGroup} RelayGroup
 * @typedef {import('@ionelectricity/lan').RelayReading} RelayReading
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
        /** @type {Map<string, string>} the objects made so far, as JSON, so that a changed one is made again */
        this.made = new Map();
        /** @type {Map<string, object>} the states a command is under way for, which readings leave alone */
        this.commanding = new Map();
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
            const json = JSON.stringify(object);
            if (this.made.get(object._id) !== json) {
                await this.adapter.extendObjectAsync(object._id, object);
                this.made.set(object._id, json);
            }
        }
    }

    /** Forget the objects made at and below an id, which are deleted. @param {string} id */
    forget(id) {
        for (const made of [...this.made.keys()]) {
            if (made === id || made.startsWith(`${id}.`)) {
                this.made.delete(made);
            }
        }
    }

    /** The values of a reading, except for the states a command is under way for. @param {import('./objects').Values} values */
    async write(values) {
        for (const [id, value] of Object.entries(values)) {
            if (!this.commanding.has(id)) {
                await this.adapter.setStateChangedAsync(id, value, true);
            }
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

    /**
     * A state below the device that was written without ack. Only a relay's group states take commands.
     *
     * @param {string} rest the state's id below the device, such as group2.on
     * @param {any} value
     */
    // eslint-disable-next-line no-unused-vars
    async command(rest, value) {}
}

/** Why a group is locked, by the mode the relay reports. */
const LOCKED = { fault: 'a protection tripped', local_control: 'it was switched by hand on the panel' };

/** "fault_overvoltage", or "schedule": a group's mode with its cause, as the relay names it. @param {RelayGroup} group */
function modeName(group) {
    return group.modeCause ? `${group.mode}_${group.modeCause}` : group.mode;
}

/** true or false from what a script may write to a switch, or undefined. @param {unknown} value */
function asBoolean(value) {
    if (typeof value === 'boolean') {
        return value;
    }
    const word = String(value).trim().toLowerCase();
    if (['true', '1', 'on'].includes(word)) {
        return true;
    }
    return ['false', '0', 'off'].includes(word) ? false : undefined;
}

class RelayDevice extends Device {
    /** @param {AdapterLike} adapter @param {import('./config').RelaySettings} settings @param {number} interval */
    constructor(adapter, settings, interval) {
        super(adapter, settings, 'relay', 'iON Smart Relay', interval);
        this.relaySettings = settings;
        /** @type {import('@ionelectricity/lan').RelayInfo | undefined} */
        this.info = undefined;
        /** @type {RelayReading | undefined} the last reading */
        this.reading = undefined;
        /** @type {Map<number, string> | undefined} each group's channels at the last reading, such as 1 => "1,2" */
        this.groups = undefined;
        /** How many commands have ended, so that a reading taken meanwhile leaves the groups alone. */
        this.ended = 0;
        /** @type {Map<string, string>} the refusal last logged for each state, so that each is logged once */
        this.refusals = new Map();
        /** Seconds a command waits for the relay to report the change. */
        this.commandTimeout = COMMAND_TIMEOUT_SECONDS;
        /** @type {Promise<void>} the commands under way and waiting, so that they run one after the other */
        this.queue = Promise.resolve();
    }

    connect() {
        const { port, https, passcode, caCert, verify, clientCert, clientKey } = this.relaySettings;
        // No logger: the package logs only from its streams, which the adapter doesn't use; the loop logs instead.
        return new SmartRelay(this.settings.address, {
            port, https, passcode, caCert, verify, clientCert, clientKey, logger: null,
        });
    }

    async poll() {
        if (!this.info) {
            // Who the relay is; again after an error, as it may have been updated meanwhile.
            const info = await this.client.info();
            await this.make(objects.relayObjects(this.id));
            await this.write(objects.relayInfoValues(this.id, info));
            this.info = info;
        }
        const ended = this.ended;
        const reading = await this.client.read();
        // A command that ended while the relay was read wrote newer group states than this reading's.
        await this.show(reading, ended === this.ended);
    }

    /** @param {Error} error */
    async failed(error) {
        this.info = undefined;
        await super.failed(error);
    }

    /**
     * Make the objects of the reading's groups, remove those of groups that are gone, and write the values.
     *
     * @param {RelayReading} reading
     * @param {boolean} [withGroups] false to leave the group states as they are
     */
    async show(reading, withGroups = true) {
        await this.syncGroups(reading.groups);
        this.reading = reading;
        const values = objects.relayValues(this.id, reading);
        await this.write(withGroups ? values : Object.fromEntries(
            Object.entries(values).filter(([id]) => !id.startsWith(`${this.id}.group`)),
        ));
    }

    /**
     * The group objects for the groups the relay has: an installer can regroup the channels at any time.
     *
     * @param {readonly RelayGroup[]} groups
     */
    async syncGroups(groups) {
        const now = new Map(groups.map(group => [group.group, group.channels.join(',')]));
        const before = this.groups;
        // The first time, the objects of groups that went while the adapter wasn't running.
        const gone = before ? [...before.keys()].filter(n => !now.has(n)) : await this.leftovers(now);
        for (const n of gone) {
            await this.adapter.delObjectAsync(`${this.id}.group${n}`, { recursive: true });
            this.forget(`${this.id}.group${n}`);
        }
        await this.make(objects.groupObjects(this.id, groups));
        this.groups = now;
        const changed = before && (before.size !== now.size
            || [...now].some(([n, channels]) => before.get(n) !== channels));
        if (changed || (!before && gone.length > 0)) {
            const list = groups.map(group => objects.groupName(group).replace(':', ''));
            this.adapter.log.info(`${this.label}: the channels are in other groups now: ${list.join('; ')}`);
        }
    }

    /**
     * The groups whose objects are left from an earlier run, and that the relay doesn't have now.
     *
     * @param {Map<number, string>} now
     */
    async leftovers(now) {
        const prefix = `${this.adapter.namespace}.${this.id}.group`;
        const found = await this.adapter.getChannelsOfAsync(this.id);
        return (found || [])
            .map(object => object._id)
            .filter(id => id.startsWith(prefix) && /^[1-4]$/.test(id.slice(prefix.length)))
            .map(id => Number(id.slice(prefix.length)))
            .filter(n => !now.has(n));
    }

    /**
     * A group state written without ack: switch the group, set its mode or release it. The state is acknowledged
     * once the relay reports the change; when the relay can't take the command, the warning says why, and the state
     * goes back to the relay's value.
     *
     * The relay's commands run one after the other, in the order they come, so that a script that sets a group's mode
     * to manual override and then switches it, without waiting in between, gets the switch after the mode change.
     *
     * @param {string} rest
     * @param {any} value
     */
    async command(rest, value) {
        const found = objects.groupCommand(rest);
        if (!found || this.stopped) {
            return;
        }
        const id = `${this.id}.${rest}`;
        const token = {};
        this.commanding.set(id, token); // from now on, readings leave the state alone
        const run = this.queue.then(() => this.carryOut(found, value, id, token));
        this.queue = run.catch(() => undefined);
        await run;
    }

    /**
     * One command, once the commands before it have ended.
     *
     * @param {{ group: number, command: 'on' | 'mode' | 'release' }} found
     * @param {any} value
     * @param {string} id
     * @param {object} token this command's, in `commanding` until a newer command for the same state comes
     */
    async carryOut(found, value, id, token) {
        /** @type {(value: any) => Promise<void>} acknowledge the state, unless a newer command for it is on its way */
        const ack = async result => {
            if (this.commanding.get(id) === token) {
                await this.adapter.setStateAsync(id, result, true);
            }
        };
        try {
            if (this.stopped) {
                return; // the adapter stopped while the command waited: drop it
            }
            this.client ??= this.connect();
            if (found.command === 'on') {
                await this.switchGroup(found.group, value, id, ack);
            } else if (found.command === 'mode') {
                await this.setGroupMode(found.group, value, id, ack);
            } else {
                await this.release(found.group, id, ack);
            }
            this.refusals.delete(id);
        } catch (error) {
            await this.refused(found.group, found.command, value, id, /** @type {Error} */ (error), ack);
        } finally {
            if (this.commanding.get(id) === token) {
                this.commanding.delete(id);
            }
            this.ended += 1;
        }
    }

    /** @param {number} n @param {any} value @param {string} id @param {(value: any) => Promise<void>} ack */
    async switchGroup(n, value, id, ack) {
        const on = asBoolean(value);
        if (on === undefined) {
            throw new TypeError(`${id} takes true or false, not ${JSON.stringify(value)}.`);
        }
        const reading = await this.client.switch({ [n]: on }, { timeoutSeconds: this.commandTimeout });
        await this.show(reading);
        await ack(reading.groups.find(group => group.group === n)?.on ?? on);
    }

    /** @param {number} n @param {any} value @param {string} id @param {(value: any) => Promise<void>} ack */
    async setGroupMode(n, value, id, ack) {
        const mode = typeof value === 'string' ? value.trim().toLowerCase() : value;
        if (!RelayMode.COMMANDABLE.includes(mode)) {
            throw new TypeError(`${id} takes ${RelayMode.COMMANDABLE.join(', ')}, not ${JSON.stringify(value)}.`);
        }
        if (mode === RelayMode.MANUAL_OVERRIDE) {
            // Manual override would also release a locked group: only the release button does that here.
            const group = (await this.client.readGroups()).find(/** @param {RelayGroup} g */ g => g.group === n);
            if (group?.locked) {
                throw new RelayLockedError('locked', [n]);
            }
        }
        const reading = await this.client.setMode(mode, n, { timeoutSeconds: this.commandTimeout });
        await this.show(reading);
        const group = reading.groups.find(g => g.group === n);
        await ack(group ? objects.selectedMode(group.mode) : mode);
    }

    /** @param {number} n @param {string} id @param {(value: any) => Promise<void>} ack */
    async release(n, id, ack) {
        const group = (await this.client.readGroups()).find(/** @param {RelayGroup} g */ g => g.group === n);
        if (!group) {
            throw new GroupError(`no group ${n}`);
        }
        if (!group.locked) {
            this.adapter.log.info(`${this.label}: group ${n} isn't locked (${modeName(group)}), so there is nothing to release.`);
            await ack(true);
            return;
        }
        const reading = await this.client.setMode(RelayMode.MANUAL_OVERRIDE, n, { timeoutSeconds: this.commandTimeout });
        this.adapter.log.info(`${this.label}: group ${n} is released from ${modeName(group)}, and in manual override now.`);
        await this.show(reading);
        await ack(true);
    }

    /**
     * A command the relay couldn't take: log why, once, and put the state back to the relay's value.
     *
     * @param {number} n
     * @param {'on' | 'mode' | 'release'} command
     * @param {any} value
     * @param {string} id
     * @param {Error} error
     * @param {(value: any) => Promise<void>} ack
     */
    async refused(n, command, value, id, error, ack) {
        if (this.stopped) {
            return;
        }
        /** @type {readonly RelayGroup[] | undefined} */
        let groups;
        try {
            groups = await this.client.readGroups();
        } catch {
            groups = this.reading?.groups; // the relay doesn't answer: its last values
        }
        const group = groups?.find(g => g.group === n);
        const known = error instanceof IonLanError || error instanceof TypeError;
        const message = known ? this.why(n, command, value, error, group) : `${error.stack || error}`;
        if (this.refusals.get(id) === message) {
            this.adapter.log.debug(`${this.label}: ${message}`);
        } else {
            this.refusals.set(id, message);
            this.adapter.log[known ? 'warn' : 'error'](`${this.label}: ${message}`);
        }
        if (command === 'release') {
            await ack(true); // a button: it was pressed, and the log says what came of it
        } else if (group) {
            await ack(command === 'on' ? group.on : objects.selectedMode(group.mode));
        }
    }

    /**
     * What to tell the user about a command the relay couldn't take, in the adapter's terms.
     *
     * @param {number} n
     * @param {'on' | 'mode' | 'release'} command
     * @param {any} value
     * @param {Error} error
     * @param {RelayGroup | undefined} group the group's state after the error, if known
     */
    why(n, command, value, error, group) {
        const state = `${this.id}.group${n}`;
        if (error instanceof TypeError) {
            return error.message;
        }
        if (error instanceof GroupError) {
            return `Group ${n} doesn't exist any more: the channels were regrouped. Its objects go with the next reading.`;
        }
        if (error instanceof RelayLockedError || (error instanceof RelayModeError && group?.locked)) {
            const why = LOCKED[/** @type {'fault' | 'local_control'} */ (group?.mode)] ?? 'the relay holds it';
            const first = group?.mode === 'fault' ? 'Once the cause is dealt with, press' : 'Press';
            return `Group ${n} is locked: ${why} (${group ? modeName(group) : 'locked'}). It takes no command until ` +
                `it is released. ${first} ${state}.release to release it.`;
        }
        if (error instanceof RelayModeError && command === 'on' && group) {
            if (group.modePending) {
                return `Group ${n} is still changing its mode to ${group.modePending}, so it can't be switched yet. ` +
                    'Try again in a few seconds.';
            }
            return `Group ${n} is switched by hand only in manual override, and it is in ${modeName(group)}. ` +
                `Set ${state}.mode to manual_override first.`;
        }
        if (error instanceof CommandTimeoutError) {
            return command === 'on'
                ? `Group ${n} didn't switch ${asBoolean(value) ? 'on' : 'off'} within ${this.commandTimeout} s. ` +
                    'The relay keeps the command and may still carry it out; a protection trip or a switch on the ' +
                    'panel can keep relays from switching.'
                : `Group ${n} didn't reach the mode ${command === 'mode' ? value : 'manual_override'} within ` +
                    `${this.commandTimeout} s.`;
        }
        const what = { on: `switched ${asBoolean(value) ? 'on' : 'off'}`, mode: `set to ${value}`, release: 'released' };
        return error instanceof RelayModeError
            ? error.message // the relay's reason for refusing a mode
            : `Group ${n} couldn't be ${what[command]}: ${error.message}`;
    }
}

class HanblueDevice extends Device {
    /** @param {AdapterLike} adapter @param {import('./config').HANblueSettings} settings @param {number} interval */
    constructor(adapter, settings, interval) {
        super(adapter, settings, 'hanblue', 'HANblue', interval);
    }

    connect() {
        return new HANblue(this.settings.address, { port: this.settings.port, logger: null });
    }

    async poll() {
        const info = await this.client.info(); // each time: it says whether the HANblue is connected to the cloud
        const reading = await this.client.read();
        await this.make(objects.hanblueObjects(this.id, info, reading)); // the meter may report more values later
        await this.write(objects.hanblueValues(this.id, info, reading));
    }
}

module.exports = { RelayDevice, HanblueDevice };
