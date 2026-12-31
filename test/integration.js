'use strict';

/*
 * The adapter in a real js-controller (installed from npm by @iobroker/testing), against the simulated devices of
 * ion-lan-simulator.
 *
 * @iobroker/testing packs the adapter with npm pack and installs it into a test directory under the system's
 * temporary folder (TMPDIR), like ioBroker installs an adapter. @ionelectricity/lan isn't on npm yet, so the package
 * bundles it (bundleDependencies): npm pack takes it from node_modules, where it has to be installed first. The
 * simulator is ion-lan-simulator's simulator/ion_sim.py (ION_LAN_SIMULATOR, or a checkout of ion-lan-simulator next to
 * this repository), run with python3 (PYTHON). The tests with the simulated devices are skipped when it or python3 is
 * missing.
 */

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { tests } = require('@iobroker/testing');

const SIMULATOR = process.env.ION_LAN_SIMULATOR ||
    path.resolve(__dirname, '../../ion-lan-simulator/simulator/ion_sim.py');
const PYTHON = process.env.PYTHON || 'python3';
const CAN_SIMULATE = fs.existsSync(SIMULATOR) && spawnSync(PYTHON, ['--version']).status === 0;

/** A simulated device in a process of its own, on a free local port: { port, child, control(), state() }. */
async function simulate(...args) {
    const child = spawn(PYTHON, [SIMULATOR, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
    const line = await new Promise((resolve, reject) => {
        readline.createInterface({ input: child.stdout }).once('line', resolve);
        child.once('error', reject);
        child.once('exit', code => reject(new Error(`the simulator stopped with code ${code}`)));
    });
    child.stdout.resume();
    const { port } = JSON.parse(line);
    const url = `http://127.0.0.1:${port}/__sim`;
    return {
        port,
        child,
        control: async actions => {
            const answer = await fetch(`${url}/control`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(actions),
            });
            assert.equal(answer.status, 200);
        },
        state: async () => (await fetch(`${url}/state`)).json(),
    };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

tests.integration(path.join(__dirname, '..'), {
    controllerVersion: 'latest',
    defineAdditionalTests({ suite }) {
        (CAN_SIMULATE ? suite : suite.skip)('An iON Circuits relay and a HANblue®, simulated', getHarness => {
            let harness;
            let relay;
            let hanblue;
            let relayId;
            let hanblueId;

            const getState = async id => harness.states.getState(id);
            const getObject = async id => harness.objects.getObject(id);

            /** Wait until a state passes the check; its last value is in the error otherwise. */
            async function waitForState(id, check, timeout = 20000) {
                const deadline = Date.now() + timeout;
                for (;;) {
                    const state = await getState(id);
                    if (state && check(state)) {
                        return state;
                    }
                    if (Date.now() > deadline) {
                        throw new Error(`${id} is still ${JSON.stringify(state)} after ${timeout} ms`);
                    }
                    await sleep(100);
                }
            }

            /** What a user or a script does: write a state without ack. */
            const write = (id, val) => harness.states.setState(id, { val, ack: false });

            /** Wait until the adapter has logged a line that matches. */
            async function waitForLog(pattern, level, timeout = 10000) {
                const deadline = Date.now() + timeout;
                while (!harness.hasLog(pattern, level)) {
                    assert.ok(Date.now() < deadline, `no ${level} log matches ${pattern}: ` +
                        JSON.stringify(harness.getLogs(level)));
                    await sleep(100);
                }
            }

            before(async function () {
                this.timeout(60000);
                harness = getHarness();
                relay = await simulate('relay', '--refresh', '0.5', '--apply-delay', '0.2', '--groups', '1,1,2,2',
                    '--passcode', '12345678');
                hanblue = await simulate('hanblue', '--refresh', '1');
                relayId = `ion.0.relay_127_0_0_1_${relay.port}`;
                hanblueId = `ion.0.hanblue_127_0_0_1_${hanblue.port}`;
                await harness.changeAdapterConfig('ion', {
                    native: {
                        relays: [{
                            name: 'Workshop', address: '127.0.0.1', port: relay.port, https: 'off',
                            // As the admin page saves it: encrypted with the system secret.
                            passcode: await harness.encryptValue('12345678'), verify: true,
                        }],
                        hanblues: [{ name: 'Main meter', address: '127.0.0.1', port: hanblue.port }],
                        relayInterval: 3,
                        hanblueInterval: 10,
                    },
                });
            });

            after(() => {
                relay?.child.kill();
                hanblue?.child.kill();
            });

            it('reads both devices, and says the connection is up', async function () {
                this.timeout(60000);
                await harness.startAdapterAndWait(true); // until info.connection is true
                assert.equal((await getState('ion.0.info.connection')).val, true);
                assert.equal((await getState(`${relayId}.reachable`)).val, true);
                assert.equal((await getState(`${relayId}.serialNumber`)).val, 'SIM00001');
                const voltage = (await getState(`${relayId}.channels.channel1.voltage`)).val;
                assert.ok(voltage > 220 && voltage < 240, `${voltage}`);
                assert.equal((await getObject(`${relayId}.channels.channel3`)).common.name, 'channel3');
                assert.equal((await getState(`${relayId}.channels.channel3.group`)).val, 'group2');
                assert.equal((await getObject(`${relayId}.groups`)).type, 'folder');
                assert.equal((await getObject(`${relayId}.groups.group1`)).common.name, 'group1: channel1, channel2');
                assert.equal((await getObject(`${relayId}.groups.group2`)).common.name, 'group2: channel3, channel4');
                assert.equal(await getObject(`${relayId}.groups.group3`), null);
                assert.equal((await getObject(`${relayId}.groups.group2.on`)).common.role, 'switch');
                assert.deepEqual(Object.keys((await getObject(`${relayId}.groups.group2.mode`)).common.states),
                    ['schedule', 'manual_override', 'managed']);
                assert.equal((await getState(`${relayId}.groups.group2.reportedMode`)).val, 'schedule');
                await waitForState(`${hanblueId}.reachable`, state => state.val === true);
                assert.equal((await getState(`${hanblueId}.deviceId`)).val, 'sim-hanblue-0001');
                assert.equal(typeof (await getState(`${hanblueId}.L1.voltage`)).val, 'number');
                assert.deepEqual(harness.getLogs('error'), []);
                assert.deepEqual(harness.getLogs('warn').map(log => log.message), []);
            });

            it('puts a group in manual override and switches it, from its states', async function () {
                this.timeout(60000);
                await write(`${relayId}.groups.group2.mode`, 'manual_override');
                await waitForState(`${relayId}.groups.group2.mode`,
                    state => state.ack && state.val === 'manual_override');
                assert.equal((await relay.state()).modes.group_2, 'manual_override'); // the device's own key
                await write(`${relayId}.groups.group2.on`, true);
                const on = await waitForState(`${relayId}.groups.group2.on`, state => state.ack);
                assert.equal(on.val, true);
                assert.deepEqual((await relay.state()).on, [true, true, true, true]);
                await waitForState(`${relayId}.channels.channel4.on`, state => state.val === true);
            });

            it('refuses to switch a group on its schedule, and puts the switch back', async function () {
                this.timeout(60000);
                harness.clearLogs();
                await write(`${relayId}.groups.group1.on`, false);
                const on = await waitForState(`${relayId}.groups.group1.on`, state => state.ack);
                assert.equal(on.val, true);
                assert.ok(harness.hasLog(/group1 is switched by hand only in manual override, and it is in schedule/,
                    'warn'), JSON.stringify(harness.getLogs('warn')));
                assert.deepEqual((await relay.state()).on.slice(0, 2), [true, true]);
            });

            it('refuses a group named by number, and names the state to write', async function () {
                this.timeout(60000);
                harness.clearLogs();
                const sent = (await relay.state()).commands.length;
                await write(`${relayId}.groups.1.on`, false);
                const device = relayId.slice('ion.0.'.length);
                await waitForLog(new RegExp(`There is no group "1" in ${device}\\.groups\\.1\\.on: the groups are ` +
                    `group1 to group4\\. Groups are named, not numbered: write ${device}\\.groups\\.group1\\.on, ` +
                    `not ${device}\\.groups\\.1\\.on\\.`), 'warn');
                await write(`${relayId}.groups.group_2.mode`, 'schedule');
                await waitForLog(new RegExp(`Did you mean ${device}\\.groups\\.group2\\.mode\\?`), 'warn');
                assert.equal((await relay.state()).commands.length, sent);
                assert.equal((await getState(`${relayId}.groups.group1.on`)).val, true);
                assert.equal((await getState(`${relayId}.groups.group2.mode`)).val, 'manual_override');
            });

            it('shows a protection trip, and releases the group with its button', async function () {
                this.timeout(60000);
                await relay.control({ fault: { 2: 'overvoltage' } }); // the simulator's test interface numbers groups
                await waitForState(`${relayId}.groups.group2.locked`, state => state.val === true);
                assert.equal((await getState(`${relayId}.groups.group2.reportedMode`)).val, 'fault');
                assert.equal((await getState(`${relayId}.groups.group2.modeCause`)).val, 'overvoltage');
                assert.equal((await getState(`${relayId}.groups.group2.on`)).val, false);
                harness.clearLogs();
                await write(`${relayId}.groups.group2.on`, true);
                await waitForState(`${relayId}.groups.group2.on`, state => state.ack && state.val === false);
                assert.ok(harness.hasLog(/group2 is locked: a protection tripped \(fault_overvoltage\)/, 'warn'));
                await write(`${relayId}.groups.group2.release`, true);
                await waitForState(`${relayId}.groups.group2.release`, state => state.ack);
                await waitForState(`${relayId}.groups.group2.reportedMode`, state => state.val === 'manual_override');
                assert.equal((await getState(`${relayId}.groups.group2.locked`)).val, false);
                assert.equal((await relay.state()).modes.group_2, 'manual_override');
            });

            it('follows an installer who regroups the channels', async function () {
                this.timeout(60000);
                await relay.control({ groups: [1, 2, 3, 4] });
                await waitForState(`${relayId}.groups.group4.reportedMode`, state => state.ack);
                assert.equal((await getObject(`${relayId}.groups.group2`)).common.name, 'group2: channel2');
                assert.equal((await getObject(`${relayId}.groups.group4`)).common.name, 'group4: channel4');
                await relay.control({ groups: [1, 1, 1, 1] });
                // The adapter deletes group2, group3 and group4 one after the other, and then renames group1.
                const left = async () => {
                    const ids = ['group2', 'group3', 'group4'].flatMap(group => [`${relayId}.groups.${group}`,
                        `${relayId}.groups.${group}.on`]);
                    const objects = await Promise.all(ids.map(getObject));
                    const states = await Promise.all(ids.map(getState));
                    return ids.filter((id, i) => objects[i] || states[i]);
                };
                const deadline = Date.now() + 20000;
                for (let found = await left(); found.length > 0; found = await left()) {
                    assert.ok(Date.now() < deadline, `still there: ${found.join(', ')}`);
                    await sleep(200);
                }
                const name = async () => (await getObject(`${relayId}.groups.group1`)).common.name;
                while ((await name()) !== 'group1: channel1, channel2, channel3, channel4') {
                    assert.ok(Date.now() < deadline, `group1 is still named "${await name()}"`);
                    await sleep(100);
                }
                await waitForState(`${relayId}.channels.channel4.group`, state => state.val === 'group1');
                assert.deepEqual(harness.getLogs('error'), []);
            });
        });
    },
});
