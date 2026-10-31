'use strict';

/*
 * The device loops against the simulated devices from the ion-lan repository, through a stand-in adapter.
 *
 * The simulator is ion-lan's simulator/ion_sim.py: ION_LAN_SIMULATOR names it, and by default it is in the ion-lan
 * repository next to this one. The tests are skipped when it or python3 is missing.
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { HanblueDevice, RelayDevice } = require('../../lib/devices');
const { deviceId } = require('../../lib/objects');

const SIMULATOR = process.env.ION_LAN_SIMULATOR || path.resolve(__dirname, '../../../ion-lan/simulator/ion_sim.py');
const CAN_SIMULATE = fs.existsSync(SIMULATOR) && spawnSync('python3', ['--version']).status === 0;

/** A simulated device in a process of its own, on a free local port. */
class Simulator {
    /** @param {...string} args such as 'relay', '--refresh', '0.2' */
    static async start(...args) {
        const child = spawn('python3', [SIMULATOR, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
        const line = await new Promise((resolve, reject) => {
            const lines = readline.createInterface({ input: child.stdout });
            lines.once('line', resolve);
            child.once('error', reject);
            child.once('exit', code => reject(new Error(`the simulator stopped with code ${code}`)));
        });
        child.stdout.resume(); // anything else it prints
        return new Simulator(child, JSON.parse(line).port);
    }

    constructor(child, port) {
        this.child = child;
        this.port = port;
    }

    /** Change the simulated device, through its test interface. */
    async control(actions) {
        const answer = await fetch(`http://127.0.0.1:${this.port}/__sim/control`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(actions),
        });
        assert.equal(answer.status, 200);
    }

    stop() {
        this.child.kill();
    }
}

/** What a device needs from the adapter, keeping the objects, the states and the log in memory. */
class StandInAdapter {
    constructor() {
        this.objects = new Map();
        this.states = new Map();
        /** @type {[string, string][]} */
        this.logs = [];
        this.writes = 0;
        this.devices = [];
        this.connection = undefined;
        this.log = {
            info: text => this.logs.push(['info', text]),
            warn: text => this.logs.push(['warn', text]),
            error: text => this.logs.push(['error', text]),
        };
    }

    async setStateAsync(id, value) {
        this.states.set(id, value);
    }

    async setStateChangedAsync(id, value) {
        this.writes += 1;
        this.states.set(id, value);
    }

    async extendObjectAsync(id, object) {
        this.objects.set(id, object);
    }

    setTimeout(callback, ms) {
        return setTimeout(callback, ms);
    }

    clearTimeout(timer) {
        clearTimeout(timer);
    }

    async updateConnection() {
        this.connection = this.devices.every(device => device.reachable);
    }

