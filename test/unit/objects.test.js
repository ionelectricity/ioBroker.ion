'use strict';

const assert = require('node:assert/strict');
const objects = require('../../lib/objects');

/** A channel's reading, with values that are easy to check. */
const channel = (number, values = {}) => ({
    channel: number, group: number, relayOn: true, voltage: 230.5, current: 4.25, activePower: 950,
    apparentPower: 980, powerFactor: 0.97, frequency: 50.012, energyImported: 125000.4, energyExported: 0,
    voltageThd: 0.031, currentThd: 0.12, ...values,
});

/** A relay group, as the package gives it. */
function group(number, channels, values = {}) {
    const mode = values.mode ?? 'schedule';
    return {
        group: number, channels, on: true, pending: null, mode, modeCause: null, modePending: null,
        locked: mode === 'fault' || mode === 'local_control',
        switchable: mode === 'manual_override' || mode === 'schedule_override', ...values,
    };
}

const relayInfo = {
    serialNumber: 'SIM00001', firmwareVersion: '2.3.0', controllerVersion: '1.4.2', interfaces: ['ethernet'],
    passcodeRequired: false, clock: null,
};

function relayReading(channels, groups, values = {}) {
    const sum = field => channels.reduce((total, c) => total + c[field], 0);
    return {
        time: new Date(0), stale: false, channels, groups, activePower: sum('activePower'),
        energyImported: sum('energyImported'), energyExported: sum('energyExported'), ...values,
    };
}

const meterReading = (values = {}) => ({
    time: null, supplyOn: true, activePower: 3010, reactivePower: -120, apparentPower: 3240, current: 14.1,
    powerFactor: 0.93, frequency: null, neutralCurrent: null, energyImported: 4339000, energyExported: 15000,
    reactiveEnergyImported: 405000, reactiveEnergyExported: 95000, activeTariff: 2,
    phases: [
        { phase: 1, voltage: 231, current: 5, activePower: 1000, powerFactor: 0.95 },
        { phase: 2, voltage: 229.5, current: null, activePower: 980, powerFactor: null },
        { phase: 3, voltage: 232.1, current: 4.5, activePower: 1030, powerFactor: 0.91 },
    ],
    tariffs: [{ tariff: 1, energyImported: 2481000, energyExported: 12000 }],
    ...values,
});

const hanblueInfo = { deviceId: 'AA:BB:CC:DD:EE:FF', cloudConnected: true, readInterval: 60 };

const ids = list => list.map(object => object._id);
const byId = list => Object.fromEntries(list.map(object => [object._id, object]));

describe('deviceId', () => {
    it('names a device after its address, and its port when the settings give one', () => {
        assert.equal(objects.deviceId('relay', { address: '192.168.1.50' }), 'relay_192_168_1_50');
        assert.equal(objects.deviceId('relay', { address: '192.168.1.50', port: 8443 }), 'relay_192_168_1_50_8443');
        assert.equal(objects.deviceId('hanblue', { address: 'meter.local' }), 'hanblue_meter_local');
    });
});

