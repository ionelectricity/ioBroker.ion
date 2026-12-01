![Logo](admin/ion.png)

# ioBroker.ion

An ioBroker adapter for the **iON Smart Relay** and the **HANblue** meter reader, over your local network. It reads the devices with the `@ionelectricity/lan` package (from the ion-lan repository) and shows their readings as ioBroker states. A relay's channels switch in relay groups, and each group's switch, mode and release button are writable states. Neither Node-RED nor an MQTT broker is needed, and nothing goes through the cloud.

<!-- TODO(sampaio96): replace admin/ion.png, a placeholder, with the iON icon. -->

## Install

The adapter isn't on npm or in the ioBroker repositories yet. Until it is, build its package on any computer with Node.js 20 or later and git, and install the file on the ioBroker host. `@ionelectricity/lan` isn't on npm either, so the adapter's package carries it (`bundleDependencies`).

```sh
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ion-lan.git
(cd ion-lan/js && npm ci && npm run build && npm pack)       # ion-lan/js/ionelectricity-lan-0.2.0.tgz
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ioBroker.ion.git
cd ioBroker.ion
npm install --no-save ../ion-lan/js/ionelectricity-lan-0.2.0.tgz
npm pack                                                     # iobroker.ion-0.1.0.tgz
```

Copy `iobroker.ion-0.1.0.tgz` to the ioBroker host, then install it and add an instance:

```sh
iobroker url /path/to/iobroker.ion-0.1.0.tgz
iobroker add ion
```

Or add the instance in the admin's Adapters page once the adapter is installed. The adapter needs js-controller 6.0.11 or later and admin 7.0.23 or later.

## Settings

**iON Smart Relays**, one row per relay:

| Column | What to enter |
|---|---|
| Name | A name for the device object; the address if empty. |
| Address | The relay's IP address or host name. |
| Port | Empty for the usual port (443 for HTTPS, 80 for HTTP). |
| HTTPS | **Find out** (the default) tries HTTPS first, and plain HTTP when nothing answers on the HTTPS port. **On** never falls back to HTTP; **Off** uses only HTTP. |
| Passcode | The relay's 8-digit passcode, if it asks for one. The admin page saves it encrypted. |
| Check the certificate | On by default: the relay's HTTPS certificate must be signed by the CA certificate file below (or by an authority Node.js trusts; a relay's factory certificate isn't). Turn it off only on a test bench. |
| CA certificate file, Client certificate file, Client key file | File paths on the ioBroker host, for a relay that uses HTTPS with your own certificates or asks for a client certificate. Leave them empty otherwise. |

**HANblue meter readers**, one row per HANblue: name, address and port (empty for 80).

**Readings:** the seconds between readings of each relay (5 by default, at least 3, how often the relay refreshes its measurements) and of each HANblue (15 by default, at least 10). Each device is read in a loop of its own, so a device that doesn't answer never holds up the others.

A row that can't be used, such as one without an address or with the address of another row, is left out, and the log says why.

## Objects

Each device is a device object named after its address, such as `ion.0.relay_192_168_1_50` or `ion.0.hanblue_192_168_1_60` (with `_<port>` when the row gives a port), so its states keep their ids if you rename it. `reachable` says whether the last reading succeeded, and `ion.0.info.connection` whether every device answers. While a device doesn't answer, its states keep their last values.

### iON Smart Relay

| State | What it is |
|---|---|
| `serialNumber`, `firmwareVersion`, `controllerVersion` | Who the relay is. `controllerVersion` is the firmware of its measuring chip. |
| `power`, `energyImported`, `energyExported` | All four channels together, in W and Wh. |
| `stale` | True while the measurements are more than 30 s old; the measurement states then keep their last values. |
| `channel1` to `channel4` | Each channel's `voltage` (V), `current` (A), `power` (W, negative while exporting), `apparentPower` (VA), `powerFactor`, `frequency` (Hz), `energyImported` and `energyExported` (Wh), `voltageThd` and `currentThd` (%), `on` (whether its relay is closed) and `group` (the relay group it is in). All read-only. |
| `group1` to `group4` | One channel object for each relay group that exists, named with its channels, such as "Group 1: channels 1, 2, 3". |

