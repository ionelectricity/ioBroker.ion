![Logo](admin/ion.png)

# ioBroker.ion

An ioBroker adapter for **iON Circuits** relays (the **iON 4-Circuit Smart Relay**) and **HANblue®** meter readers, over your local network. It reads the devices with the [`@ionelectricity/lan`](https://github.com/ionelectricity/ion-lan-js) package and shows their readings as ioBroker states. A relay measures four channels, `channel1` to `channel4`, and switches them in relay groups, `group1` to `group4`; each group's switch, mode and release button are writable states. Neither Node-RED nor an MQTT broker is needed, and nothing goes through the cloud.

<!-- TODO(sampaio96): replace admin/ion.png, a placeholder, with the iON icon. -->

## Install

The adapter isn't on npm or in the ioBroker repositories yet. Until it is, build its package on any computer with Node.js 20 or later and git, and install the file on the ioBroker host. `@ionelectricity/lan`, from [ion-lan-js](https://github.com/ionelectricity/ion-lan-js), isn't on npm either, so the adapter's package carries it (`bundleDependencies`).

```sh
git clone -b marathon/open-github-issues-ion-lan-strings-js https://github.com/ionelectricity/ion-lan-js.git
(cd ion-lan-js && npm install && npm pack)                  # ion-lan-js/ionelectricity-lan-0.3.0.tgz
git clone https://github.com/ionelectricity/ioBroker.ion.git
cd ioBroker.ion
npm install --no-save ../ion-lan-js/ionelectricity-lan-0.3.0.tgz
npm pack                                                    # iobroker.ion-0.2.0.tgz
```

Version 0.2.0 needs @ionelectricity/lan 0.3, which names channels and relay groups by id. Until it is on `main`, it is on the branch of [ion-lan-js#2](https://github.com/ionelectricity/ion-lan-js/pull/2), which builds on [ion-lan-js#1](https://github.com/ionelectricity/ion-lan-js/pull/1); once both are merged, leave out `-b marathon/open-github-issues-ion-lan-strings-js`. With an older @ionelectricity/lan the adapter doesn't start, and the ioBroker log says which version it needs.

Copy `iobroker.ion-0.2.0.tgz` to the ioBroker host, then install it and add an instance:

```sh
iobroker url /path/to/iobroker.ion-0.2.0.tgz
iobroker add ion
```

Or add the instance in the admin's Adapters page once the adapter is installed. The adapter needs js-controller 6.0.11 or later and admin 7.0.23 or later.

Coming from version 0.1.0? The relay's states have new ids: see [Changes in version 0.2.0](#changes-in-version-020).

## Settings

**iON Circuits relays**, one row per relay:

| Column | What to enter |
|---|---|
| Name | A name for the device object; the address if empty. |
| Address | The relay's IP address or host name. |
| Port | Empty for the usual port (443 for HTTPS, 80 for HTTP). |
| HTTPS | **Find out** (the default) tries HTTPS first, and plain HTTP when nothing answers on the HTTPS port. **On** never falls back to HTTP; **Off** uses only HTTP. |
| Passcode | The relay's 8-digit passcode, if it asks for one. The admin page saves it encrypted. |
| Check the certificate | On by default: the relay's HTTPS certificate must be signed by the CA certificate file below (or by an authority Node.js trusts; a relay's factory certificate isn't). Turn it off only on a test bench. |
| CA certificate file, Client certificate file, Client key file | File paths on the ioBroker host, for a relay that uses HTTPS with your own certificates or asks for a client certificate. Leave them empty otherwise. |

**HANblue® meter readers**, one row per HANblue®: name, address and port (empty for 80).

**Readings:** the seconds between readings of each relay (5 by default, at least 3, how often the relay refreshes its measurements) and of each HANblue® (15 by default, at least 10). Each device is read in a loop of its own, so a device that doesn't answer never holds up the others.

A row that can't be used, such as one without an address or with the address of another row, is left out, and the log says why.

## Objects

Each device is a device object named after its address, such as `ion.0.relay_192_168_1_50` or `ion.0.hanblue_192_168_1_60` (with `_<port>` when the row gives a port), so its states keep their ids if you rename it. `reachable` says whether the last reading succeeded, and `ion.0.info.connection` whether every device answers. While a device doesn't answer, its states keep their last values.

### iON Circuits

| State | What it is |
|---|---|
| `serialNumber`, `firmwareVersion`, `controllerVersion` | Who the relay is. `controllerVersion` is the firmware of its measuring chip. |
| `power`, `energyImported`, `energyExported` | All four channels together, in W and Wh. |
| `stale` | True while the measurements are more than 30 s old; the measurement states then keep their last values. |
| `channels.channel1` to `channels.channel4` | Each channel's `voltage` (V), `current` (A), `power` (W, negative while exporting), `apparentPower` (VA), `powerFactor`, `frequency` (Hz), `energyImported` and `energyExported` (Wh), `voltageThd` and `currentThd` (%), `on` (whether its relay is closed) and `group` (the id of the relay group it is in, such as `group1`). All read-only. |
| `groups.group1` to `groups.group4` | One channel object for each relay group that exists, named with its channels, such as "group1: channel1, channel2, channel3". |

Channels and relay groups are named by these ids, never numbered ([ion-lan#7](https://github.com/ionelectricity/ion-lan/issues/7)): `ion.0.relay_192_168_1_50.channels.channel2.power` is the power of `channel2`, and `ion.0.relay_192_168_1_50.groups.group1.on` switches `group1`. A write to a state with a number in the group's place, such as `groups.2.on`, or with a near miss, such as `groups.group_2.on` (the relay's own key) or `groups.Group2.on`, changes nothing, and the log names the state to write: `groups.group2.on`.

A relay switches its four channels in **relay groups**: each channel is in one group, and the group's channels switch together. A group exists while a channel is in it, so a relay with its channels in `group1` and `group2` has only `groups.group1` and `groups.group2`. As the relay leaves the factory, each channel is a group of its own: `channel1` in `group1`, `channel2` in `group2`, and so on. Each group has:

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

### HANblue®

`deviceId`, `cloudConnected`, `supplyOn` (whether the meter lets power through), `power`, `reactivePower`, `apparentPower`, `current`, `powerFactor`, `frequency`, `neutralCurrent`, the active and reactive energy counters, `activeTariff`, and channels `L1` to `L3` (voltage, current, power, power factor) and `tariff1` to `tariff6` (energy imported and exported). Phases and tariffs keep their numbers, as on the meter. Only the values the meter reports get a state, and a value that shows up later gets its state then. HANblue® states are read-only.

## Switching a group

Write to the group's states without ack, as the admin's Objects page, a VIS widget or a script does. The adapter acknowledges a state once the relay reports the change, which takes a second or two (up to 10 seconds). For example, in a JavaScript adapter script:

```js
const group = 'ion.0.relay_192_168_1_50.groups.group1';
setState(`${group}.mode`, 'manual_override'); // ioBroker takes over the group
setState(`${group}.on`, true);                // waits the 3 s the relay needs after a mode change
```

The adapter checks the group first and sends nothing when the command can't work:

- `on` needs the group in manual override (or in a schedule override that another app started). On its schedule or under demand management, the group follows those instead, as in the iON app: set `mode` to `manual_override` first.
- A group that doesn't exist (any more) takes no command, and the log lists the relay's groups.
- A locked group takes no command but `release`.

Then, and when the relay refuses a mode change or doesn't report the change within 10 seconds, the log says why (once for the same refusal), and the state goes back to the relay's value.

### Locked groups

A protection that trips (`fault`) or a switch on the relay's panel (`local_control`) locks a group: `locked` turns true, and the group takes neither `on` nor any `mode`, not even `manual_override`, so that a script that puts every group in manual override never clears a protection trip by the way. Find out why the group locked, then write `true` to its `release`: the group goes to manual override, with its relays as they are, and takes commands again. Writing `release` for a group that isn't locked changes nothing, and the log says so.

### Regrouping

An installer can move the channels between groups at any time. The adapter notices it at the next reading (the package reads the relay's group map again at once when the set of groups changes, and otherwise at least every minute), logs the new groups, such as `group1 (channel1, channel2); group2 (channel3, channel4)`, makes the objects of new groups, renames the ones whose channels changed, and deletes those of groups that are gone, also when they went while the adapter was stopped.

## Changes in version 0.2.0

Version 0.2.0 names channels and relay groups by id, never by number ([ion-lan#7](https://github.com/ionelectricity/ion-lan/issues/7)), as @ionelectricity/lan 0.3 does, and uses the products' December names, iON Circuits and HANblue®. There are no users yet, so nothing is migrated:

| Version 0.1.0 | Version 0.2.0 |
|---|---|
| `relay_….channel1` to `relay_….channel4`, each with `voltage`, `power` and the other measurements | `relay_….channels.channel1` to `relay_….channels.channel4`, with the same states |
| `relay_….group1` to `relay_….group4`, each with `on`, `mode`, `reportedMode`, `modeCause`, `locked` and `release` | `relay_….groups.group1` to `relay_….groups.group4`, with the same states |
| A channel's `group`: a number, such as `1` | The group's id, a string, such as `"group1"` |
| Object names "Channel 1" and "Group 1: channels 1, 2, 3" | "channel1" and "group1: channel1, channel2, channel3" |
| The log names groups and channels by number: "Group 2 is locked", "Group 1 channels 1, 2" | By id: "group2 is locked", "group1 (channel1, channel2)" |
| A write to a group state whose name isn't a group's id, such as `group_2.on`, was ignored without a word | A write to `groups.2.on`, `groups.group_2.on` or another name that isn't a group's id changes nothing, and the log names the state to write, such as `groups.group2.on` |
| "iON Smart Relay" and "HANblue" in the title, the descriptions, the settings page, the relay's device object and the log | "iON Circuits" and "HANblue®" |
| `@ionelectricity/lan` 0.2 from the ion-lan repository | 0.3 from [ion-lan-js](https://github.com/ionelectricity/ion-lan-js); the adapter doesn't start with 0.2 |

The HANblue® states keep their ids. Users of version 0.1.0 change three things:

- **Scripts, VIS views and other adapters' settings** that name a relay's states: `group1.on` becomes `groups.group1.on`, and `channel1.power` becomes `channels.channel1.power`. A script that compares a channel's `group` with a number compares it with the id, such as `'group1'`.
- **History settings** (history, InfluxDB or SQL adapters) belong to a state, so set them again on the new states. The data recorded under the old ids stays under them.
- **The old objects stay.** Version 0.2.0 doesn't delete 0.1.0's objects, and they stop updating. Stop the instance, delete each relay's device object (`ion.0.relay_…`) in the admin's Objects page, and start the instance again: the adapter makes the device's objects anew.

## Changelog

### 0.2.0

- Channels and relay groups are named by id, never numbered (ion-lan#7): the relay's states are under `channels.channel1` to `channels.channel4` and `groups.group1` to `groups.group4`, a channel's `group` holds the group's id, and a group state written with a number gets a warning that names the state to write. See [Changes in version 0.2.0](#changes-in-version-020).
- `@ionelectricity/lan` 0.3.0 from ion-lan-js, which replaced the archived ion-lan repository; the adapter doesn't start with 0.2.
- The products' December names: iON Circuits (the iON 4-Circuit Smart Relay) and HANblue®.

### 0.1.0

- First version: relays (measurements, relay groups, their modes and locks) and HANblues, with `@ionelectricity/lan` 0.2.0.

## License

[GNU Affero General Public License v3.0](LICENSE).