describe('relays', () => {
    const id = 'relay_192_168_1_50';

    it('has a device and a reachable state from the start', () => {
        const [device, reachable] = objects.deviceObjects(id, { name: 'Workshop' }, 'iON Smart Relay');
        assert.deepEqual(device, { _id: id, type: 'device', common: { name: 'Workshop', desc: 'iON Smart Relay' },
            native: {} });
        assert.equal(reachable.common.role, 'indicator.reachable');
    });

    it('gives each channel its measurements, its relay and its group, all read-only', () => {
        const list = objects.relayObjects(id);
        const found = byId(list);
        assert.equal(new Set(ids(list)).size, list.length, 'ids repeat');
        assert.equal(list.length, 7 + 4 * 13);
        assert.equal(found[`${id}.channel3`].common.name, 'Channel 3');
        assert.equal(found[`${id}.channel3.on`].common.role, 'sensor.switch');
        assert.equal(found[`${id}.channel3.power`].common.unit, 'W');
        assert.equal(found[`${id}.controllerVersion`].common.role, 'info.firmware');
        for (const object of list.filter(o => o.type === 'state')) {
            assert.ok(object.common.read && object.common.role && object.common.type, object._id);
            assert.equal(object.common.write, false, object._id);
        }
        // Nothing of the old variants: no three-phase switch, no neutral current, no mode per channel.
        for (const gone of ['on', 'neutralCurrent', 'channel1.mode']) {
            assert.equal(found[`${id}.${gone}`], undefined, gone);
        }
    });

    it('gives each group that exists a switch, a mode, what the relay reports and a release button', () => {
        const list = objects.groupObjects(id, [group(1, [1, 2, 3]), group(2, [4])]);
        const found = byId(list);
        assert.equal(new Set(ids(list)).size, list.length, 'ids repeat');
        assert.deepEqual(list.filter(o => o.type === 'channel').map(o => [o._id, o.common.name]), [
            [`${id}.group1`, 'Group 1: channels 1, 2, 3'],
            [`${id}.group2`, 'Group 2: channel 4'],
        ]);
        assert.deepEqual(ids(list).filter(i => i.startsWith(`${id}.group2.`)).map(i => i.slice(id.length + 8)), [
            'on', 'mode', 'reportedMode', 'modeCause', 'locked', 'release',
        ]);
        const on = found[`${id}.group1.on`].common;
        assert.deepEqual([on.type, on.role, on.read, on.write], ['boolean', 'switch', true, true]);
        const mode = found[`${id}.group1.mode`].common;
        assert.deepEqual([mode.type, mode.write], ['string', true]);
        assert.deepEqual(Object.keys(mode.states), ['schedule', 'manual_override', 'managed']);
        const reported = found[`${id}.group1.reportedMode`].common;
        assert.equal(reported.write, false);
        assert.deepEqual(Object.keys(reported.states).sort(), [
            'fault', 'local_control', 'managed', 'manual_override', 'schedule', 'schedule_override', 'timetable',
            'unknown',
        ]);
        const release = found[`${id}.group1.release`].common;
        assert.deepEqual([release.type, release.role, release.read, release.write], ['boolean', 'button', false,
            true]);
        assert.equal(found[`${id}.group1.locked`].common.write, false);
        assert.equal(found[`${id}.group3`], undefined);
    });

    it('turns a reading into state values, with distortion in percent', () => {
        const reading = relayReading(
            [channel(1), channel(2, { group: 1, activePower: -812, energyExported: 64000 }),
                channel(3, { group: 3, relayOn: false }), channel(4, { group: 3, relayOn: false })],
            [group(1, [1, 2], { mode: 'manual_override', switchable: true }),
                group(3, [3, 4], { on: false, mode: 'managed', modeCause: 'demandcontrol' })],
        );
        const values = objects.relayValues(id, reading);
        assert.equal(values[`${id}.stale`], false);
        assert.equal(values[`${id}.power`], 950 * 3 - 812);
        assert.equal(values[`${id}.channel2.power`], -812);
        assert.equal(values[`${id}.channel2.energyExported`], 64000);
        assert.equal(values[`${id}.channel2.group`], 1);
        assert.equal(values[`${id}.channel3.on`], false);
        assert.equal(values[`${id}.channel1.voltageThd`], 3.1);
        assert.equal(values[`${id}.channel1.currentThd`], 12);
        assert.deepEqual(Object.fromEntries(Object.entries(values).filter(([key]) => key.includes('.group3.'))), {
            [`${id}.group3.on`]: false,
            [`${id}.group3.mode`]: 'managed',
            [`${id}.group3.reportedMode`]: 'managed',
            [`${id}.group3.modeCause`]: 'demandcontrol',
            [`${id}.group3.locked`]: false,
        });
        assert.equal(values[`${id}.group1.mode`], 'manual_override');
        assert.equal(values[`${id}.group1.modeCause`], '');
        const known = new Set(ids([...objects.relayObjects(id), ...objects.groupObjects(id, reading.groups)]));
        assert.deepEqual(Object.keys(values).filter(key => !known.has(key)), []);
        assert.deepEqual(objects.relayInfoValues(id, relayInfo), {
            [`${id}.serialNumber`]: 'SIM00001', [`${id}.firmwareVersion`]: '2.3.0',
            [`${id}.controllerVersion`]: '1.4.2',
        });
    });

    it('sets the mode state only to a mode the relay can be given', () => {
        const cases = {
            schedule: 'schedule', schedule_override: 'schedule', manual_override: 'manual_override',
            managed: 'managed', timetable: null, local_control: null, fault: null, unknown: null,
        };
        for (const [reported, selected] of Object.entries(cases)) {
            assert.equal(objects.selectedMode(reported), selected, reported);
        }
        const values = objects.groupValues(id, [group(2, [2], { mode: 'fault', modeCause: 'overvoltage', on: false })]);
        assert.deepEqual(values, {
            [`${id}.group2.on`]: false, [`${id}.group2.mode`]: null, [`${id}.group2.reportedMode`]: 'fault',
            [`${id}.group2.modeCause`]: 'overvoltage', [`${id}.group2.locked`]: true,
        });
    });

    it('keeps the last measurements when the reading is stale, but not the groups', () => {
        const reading = relayReading([channel(1), channel(2), channel(3), channel(4)],
            [1, 2, 3, 4].map(n => group(n, [n])), { stale: true });
        const values = objects.relayValues(id, reading);
        assert.equal(values[`${id}.stale`], true);
        assert.equal(values[`${id}.group4.on`], true);
        assert.equal(values[`${id}.channel4.group`], 4);
        assert.deepEqual(Object.keys(values).filter(key => /power|voltage|energy|channel\d\.on/.test(key)), []);
    });

    it('finds the group commands among the state ids', () => {
        assert.deepEqual(objects.groupCommand('group2.on'), { group: 2, command: 'on' });
        assert.deepEqual(objects.groupCommand('group4.mode'), { group: 4, command: 'mode' });
        assert.deepEqual(objects.groupCommand('group1.release'), { group: 1, command: 'release' });
        for (const other of ['channel1.on', 'group1.reportedMode', 'group5.on', 'group1.on.x', 'reachable']) {
            assert.equal(objects.groupCommand(other), undefined, other);
        }
    });
});