A relay switches its four channels in **relay groups**: each channel is in one group, and the group's channels switch together. A group exists while a channel is in it, so a relay with its channels in groups 1 and 2 has only `group1` and `group2`. Each group has:

| State | Writable | What it is |
|---|---|---|
| `on` | yes | The group's relays: write `true` or `false` to switch them. Only in manual override. |
| `mode` | yes | What drives the group: `schedule`, `manual_override` or `managed`. Empty while none of them is in force (a locked group, or the measuring chip's timetable). |
| `reportedMode` | no | The mode the relay reports (below). |
| `modeCause` | no | Why demand management acted, such as `demandcontrol`, or which protection tripped, such as `overvoltage`; empty when none. |
| `locked` | no | True while the group is locked. |
| `release` | yes | A button: write `true` to release a locked group. |

### Modes

| `reportedMode` | Meaning | Can be written to `mode` |
|---|---|---|
| `schedule` | The relay's schedule switches the group. | yes |
| `manual_override` | ioBroker (or another app) switches the group with `on`. | yes |
| `managed` | The relay's demand management switches the group; `modeCause` says why. | yes |
| `schedule_override` | Someone switched the group on top of its schedule, until the schedule's next event. `mode` shows `schedule`. | no |
| `timetable` | The measuring chip's own timetable. | no |
| `local_control` | Someone switched the group by hand on the panel. **Locked.** | no |
| `fault` | A protection tripped; `modeCause` says which. **Locked.** | no |
| `unknown` | A mode the package doesn't know. | no |

### HANblue

`deviceId`, `cloudConnected`, `supplyOn` (whether the meter lets power through), `power`, `reactivePower`, `apparentPower`, `current`, `powerFactor`, `frequency`, `neutralCurrent`, the active and reactive energy counters, `activeTariff`, and channels `L1` to `L3` (voltage, current, power, power factor) and `tariff1` to `tariff6` (energy imported and exported). Only the values the meter reports get a state, and a value that shows up later gets its state then. HANblue states are read-only.

## Switching a group

Write to the group's states without ack, as the admin's Objects page, a VIS widget or a script does. The adapter acknowledges a state once the relay reports the change, which takes a second or two (up to 10 seconds). For example, in a JavaScript adapter script:

```js
const group = 'ion.0.relay_192_168_1_50.group1';
setState(`${group}.mode`, 'manual_override'); // ioBroker takes over the group
setState(`${group}.on`, true);                // waits the 3 s the relay needs after a mode change
```

The adapter checks the group first and sends nothing when the command can't work:

- `on` needs the group in manual override (or in a schedule override that another app started). On its schedule or under demand management, the group follows those instead, as in the iON app: set `mode` to `manual_override` first.
- A group that doesn't exist (any more) takes no command.
- A locked group takes no command but `release`.

Then, and when the relay refuses a mode change or doesn't report the change within 10 seconds, the log says why (once for the same refusal), and the state goes back to the relay's value.

### Locked groups

A protection that trips (`fault`) or a switch on the relay's panel (`local_control`) locks a group: `locked` turns true, and the group takes neither `on` nor any `mode`, not even `manual_override`, so that a script that puts every group in manual override never clears a protection trip by the way. Find out why the group locked, then write `true` to its `release`: the group goes to manual override, with its relays as they are, and takes commands again. Writing `release` for a group that isn't locked changes nothing, and the log says so.

### Regrouping

An installer can move the channels between groups at any time. The adapter notices it at the next reading (the package reads the relay's group map again at once when the set of groups changes, and otherwise at least every minute), logs the new groups, makes the objects of new groups, renames the ones whose channels changed, and deletes those of groups that are gone, also when they went while the adapter was stopped.

## Changelog

### 0.1.0

- First version: relays (measurements, relay groups, their modes and locks) and HANblues, with `@ionelectricity/lan` 0.2.0.

## License

[GNU Affero General Public License v3.0](LICENSE).
