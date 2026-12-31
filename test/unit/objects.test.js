'use strict';

const assert = require('node:assert/strict');
const { GroupError } = require('@ionelectricity/lan');
const objects = require('../../lib/objects');

/** A channel's reading, as the package gives it, with values that are easy to check: channel('channel2'). */
const channel = (id, values = {}) => ({
    channel: id, group: id.replace('channel', 'group'), relayOn: true, voltage: 230.5, current: 4.25, activePower: 950,
    apparentPower: 980, powerFactor: 0.97, frequency: 50.012, energyImported: 125000.4, energyExported: 0,
    voltageThd: 0.031, currentThd: 0.12, ...values,
});

/** A relay group, as the package gives it: group('group1', ['channel1', 'channel2']). */
function group(id, channels, values = {}) {
    const mode = values.mode ?? 'schedule';
    return {
        group: id, channels, on: true, pending: null, mode, modeCause: null, modePending: null,
        locked: mode === 'fault' || mode === 'local_control',
        switchable: mode === 'manual_override' || mode === 'schedule_override', ...values,
    };
}

/** Channels or groups keyed by id, in id order, as the package gives them in a reading. */
const byKey = (list, key) => Object.freeze(Object.fromEntries(list.map(item => [item[key], item])));
const groupsOf = (...list) => byKey(list, 'group');

const relayInfo = {
    serialNumber: 'SIM00001', firmwareVersion: '2.3.0', controllerVersion: '1.4.2', interfaces: ['ethernet'],
    passcodeRequired: false, clock: null,
};

