'use strict';

/*
 * The adapter's objects, and the values of their states, as pure functions of the settings and the readings.
 *
 * Each configured device is a device object named after its address, such as relay_192_168_1_50, so that its id is
 * there before the device first answers. A relay measures four channels, channels.channel1 to channels.channel4, and
 * switches them in relay groups, groups.group1 to groups.group4: each channel is in one group, and a group exists while
 * a channel is in it, so a relay has the objects of its groups only. Channels and groups are named by these ids, as
 * @ionelectricity/lan names them, and never numbered (ion-lan#7). A HANblue's phases and tariffs keep their numbers: L1
 * to L3 and tariff1 to tariff6. A value the device doesn't report has no state. While a device doesn't answer, its
 * states keep their last values, and its reachable state says so.
 */

const { Channel, Group, GroupError } = require('./lan');

/** The ids of the relay's channels, channel1 to channel4, in order. */
const CHANNEL_IDS = Object.freeze(Object.values(Channel));
/** The ids of the relay groups, group1 to group4, in order. */
const GROUP_IDS = Object.freeze(Object.values(Group));

/** The values of a group's mode state: the modes the relay can be given. */
const MODES = { schedule: 'Schedule', manual_override: 'Manual override', managed: 'Managed' };

/** Every mode the relay reports, for a group's reportedMode state. */
const REPORTED_MODES = {
    ...MODES,
    schedule_override: 'Schedule, switched by hand until its next event',
    timetable: 'The measuring chip\'s own timetable',
    local_control: 'Switched by hand on the panel (locked)',
    fault: 'A protection tripped (locked)',
    unknown: 'Unknown',
};

/**
 * @typedef {{ _id: string, type: 'device' | 'folder' | 'channel' | 'state', common: Record<string, any>,
 *     native: object }} ObjectDef
 * @typedef {Record<string, number | boolean | string | null>} Values state ids, relative to the instance, to values
 * @typedef {import('@ionelectricity/lan').GroupId} GroupId
 * @typedef {import('@ionelectricity/lan').RelayGroup} RelayGroup
 * @typedef {Readonly<Partial<Record<GroupId, RelayGroup>>>} Groups the groups that exist, by id, as in a reading
 */

/**
 * The id of a device's object: its kind and its address, with the port when the settings give one.
 *
 * @param {'relay' | 'hanblue'} kind
 * @param {{ address: string, port?: number }} settings
 */
function deviceId(kind, settings) {
    const port = settings.port === undefined ? '' : `_${settings.port}`;
    return `${kind}_${settings.address.replace(/[^A-Za-z0-9-]/g, '_')}${port}`;
}

/**
 * @param {string} id
 * @param {string} name
 * @param {Record<string, any>} common
 * @returns {ObjectDef}
 */
function state(id, name, common) {
    return { _id: id, type: 'state', common: { name, read: true, write: false, ...common }, native: {} };
}

/** @param {string} id @param {string} name @param {string} role @param {string} unit */
function number(id, name, role, unit) {
    return state(id, name, { type: 'number', role, ...(unit ? { unit } : {}) });
}

/** @param {string} id @param {string} name @param {string} role */
function flag(id, name, role) {
    return state(id, name, { type: 'boolean', role });
}

/** @param {string} id @param {string} name @param {string} [role] */
function text(id, name, role = 'text') {
    return state(id, name, { type: 'string', role });
}

/** @param {string} id @param {string} name @returns {ObjectDef} */
function channel(id, name) {
    return { _id: id, type: 'channel', common: { name }, native: {} };
}

/** @param {string} id @param {string} name @returns {ObjectDef} */
function folder(id, name) {
    return { _id: id, type: 'folder', common: { name }, native: {} };
}

/**
 * The objects a device has from the start: the device itself, and whether it answers.
 *
 * @param {string} id
 * @param {{ name: string }} settings
 * @param {'iON Circuits' | 'HANblue®'} product
 * @returns {ObjectDef[]}
 */
function deviceObjects(id, settings, product) {
    return [
        { _id: id, type: 'device', common: { name: settings.name, desc: product }, native: {} },
        flag(`${id}.reachable`, 'The last reading succeeded', 'indicator.reachable'),
    ];
}

/**
 * A channel's measurement states.
 *
 * @param {string} prefix
 */