describe('HANblues', () => {
    const id = 'hanblue_192_168_1_60';

    it('has states only for what the meter reports, with a channel for each phase and tariff', () => {
        const found = byId(objects.hanblueObjects(id, hanblueInfo, meterReading()));
        assert.equal(found[`${id}.frequency`], undefined); // the meter doesn't report it
        assert.equal(found[`${id}.L2.current`], undefined);
        assert.equal(found[`${id}.L2.powerFactor`], undefined);
        assert.equal(found[`${id}.L2`].type, 'channel');
        assert.equal(found[`${id}.L3.voltage`].common.unit, 'V');
        assert.equal(found[`${id}.L3.powerFactor`].common.role, 'value');
        assert.equal(found[`${id}.tariff1`].common.name, 'Tariff 1');
        assert.equal(found[`${id}.reactivePower`].common.role, 'value.power.reactive');
        assert.equal(found[`${id}.energyImported`].common.unit, 'Wh');
    });

    it('turns a reading into state values', () => {
        const values = objects.hanblueValues(id, hanblueInfo, meterReading());
        assert.equal(values[`${id}.deviceId`], 'AA:BB:CC:DD:EE:FF');
        assert.equal(values[`${id}.cloudConnected`], true);
        assert.equal(values[`${id}.supplyOn`], true);
        assert.equal(values[`${id}.power`], 3010);
        assert.equal(values[`${id}.L3.current`], 4.5);
        assert.equal(values[`${id}.L1.powerFactor`], 0.95);
        assert.equal(values[`${id}.tariff1.energyImported`], 2481000);
        assert.equal(`${id}.frequency` in values, false);
        const known = new Set(ids(objects.hanblueObjects(id, hanblueInfo, meterReading())));
        assert.deepEqual(Object.keys(values).filter(key => !known.has(key)), []);
    });
});