/** A relay reading from a list of the four channels and the groups that exist. */
function relayReading(channels, groups, values = {}) {
    const sum = field => channels.reduce((total, c) => total + c[field], 0);
    return {
        time: new Date(0), stale: false, channels: byKey(channels, 'channel'), groups: groupsOf(...groups),
        activePower: sum('activePower'), energyImported: sum('energyImported'), energyExported: sum('energyExported'),
        ...values,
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
        const [device, reachable] = objects.deviceObjects(id, { name: 'Workshop' }, 'iON Circuits');
        assert.deepEqual(device, { _id: id, type: 'device', common: { name: 'Workshop', desc: 'iON Circuits' },
            native: {} });
        assert.equal(reachable.common.role, 'indicator.reachable');
    });

    it('gives each channel, by id, its measurements, its relay and its group, all read-only', () => {
        const list = objects.relayObjects(id);
        const found = byId(list);
        assert.equal(new Set(ids(list)).size, list.length, 'ids repeat');
        assert.equal(list.length, 7 + 2 + 4 * 13);
        assert.deepEqual([found[`${id}.channels`].type, found[`${id}.groups`].type], ['folder', 'folder']);
        assert.deepEqual(list.filter(o => o.type === 'channel').map(o => [o._id, o.common.name]),
            ['channel1', 'channel2', 'channel3', 'channel4'].map(c => [`${id}.channels.${c}`, c]));
        assert.equal(found[`${id}.channels.channel3.on`].common.role, 'sensor.switch');
        assert.equal(found[`${id}.channels.channel3.power`].common.unit, 'W');
        const inGroup = found[`${id}.channels.channel3.group`].common;
        assert.deepEqual([inGroup.type, inGroup.role, inGroup.write], ['string', 'text', false]);
        assert.equal(found[`${id}.controllerVersion`].common.role, 'info.firmware');
        for (const object of list.filter(o => o.type === 'state')) {
            assert.ok(object.common.read && object.common.role && object.common.type, object._id);
            assert.equal(object.common.write, false, object._id);
        }
        // Channels are named, never numbered (ion-lan#7): no channels.1, no channel_1, and no channel1 next to the
        // device's own states, as in version 0.1.
        assert.deepEqual(ids(list).filter(i => /\.\d+(\.|$)|_\d|^\.channel\d/.test(i.slice(id.length))), []);
        // Nothing of the old variants: no three-phase switch, no neutral current, no mode per channel.
        for (const gone of ['on', 'neutralCurrent', 'channels.channel1.mode']) {
            assert.equal(found[`${id}.${gone}`], undefined, gone);
        }
    });

    it('gives each group that exists, by id, a switch, a mode, what the relay reports and a release button', () => {
        const list = objects.groupObjects(id, groupsOf(group('group1', ['channel1', 'channel2', 'channel3']),
            group('group2', ['channel4'])));
        const found = byId(list);
        assert.equal(new Set(ids(list)).size, list.length, 'ids repeat');
        assert.deepEqual(list.filter(o => o.type === 'channel').map(o => [o._id, o.common.name]), [
            [`${id}.groups.group1`, 'group1: channel1, channel2, channel3'],
            [`${id}.groups.group2`, 'group2: channel4'],
        ]);
        const prefix = `${id}.groups.group2.`;
        assert.deepEqual(ids(list).filter(i => i.startsWith(prefix)).map(i => i.slice(prefix.length)), [
            'on', 'mode', 'reportedMode', 'modeCause', 'locked', 'release',
        ]);
        const on = found[`${id}.groups.group1.on`].common;
        assert.deepEqual([on.type, on.role, on.read, on.write], ['boolean', 'switch', true, true]);
        const mode = found[`${id}.groups.group1.mode`].common;
        assert.deepEqual([mode.type, mode.write], ['string', true]);
        assert.deepEqual(Object.keys(mode.states), ['schedule', 'manual_override', 'managed']);
        const reported = found[`${id}.groups.group1.reportedMode`].common;
        assert.equal(reported.write, false);
        assert.deepEqual(Object.keys(reported.states).sort(), [
            'fault', 'local_control', 'managed', 'manual_override', 'schedule', 'schedule_override', 'timetable',
            'unknown',
        ]);
        const release = found[`${id}.groups.group1.release`].common;
        assert.deepEqual([release.type, release.role, release.read, release.write], ['boolean', 'button', false,
            true]);
        assert.equal(found[`${id}.groups.group1.locked`].common.write, false);
        assert.equal(found[`${id}.groups.group3`], undefined);
        assert.deepEqual(objects.groupObjects(id, {}), []);
    });

    it('turns a reading into state values, with distortion in percent', () => {
        const reading = relayReading(
            [channel('channel1'), channel('channel2', { group: 'group1', activePower: -812, energyExported: 64000 }),
                channel('channel3', { relayOn: false }), channel('channel4', { group: 'group3', relayOn: false })],
            [group('group1', ['channel1', 'channel2'], { mode: 'manual_override', switchable: true }),
                group('group3', ['channel3', 'channel4'], { on: false, mode: 'managed', modeCause: 'demandcontrol' })],
        );
        const values = objects.relayValues(id, reading);
        assert.equal(values[`${id}.stale`], false);
        assert.equal(values[`${id}.power`], 950 * 3 - 812);
        assert.equal(values[`${id}.channels.channel2.power`], -812);
        assert.equal(values[`${id}.channels.channel2.energyExported`], 64000);
        assert.equal(values[`${id}.channels.channel2.group`], 'group1');
        assert.equal(values[`${id}.channels.channel4.group`], 'group3');
        assert.equal(values[`${id}.channels.channel3.on`], false);
        assert.equal(values[`${id}.channels.channel1.voltageThd`], 3.1);
        assert.equal(values[`${id}.channels.channel1.currentThd`], 12);
        assert.deepEqual(Object.fromEntries(Object.entries(values).filter(([key]) => key.includes('.group3.'))), {
            [`${id}.groups.group3.on`]: false,
            [`${id}.groups.group3.mode`]: 'managed',
            [`${id}.groups.group3.reportedMode`]: 'managed',
            [`${id}.groups.group3.modeCause`]: 'demandcontrol',
            [`${id}.groups.group3.locked`]: false,
        });
        assert.equal(values[`${id}.groups.group1.mode`], 'manual_override');
        assert.equal(values[`${id}.groups.group1.modeCause`], '');
        assert.equal(Object.keys(values).some(key => key.includes('group2')), false);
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
        const values = objects.groupValues(id, groupsOf(group('group2', ['channel2'], {
            mode: 'fault', modeCause: 'overvoltage', on: false,
        })));
        assert.deepEqual(values, {
            [`${id}.groups.group2.on`]: false, [`${id}.groups.group2.mode`]: null,
            [`${id}.groups.group2.reportedMode`]: 'fault', [`${id}.groups.group2.modeCause`]: 'overvoltage',
            [`${id}.groups.group2.locked`]: true,
        });
    });

    it('keeps the last measurements when the reading is stale, but not the groups', () => {
        const channels = ['channel1', 'channel2', 'channel3', 'channel4'];
        const reading = relayReading(channels.map(c => channel(c)),
            channels.map(c => group(c.replace('channel', 'group'), [c])), { stale: true });
        const values = objects.relayValues(id, reading);
        assert.equal(values[`${id}.stale`], true);
        assert.equal(values[`${id}.groups.group4.on`], true);
        assert.equal(values[`${id}.channels.channel4.group`], 'group4');
        assert.deepEqual(Object.keys(values).filter(key => /power|voltage|energy|channel\d\.on/.test(key)), []);
    });

    it('finds the group commands among the state ids', () => {
        assert.deepEqual(objects.groupCommand('groups.group2.on', id), { group: 'group2', command: 'on' });
        assert.deepEqual(objects.groupCommand('groups.group4.mode', id), { group: 'group4', command: 'mode' });
        assert.deepEqual(objects.groupCommand('groups.group1.release', id), { group: 'group1', command: 'release' });
        for (const other of ['channels.channel1.on', 'groups.group1.reportedMode', 'groups.group1.on.x', 'reachable',
            'groups.on', 'group1.on', 'x.groups.group1.on']) {
            assert.equal(objects.groupCommand(other, id), undefined, other);
        }
    });

    it('refuses a group state named by number, and names the state to write', () => {
        const refusal = rest => {
            try {
                objects.groupCommand(rest, id);
            } catch (error) {
                assert.ok(error instanceof GroupError, `${error}`);
                return error.message;
            }
            return assert.fail(`${rest} was taken`);
        };
        const ids = 'the groups are group1 to group4.';
        assert.equal(refusal('groups.2.on'), `There is no group "2" in ${id}.groups.2.on: ${ids} Groups are ` +
            `named, not numbered: write ${id}.groups.group2.on, not ${id}.groups.2.on.`);
        assert.equal(refusal('groups.4.release'), `There is no group "4" in ${id}.groups.4.release: ${ids} Groups ` +
            `are named, not numbered: write ${id}.groups.group4.release, not ${id}.groups.4.release.`);
        // Near misses: the relay's own key, another case, a separator.
        for (const [given, meant] of [['group_2', 'group2'], ['Group2', 'group2'], ['GROUP3', 'group3'],
            ['group-1', 'group1'], ['group 4', 'group4'], [' 2', 'group2']]) {
            assert.equal(refusal(`groups.${given}.mode`), `There is no group "${given}" in ${id}.groups.${given}.mode: ` +
                `${ids} Did you mean ${id}.groups.${meant}.mode?`);
        }
        // Neither an id nor close to one; prototype keys are names like any other.
        for (const given of ['5', '0', '02', 'group5', 'group0', 'channel2', '', '__proto__', 'constructor',
            'hasOwnProperty', 'toString', 'g2']) {
            assert.equal(refusal(`groups.${given}.on`), `There is no group ${JSON.stringify(given)} in ` +
                `${id}.groups.${given}.on: ${ids}`);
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
