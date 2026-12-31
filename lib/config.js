'use strict';

/*
 * The adapter's settings, as the admin page saves them: checked, with their defaults filled in.
 *
 * A row that can't be used is left out with a problem saying why, which the adapter logs, so that one mistake doesn't
 * keep the other devices from being read.
 */

const RELAY_MIN_INTERVAL = 3; // seconds: the relay refreshes its measurements every 3 seconds
const HANBLUE_MIN_INTERVAL = 10; // seconds: the HANblue reads the meter at most every 10 seconds
const DEFAULT_RELAY_INTERVAL = 5;
const DEFAULT_HANBLUE_INTERVAL = 15;
const HTTPS = { auto: undefined, on: true, off: false };

/**
 * @typedef {object} RelaySettings
 * @property {string} name
 * @property {string} address
 * @property {number} [port]
 * @property {boolean} [https] true for HTTPS, false for plain HTTP, undefined to find out
 * @property {string} [passcode]
 * @property {string} [caCert] file paths
 * @property {boolean} verify
 * @property {string} [clientCert]
 * @property {string} [clientKey]
 */

/**
 * @typedef {object} HANblueSettings
 * @property {string} name
 * @property {string} address
 * @property {number} [port]
 */

/**
 * @typedef {object} Settings
 * @property {RelaySettings[]} relays
 * @property {HANblueSettings[]} hanblues
 * @property {number} relayInterval seconds
 * @property {number} hanblueInterval seconds
 * @property {string[]} problems what can't be used, and what was changed to be usable
 */

/**
 * @param {Record<string, any>} native the instance's native settings
 * @param {(value: string) => string} [decrypt] the adapter's decrypt(), for the passcodes the admin page encrypts
 * @returns {Settings}
 */
function readSettings(native, decrypt = value => value) {
    /** @type {string[]} */
    const problems = [];
    /** @type {Set<string>} */
    const seen = new Set();
    const relays = [];
    for (const [i, row] of rows(native.relays).entries()) {
        const where = `Relay ${i + 1} in the settings`;
        const device = deviceFields(row, where, seen, problems);
        if (!device) {
            continue;
        }
        const https = text(row.https).toLowerCase() || 'auto';
        if (!(https in HTTPS)) {
            problems.push(`${where}: HTTPS must be auto, on or off, not "${row.https}". It is left out.`);
            continue;
        }
        relays.push({
            ...device,
            https: HTTPS[/** @type {'auto' | 'on' | 'off'} */ (https)],
            passcode: passcodeOf(row.passcode, decrypt),
            caCert: text(row.caCert) || undefined,
            verify: row.verify !== false && text(row.verify).toLowerCase() !== 'false',
            clientCert: text(row.clientCert) || undefined,
            clientKey: text(row.clientKey) || undefined,
        });
    }
    const hanblues = [];
    for (const [i, row] of rows(native.hanblues).entries()) {
        const device = deviceFields(row, `HANblue® ${i + 1} in the settings`, seen, problems);
        if (device) {
            hanblues.push(device);
        }
    }
    return {
        relays,
        hanblues,
        relayInterval: interval(native.relayInterval, 'relay', DEFAULT_RELAY_INTERVAL, RELAY_MIN_INTERVAL, problems),
        hanblueInterval: interval(
            native.hanblueInterval, 'HANblue®', DEFAULT_HANBLUE_INTERVAL, HANBLUE_MIN_INTERVAL, problems,
        ),
        problems,
    };
}

/**
 * The fields every device has: a name, an address and maybe a port. Undefined, with a problem, when they can't be used.
 *
 * @param {Record<string, any>} row
 * @param {string} where
 * @param {Set<string>} seen the addresses and ports of the rows before
 * @param {string[]} problems
 * @returns {{name: string, address: string, port?: number} | undefined}
 */
function deviceFields(row, where, seen, problems) {
    const address = text(row.address);
    if (!address) {
        problems.push(`${where}: the address is missing. It is left out.`);
        return undefined;
    }
    let port;
    if (text(row.port)) {
        port = Number(row.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) {
            problems.push(`${where}: the port must be a number from 1 to 65535, not "${row.port}". It is left out.`);
            return undefined;
        }
    }
    const key = `${address.toLowerCase()}:${port ?? ''}`;
    if (seen.has(key)) {
        problems.push(`${where}: another device has the address ${address}. It is left out.`);
        return undefined;
    }
    seen.add(key);
    return { name: text(row.name) || address, address, ...(port === undefined ? {} : { port }) };
}

/**
 * @param {unknown} value
 * @param {string} kind
 * @param {number} fallback
 * @param {number} minimum
 * @param {string[]} problems
 */
function interval(value, kind, fallback, minimum, problems) {
    if (value === undefined || value === null || text(value) === '') {
        return fallback;
    }
    const seconds = Number(value);
    if (!Number.isFinite(seconds)) {
        problems.push(`The seconds between readings of each ${kind} must be a number, not "${value}": ${fallback} it is.`);
        return fallback;
    }
    if (seconds < minimum) {
        problems.push(`The seconds between readings of each ${kind} must be at least ${minimum}: ${minimum} it is.`);
        return minimum;
    }
    return seconds;
}

/**
 * A relay's passcode. The admin page saves it encrypted; a passcode of 8 digits was set some other way, unencrypted,
 * and is taken as it is (encrypted, a digit never stays a digit).
 *
 * @param {unknown} value
 * @param {(value: string) => string} decrypt
 */
function passcodeOf(value, decrypt) {
    if (typeof value !== 'string' && typeof value !== 'number') {
        return undefined;
    }
    const raw = String(value);
    if (raw.trim() === '' || /^\s*\d{8}\s*$/.test(raw)) {
        return raw.trim() || undefined;
    }
    return decrypt(raw).trim() || undefined; // not trimmed before: an encrypted character can be a tab
}

/** @param {unknown} value */
function rows(value) {
    return Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
}

/** @param {unknown} value */
function text(value) {
    return value === undefined || value === null ? '' : String(value).trim();
}

module.exports = { readSettings, RELAY_MIN_INTERVAL, HANBLUE_MIN_INTERVAL };
