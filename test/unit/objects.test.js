'use strict';

const assert = require('node:assert/strict');
const objects = require('../../lib/objects');

/** A channel's reading, with values that are easy to check. */
const channel = (number, values = {}) => ({
    channel: number, relayOn: true, mode: 'manual', voltage: 230.5, current: 4.25, activePower: 950,
    apparentPower: 980, powerFactor: 0.97, frequency: 50.012, energyImported: 125000.4, energyExported: 0,
    voltageThd: 0.031, currentThd: 0.12, ...values,
});

const relayInfo = (variant = 'four_single_phase') => ({
    serialNumber: 'SIM00001', variant, firmwareVersion: '1.4.2', interfaces: ['ethernet'], passcodeRequired: false,
    clock: null,
});

function relayReading(variant, channels, values = {}) {
    const counted = variant === 'three_phase' ? channels.slice(0, 3) : channels;
    const sum = field => counted.reduce((total, c) => total + c[field], 0);
    return {
        time: new Date(0), variant, stale: false, channels, activePower: sum('activePower'),
        energyImported: sum('energyImported'), energyExported: sum('energyExported'), neutralCurrent: null, ...values,
    };
}

const meterReading = (values = {}) => ({
    time: null, supplyOn: true, activePower: 3010, reactivePower: -120, apparentPower: 3240, current: 14.1,
    powerFactor: 0.93, frequency: null, neutralCurrent: null, energyImported: 4339000, energyExported: 15000,
    reactiveEnergyImported: 405000, reactiveEnergyExported: 95000, activeTariff: 2,
    phases: [
        { phase: 1, voltage: 231, current: 5, activePower: 1000 },
        { phase: 2, voltage: 229.5, current: null, activePower: 980 },
        { phase: 3, voltage: 232.1, current: 4.5, activePower: 1030 },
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

    it('gives a four-channel relay a switch and a mode for each channel', () => {
        const list = objects.relayObjects(id, relayInfo());
        const found = byId(list);
        assert.equal(new Set(ids(list)).size, list.length, 'ids repeat');
        assert.equal(list.length, 6 + 4 * 13);
        assert.equal(found[`${id}.channel3`].common.name, 'Channel 3');
        assert.equal(found[`${id}.channel3.on`].common.write, true);
        assert.equal(found[`${id}.channel3.mode`].common.write, true);
        assert.equal(found[`${id}.channel3.power`].common.unit, 'W');
        assert.equal(found[`${id}.on`], undefined);
        for (const object of list.filter(o => o.type === 'state')) {
            assert.ok(object.common.read && object.common.role && object.common.type, object._id);
        }
    });

    it('gives a three-phase relay one switch for its three lines', () => {
        const found = byId(objects.relayObjects(id, relayInfo('three_phase')));
        assert.equal(found[`${id}.on`].common.write, true);
        assert.equal(found[`${id}.channel1.on`].common.write, false);
        assert.deepEqual([1, 2, 3, 4].map(n => found[`${id}.channel${n}`].common.name), ['L1', 'L2', 'L3', 'N']);
        assert.ok(found[`${id}.neutralCurrent`]);
    });

    it('turns a reading into state values, with distortion in percent', () => {
        const reading = relayReading('four_single_phase', [
            channel(1), channel(2, { activePower: -812, energyExported: 64000, mode: null }), channel(3), channel(4),
        ]);
        const values = objects.relayValues(id, reading);
        assert.equal(values[`${id}.stale`], false);
        assert.equal(values[`${id}.power`], 950 * 3 - 812);
        assert.equal(values[`${id}.channel2.power`], -812);
        assert.equal(values[`${id}.channel2.energyExported`], 64000);
        assert.equal(values[`${id}.channel1.voltageThd`], 3.1);
        assert.equal(values[`${id}.channel1.currentThd`], 12);
        assert.equal(values[`${id}.channel1.mode`], 'manual');
        assert.equal(`${id}.channel2.mode` in values, false); // the firmware doesn't report it
        const known = new Set(ids(objects.relayObjects(id, relayInfo())));
        assert.deepEqual(Object.keys(values).filter(key => !known.has(key)), []);
        assert.deepEqual(objects.relayInfoValues(id, relayInfo()), {
            [`${id}.serialNumber`]: 'SIM00001', [`${id}.firmwareVersion`]: '1.4.2',
        });
    });

    it('keeps the last measurements when the reading is stale', () => {
        const reading = relayReading('four_single_phase', [channel(1)], { stale: true });
        assert.deepEqual(objects.relayValues(id, reading), { [`${id}.stale`]: true });
    });

    it('sets a three-phase relay\'s switch from its lines', () => {
        const lines = [channel(1), channel(2), channel(3), channel(4, { voltage: 1.2, activePower: 0 })];
        const values = objects.relayValues(id, relayReading('three_phase', lines, { neutralCurrent: 0.48 }));
        assert.equal(values[`${id}.on`], true);
        assert.equal(values[`${id}.neutralCurrent`], 0.48);
        assert.equal(values[`${id}.power`], 2850);
    });
});

describe('HANblues', () => {
    const id = 'hanblue_192_168_1_60';

    it('has states only for what the meter reports, with a channel for each phase and tariff', () => {
        const found = byId(objects.hanblueObjects(id, hanblueInfo, meterReading()));
        assert.equal(found[`${id}.frequency`], undefined); // the meter doesn't report it
        assert.equal(found[`${id}.L2.current`], undefined);
        assert.equal(found[`${id}.L2`].type, 'channel');
        assert.equal(found[`${id}.L3.voltage`].common.unit, 'V');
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
        assert.equal(values[`${id}.tariff1.energyImported`], 2481000);
        assert.equal(`${id}.frequency` in values, false);
        const known = new Set(ids(objects.hanblueObjects(id, hanblueInfo, meterReading())));
        assert.deepEqual(Object.keys(values).filter(key => !known.has(key)), []);
    });
});