function measurementObjects(prefix) {
    return [
        number(`${prefix}.voltage`, 'Voltage', 'value.voltage', 'V'),
        number(`${prefix}.current`, 'Current', 'value.current', 'A'),
        number(`${prefix}.power`, 'Active power (negative while exporting)', 'value.power', 'W'),
        number(`${prefix}.apparentPower`, 'Apparent power', 'value.power', 'VA'),
        number(`${prefix}.powerFactor`, 'Power factor (negative while exporting)', 'value', ''),
        number(`${prefix}.frequency`, 'Frequency', 'value.frequency', 'Hz'),
        number(`${prefix}.energyImported`, 'Energy imported', 'value.energy.consumed', 'Wh'),
        number(`${prefix}.energyExported`, 'Energy exported', 'value.energy.produced', 'Wh'),
        number(`${prefix}.voltageThd`, 'Voltage THD', 'value', '%'),
        number(`${prefix}.currentThd`, 'Current THD', 'value', '%'),
    ];
}

/**
 * A relay's objects once it has answered, apart from its groups: who it is, the totals, the folders of its channels
 * and groups, and the four channels with their measurements, whether their relay is closed and the group they are in.
 *
 * @param {string} id
 * @returns {ObjectDef[]}
 */
function relayObjects(id) {
    const objects = [
        text(`${id}.serialNumber`, 'Serial number', 'info.serial'),
        text(`${id}.firmwareVersion`, 'Firmware version (network)', 'info.firmware'),
        text(`${id}.controllerVersion`, 'Firmware version (measuring chip)', 'info.firmware'),
        flag(`${id}.stale`, 'The measurements are more than 30 s old', 'indicator.maintenance'),
        number(`${id}.power`, 'Active power, all channels', 'value.power', 'W'),
        number(`${id}.energyImported`, 'Energy imported, all channels', 'value.energy.consumed', 'Wh'),
        number(`${id}.energyExported`, 'Energy exported, all channels', 'value.energy.produced', 'Wh'),
        folder(`${id}.channels`, 'Channels: channel1 to channel4'),
        folder(`${id}.groups`, 'Relay groups: those of group1 to group4 that have channels'),
    ];
    for (const channelId of CHANNEL_IDS) {
        const prefix = `${id}.channels.${channelId}`;
        objects.push(
            channel(prefix, channelId),
            flag(`${prefix}.on`, 'The channel\'s relay is closed (switch it with its group)', 'sensor.switch'),
            text(`${prefix}.group`, 'The relay group the channel is in, such as group1'),
            ...measurementObjects(prefix),
        );
    }
    return objects;
}

/**
 * "group1: channel1, channel2, channel3", or "group2: channel4".
 *
 * @param {RelayGroup} group
 */
function groupName(group) {
    return `${group.group}: ${group.channels.join(', ')}`;
}

/**
 * The objects of a relay's groups: one channel object for each group that exists, named with its channels, with the
 * switch, the mode, what the relay reports and the release button.
 *
 * @param {string} id
 * @param {Groups} groups
 * @returns {ObjectDef[]}
 */
function groupObjects(id, groups) {
    /** @type {ObjectDef[]} */
    const objects = [];
    for (const group of Object.values(groups)) {
        const prefix = `${id}.groups.${group.group}`;
        objects.push(
            channel(prefix, groupName(group)),
            state(`${prefix}.on`, 'On: switches the group in manual override', {
                type: 'boolean', role: 'switch', write: true,
            }),
            state(`${prefix}.mode`, 'What switches the group: its schedule, ioBroker (manual override) or demand management', {
                type: 'string', role: 'level.mode', write: true, states: MODES,
            }),
            state(`${prefix}.reportedMode`, 'The mode the relay reports', {
                type: 'string', role: 'text', states: REPORTED_MODES,
            }),
            text(`${prefix}.modeCause`, 'Why demand management acted or a protection tripped'),
            flag(`${prefix}.locked`, 'Locked: a protection tripped, or it was switched on the panel', 'indicator'),
            state(`${prefix}.release`, 'Release the lock: the group goes to manual override, its relays as they are', {
                type: 'boolean', role: 'button', read: false, write: true,
            }),
        );
    }
    return objects;
}

/**
 * The value of a group's mode state for the mode the relay reports: the mode it can be given that is in force, or
 * null when none is (a locked group, the measuring chip's timetable). A schedule with a switch on top is the schedule.
 *
 * @param {string} reported
 * @returns {string | null}
 */
function selectedMode(reported) {
    if (reported === 'schedule_override') {
        return 'schedule';
    }
    return reported in MODES ? reported : null;
}

/**
 * The values of a relay's states from what it says about itself.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').RelayInfo} info
 * @returns {Values}
 */
function relayInfoValues(id, info) {
    return {
        [`${id}.serialNumber`]: info.serialNumber,
        [`${id}.firmwareVersion`]: info.firmwareVersion,
        [`${id}.controllerVersion`]: info.controllerVersion,
    };
}

