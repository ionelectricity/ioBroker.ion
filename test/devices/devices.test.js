'use strict';

/*
 * The device loops and the relay's commands against the simulated devices of ion-lan-simulator, through a stand-in
 * adapter.
 *
 * The simulator is ion-lan-simulator's simulator/ion_sim.py: ION_LAN_SIMULATOR names it, and by default it is in a
 * checkout of ion-lan-simulator next to this repository. The tests are skipped when it or python3 (PYTHON) is missing.
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const { RelayMode, RelayModeError, SmartRelay } = require('@ionelectricity/lan');
const { HanblueDevice, RelayDevice } = require('../../lib/devices');
const { deviceId } = require('../../lib/objects');

const SIMULATOR = process.env.ION_LAN_SIMULATOR ||
    path.resolve(__dirname, '../../../ion-lan-simulator/simulator/ion_sim.py');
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

const LABEL = 'iON Circuits "Workshop" at 127.0.0.1';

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
            const voltage = state('channels.channel1.voltage');
            assert.ok(voltage > 220 && voltage < 240, `${voltage}`);
            assert.ok(state('channels.channel2.power') < 0); // the simulated inverter on channel2 exports
            assert.equal(state('channels.channel3.on'), false); // channel3's relay is off
            // As the relay leaves the factory: a group per channel, channel3 in group3.
            assert.equal(state('channels.channel3.group'), 'group3');
            for (const n of [1, 2, 3, 4]) {
                const name = adapter.objects.get(`${device.id}.groups.group${n}`).common.name;
                assert.equal(name, `group${n}: channel${n}`);
                assert.equal(state(`groups.group${n}.reportedMode`), 'schedule');
                assert.equal(state(`groups.group${n}.mode`), 'schedule');
                assert.equal(state(`groups.group${n}.modeCause`), '');
                assert.equal(state(`groups.group${n}.locked`), false);
                assert.equal(adapter.objects.get(`${device.id}.groups.group${n}.release`).common.role, 'button');
            }
            assert.equal(state('groups.group1.on'), true);
            assert.equal(state('groups.group3.on'), false);
            assert.equal(adapter.states.get(`${device.id}.groups.group3.on`).ack, true);
            assert.equal(adapter.objects.get(device.id).type, 'device');
            assert.equal(adapter.objects.get(device.id).common.desc, 'iON Circuits');
            assert.equal(adapter.objects.get(`${device.id}.channels`).type, 'folder');
            assert.equal(adapter.objects.get(`${device.id}.groups`).type, 'folder');
            assert.equal(adapter.objects.get(`${device.id}.channels.channel4`).common.name, 'channel4');
            // Channels and groups are named by id, never numbered: no .1., no _1 and nothing named "Channel 1".
            const below = [...adapter.objects.keys(), ...adapter.states.keys()].map(id => id.slice(device.id.length));
            assert.deepEqual(below.filter(id => /\.\d+(\.|$)|_\d|^\.(channel|group)\d/.test(id)), []);
            const names = [...adapter.objects.values()].map(object => object.common.name);
            assert.deepEqual(names.filter(name => /(channel|group)s? \d/i.test(name)), []);
            assert.deepEqual(adapter.logs, []);
        });

        it('has objects only for the groups that exist', async () => {
            const { adapter, device, state } = await relay('--groups', '1,1,1,2');
            assert.equal(adapter.objects.get(`${device.id}.groups.group1`).common.name,
                'group1: channel1, channel2, channel3');
            assert.equal(adapter.objects.get(`${device.id}.groups.group2`).common.name, 'group2: channel4');
            assert.equal([...adapter.objects.keys()].some(id => /\.group[34]/.test(id)), false);
            assert.deepEqual([1, 2, 3, 4].map(n => state(`channels.channel${n}.group`)),
                ['group1', 'group1', 'group1', 'group2']);
        });

        it('makes and removes group objects when an installer regroups the channels', async () => {
            const { simulated, adapter, device, state } = await relay('--groups', '1,1,1,2');
            await simulated.control({ groups: [1, 2, 2, 3] }); // the simulator's own test interface numbers them
            await waitFor(() => adapter.objects.has(`${device.id}.groups.group3`));
            assert.equal(adapter.objects.get(`${device.id}.groups.group2`).common.name, 'group2: channel2, channel3');
            assert.equal(adapter.objects.get(`${device.id}.groups.group3`).common.name, 'group3: channel4');
            await waitFor(() => state('groups.group3.reportedMode') === 'schedule');
            assert.equal(state('channels.channel4.group'), 'group3');

            await simulated.control({ groups: [1, 1, 1, 1] });
            await waitFor(() => !adapter.objects.has(`${device.id}.groups.group2`));
            const left = [...adapter.objects.keys(), ...adapter.states.keys()].filter(id => /\.group[234]/.test(id));
            assert.deepEqual(left, []);
            assert.equal(adapter.objects.get(`${device.id}.groups.group1`).common.name,
                'group1: channel1, channel2, channel3, channel4');
            assert.deepEqual([1, 2, 3, 4].map(n => state(`channels.channel${n}.group`)),
                ['group1', 'group1', 'group1', 'group1']);
            assert.deepEqual(adapter.logged('info'), [
                `${LABEL}: the channels are in other groups now: group1 (channel1); group2 (channel2, channel3); ` +
                    'group3 (channel4)',
                `${LABEL}: the channels are in other groups now: group1 (channel1, channel2, channel3, channel4)`,
            ]);
            assert.deepEqual(adapter.warnings(), []);
        });

        it('removes the objects of groups that went while the adapter was stopped', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--groups', '1,1,2,2');
            const adapter = new StandInAdapter();
            const id = deviceId('relay', relaySettings(simulated.port));
            for (const object of [
                { _id: `${id}.groups.group3`, type: 'channel', common: { name: 'group3: channel3' } },
                { _id: `${id}.groups.group3.on`, type: 'state', common: { name: 'On' } },
                { _id: `${id}.channels.channel3`, type: 'channel', common: { name: 'channel3' } },
            ]) {
                adapter.objects.set(object._id, object);
            }
            adapter.states.set(`${id}.groups.group3.on`, { val: true, ack: true });
            await started(RelayDevice, relaySettings(simulated.port), { adapter });
            assert.equal(adapter.objects.has(`${id}.groups.group3`), false);
            assert.equal(adapter.objects.has(`${id}.groups.group3.on`), false);
            assert.equal(adapter.states.has(`${id}.groups.group3.on`), false);
            assert.ok(adapter.objects.has(`${id}.channels.channel3`));
            assert.ok(adapter.objects.has(`${id}.groups.group2.on`));
            assert.deepEqual(adapter.logged('info'), [
                `${LABEL}: the channels are in other groups now: ` +
                    'group1 (channel1, channel2); group2 (channel3, channel4)',
            ]);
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
            assert.equal(adapter.value(`${device.id}.groups.group1.reportedMode`), 'schedule');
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
            assert.equal(adapter.objects.get(`${device.id}.channels.channel1`), undefined); // nothing until it answers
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
            await adapter.userWrites(device, 'groups.group2.mode', 'manual_override');
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.mode`),
                { val: 'manual_override', ack: true });
            assert.equal(state('groups.group2.reportedMode'), 'manual_override');
            assert.equal(state('groups.group2.on'), false);

            await adapter.userWrites(device, 'groups.group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.on`), { val: true, ack: true });
            assert.deepEqual((await simulated.state()).on, [true, true, true, true]);
            await waitFor(() => state('channels.channel3.on') === true && state('channels.channel4.on') === true);

            await adapter.userWrites(device, 'groups.group2.on', 'off'); // what a script may write
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.on`), { val: false, ack: true });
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
                adapter.userWrites(device, 'groups.group2.mode', 'manual_override'),
                adapter.userWrites(device, 'groups.group2.on', true),
            ]);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.mode`),
                { val: 'manual_override', ack: true });
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.on`), { val: true, ack: true });
            assert.deepEqual((await simulated.state()).on, [true, true, true, true]);
            assert.deepEqual(adapter.warnings(), []);
        });

        it('refuses a group named by number or by anything but its id, and sends nothing', async () => {
            const { simulated, adapter, device, state } = await relay('--groups', '1,1,2,2');
            const groups = 'the groups are group1 to group4.';
            await adapter.userWrites(device, 'groups.2.on', true);
            const numbered = `${LABEL}: There is no group "2" in ${device.id}.groups.2.on: ${groups} Groups are ` +
                `named, not numbered: write ${device.id}.groups.group2.on, not ${device.id}.groups.2.on.`;
            assert.deepEqual(adapter.warnings(), [numbered]);
            await adapter.userWrites(device, 'groups.2.on', true); // the same again: logged at debug only
            assert.deepEqual(adapter.warnings(), [numbered]);
            assert.ok(adapter.logged('debug').includes(numbered));

            await adapter.userWrites(device, 'groups.group_2.mode', 'manual_override'); // the relay's own key
            await adapter.userWrites(device, 'groups.Group1.release', true);
            await adapter.userWrites(device, 'groups.__proto__.on', true);
            await adapter.userWrites(device, 'groups.constructor.mode', 'schedule');
            await adapter.userWrites(device, 'groups.group5.on', false);
            assert.deepEqual(adapter.warnings().slice(1), [
                `${LABEL}: There is no group "group_2" in ${device.id}.groups.group_2.mode: ${groups} Did you mean ` +
                    `${device.id}.groups.group2.mode?`,
                `${LABEL}: There is no group "Group1" in ${device.id}.groups.Group1.release: ${groups} Did you mean ` +
                    `${device.id}.groups.group1.release?`,
                `${LABEL}: There is no group "__proto__" in ${device.id}.groups.__proto__.on: ${groups}`,
                `${LABEL}: There is no group "constructor" in ${device.id}.groups.constructor.mode: ${groups}`,
                `${LABEL}: There is no group "group5" in ${device.id}.groups.group5.on: ${groups}`,
            ]);
            assert.deepEqual((await simulated.state()).commands, []);
            assert.equal(state('groups.group2.mode'), 'schedule');
            assert.deepEqual(adapter.states.get(`${device.id}.groups.2.on`), { val: true, ack: false }); // left alone
            assert.equal([...adapter.objects.keys()].some(id => /groups\.(2|group_2|Group1|group5)/.test(id)), false);
        });

        it('refuses a group that has no channels, and names the relay\'s groups', async () => {
            const { simulated, adapter, device } = await relay('--groups', '1,1,2,2');
            await adapter.userWrites(device, 'groups.group3.on', true);
            await adapter.userWrites(device, 'groups.group3.mode', 'manual_override');
            await adapter.userWrites(device, 'groups.group4.release', true);
            const why = group => `${LABEL}: ${group} has no channels, so it doesn't exist. The relay's groups: ` +
                'group1, group2.';
            assert.deepEqual(adapter.warnings(), [why('group3'), why('group3'), why('group4')]);
            assert.deepEqual((await simulated.state()).commands, []);
            assert.equal(adapter.objects.has(`${device.id}.groups.group3`), false);
        });

        it('says when a group went because the channels were regrouped since the last reading', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--groups', '1,1,2,2');
            // One reading, at the start, and no other within the test.
            const { adapter, device } = await started(RelayDevice, relaySettings(simulated.port), { interval: 60 });
            await adapter.userWrites(device, 'groups.group2.mode', 'manual_override');
            await simulated.control({ groups: [1, 1, 1, 1] });
            await adapter.userWrites(device, 'groups.group2.on', true);
            assert.deepEqual(adapter.warnings(), [`${LABEL}: group2 has no channels, so it doesn't exist. The ` +
                "relay's groups: group1. The channels were regrouped; its objects go with the next reading."]);
            assert.deepEqual((await simulated.state()).commands.map(c => c.path), ['/api/relays/modes']);
        });

        it('refuses to switch a group on its schedule, once, and puts the state back', async () => {
            const { simulated, adapter, device } = await relay();
            await adapter.userWrites(device, 'groups.group3.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group3.on`), { val: false, ack: true });
            const warning = `${LABEL}: group3 is switched by hand only in manual override, and it is in schedule. ` +
                `Set ${device.id}.groups.group3.mode to manual_override first.`;
            assert.deepEqual(adapter.warnings(), [warning]);
            await adapter.userWrites(device, 'groups.group3.on', true); // the same again: logged at debug only
            assert.deepEqual(adapter.warnings(), [warning]);
            assert.ok(adapter.logged('debug').includes(warning));
            await adapter.userWrites(device, 'groups.group3.on', 'maybe');
            assert.equal(adapter.warnings().at(-1),
                `${LABEL}: ${device.id}.groups.group3.on takes true or false, not "maybe".`);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group3.on`), { val: false, ack: true });
            assert.deepEqual((await simulated.state()).commands, []);
        });

        it('sets a group\'s mode, and refuses a mode the relay only reports', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'groups.group1.mode', 'managed');
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group1.mode`), { val: 'managed', ack: true });
            assert.equal(state('groups.group1.reportedMode'), 'managed');
            assert.equal((await simulated.state()).modes.group_1, 'managed');

            await simulated.control({ chip_mode: { 1: 'managed_demandcontrol' } });
            await waitFor(() => state('groups.group1.modeCause') === 'demandcontrol');
            assert.equal(state('groups.group1.mode'), 'managed');

            await adapter.userWrites(device, 'groups.group1.mode', 'schedule_override');
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group1.mode`), { val: 'managed', ack: true });
            assert.deepEqual(adapter.warnings(), [
                `${LABEL}: ${device.id}.groups.group1.mode takes schedule, manual_override, managed, not ` +
                    '"schedule_override".',
            ]);

            await adapter.userWrites(device, 'groups.group1.mode', 'schedule');
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group1.mode`), { val: 'schedule', ack: true });
            assert.equal((await simulated.state()).modes.group_1, 'schedule');
        });

        it('keeps a locked group locked until its release button is pressed', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'groups.group2.mode', 'manual_override');
            await simulated.control({ fault: { 2: 'overvoltage' } });
            await waitFor(() => state('groups.group2.locked') === true);
            assert.equal(state('groups.group2.reportedMode'), 'fault');
            assert.equal(state('groups.group2.modeCause'), 'overvoltage');
            assert.equal(state('groups.group2.mode'), null); // no mode it can be given is in force
            assert.equal(state('groups.group2.on'), false); // the protection opened the relays

            const locked = `${LABEL}: group2 is locked: a protection tripped (fault_overvoltage). It takes no ` +
                'command until it is released. Once the cause is dealt with, press ' +
                `${device.id}.groups.group2.release to release it.`;
            await adapter.userWrites(device, 'groups.group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.on`), { val: false, ack: true });
            await adapter.userWrites(device, 'groups.group2.mode', 'manual_override'); // would release it: refused
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.mode`), { val: null, ack: true });
            await adapter.userWrites(device, 'groups.group2.mode', 'schedule'); // the same refusal for the same state
            assert.deepEqual(adapter.warnings(), [locked, locked]); // once for each state
            assert.equal((await simulated.state()).modes.group_2, 'fault_overvoltage');

            await adapter.userWrites(device, 'groups.group2.release', true);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.release`), { val: true, ack: true });
            assert.equal(state('groups.group2.locked'), false);
            assert.equal(state('groups.group2.reportedMode'), 'manual_override');
            assert.equal(state('groups.group2.mode'), 'manual_override');
            assert.ok(adapter.logged('info').includes(
                `${LABEL}: group2 is released from fault_overvoltage, and in manual override now.`));
            await adapter.userWrites(device, 'groups.group2.on', true);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group2.on`), { val: true, ack: true });

            await adapter.userWrites(device, 'groups.group2.release', true); // nothing locked
            assert.equal(adapter.logs.at(-1)[1],
                `${LABEL}: group2 isn't locked (manual_override), so there is nothing to release.`);
            assert.equal(adapter.warnings().length, 2);
        });

        it('tells a group switched on the panel apart, and releases it', async () => {
            const { simulated, adapter, device, state } = await relay();
            await simulated.control({ local_control: { 4: true } });
            await waitFor(() => state('groups.group4.locked') === true);
            assert.equal(state('groups.group4.reportedMode'), 'local_control');
            assert.equal(state('groups.group4.on'), true);
            await adapter.userWrites(device, 'groups.group4.on', false);
            assert.deepEqual(adapter.warnings(), [`${LABEL}: group4 is locked: it was switched by hand on the ` +
                'panel (local_control). It takes no command until it is released. Press ' +
                `${device.id}.groups.group4.release ` +
                'to release it.']);
            await adapter.userWrites(device, 'groups.group4.release', true);
            assert.equal(state('groups.group4.reportedMode'), 'manual_override');
            assert.equal(state('groups.group4.on'), true); // the release leaves the relays as they are
        });

        it('leaves a state alone while its command is under way, and puts it back when the relay doesn\'t move', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'groups.group3.mode', 'manual_override');
            await simulated.control({ stuck: [3] });
            device.commandTimeout = 1.5;
            const command = adapter.userWrites(device, 'groups.group3.on', true);
            await sleep(1000); // readings every 0.2 s meanwhile, which still say off
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group3.on`), { val: true, ack: false });
            await command;
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group3.on`), { val: false, ack: true });
            assert.deepEqual(adapter.warnings(), [`${LABEL}: group3 didn't switch on within 1.5 s. The relay ` +
                'keeps the command and may still carry it out; a protection trip or a switch on the panel can keep ' +
                'relays from switching.']);
            await simulated.control({ stuck: [] });
            assert.equal(state('reachable'), true);
        });

        it('says when a switch command waited for an earlier one and wasn\'t sent', async () => {
            const { simulated, adapter, device, state } = await relay();
            await adapter.userWrites(device, 'groups.group3.mode', 'manual_override');
            await simulated.control({ stuck: [3] });
            device.commandTimeout = 1.5;
            await adapter.userWrites(device, 'groups.group3.on', true); // times out; the relay keeps it for 10 s
            await adapter.userWrites(device, 'groups.group3.on', false); // waits for that one, and gives up
            assert.deepEqual(adapter.warnings().slice(1), [`${LABEL}: group3 wasn't switched off: an earlier switch ` +
                'command was still under way after 1.5 s, so this one wasn\'t sent. Try again in a few seconds.']);
            assert.deepEqual(adapter.states.get(`${device.id}.groups.group3.on`), { val: false, ack: true });
            const switches = (await simulated.state()).commands.filter(c => c.path === '/api/relays');
            assert.deepEqual(switches.map(c => c.body), [{ desired: { group_3: true } }]);
            assert.equal(state('reachable'), true);
        });
    });

    describe('the package\'s own messages', () => {
        // The adapter rewords some of the package's messages, which name the calls a program makes, as the states a
        // user writes. These are the real messages of the package in use, so that a change in its wording shows here.
        const CODE = /setMode|RelayMode|modePending|read\(\)|switch\(|turnO(n|ff)\(/;

        it('name the mode state to write where they name setMode()', async () => {
            const { device } = await relay('--groups', '1,1,2,3');
            const one = await device.client.switch({ group1: true }).catch(error => error);
            const two = await device.client.switch({ group1: true, group3: false }).catch(error => error);
            assert.ok(one instanceof RelayModeError && two instanceof RelayModeError, `${one}; ${two}`);
            assert.match(one.message, /setMode\(RelayMode\.MANUAL_OVERRIDE, 'group1'\)/); // what is reworded
            // The relay's state after the error isn't known (it stopped answering): the package's words are kept,
            // with the state to write in place of the call.
            const words = device.why('group1', 'on', true, one, undefined, undefined);
            assert.doesNotMatch(words, CODE, words);
            assert.match(words, new RegExp(`write manual_override to ${device.id}\\.groups\\.group1\\.mode\\.$`));
            const both = device.why('group1', 'on', true, two, undefined, undefined);
            assert.doesNotMatch(both, CODE, both);
            assert.match(both, new RegExp(`write manual_override to ${device.id}\\.groups\\.group1\\.mode and ` +
                `${device.id}\\.groups\\.group3\\.mode\\.$`));
        });

        it('say to try again while a mode change is under way', async () => {
            const simulated = await simulator('relay', '--refresh', '0.2', '--apply-delay', '3');
            const { adapter, device } = await started(RelayDevice, relaySettings(simulated.port));
            // Another app changes group2's mode, which takes the relay 3 s.
            const other = new SmartRelay('127.0.0.1', { port: simulated.port, https: false, logger: null });
            const change = other.setMode(RelayMode.MANAGED, 'group2').catch(error => error);
            try {
                await waitFor(async () => (await device.client.readGroups()).group2?.modePending === 'managed');
                const error = await device.client.switch({ group2: true }).catch(caught => caught);
                assert.ok(error instanceof RelayModeError, `${error}`);
                const words = device.why('group2', 'on', true, error, undefined, undefined);
                assert.doesNotMatch(words, CODE, words);
                assert.match(words, /Try again in a few seconds\.$/);
                // Through the state, the group's state is known: the adapter's own words.
                await adapter.userWrites(device, 'groups.group2.on', true);
                assert.deepEqual(adapter.warnings(), [`${LABEL}: group2 is still changing its mode to managed, so ` +
                    'it can\'t be switched yet. Try again in a few seconds.']);
            } finally {
                await change;
                other.close();
            }
        });
    });
});
