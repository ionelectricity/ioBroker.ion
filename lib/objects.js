'use strict';

/*
 * The adapter's objects, and the values of their states, as pure functions of the settings and the readings.
 *
 * Each configured device is a device object named after its address, such as relay_192_168_1_50, so that its id is
 * there before the device first answers. A relay's channels are channel1 to channel4 (L1, L2, L3 and N on a three-phase
 * relay), and a HANblue's phases and tariffs are L1 to L3 and tariff1 to tariff6. A value the device doesn't report has
 * no state. While a device doesn't answer, its states keep their last values, and its reachable state says so.
 */

const CHANNELS = [1, 2, 3, 4];
const THREE_PHASE = 'three_phase';
const MODES = { manual: 'manual', timetable: 'timetable' };

/**
 * @typedef {{ _id: string, type: 'device' | 'channel' | 'state', common: Record<string, any>, native: object }} ObjectDef
 * @typedef {Record<string, number | boolean | string>} Values state ids, relative to the instance, to their values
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

/**
 * The objects a device has from the start: the device itself, and whether it answers.
 *
 * @param {string} id
 * @param {{ name: string }} settings
 * @param {'iON Smart Relay' | 'HANblue'} product
 * @returns {ObjectDef[]}
 */
function deviceObjects(id, settings, product) {
    return [
        { _id: id, type: 'device', common: { name: settings.name, desc: product }, native: {} },
        flag(`${id}.reachable`, 'The device answers', 'indicator.reachable'),
    ];
}

/**
 * A channel's measurement states, the same for a channel of a four-channel relay and a line of a three-phase relay.
 *
 * @param {string} prefix
 */
function measurementObjects(prefix) {
    return [
        number(`${prefix}.voltage`, 'Voltage', 'value.voltage', 'V'),
        number(`${prefix}.current`, 'Current', 'value.current', 'A'),
        number(`${prefix}.power`, 'Active power (negative while exporting)', 'value.power', 'W'),
        number(`${prefix}.apparentPower`, 'Apparent power', 'value.power', 'VA'),
        number(`${prefix}.powerFactor`, 'Power factor', 'value', ''),
        number(`${prefix}.frequency`, 'Frequency', 'value.frequency', 'Hz'),
        number(`${prefix}.energyImported`, 'Energy imported', 'value.energy.consumed', 'Wh'),
        number(`${prefix}.energyExported`, 'Energy exported', 'value.energy.produced', 'Wh'),
        number(`${prefix}.voltageThd`, 'Voltage THD', 'value', '%'),
        number(`${prefix}.currentThd`, 'Current THD', 'value', '%'),
    ];
}

/**
 * A relay's objects once it has said what it is. A relay with four single-phase channels switches each channel on
 * its own; a three-phase relay switches its three lines together, with the device's on state.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').RelayInfo} info
 * @returns {ObjectDef[]}
 */
function relayObjects(id, info) {
    const threePhase = info.variant === THREE_PHASE;
    const objects = [
        text(`${id}.serialNumber`, 'Serial number', 'info.serial'),
        text(`${id}.firmwareVersion`, 'Firmware version', 'info.firmware'),
        flag(`${id}.stale`, 'The measurements are more than 30 s old', 'indicator.maintenance'),
        number(`${id}.power`, 'Active power, all channels', 'value.power', 'W'),
        number(`${id}.energyImported`, 'Energy imported, all channels', 'value.energy.consumed', 'Wh'),
        number(`${id}.energyExported`, 'Energy exported, all channels', 'value.energy.produced', 'Wh'),
    ];
    if (threePhase) {
        objects.push(
            state(`${id}.on`, 'On (all three lines)', { type: 'boolean', role: 'switch', write: true }),
            number(`${id}.neutralCurrent`, 'Neutral current', 'value.current', 'A'),
        );
    }
    for (const channel of CHANNELS) {
        const prefix = `${id}.channel${channel}`;
        const name = threePhase ? ['L1', 'L2', 'L3', 'N'][channel - 1] : `Channel ${channel}`;
        objects.push(
            { _id: prefix, type: 'channel', common: { name }, native: {} },
            state(`${prefix}.on`, 'On', { type: 'boolean', role: 'switch', write: !threePhase }),
            state(`${prefix}.mode`, 'What switches it: commands (manual) or the relay\'s timetable', {
                type: 'string', role: 'level.mode', write: !threePhase, states: MODES,
            }),
            ...measurementObjects(prefix),
        );
    }
    return objects;
}

/**
 * The values of a relay's states from what it says about itself.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').RelayInfo} info
 * @returns {Values}
 */
function relayInfoValues(id, info) {
    return { [`${id}.serialNumber`]: info.serialNumber, [`${id}.firmwareVersion`]: info.firmwareVersion };
}

/**
 * The values of a relay's states from a reading. A stale reading only sets stale, so the measurements keep their
 * last values rather than take old ones for new.
 *
 * @param {string} id
 * @param {import('@ionelectricity/lan').RelayReading} reading
 * @returns {Values}
 */
function relayValues(id, reading) {
    /** @type {Values} */
    const values = { [`${id}.stale`]: reading.stale };
    if (reading.stale) {
        return values;
    }
    Object.assign(values, {
        [`${id}.power`]: reading.activePower,
        [`${id}.energyImported`]: reading.energyImported,
        [`${id}.energyExported`]: reading.energyExported,
    });
    if (reading.variant === THREE_PHASE) {
        values[`${id}.on`] = reading.channels.filter(channel => channel.channel <= 3).every(line => line.relayOn);
        if (reading.neutralCurrent !== null) {
            values[`${id}.neutralCurrent`] = reading.neutralCurrent;
        }
    }
    for (const channel of reading.channels) {
        const prefix = `${id}.channel${channel.channel}`;
        values[`${prefix}.on`] = channel.relayOn;
        if (channel.mode !== null) {
            values[`${prefix}.mode`] = channel.mode;
        }
        Object.assign(values, {
            [`${prefix}.voltage`]: channel.voltage,
            [`${prefix}.current`]: channel.current,
            [`${prefix}.power`]: channel.activePower,
            [`${prefix}.apparentPower`]: channel.apparentPower,
            [`${prefix}.powerFactor`]: channel.powerFactor,
            [`${prefix}.frequency`]: channel.frequency,
            [`${prefix}.energyImported`]: channel.energyImported,
            [`${prefix}.energyExported`]: channel.energyExported,
            [`${prefix}.voltageThd`]: percent(channel.voltageThd),
            [`${prefix}.currentThd`]: percent(channel.currentThd),
        });
    }
    return values;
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
    /** @type {ObjectDef[]} */
    const channels = [
        ...reading.phases.map(phase => ({ _id: `${id}.L${phase.phase}`, type: /** @type {const} */ ('channel'),
            common: { name: `L${phase.phase}` }, native: {} })),
        ...reading.tariffs.map(tariff => ({ _id: `${id}.tariff${tariff.tariff}`, type: /** @type {const} */
            ('channel'), common: { name: `Tariff ${tariff.tariff}` }, native: {} })),
    ];
    return [...channels, ...meterParts(id, info, reading).map(([, , object]) => object)];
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
    deviceId, deviceObjects, relayObjects, relayInfoValues, relayValues, hanblueObjects, hanblueValues,
};