/**
 * The values of a relay's group states.
 *
 * @param {string} id
 * @param {Groups} groups
 * @returns {Values}
 */
function groupValues(id, groups) {
    /** @type {Values} */
    const values = {};
    for (const group of Object.values(groups)) {
        const prefix = `${id}.groups.${group.group}`;
        Object.assign(values, {
            [`${prefix}.on`]: group.on,
            [`${prefix}.mode`]: selectedMode(group.mode),
            [`${prefix}.reportedMode`]: group.mode,
            [`${prefix}.modeCause`]: group.modeCause ?? '',
            [`${prefix}.locked`]: group.locked,
        });
    }
    return values;
}

/**
 * The values of a relay's states from a reading. A stale reading leaves the measurements, and whether each channel's
 * relay is closed, at their last values rather than take old ones for new; the groups come from other answers of the
 * relay, which aren't stale.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').RelayReading} reading
 * @returns {Values}
 */
function relayValues(id, reading) {
    /** @type {Values} */
    const values = { [`${id}.stale`]: reading.stale, ...groupValues(id, reading.groups) };
    for (const channelId of CHANNEL_IDS) {
        values[`${id}.channels.${channelId}.group`] = reading.channels[channelId].group;
    }
    if (reading.stale) {
        return values;
    }
    Object.assign(values, {
        [`${id}.power`]: reading.activePower,
        [`${id}.energyImported`]: reading.energyImported,
        [`${id}.energyExported`]: reading.energyExported,
    });
    for (const channelId of CHANNEL_IDS) {
        const ch = reading.channels[channelId];
        const prefix = `${id}.channels.${channelId}`;
        Object.assign(values, {
            [`${prefix}.on`]: ch.relayOn,
            [`${prefix}.voltage`]: ch.voltage,
            [`${prefix}.current`]: ch.current,
            [`${prefix}.power`]: ch.activePower,
            [`${prefix}.apparentPower`]: ch.apparentPower,
            [`${prefix}.powerFactor`]: ch.powerFactor,
            [`${prefix}.frequency`]: ch.frequency,
            [`${prefix}.energyImported`]: ch.energyImported,
            [`${prefix}.energyExported`]: ch.energyExported,
            [`${prefix}.voltageThd`]: percent(ch.voltageThd),
            [`${prefix}.currentThd`]: percent(ch.currentThd),
        });
    }
    return values;
}

/**
 * The group and the command of a group's writable state, from its id below the device: groups.group2.on gives
 * { group: 'group2', command: 'on' }. Undefined for any other state. A state below groups that doesn't name a group by
 * its id, such as groups.2.on, throws a GroupError that names the state to write: groups are named, never numbered.
 *
 * @param {string} rest the state's id below the device
 * @param {string} device the device's id, such as relay_192_168_1_50, for the message
 * @returns {{ group: GroupId, command: 'on' | 'mode' | 'release' } | undefined}
 */
function groupCommand(rest, device) {
    const match = /^groups\.([^.]*)\.(on|mode|release)$/.exec(rest);
    if (!match) {
        return undefined;
    }
    const [, given, command] = match;
    if (!/** @type {readonly string[]} */ (GROUP_IDS).includes(given)) {
        throw new GroupError(notAGroup(device, given, command));
    }
    return { group: /** @type {GroupId} */ (given), command: /** @type {'on' | 'mode' | 'release'} */ (command) };
}

/**
 * What to say about a group state whose id doesn't name a group: what the groups are, and the state that was meant
 * when that is clear. 2 stands for group2, and so do near misses such as group_2 (the relay's own key), Group2 and
 * group-2.
 *
 * @param {string} device
 * @param {string} given what the id has where the group belongs
 * @param {string} command
 */
function notAGroup(device, given, command) {
    const where = `${device}.groups.${given}.${command}`;
    const meant = /^(?:group)?[\s_-]?([1-4])$/i.exec(given.trim());
    const fixed = meant ? `${device}.groups.group${meant[1]}.${command}` : '';
    let hint = '';
    if (meant && /^[1-4]$/.test(given)) {
        hint = ` Groups are named, not numbered: write ${fixed}, not ${where}.`;
    } else if (meant) {
        hint = ` Did you mean ${fixed}?`;
    }
    return `There is no group ${JSON.stringify(given)} in ${where}: the groups are ${GROUP_IDS[0]} to ` +
        `${GROUP_IDS.at(-1)}.${hint}`;
}

