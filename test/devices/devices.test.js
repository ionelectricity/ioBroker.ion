'use strict';

/*
 * The device loops and the relay's commands against the simulated devices from the ion-lan repository, through a
 * stand-in adapter.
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
const PYTHON = process.env.PYTHON || 'python3';
const CAN_SIMULATE = fs.existsSync(SIMULATOR) && spawnSync(PYTHON, ['--version']).status === 0;

/** A simulated device in a process of its own, on a free local port. */
class Simulator {
    /** @param {...string} args such as 'relay', '--refresh', '0.2' */
    static async start(...args) {
        const child = spawn(PYTHON, [SIMULATOR, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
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

    /** What the simulated device is doing: its groups, relays, modes and the commands it got. */
    async state() {
        return (await fetch(`http://127.0.0.1:${this.port}/__sim/state`)).json();
    }

    stop() {
        this.child.kill();
    }
}

/** What a device needs from the adapter, keeping the objects, the states and the log in memory. */
class StandInAdapter {
    constructor() {
        this.namespace = 'ion.0';
        /** @type {Map<string, any>} */
        this.objects = new Map();
        /** @type {Map<string, { val: any, ack: boolean }>} */
        this.states = new Map();
        /** @type {[string, string][]} */
        this.logs = [];
        this.writes = 0;
        this.devices = [];
        this.connection = undefined;
        this.log = {
            debug: text => this.logs.push(['debug', text]),
            info: text => this.logs.push(['info', text]),
            warn: text => this.logs.push(['warn', text]),
            error: text => this.logs.push(['error', text]),
        };
    }

    async setStateAsync(id, val, ack) {
        this.writes += 1;
        this.states.set(id, { val, ack });
    }

    async setStateChangedAsync(id, val, ack) {
        const old = this.states.get(id);
        if (!old || old.val !== val || old.ack !== ack) {
            await this.setStateAsync(id, val, ack);
        }
    }

    async extendObjectAsync(id, object) {
        const old = this.objects.get(id);
        this.objects.set(id, { ...old, ...object, common: { ...old?.common, ...object.common } });
    }

    async delObjectAsync(id, options) {
        assert.deepEqual(options, { recursive: true });
        for (const map of [this.objects, this.states]) {
            for (const key of [...map.keys()].filter(key => key === id || key.startsWith(`${id}.`))) {
                map.delete(key);
            }
        }
    }

    async getChannelsOfAsync(device) {
        return [...this.objects.values()]
            .filter(object => object.type === 'channel' && object._id.startsWith(`${device}.`))
            .map(object => ({ ...object, _id: `${this.namespace}.${object._id}` }));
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

    /** A state's value. */
    value(id) {
        return this.states.get(id)?.val;
    }

    /** What a user or a script does: write a state without ack, which the adapter passes to the device. */
    async userWrites(device, rest, val) {
        this.states.set(`${device.id}.${rest}`, { val, ack: false });
        await device.command(rest, val);
    }

    logged(level) {
        return this.logs.filter(([found]) => found === level).map(([, text]) => text);
    }

    warnings() {
        return this.logged('warn');
    }
}

async function waitFor(condition, timeout = 10000) {
    const deadline = Date.now() + timeout;
    while (!(await condition())) {
        if (Date.now() > deadline) {
            throw new Error(`still not true after ${timeout} ms: ${condition}`);
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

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

const LABEL = 'iON Smart Relay "Workshop" at 127.0.0.1';

(CAN_SIMULATE ? describe : describe.skip)('devices, against the simulated devices', function () {
    this.timeout(30000);
    /** @type {Simulator[]} */
    let simulators = [];
    /** @type {any[]} */
    let running = [];

    /** A device with a stand-in adapter, started, for a simulated device. */
    async function started(Device, settings, { interval = 0.2, adapter = new StandInAdapter() } = {}) {
        const device = new Device(adapter, settings, interval);
        adapter.devices.push(device);
        running.push(device);
        await device.start();
        return { adapter, device };
    }

    async function simulator(...args) {
        const simulated = await Simulator.start(...args);
        simulators.push(simulated);
        return simulated;
    }

    /** A simulated relay with quick relays, and a device reading it. */
    async function relay(...args) {
        const simulated = await simulator('relay', '--refresh', '0.2', '--apply-delay', '0.2', ...args);
        const { adapter, device } = await started(RelayDevice, relaySettings(simulated.port));
        const state = name => adapter.value(`${device.id}.${name}`);
        return { simulated, adapter, device, state };
    }

    afterEach(() => {
        running.forEach(device => device.stop());
        simulators.forEach(simulated => simulated.stop());
        running = [];
        simulators = [];
    });

    describe('reading', () => {
        it('reads a relay: the channels\' measurements and each group\'s state', async () => {
            const { simulated, adapter, device, state } = await relay();
            assert.equal(device.id, deviceId('relay', relaySettings(simulated.port)));
            assert.equal(state('reachable'), true);
            assert.equal(adapter.connection, true);
            assert.equal(state('serialNumber'), 'SIM00001');
            assert.equal(state('firmwareVersion'), '2.3.0');
            assert.equal(state('controllerVersion'), '1.4.2');
            assert.ok(state('channel1.voltage') > 220 && state('channel1.voltage') < 240, `${state('channel1.voltage')}`);
            assert.ok(state('channel2.power') < 0); // the simulated inverter on channel 2 exports
            assert.equal(state('channel3.on'), false); // channel 3's relay is off
            assert.equal(state('channel3.group'), 3); // as the relay leaves the factory: a group per channel
            for (const n of [1, 2, 3, 4]) {
                assert.equal(adapter.objects.get(`${device.id}.group${n}`).common.name, `Group ${n}: channel ${n}`);
                assert.equal(state(`group${n}.reportedMode`), 'schedule');
                assert.equal(state(`group${n}.mode`), 'schedule');
                assert.equal(state(`group${n}.modeCause`), '');
                assert.equal(state(`group${n}.locked`), false);
                assert.equal(adapter.objects.get(`${device.id}.group${n}.release`).common.role, 'button');
            }
            assert.equal(state('group1.on'), true);
            assert.equal(state('group3.on'), false);
            assert.equal(adapter.states.get(`${device.id}.group3.on`).ack, true);
            assert.equal(adapter.objects.get(device.id).type, 'device');
            assert.equal(adapter.objects.get(`${device.id}.channel4`).common.name, 'Channel 4');
            assert.deepEqual(adapter.logs, []);
        });

        it('has objects only for the groups that exist', async () => {
            const { adapter, device, state } = await relay('--groups', '1,1,1,2');
            assert.equal(adapter.objects.get(`${device.id}.group1`).common.name, 'Group 1: channels 1, 2, 3');
            assert.equal(adapter.objects.get(`${device.id}.group2`).common.name, 'Group 2: channel 4');
            assert.equal([...adapter.objects.keys()].some(id => /\.group[34]/.test(id)), false);
            assert.deepEqual([1, 2, 3, 4].map(n => state(`channel${n}.group`)), [1, 1, 1, 2]);
        });

        it('makes and removes group objects when an installer regroups the channels', async () => {
            const { simulated, adapter, device, state } = await relay('--groups', '1,1,1,2');
            await simulated.control({ groups: [1, 2, 2, 3] });
            await waitFor(() => adapter.objects.has(`${device.id}.group3`));
            assert.equal(adapter.objects.get(`${device.id}.group2`).common.name, 'Group 2: channels 2, 3');
            assert.equal(adapter.objects.get(`${device.id}.group3`).common.name, 'Group 3: channel 4');
            await waitFor(() => state('group3.reportedMode') === 'schedule');
            assert.equal(state('channel4.group'), 3);

            await simulated.control({ groups: [1, 1, 1, 1] });
            await waitFor(() => !adapter.objects.has(`${device.id}.group2`));
            const left = [...adapter.objects.keys(), ...adapter.states.keys()].filter(id => /\.group[234]/.test(id));
            assert.deepEqual(left, []);
            assert.equal(adapter.objects.get(`${device.id}.group1`).common.name, 'Group 1: channels 1, 2, 3, 4');
            assert.deepEqual(adapter.logged('info'), [
                `${LABEL}: the channels are in other groups now: Group 1 channel 1; Group 2 channels 2, 3; ` +
                    'Group 3 channel 4',
                `${LABEL}: the channels are in other groups now: Group 1 channels 1, 2, 3, 4`,
            ]);
            assert.deepEqual(adapter.warnings(), []);
        });

        it('removes the objects of groups that went while the adapter was stopped', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--groups', '1,1,2,2');
            const adapter = new StandInAdapter();
            const id = deviceId('relay', relaySettings(simulated.port));
            for (const object of [
                { _id: `${id}.group3`, type: 'channel', common: { name: 'Group 3: channel 3' } },
                { _id: `${id}.group3.on`, type: 'state', common: { name: 'On' } },
                { _id: `${id}.channel3`, type: 'channel', common: { name: 'Channel 3' } },
            ]) {
                adapter.objects.set(object._id, object);
            }
            adapter.states.set(`${id}.group3.on`, { val: true, ack: true });
            await started(RelayDevice, relaySettings(simulated.port), { adapter });
            assert.equal(adapter.objects.has(`${id}.group3`), false);
            assert.equal(adapter.objects.has(`${id}.group3.on`), false);
            assert.equal(adapter.states.has(`${id}.group3.on`), false);
            assert.ok(adapter.objects.has(`${id}.channel3`));
            assert.ok(adapter.objects.has(`${id}.group2.on`));
        });

        it('warns once about a refused passcode, and says when the relay answers again', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--passcode', '12345678');
            const { adapter, device } = await started(RelayDevice,
                relaySettings(simulated.port, { passcode: '12345678' }));
            assert.equal(device.reachable, true);
            await simulated.control({ passcode: '87654321' });
            await waitFor(() => adapter.value(`${device.id}.reachable`) === false);
            assert.equal(adapter.connection, false);
            await sleep(1000); // a few more refused readings
            await simulated.control({ passcode: '12345678' });
            await waitFor(() => adapter.value(`${device.id}.reachable`) === true);
            assert.deepEqual(adapter.warnings(), [`${LABEL}: The device refused the passcode.`]);
            assert.deepEqual(adapter.logs.at(-1), ['info', `${LABEL}: answers again`]);
        });

        it('warns once while the relay is still starting', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--not-ready', '5');
            const { adapter, device } = await started(RelayDevice, relaySettings(simulated.port));
            assert.equal(adapter.value(`${device.id}.reachable`), false); // the package asked a few times first
            await waitFor(() => adapter.value(`${device.id}.reachable`) === true);
            assert.equal(adapter.warnings().length, 1, adapter.warnings().join('\n'));
            assert.match(adapter.warnings()[0], /still starting/);
            assert.equal(adapter.value(`${device.id}.group1.reportedMode`), 'schedule');
        });

        it('reads a HANblue, with its phases and tariffs', async () => {
            const hanblue = await simulator('hanblue', '--refresh', '1');
            const { adapter, device } = await started(HanblueDevice, { name: 'Main meter', address: '127.0.0.1',
                port: hanblue.port });
            await waitFor(() => adapter.value(`${device.id}.reachable`) === true);
            const state = name => adapter.value(`${device.id}.${name}`);
            assert.equal(state('deviceId'), 'sim-hanblue-0001');
            assert.equal(state('cloudConnected'), true);
            assert.equal(state('supplyOn'), true);
            assert.ok(state('energyImported') > 4000000); // Wh
            for (const phase of [1, 2, 3]) {
                assert.equal(typeof state(`L${phase}.voltage`), 'number', `L${phase}`);
                assert.equal(typeof state(`L${phase}.powerFactor`), 'number', `L${phase}`);
                assert.equal(adapter.objects.get(`${device.id}.L${phase}`).type, 'channel');
            }
            assert.equal(typeof state('tariff1.energyImported'), 'number');
        });

        it('warns once about a device that nothing answers for', async () => {
            const { adapter, device } = await started(RelayDevice, relaySettings(await closedPort()));
            assert.equal(adapter.value(`${device.id}.reachable`), false);
            await sleep(800); // a few more tries
            assert.equal(adapter.warnings().length, 1, adapter.warnings().join('\n'));
            assert.equal(adapter.objects.get(`${device.id}.channel1`), undefined); // no channels until it answers
        });

        it('stops reading when it is stopped', async () => {
            const { adapter, device } = await relay();
            device.stop();
            const writes = adapter.writes;
            await sleep(600);
            assert.equal(adapter.writes, writes);
        });
    });

    describe('commands', () => {
        it('switches a group in manual override, and acknowledges once the relay reports it', async () => {
            const { simulated, adapter, device, state } = await relay('--groups', '1,1,2,2');
            await adapter.userWrites(device, 'group2.mode', 'manual_override');
            assert.deepEqual(adapter.states.get(`${device.id}.group2.mode`), { val: 'manual_override', ack: true });
            assert.equal(state('group2.reportedMode'), 'manual_override');
            assert.equal(state('group2.on'), false);

            await adapter.userWrites(device, 'group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.group2.on`), { val: true, ack: true });
            assert.deepEqual((await simulated.state()).on, [true, true, true, true]);
            await waitFor(() => state('channel3.on') === true && state('channel4.on') === true);

            await adapter.userWrites(device, 'group2.on', 'off'); // what a script may write
            assert.deepEqual(adapter.states.get(`${device.id}.group2.on`), { val: false, ack: true });
            assert.deepEqual((await simulated.state()).on, [true, true, false, false]);
            const commands = (await simulated.state()).commands.map(c => `${c.method} ${c.path} ${JSON.stringify(c.body)}`);
            assert.deepEqual(commands, [
                'PATCH /api/relays/modes {"group_2":"manual_override"}',
                'PATCH /api/relays {"desired":{"group_2":true}}',
                'PATCH /api/relays {"desired":{"group_2":false}}',
            ]);
            assert.deepEqual(adapter.warnings(), []);
        });

        it('runs commands one after the other, in the order they come', async () => {
            const { simulated, adapter, device } = await relay('--groups', '1,1,2,2');
            // A script that sets the mode and switches the group without waiting in between.
            await Promise.all([
                adapter.userWrites(device, 'group2.mode', 'manual_override'),
                adapter.userWrites(device, 'group2.on', true),
            ]);
            assert.deepEqual(adapter.states.get(`${device.id}.group2.mode`), { val: 'manual_override', ack: true });
            assert.deepEqual(adapter.states.get(`${device.id}.group2.on`), { val: true, ack: true });
            assert.deepEqual((await simulated.state()).on, [true, true, true, true]);
            assert.deepEqual(adapter.warnings(), []);
        });

        it('refuses to switch a group on its schedule, once, and puts the state back', async () => {
            const { simulated, adapter, device } = await relay();
            await adapter.userWrites(device, 'group3.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.group3.on`), { val: false, ack: true });
            const warning = `${LABEL}: Group 3 is switched by hand only in manual override, and it is in schedule. ` +
                `Set ${device.id}.group3.mode to manual_override first.`;
            assert.deepEqual(adapter.warnings(), [warning]);
            await adapter.userWrites(device, 'group3.on', true); // the same again: logged at debug only
            assert.deepEqual(adapter.warnings(), [warning]);
            assert.ok(adapter.logged('debug').includes(warning));
            await adapter.userWrites(device, 'group3.on', 'maybe');
            assert.equal(adapter.warnings().at(-1), `${LABEL}: ${device.id}.group3.on takes true or false, not "maybe".`);
            assert.deepEqual(adapter.states.get(`${device.id}.group3.on`), { val: false, ack: true });
            assert.deepEqual((await simulated.state()).commands, []);
        });

        it('sets a group\'s mode, and refuses a mode the relay only reports', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'group1.mode', 'managed');
            assert.deepEqual(adapter.states.get(`${device.id}.group1.mode`), { val: 'managed', ack: true });
            assert.equal(state('group1.reportedMode'), 'managed');
            assert.equal((await simulated.state()).modes.group_1, 'managed');

            await simulated.control({ chip_mode: { 1: 'managed_demandcontrol' } });
            await waitFor(() => state('group1.modeCause') === 'demandcontrol');
            assert.equal(state('group1.mode'), 'managed');

            await adapter.userWrites(device, 'group1.mode', 'schedule_override');
            assert.deepEqual(adapter.states.get(`${device.id}.group1.mode`), { val: 'managed', ack: true });
            assert.deepEqual(adapter.warnings(), [
                `${LABEL}: ${device.id}.group1.mode takes schedule, manual_override, managed, not "schedule_override".`,
            ]);

            await adapter.userWrites(device, 'group1.mode', 'schedule');
            assert.deepEqual(adapter.states.get(`${device.id}.group1.mode`), { val: 'schedule', ack: true });
            assert.equal((await simulated.state()).modes.group_1, 'schedule');
        });

        it('keeps a locked group locked until its release button is pressed', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'group2.mode', 'manual_override');
            await simulated.control({ fault: { 2: 'overvoltage' } });
            await waitFor(() => state('group2.locked') === true);
            assert.equal(state('group2.reportedMode'), 'fault');
            assert.equal(state('group2.modeCause'), 'overvoltage');
            assert.equal(state('group2.mode'), null); // no mode it can be given is in force
            assert.equal(state('group2.on'), false); // the protection opened the relays

            const locked = `${LABEL}: Group 2 is locked: a protection tripped (fault_overvoltage). It takes no ` +
                `command until it is released. Once the cause is dealt with, press ${device.id}.group2.release to ` +
                'release it.';
            await adapter.userWrites(device, 'group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.group2.on`), { val: false, ack: true });
            await adapter.userWrites(device, 'group2.mode', 'manual_override'); // would release it: refused
            assert.deepEqual(adapter.states.get(`${device.id}.group2.mode`), { val: null, ack: true });
            await adapter.userWrites(device, 'group2.mode', 'schedule'); // the same refusal for the same state
            assert.deepEqual(adapter.warnings(), [locked, locked]); // once for each state
            assert.equal((await simulated.state()).modes.group_2, 'fault_overvoltage');

            await adapter.userWrites(device, 'group2.release', true);
            assert.deepEqual(adapter.states.get(`${device.id}.group2.release`), { val: true, ack: true });
            assert.equal(state('group2.locked'), false);
            assert.equal(state('group2.reportedMode'), 'manual_override');
            assert.equal(state('group2.mode'), 'manual_override');
            assert.ok(adapter.logged('info').includes(
                `${LABEL}: group 2 is released from fault_overvoltage, and in manual override now.`));
            await adapter.userWrites(device, 'group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.group2.on`), { val: true, ack: true });

            await adapter.userWrites(device, 'group2.release', true); // nothing locked
            assert.equal(adapter.logs.at(-1)[1],
                `${LABEL}: group 2 isn't locked (manual_override), so there is nothing to release.`);
            assert.equal(adapter.warnings().length, 2);
        });

        it('tells a group switched on the panel apart, and releases it', async () => {
            const { simulated, adapter, device, state } = await relay();
            await simulated.control({ local_control: { 4: true } });
            await waitFor(() => state('group4.locked') === true);
            assert.equal(state('group4.reportedMode'), 'local_control');
            assert.equal(state('group4.on'), true);
            await adapter.userWrites(device, 'group4.on', false);
            assert.deepEqual(adapter.warnings(), [`${LABEL}: Group 4 is locked: it was switched by hand on the ` +
                `panel (local_control). It takes no command until it is released. Press ${device.id}.group4.release ` +
                'to release it.']);
            await adapter.userWrites(device, 'group4.release', true);
            assert.equal(state('group4.reportedMode'), 'manual_override');
            assert.equal(state('group4.on'), true); // the release leaves the relays as they are
        });

        it('leaves a state alone while its command is under way, and puts it back when the relay doesn\'t move', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'group3.mode', 'manual_override');
            await simulated.control({ stuck: [3] });
            device.commandTimeout = 1.5;
            const command = adapter.userWrites(device, 'group3.on', true);
            await sleep(1000); // readings every 0.2 s meanwhile, which still say off
            assert.deepEqual(adapter.states.get(`${device.id}.group3.on`), { val: true, ack: false });
            await command;
            assert.deepEqual(adapter.states.get(`${device.id}.group3.on`), { val: false, ack: true });
            assert.deepEqual(adapter.warnings(), [`${LABEL}: Group 3 didn't switch on within 1.5 s. The relay ` +
                'keeps the command and may still carry it out; a protection trip or a switch on the panel can keep ' +
                'relays from switching.']);
            await simulated.control({ stuck: [] });
            assert.equal(state('reachable'), true);
        });
    });
});