    warnings() {
        return this.logs.filter(([level]) => level === 'warn').map(([, text]) => text);
    }
}

async function waitFor(condition, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (!condition()) {
        if (Date.now() > deadline) {
            throw new Error(`still not true after ${timeout} ms`);
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

/** A local port that nothing listens on. */
async function closedPort() {
    const server = net.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = /** @type {net.AddressInfo} */ (server.address());
    await new Promise(resolve => server.close(resolve));
    return port;
}

const relaySettings = (port, values = {}) => ({
    name: 'Workshop', address: '127.0.0.1', port, https: false, passcode: undefined, caCert: undefined, verify: true,
    clientCert: undefined, clientKey: undefined, ...values,
});

(CAN_SIMULATE ? describe : describe.skip)('devices, against the simulated devices', function () {
    this.timeout(30000);
    /** @type {Simulator[]} */
    let simulators = [];
    /** @type {any[]} */
    let running = [];

    /** A device with a stand-in adapter, started, for a simulated device. */
    async function started(Device, settings, interval = 0.2) {
        const adapter = new StandInAdapter();
        const device = new Device(adapter, settings, interval);
        adapter.devices.push(device);
        running.push(device);
        await device.start();
        return { adapter, device };
    }

    async function simulator(...args) {
        const started = await Simulator.start(...args);
        simulators.push(started);
        return started;
    }

    afterEach(() => {
        running.forEach(device => device.stop());
        simulators.forEach(simulated => simulated.stop());
        running = [];
        simulators = [];
    });

    it('reads a relay with four channels', async () => {
        const relay = await simulator('relay', '--refresh', '0.2');
        const { adapter, device } = await started(RelayDevice, relaySettings(relay.port));
        const id = deviceId('relay', relaySettings(relay.port));
        assert.equal(device.id, id);
        const state = name => adapter.states.get(`${id}.${name}`);
        assert.equal(state('reachable'), true);
        assert.equal(adapter.connection, true);
        assert.equal(state('serialNumber'), 'SIM00001');
        assert.ok(state('channel1.voltage') > 220 && state('channel1.voltage') < 240, `${state('channel1.voltage')}`);
        assert.ok(state('channel2.power') < 0); // the simulated inverter on channel 2 exports
        assert.equal(state('channel3.on'), false); // channel 3's relay is off
        assert.equal(state('channel1.mode'), 'timetable');
        assert.equal(adapter.objects.get(id).type, 'device');
        assert.equal(adapter.objects.get(`${id}.channel4`).common.name, 'Channel 4');
        assert.deepEqual(adapter.logs, []);
    });

    it('reads a three-phase relay, with one switch for its lines', async () => {
        const relay = await simulator('relay', '--variant', 'three_phase', '--refresh', '0.2');
        const { adapter, device } = await started(RelayDevice, relaySettings(relay.port));
        assert.equal(adapter.objects.get(`${device.id}.on`).common.write, true);
        assert.equal(adapter.objects.get(`${device.id}.channel4`).common.name, 'N');
        assert.equal(typeof adapter.states.get(`${device.id}.on`), 'boolean');
        assert.equal(typeof adapter.states.get(`${device.id}.neutralCurrent`), 'number');
    });

    it('warns once about a refused passcode, and says when the relay answers again', async () => {
        const relay = await simulator('relay', '--refresh', '0.2', '--passcode', '12345678');
        const { adapter, device } = await started(RelayDevice, relaySettings(relay.port, { passcode: '12345678' }));
        assert.equal(device.reachable, true);
        await relay.control({ passcode: '87654321' });
        await waitFor(() => adapter.states.get(`${device.id}.reachable`) === false);
        assert.equal(adapter.connection, false);
        await new Promise(resolve => setTimeout(resolve, 1000)); // a few more refused readings
        await relay.control({ passcode: '12345678' });
        await waitFor(() => adapter.states.get(`${device.id}.reachable`) === true);
        const label = `iON Smart Relay "Workshop" at 127.0.0.1`;
        assert.deepEqual(adapter.warnings(), [`${label}: The device refused the passcode.`]);
        assert.deepEqual(adapter.logs.at(-1), ['info', `${label}: answers again`]);
    });

    it('reads a HANblue, with its phases and tariffs', async () => {
        const hanblue = await simulator('hanblue', '--refresh', '1');
        const { adapter, device } = await started(HanblueDevice, { name: 'Main meter', address: '127.0.0.1',
            port: hanblue.port });
        await waitFor(() => adapter.states.get(`${device.id}.reachable`) === true);
        const state = name => adapter.states.get(`${device.id}.${name}`);
        assert.equal(state('deviceId'), 'sim-hanblue-0001');
        assert.equal(state('cloudConnected'), true);
        assert.equal(state('supplyOn'), true);
        assert.ok(state('energyImported') > 4000000); // Wh
        for (const phase of [1, 2, 3]) {
            assert.equal(typeof state(`L${phase}.voltage`), 'number', `L${phase}`);
            assert.equal(adapter.objects.get(`${device.id}.L${phase}`).type, 'channel');
        }
        assert.equal(typeof state('tariff1.energyImported'), 'number');
    });

    it('warns once about a device that nothing answers for', async () => {
        const { adapter, device } = await started(RelayDevice, relaySettings(await closedPort()));
        assert.equal(adapter.states.get(`${device.id}.reachable`), false);
        await new Promise(resolve => setTimeout(resolve, 800)); // a few more tries
        assert.equal(adapter.warnings().length, 1, adapter.warnings().join('\n'));
        assert.equal(adapter.objects.get(`${device.id}.channel1`), undefined); // no channels until it says what it is
    });

    it('stops reading when it is stopped', async () => {
        const relay = await simulator('relay', '--refresh', '0.2');
        const { adapter, device } = await started(RelayDevice, relaySettings(relay.port));
        device.stop();
        const writes = adapter.writes;
        await new Promise(resolve => setTimeout(resolve, 600));
        assert.equal(adapter.writes, writes);
    });
});