// A HANblue's values: [state, the reading's field, name, role, unit].
const METER = [
    ['power', 'activePower', 'Active power (negative while exporting)', 'value.power', 'W'],
    ['reactivePower', 'reactivePower', 'Reactive power', 'value.power.reactive', 'var'],
    ['apparentPower', 'apparentPower', 'Apparent power', 'value.power', 'VA'],
    ['current', 'current', 'Current, all phases', 'value.current', 'A'],
    ['powerFactor', 'powerFactor', 'Power factor', 'value', ''],
    ['frequency', 'frequency', 'Frequency', 'value.frequency', 'Hz'],
    ['neutralCurrent', 'neutralCurrent', 'Neutral current', 'value.current', 'A'],
    ['energyImported', 'energyImported', 'Energy imported, all tariffs', 'value.energy.consumed', 'Wh'],
    ['energyExported', 'energyExported', 'Energy exported, all tariffs', 'value.energy.produced', 'Wh'],
    ['reactiveEnergyImported', 'reactiveEnergyImported', 'Reactive energy imported', 'value.energy.reactive', 'varh'],
    ['reactiveEnergyExported', 'reactiveEnergyExported', 'Reactive energy exported', 'value.energy.reactive', 'varh'],
    ['activeTariff', 'activeTariff', 'The tariff in force', 'value', ''],
];
const PHASE = [
    ['voltage', 'voltage', 'Voltage', 'value.voltage', 'V'],
    ['current', 'current', 'Current', 'value.current', 'A'],
    ['power', 'activePower', 'Active power (negative while exporting)', 'value.power', 'W'],
    ['powerFactor', 'powerFactor', 'Power factor', 'value', ''],
];
const TARIFF = [
    ['energyImported', 'energyImported', 'Energy imported', 'value.energy.consumed', 'Wh'],
    ['energyExported', 'energyExported', 'Energy exported', 'value.energy.produced', 'Wh'],
];

/**
 * The parts of a HANblue's reading that have a value: [the state's id, the value, its object].
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').HANblueInfo} info
 * @param {import('@ionelectricity/lan').MeterReading} reading
 * @returns {[string, number | boolean | string, ObjectDef][]}
 */
function meterParts(id, info, reading) {
    /** @type {[string, number | boolean | string, ObjectDef][]} */
    const parts = [
        [`${id}.deviceId`, info.deviceId, text(`${id}.deviceId`, 'Device ID', 'info.serial')],
        [`${id}.cloudConnected`, info.cloudConnected, flag(`${id}.cloudConnected`, 'Connected to the iON cloud',
            'indicator')],
    ];
    if (reading.supplyOn !== null) {
        parts.push([`${id}.supplyOn`, reading.supplyOn, flag(`${id}.supplyOn`, 'The meter lets power through',
            'indicator')]);
    }
    /** @type {(prefix: string, source: Record<string, any>, fields: string[][]) => void} */
    const add = (prefix, source, fields) => {
        for (const [key, field, name, role, unit] of fields) {
            if (source[field] !== null && source[field] !== undefined) {
                parts.push([`${prefix}.${key}`, source[field], number(`${prefix}.${key}`, name, role, unit)]);
            }
        }
    };
    add(id, reading, METER);
    for (const phase of reading.phases) {
        add(`${id}.L${phase.phase}`, phase, PHASE);
    }
    for (const tariff of reading.tariffs) {
        add(`${id}.tariff${tariff.tariff}`, tariff, TARIFF);
    }
    return parts;
}

/**
 * The objects for the parts of a HANblue's reading that have a value, with a channel for each phase and tariff.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').HANblueInfo} info
 * @param {import('@ionelectricity/lan').MeterReading} reading
 * @returns {ObjectDef[]}
 */
function hanblueObjects(id, info, reading) {
    return [
        ...reading.phases.map(phase => channel(`${id}.L${phase.phase}`, `L${phase.phase}`)),
        ...reading.tariffs.map(tariff => channel(`${id}.tariff${tariff.tariff}`, `Tariff ${tariff.tariff}`)),
        ...meterParts(id, info, reading).map(([, , object]) => object),
    ];
}

/**
 * The values of a HANblue's states from a reading, for the parts that have a value.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').HANblueInfo} info
 * @param {import('@ionelectricity/lan').MeterReading} reading
 * @returns {Values}
 */
function hanblueValues(id, info, reading) {
    return Object.fromEntries(meterParts(id, info, reading).map(([key, value]) => [key, value]));
}

/** @param {number} ratio such as 0.031 */
function percent(ratio) {
    return Math.round(ratio * 10000) / 100; // 3.1 %, without the float noise of ratio * 100
}

module.exports = {
    CHANNEL_IDS, GROUP_IDS, MODES, REPORTED_MODES, deviceId, deviceObjects, relayObjects, groupObjects, groupName,
    selectedMode, relayInfoValues, groupValues, relayValues, groupCommand, hanblueObjects, hanblueValues,
};
