'use strict';

/*
 * What the adapter logs when a relay can't take a command: groups by id, and advice as the states to write, also where
 * a message of @ionelectricity/lan names the call to make. The messages of the package below are written as 0.3.0
 * words them.
 */

const assert = require('node:assert/strict');
const {
    CommandTimeoutError, DeviceConnectionError, GroupError, RelayLockedError, RelayModeError,
} = require('@ionelectricity/lan');
const { RelayDevice } = require('../../lib/devices');

/** A relay group, as the package gives it. */
const group = (id, channels, values = {}) => ({
    group: id, channels, on: false, pending: null, mode: 'schedule', modeCause: null, modePending: null, locked: false,
    switchable: false, ...values,
});

describe('the warnings about refused commands', () => {
    const relay = new RelayDevice(/** @type {any} */ ({ namespace: 'ion.0', log: {} }), {
        name: 'Workshop', address: '192.168.1.50', verify: true,
    }, 5);
    const id = 'relay_192_168_1_50';

    it('name the state to write where the package names a call', () => {
        const ignored = new RelayModeError('The relay would ignore a switch command for group2 (schedule): it ' +
            'switches only groups in manual override. Put it in manual override first: ' +
            "setMode(RelayMode.MANUAL_OVERRIDE, 'group2').", ['group2']);
        // The group's state after the error is known: the adapter's own words.
        assert.equal(relay.why('group2', 'on', true, ignored, group('group2', ['channel2']), undefined),
            `group2 is switched by hand only in manual override, and it is in schedule. Set ${id}.groups.group2.mode ` +
            'to manual_override first.');
        // Not known (the relay stopped answering): the package's message, with the state to write.
        assert.equal(relay.why('group2', 'on', true, ignored, undefined, undefined),
            'The relay would ignore a switch command for group2 (schedule): it switches only groups in manual ' +
            `override. Put it in manual override first: write manual_override to ${id}.groups.group2.mode.`);
        const two = new RelayModeError('The relay would ignore a switch command for group1 (schedule) and group3 ' +
            '(managed): it switches only groups in manual override. Put them in manual override first: ' +
            "setMode(RelayMode.MANUAL_OVERRIDE, ['group1', 'group3']).", ['group1', 'group3']);
        assert.match(relay.why('group1', 'on', true, two, undefined, undefined), new RegExp(
            `Put them in manual override first: write manual_override to ${id}\\.groups\\.group1\\.mode and ` +
            `${id}\\.groups\\.group3\\.mode\\.$`));
        const changing = new RelayModeError('A mode change is still under way for group2 (to managed), so the relay ' +
            "can't take a switch command for it yet. Wait for setMode() to resolve, or until modePending is null.",
        ['group2']);
        assert.equal(relay.why('group2', 'on', false, changing, undefined, undefined), 'A mode change is still under ' +
            "way for group2 (to managed), so the relay can't take a switch command for it yet. Try again in a few " +
            'seconds.');
        for (const message of [ignored, two, changing].map(error => relay.why('group2', 'on', true, error))) {
            assert.doesNotMatch(message, /setMode|RelayMode|modePending|read\(\)/, message);
        }
    });

    it('say why a group is locked, and which button releases it', () => {
        const locked = new RelayLockedError('group2 is locked because a protection tripped (fault_overvoltage). A ' +
            'locked group takes no command until it is released with ' +
            "setMode(RelayMode.MANUAL_OVERRIDE, 'group2'), which puts it in manual override.", ['group2']);
        const tripped = group('group2', ['channel2'], { mode: 'fault', modeCause: 'overvoltage', locked: true });
        assert.equal(relay.why('group2', 'mode', 'schedule', locked, tripped, { group2: tripped }), 'group2 is ' +
            'locked: a protection tripped (fault_overvoltage). It takes no command until it is released. Once the ' +
            `cause is dealt with, press ${id}.groups.group2.release to release it.`);
        assert.equal(relay.why('group2', 'on', true, locked, undefined, undefined), 'group2 is locked: the relay ' +
            `holds it (locked). It takes no command until it is released. Press ${id}.groups.group2.release to ` +
            'release it.');
    });

    it('list the relay\'s groups for a group without channels', () => {
        const gone = new GroupError("group3 has no channels, so it doesn't exist. The relay's groups: group1, group2.");
        const groups = { group1: group('group1', ['channel1', 'channel2']), group2: group('group2', ['channel3']) };
        assert.equal(relay.why('group3', 'on', true, gone, undefined, groups),
            "group3 has no channels, so it doesn't exist. The relay's groups: group1, group2.");
        assert.equal(relay.why('group3', 'release', true, gone, undefined, {}),
            "group3 has no channels, so it doesn't exist. The relay's groups: none.");
        assert.equal(relay.why('group3', 'mode', 'managed', gone, undefined, undefined),
            "group3 has no channels, so it doesn't exist.");
    });

    it('say what didn\'t happen in time, and pass the connection\'s errors on', () => {
        const late = new CommandTimeoutError("group1 didn't switch off within 10 s. The relay keeps the command and " +
            "may still carry it out; read() shows the groups' states. A protection trip or a switch on the panel can " +
            'keep relays from switching.', ['group1']);
        assert.equal(relay.why('group1', 'on', 'off', late), "group1 didn't switch off within " +
            `${relay.commandTimeout} s. The relay keeps the command and may still carry it out; a protection trip or ` +
            'a switch on the panel can keep relays from switching.');
        assert.equal(relay.why('group1', 'release', true, late), `group1 didn't reach the mode manual_override ` +
            `within ${relay.commandTimeout} s.`);
        assert.equal(relay.why('group1', 'mode', ' Managed ', late), `group1 didn't reach the mode managed within ` +
            `${relay.commandTimeout} s.`); // as the relay names the mode, whatever the script wrote
        // The package waited for an earlier switch command, and sent nothing: the relay doesn't keep this one.
        const unsent = new CommandTimeoutError('group1 still had another switch command under way after 10 s, so ' +
            "nothing was sent. read() shows the groups' states.", ['group1']);
        assert.equal(relay.why('group1', 'on', 'true', unsent), "group1 wasn't switched on: an earlier switch " +
            `command was still under way after ${relay.commandTimeout} s, so this one wasn't sent. Try again in a few ` +
            'seconds.');
        const away = new DeviceConnectionError("Can't reach 192.168.1.50 (EHOSTUNREACH). Is this computer on its " +
            'network?');
        assert.equal(relay.why('group1', 'on', true, away), "group1 couldn't be switched on: Can't reach " +
            '192.168.1.50 (EHOSTUNREACH). Is this computer on its network?');
        assert.equal(relay.why('group4', 'mode', 'managed', new TypeError(`${id}.groups.group4.mode takes schedule, ` +
            'manual_override, managed, not "x".')), `${id}.groups.group4.mode takes schedule, manual_override, ` +
            'managed, not "x".');
    });
});
