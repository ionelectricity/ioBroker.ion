'use strict';

const assert = require('node:assert/strict');
const { readSettings } = require('../../lib/config');

describe('readSettings', () => {
    it('reads a full configuration, with the defaults filled in', () => {
        const settings = readSettings({
            relays: [
                { name: 'Workshop', address: ' 192.168.1.50 ', port: '8443', https: 'On', passcode: '12345678',
                    caCert: '/opt/iobroker/ca.pem', verify: false },
                { address: '192.168.1.51' },
            ],
            hanblues: [{ name: 'Main meter', address: '192.168.1.60', port: 8080 }],
            relayInterval: '10',
        });
        assert.deepEqual(settings, {
            relays: [
                { name: 'Workshop', address: '192.168.1.50', port: 8443, https: true, passcode: '12345678',
                    caCert: '/opt/iobroker/ca.pem', verify: false, clientCert: undefined, clientKey: undefined },
                { name: '192.168.1.51', address: '192.168.1.51', https: undefined, passcode: undefined,
                    caCert: undefined, verify: true, clientCert: undefined, clientKey: undefined },
            ],
            hanblues: [{ name: 'Main meter', address: '192.168.1.60', port: 8080 }],
            relayInterval: 10,
            hanblueInterval: 15,
            problems: [],
        });
    });

    it('starts with nothing configured', () => {
        assert.deepEqual(readSettings({}), {
            relays: [], hanblues: [], relayInterval: 5, hanblueInterval: 15, problems: [],
        });
    });

    it('leaves out the rows it cannot use, and says why', () => {
        const settings = readSettings({
            relays: [
                { address: '' },
                { address: 'a', port: '70000' },
                { address: 'b', https: 'maybe' },
                { address: 'c' },
                { address: 'C' }, // the same device
                null,
            ],
            hanblues: [{ address: 'c', port: '80' }, { name: 'no address' }],
        });
        assert.deepEqual(settings.relays.map(relay => relay.address), ['c']);
        assert.deepEqual(settings.hanblues.map(hanblue => hanblue.address), ['c']); // c:80 is another device than c
        assert.deepEqual(settings.problems, [
            'Relay 1 in the settings: the address is missing. It is left out.',
            'Relay 2 in the settings: the port must be a number from 1 to 65535, not "70000". It is left out.',
            'Relay 3 in the settings: HTTPS must be auto, on or off, not "maybe". It is left out.',
            'Relay 5 in the settings: another device has the address C. It is left out.',
            'HANblue® 2 in the settings: the address is missing. It is left out.',
        ]);
    });

    it('decrypts the passcodes the admin page encrypted, and takes 8 digits as they are', () => {
        // The admin page's table encryption: each character XOR the system secret's, a string of hex digits.
        const secret = '0f3a9c51e2b7d48a';
        const xor = value => [...value].map((c, i) => String.fromCharCode(c.charCodeAt(0) ^ secret.charCodeAt(i
            % secret.length))).join('');
        const encrypted = xor('01234567');
        assert.match(encrypted, /\D/); // never digits, so the two can be told apart
        const settings = readSettings({
            relays: [
                { address: 'a', passcode: encrypted },
                { address: 'b', passcode: '76543210' },
                { address: 'c', passcode: '' },
                { address: 'd' },
            ],
        }, xor);
        assert.deepEqual(settings.relays.map(relay => relay.passcode), ['01234567', '76543210', undefined, undefined]);
    });

    it('keeps the intervals at their minimums', () => {
        const settings = readSettings({ relayInterval: 1, hanblueInterval: 'soon' });
        assert.equal(settings.relayInterval, 3);
        assert.equal(settings.hanblueInterval, 15);
        assert.deepEqual(settings.problems, [
            'The seconds between readings of each relay must be at least 3: 3 it is.',
            'The seconds between readings of each HANblue® must be a number, not "soon": 15 it is.',
        ]);
    });
});
