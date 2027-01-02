# UniOver Android shell

A Capacitor app whose WebView opens the production site as its top-level page. Every web deploy is already the
new app: **the web build is never bundled in the APK**. The only page inside it is `www/offline.html`.

Because the page's origin is the site itself, cookies, the content security policy and the service worker behave
as they do in the browser. Capacitor documents `server.url` as a development option (live reload); here it is the
product design. Whatever the site serves runs inside the app, so no Capacitor plugin should be added without
reviewing that.

## Opening without network

- **The first opening needs the internet.** It installs the service worker of the site, which keeps the pages.
- **Later openings do not.** Without an answer from the server, the service worker opens the saved page. For an account that
  is signed in, the remote uses the last list of TVs the device kept, and a TV paired on this phone takes commands over the
  local network.
- **The offline page** shows when the page of the site has no usable answer: no network with nothing saved, or a server error
  the service worker did not cover. An image, a script or a call that fails does not open it.
- **The way back** is the page that failed, with its path and query, not the start of the site. "Tentar de novo" opens it at
  once, whoever answers, so the service worker can serve it without network. By itself the offline page asks the site for an
  icon every 5 s, and goes back to that page when the icon loads.

## Layout

- `app.config.json`: the site origin.
- `capacitor.config.js`: app id, name, server settings and user agent token.
- `www/`: the offline page. Do not copy anything else here (a test fails).
- `android/`: the native project. `MainActivity` opens App Links and shortcuts (TV, PC, Treino) inside the app. It also
  serves the offline page's files, which Capacitor does not serve when `server.url` is set, and tells that page where to
  go back to.
- Each shortcut has the icon that the home draws for its module: `res/drawable/ic_shortcut_*_foreground.xml` holds the
  paths of `module-app-icon.ts` (a test compares them) on the brand colour of the light or dark theme of the phone. The app
  starts at Android 8, so the adaptive icons need no plain fallback.

## Opening again where the person was

Android may end the app in the background or to update it, or only the renderer of its WebView. All open again the page the
person was on.

- **What is saved** is the address of the last page of the site, in `onSaveInstanceState`: never its query, its fragment or
  another origin. It is checked again before it opens. A link, a shortcut, a share or the notice of a rest that arrives new wins.
- **After an update of the app** Android has no saved state, so `PageBeforeUpdate` keeps the same address on disk. Only the first
  opening by the icon after the update uses it, and not when the activity had finished before it.
- **When the renderer ends**, `MainActivity` destroys the dead WebView and rebuilds the activity, at once on the screen and
  otherwise on the return. What the site keeps on the device, as a workout in progress, is still there; a field that was typed
  and not saved is lost, and so are the pages before.
- **A second crash in one minute** opens the offline page. There only "Tentar de novo" opens the page again: it does not go
  back by itself. When Android ends the renderer to get memory back, that is not a crash.

## The back gesture

The back gesture and the back button do the first of these that applies:

1. Close the dialog on top of the page, as Escape does. A dialog that refuses to close stays.
2. Open the page before.
3. Leave the app. `MainActivity` turns its callback off when there is no dialog and no page before, so Android leaves by itself,
   with its own animation.

- **The page's half** is `core/native/back-gesture.ts` of the site. It gives the app `uniOverCloseDialog()`, and tells it through
  `uniOverBack` when the first dialog opens and when the last one closes. Without the function, or without an answer in
  300 ms, the app goes on to the page before.
- **The offline page** forgets the pages before it, and the page that opens after it does too. From both, back leaves.
- **On a WebView without `WEB_MESSAGE_LISTENER`** the app does not hear of a dialog. When there is no page before, back leaves
  with the dialog open.

## Before the first paint

From the end of the splash to the first paint of the site, the WebView has the background of the site (`page_background`, light
and dark) and not its default white. A test compares both colors with the `theme-color` of the site.

## Updating the app

The screens come from the site and are always current. What the app does with the phone itself changes only when a new APK is
installed over the old one. That keeps the account and the settings: the app id and the signing certificate are the same, and
`versionCode` never goes down.

- **When it is offered.** Inside the app, the install page (`/instalar`) compares `build` of `UniOverTv.info()` with `build` of
  `apps/web/public/instalar/app.json`, and shows the download only when the one of the site is higher. An app that does not
  tell its build counts as older.
- **How it is downloaded.** `MainActivity` hands `/instalar/uniover.apk` of the site origin, and nothing else of it, to the
  browser of the phone. The browser downloads the file and opens the installer, as in the first installation, so the app asks
  no permission to install.
- **An app without `build`** does not open that link. The page gives it the address to open in the browser instead.
- **An app with the old name** (build 17806144 or lower) is covered by one screen that asks for the update in place, once the
  site serves a higher build (ADR 0052). `"outdatedLock": false` in `apps/web/public/app-shell.json` turns the screen off.

## Saving files

A WebView ignores blob downloads, so `FilesPlugin` (`UniOverFiles`) writes the files the site builds. Capacitor
exposes it to the site's origin and the packaged offline page only; on a WebView too old to restrict that, the
plugin refuses to save. From Android 10 the file goes to Downloads; on 8 and 9 it goes to the app's own folder and
the share sheet opens. No permission is requested, and the app never opens what it saved.

- **At once.** `save` takes the whole file as one base64 string: JSON, CSV, JPEG, PNG or WebP. The exports of the site use it.
- **In pieces.** The files that come from the PC, of any type. The bytes go straight to their place, never the whole file in
  memory. A type that is not well formed becomes `application/octet-stream`, and a name too long is cut before its extension.

| Method | What it does |
|---|---|
| `begin` | `name`, `mimeType` and the exact `size`; answers the `id` of the save |
| `append` | One piece: `id`, `index` (from 0) and `base64` |
| `finish` | Shows the file; refused when a byte is missing |
| `cancel` | Gives the save up |

- **One at a time**, and whatever goes wrong ends it. The refusals are `origin`, `invalid`, `too_large`, `busy`, `full` (no room in
  the phone), `failed` (Android did not write it) and `broken`: an unknown `id`, a piece out of order, more bytes than declared
  or fewer at the end.
- **Nothing is left behind.** Until it is whole, the file is a hidden entry of Downloads, or a partial file in the app's folder.
  It is removed on a cancel, on a failure, when the page reloads or navigates away, when no piece comes for some time and, if
  the app was killed, at its next opening.
- **An older app** has only `save`. There the files of the PC go to the share sheet when it takes them, then to `save`; one that
  neither takes is refused before the transfer. An older site keeps using `save` in a newer app.

## Volume buttons

A page cannot receive the phone's volume buttons, so `VolumeKeysPlugin` (`UniOverVolume.setEnabled`) hands them to the site
as `volumeKey` events while the page asks for them; the TV remote does, while it is visible and the TV is connected. It is
off by default and turns itself off when the page reloads or navigates away and when the app leaves the screen: the buttons
then change the phone's own volume. The bridge has the same limits as in `FilesPlugin`. A held button repeats at a bounded
rate, and a press belongs to whoever got its start until it is released. The person can turn this off in the TV page's menu;
the choice stays on the device. An app or a site without its half of the bridge works as before.

## TV remote without a PC

`UniOverTv` (package `tv`) lets the TV page control a TV of the current network from the phone. The screens are the
site's; the page decides who carries each command (ADR 0047) and the plugin says with `info()` what this app version can do.

- **Which devices.** Only another device of the private IPv4 network of the current Wi-Fi or cable connection, checked when
  each connection is made. A VPN does not extend TV discovery beyond that local network.
- **Sending.** One thread per TV. A key that waited too long is dropped, a connection found closed is opened again before
  the first byte, and a command that may have reached the TV is never repeated. Hidden, the remote sends nothing.
- **Permission.** From Android 17 on, `ACCESS_LOCAL_NETWORK` is asked by "add TV" and by the first remote opened, after one
  line that says why.
- **On the device.** The paired TVs are in an encrypted file whose key is in the Android Keystore. The site keeps, per
  account, which of them the account paired and the last list of TVs the server gave.

### Families

`TvFamily` is the interface of one protocol: search, pairing, session, commands.

| Family (`id`) | Ports | Pairing (`method`) | Features |
|---|---|---|---|
| Android TV and Google TV (`android`), Remote v2 | TCP 6466 (remote), 6467 (pairing) | The person types the 6-character code of the TV (`code`) | `key`, `text`, `launch` (links), `powerOff`, `wake`; more with ADB |
| Samsung with Tizen (`samsung`) | TCP 8002 (remote), 8001 (information, power, apps), 9197 (volume, the usual port); UDP 1900 (finds the volume service) | The person chooses "Allow" on the TV (`allow`) | `key`, `text`, `launch` (apps), `apps`, `powerOff`, `wake` |
| Roku (`roku`), External Control Protocol | TCP 8060 | Nothing to accept (`none`) | `key`, `text`, `launch` (apps), `apps`, `wake` |

- **Search.** Each family tries its port on the /24 around the phone; Android TV is also found by the
  `_androidtvremote2._tcp` service. Samsung and Roku are listed only after they say what they are.
- **Already paired.** Beside the search and within its limit, each TV found is checked against the paired ones by
  `TvFamily.proves`: the certificate of an Android TV or of a Samsung, whose device id must not be another one, and the serial
  number of a Roku. It never makes the TV ask anything. The address and the name are no proof, and a TV that does not prove it
  in time is listed as a new one.
- **Android TV.** The phone has its own key and shows up on the TV as `UniOver Phone`. The code proves the certificate of
  the TV, and every session has to show that same one.
- **Samsung.** The TV shows the same name, `UniOver Phone`. It gives a token, which goes only to the certificate seen at the
  "Allow". A TV on which somebody refused is not opened again until somebody pairs it, so the question does not come back by
  itself, and only that refusal, or another certificate, is `not_paired`. One that says nothing or gives up is `unreachable`:
  it rests longer after each opening, up to 30 minutes, and then the token is tried once more.
- **Roku.** The serial number says which one it is. When the Roku does not accept control by apps, the app shows where to
  enable it. It does not tell its power or its volume, and a player that says it cannot change the TV volume gets no volume
  keys.
- **Another address.** A TV that changes its address is paired again and stays the same TV.

### A TV of the phone in the account

A TV paired only on this phone enters the account in the background, once, as soon as the server answers, so the other
phones of the account and the people it is shared with see it. `accountHash` gives the page a SHA-256 of the account id, the
family and what the TV itself says it is (`TvFamily.identity`: the certificate of an Android TV, the device id of a Samsung,
the serial number of a Roku). It is the same on every phone of the account and another in each account; the identity itself
does not leave the app. A Samsung paired before this version tells its id in the next session. When the server already knows
the hash, the person says once whether it is the same TV. Another phone pairs with the TV of the account and is linked to it.
Commands never go to the server for these TVs. A TV without an identity, and an app without the method, keep the TV only on
the phone, as before.

### The permission of a TV for a PC

`givePermission({ id, agentId, tvId, transferId, publicKey })` gives to one PC the "Allow" that a Samsung TV gave to this phone
(ADR 0062), so the TV does not ask again. It answers `{ sealed }`, which only that PC opens. What is sealed is the name of the
phone on the TV, the token, the device id and the SHA-256 of the certificate, all of them already stored; the TV is not asked and
the pairing does not change.

The person types the code of the PC in a window of the app (`seal.CodeWindow`), and the app compares it with the one it computes
from the values of the call (`seal.KeySeal`). The page gets neither.

- **Which TV.** The window shows the name that this phone keeps for the TV of `id`, never a text of the page. Only that pairing
  is sealed: when the code is right, the TV is read again, and the call ends in `unknown_tv` if it was forgotten, or in
  `not_paired` if its name, family, device id or certificate is another. A new address or a renewed token is the same pairing.
- **Five tries for each delivery.** Another window with the same `transferId` goes on with the count, also after a cancellation.
  The fifth wrong code ends in `code_refused`, and so does every later call for that delivery, without a window. The count is
  only in memory (`seal.WrongCodes`).
- **What ends in `cancelled`:** closing the window, leaving the app, another page, another path of the site without loading a
  page, a second call, and 5 minutes since the call. A call that was still waiting for its turn when the page or the path
  changed opens nothing.
- **Before the window:** `invalid` (a value out of its form, or a key that is not a point of P-256), `unknown_tv`, `unsupported`
  (not a Samsung), `not_paired` (the TV does not accept this phone now), `no_identity` (the TV did not tell its id yet: the next
  session stores it) and `hidden`.
- **What stays in the window.** It is not in screenshots, recordings or the list of recent apps, and what is typed cannot be
  copied, is not saved and is cleared when the window closes. The arguments of the call are not in the log of Capacitor, even
  with it on. `QuietCalls` lists every method that takes a key, a password, a code or what a person types, and its test fails
  for a method that nobody classified.
- **Without the code: built and off.** With `TV_PERMISSION_WITHOUT_CODE` on, a call with `sameAccount: true` seals without a
  window; any other PC still needs the code, and the other refusals stay. The code stops a taken API that swaps the public key of
  the PC for its own and reads the token of the TV (ADR 0062), so this is a constant of the build: the page cannot change it, and
  only reads it in `permissionWithoutCode` of `info`. The app cannot check `sameAccount`.

### ADB, a helper of the paired Android TV

ADB (TCP 5555) is not a family: it is never searched or listed as a TV. It adds to an Android TV already paired by code:

- the list of apps, and opening one of them (without ADB, an app opens by a `market://launch` link);
- the Wi-Fi and the general settings screens;
- its HDMI, AV and antenna inputs, read from `dumpsys tv_input`, and the change to one of them;
- the volume, when the TV does not tell it by the remote service;
- the start of the remote service, when the TV is on and refuses port 6466.

How it is allowed:

- **The person asks first.** Only `allowAdb` makes the TV show its notice, which waits up to 90 s. `cancelAdb`, hiding the
  app or leaving the page ends the request. The remote session has to be open, which ties the permission to the paired TV.
- **It has to last.** After the notice is accepted, a second connection proves that the TV kept the key. If the TV refuses
  the key later, the permission is dropped and nothing connects to the port until the person asks again.
- **It does not end when it is not used.** Android 11 and newer drop a permission after 7 days without use. After the request
  the app writes `adb_allowed_connection_time` as `0`, reads it back, and records it only when the TV answers `0`. A TV
  accepted by an older version of the app gets it after the answer of its next command. A lost connection does not count as
  an answer of the TV, and a failure here changes neither the permission nor the result of the command.
- **The same TV.** The serial number read at the permission is compared on every connection, before any other command.
- **Fixed commands only.** The page sends an app id or the name of a screen, never a command. An app has to be a valid
  package name of the list the TV gave.
- **Own key.** An RSA key of 2048 bits, made in the Android Keystore and separate from the pairing key. The TV shows it as
  `UniOver-Phone`.

### Bridge

The bridge is at version 3 (`version` in `info`). TVs are opaque ids. A TV of a search gets a new one that expires, or the id
it has in `list` when it proved to be a TV this phone paired. Keys, link schemes and settings screens are closed lists;
`tests/tv-rules.test.mjs` compares the keys and the link schemes with the agent's. Every refusal is one of the codes in
`TvError`, and nothing is logged. Every method answers `origin` unless the bridge in use is the listener that is bound to the
origin of the site: when Capacitor cannot register it and falls back to a plain JavaScript interface, `SiteWebView` sees it. The
other plugins of the app have the same rule.

| Method | What it does |
|---|---|
| `info` | `version`, `build` (the `versionCode` of the app), `families` with their `features`, `needsPermission`, `permissionWithoutCode`, `commandsToday` |
| `list` | The paired TVs, each with its state |
| `accountHash` | The `hash` of a paired TV in an `account`; `no_identity` when the TV did not tell which one it is |
| `discover` | Searches one `family`, or all of them: `tvs` with `id`, `family` and `name`. The `id` is the one of `list` for a TV already paired |
| `pairStart` | Starts the pairing with a TV of the search and answers its `method`. `of` (optional) is the paired TV being renewed: a TV that says it is another one answers `another_tv`, and no question is shown. A Samsung TV and a Roku tell it; an Android TV does not, and goes on |
| `pairFinish` | Ends a pairing by code. With `retry`, a mistyped code answers `code_mismatch` and the pairing stays open for the right one; without it, or in the last try, it answers `wrong_code` and ends |
| `pairCancel` | Gives up a pairing |
| `wake` | Opens the session; with `power`, also turns the TV on (wake packet, then its button, once) and answers in `turnOn` what the TV said: `on`, `still_off` or `unknown`. `no_address` is a silent TV that never told its hardware address. A turn-on that another command, leaving the page or its time limit ends early answers `cancelled` or `expired` only when nothing was sent, and `uncertain` otherwise |
| `key` | One key, with `direction` (`SHORT`, `START_LONG`, `END_LONG`) and `maxAgeMs`, which only shortens the limit |
| `text` | The whole text of the field in focus |
| `launch` | Opens a `link` or an `app` of the TV's list |
| `apps` | The apps of the TV |
| `openSettings` | `WIFI` or `SETTINGS`; Android TV with ADB |
| `inputs` | The inputs the TV says it has (`id`, `kind`, `number`, `name`) and the `current` one when it tells; Roku, and Android TV with ADB |
| `selectInput` | Changes to an `input` of that list |
| `allowAdb` | Asks the Android TV to accept this phone by ADB, and ends with the answer |
| `cancelAdb` | Gives up that request |
| `powerOff` | Presses the button once at most; answers `off`, `already_off` or `sent` (not confirmed) |
| `forget` | Removes the TV from this phone |
| `addListener` | Listens to one of the events below |
| `checkPermissions` | The state of the local network permission |
| `requestPermissions` | Always refused (`unsupported`): `discover` and `wake` ask, after the explanation |

| Event | What it carries |
|---|---|
| `tvState` | `id`, `reachable`, `needsPairing`, `needsPermission`, `power`, `app`, `volume` and `adb` (`granted`, `missing`, `pending`; empty in the other families) |
| `tvPairing` | How a pairing without a code ended: `id`, `phase` (`done` or `failed`), `tv`, `error` |
| `tvFound` | A TV of the `discover` still running, as soon as it is known which one it is: `id`, `family` and `name`, with the `id` of the answer. It comes again, with the same `id`, when the name is only known later. `pairStart` with that `id` ends the search |

## Air conditioner without a PC

`UniOverClimate` (package `climate`) lets the site find, connect and control an air conditioner of the current network from the
phone, with no app and no account of the maker. No screen of the site uses it yet.

`ClimateFamily` is the interface of one protocol: search, connect, prove, identity, read, apply, forget. There is one family,
`gree`: JSON messages over UDP 7000, encrypted with a key that the unit gives to who asks for it.

- **Which devices.** The same rule as the TV remote: another device of the private network, never the gateway. An answer from
  another address is ignored.
- **Search.** One broadcast, only in a private network. A unit this phone connected comes with its id of `list` when it answers
  with its key.
- **Encryption.** AES-ECB, and AES-GCM in newer units. Connecting tries both and keeps the one that the unit answers.
- **A command goes once.** `apply` reads the unit, sends the whole state and reads it back. Without an answer it is `uncertain`,
  and nothing sends it again. A unit that does not answer the first reading gets no command; it is searched for once, because
  its address may have changed.
- **On the device.** The units and their keys are in an encrypted file, as the paired TVs.

### A unit that is not on the Wi-Fi yet

The person puts the unit in connection mode. `sendWifi` asks Android for the network that the unit makes, Android asks the
person, and the app sends the unit the name and the password of the Wi-Fi of the home, once. Then the network is given back, in
every ending, and a search finds the unit.

- **The permission.** The manifest has `CHANGE_NETWORK_STATE`, which `WifiNetworkSpecifier` needs and which asks nothing at run
  time.
- **The gateway.** In that network the unit is the gateway. `GreeSetup` allows only that address and only in the network joined
  for this; `AddressRules` is the same.
- **The password** goes to the unit and nowhere else: not to an answer, a server, a file or a log. The
  protocol takes this message as plain JSON, inside the Wi-Fi of the unit.
- **Android 8 and 9** cannot ask for a network this way. `sendWifi` answers `join_by_hand` and sends nothing: the person joins the
  network of the unit in the settings. The app does not deliver the Wi-Fi of the home there.

### Methods and codes

| Method | What it does |
|---|---|
| `info` | `version`, `families`, `needsPermission` and `joins` (this Android can ask for the network of a unit) |
| `list` | The connected `units`: `id`, `family`, `name` |
| `discover` | Searches: `units` with the same fields. It asks for the local network permission, which the page explains first |
| `connect` | Connects a unit of the search by its `id` and answers the `unit` |
| `sendWifi` | Gives `name` and `password` of the Wi-Fi of the home to a unit in connection mode |
| `state` | Reads a unit: `state` and `can` |
| `apply` | Sends `power`, `mode`, `target` and `fan`, all of them; answers as `state`, with what the unit says after it |
| `accountHash` | The `hash` of a unit in an `account`, as for a TV |
| `forget` | Removes the unit from this phone |

`state` has `power`, `mode` (`cool`, `heat`, `dry`, `fan`, `auto`), `target` and `current` in degrees Celsius, and `fan` (`auto`,
`low`, `medium`, `high`); `null` is what the unit does not tell. `can` has `modes`, `fan`, `min`, `max`, `step` and `offTimer`
(always `false`). A setting that the unit does not have is an empty list, and `apply` takes no value for it.

Every refusal is a code of `TvError` or `ClimateCodes`, and nothing is logged:

| Code | When |
|---|---|
| `cloud_only` | The unit answers the search and gives no key or no state: its firmware takes commands only from the cloud |
| `not_paired` | The unit is there and its key is another one, as after a reset: connect again |
| `unreachable` | No answer, and no command was sent |
| `uncertain` | A command, or the Wi-Fi of the home, was sent and the unit did not confirm it |
| `join_by_hand`, `join_refused` | Android 8 or 9; the person refused the network of the unit, or none was there in 60 s |
| `unknown_unit`, `not_found` | An id that is not of `list`; an id that is not of the last searches |
| `busy`, `rate_limited` | The same thing is still being done; too many searches or attempts |
| `unsupported`, `invalid`, `failed` | A setting the unit does not have; a value outside the lists; the unit refused |
| `origin`, `permission`, `no_network`, `hidden`, `cancelled` | As in the TV remote |

The limits are in `ClimateLimits`: 3 s for a search and for the rest before the next, 5 min for the id of a found unit, 2.5 s for
an answer, 60 s for the network of a unit, and 10 connections or deliveries of the Wi-Fi in 10 min.

### Not proven with a real unit

Everything was tested with a fake unit made from public descriptions of the protocol. A real one has to confirm:

- which models and firmwares answer on the local network; many cloud-only ones do not even answer the search, and then nothing is
  found;
- both encryptions, the offset of 40 of the temperature sensor and the units that work in Fahrenheit;
- the network in connection mode: a name of 8 or 9 letters and digits, the password of the manual, the unit as the gateway, and an
  answer to the name and the password before it changes to the other network;
- what a unit that only cools does with `heat`: the protocol does not tell which modes a unit has, so `can` lists all of them.

## Robot vacuum without a PC

`UniOverVacuum` (package `vacuum`) lets the site find, connect and control a robot vacuum of the current network from the phone,
with every computer off. No screen of the site uses it yet. The person gives the key of the robot, or the access of their own free
project at the maker of the platform, with which the app fetches the key.

`VacuumFamily` is the interface of one protocol: search, connect, prove, identity, read, command, forget. There is one family,
`tuya`. What it has in common with the air conditioner is in `HomeUnits` (ids, limits, one thing at a time, the encrypted list) and
`UnitsPlugin` (the bridge), in `tv/core`.

- **Which devices.** The same rule as the TV remote: another device of the private network, never the gateway.
- **Search.** The app listens for 20 s to what the devices announce (UDP 6666, 6667 and 7000) and asks once on 7000. No key is
  needed for it. Lamps and plugs of the platform appear too. A port that another app holds is left out.
- **What is controlled.** Only version 3.3 of the protocol (TCP 6668), and only a product with a profile in `TuyaProfile`: today,
  the 2023 edition of the Smart 700. Any other device is shown with its version and `known: false`, and no connection is opened
  to it. The same number starts one product and pauses another, so there is no profile by default.
- **The key.** `connect` takes the 16 characters of the local key, reads the robot once with it, and only then keeps it. A key that
  the robot refused is not used again by itself while the app is open, because a robot may stop answering after many wrong ones.
- **The key by a project.** `connectByProject` asks the cloud of the maker for a token and then for that one device, whose answer
  has the key, and goes on as `connect`. The access id and the access secret live only in that call: they are not kept, and the
  secret only signs, so it is not sent. Each `region` is one fixed `https` host in `TuyaCloud`. Redirects are not followed, an
  answer has 10 s and 64 KB, one request goes at a time and none goes again by itself. A robot that the app does not control is
  not asked about.
- **A command goes once.** The robot is read, the command is sent and the robot is read again. Without an answer it is
  `uncertain`, and nothing sends it again. A robot that does not answer the reading, or that has another key, gets no
  command; its announcement is looked for once, because its address may have changed.
- **On the device.** The robots and their keys are in an encrypted file, as the paired TVs.
- **The key for a PC.** `giveKey` is `givePermission` of the TV with the key of a robot: the same window, five tries for each
  delivery, 5 minutes, and the same ends in `cancelled`. It answers `{ sealed }`, with the key, the device id, the product, the
  version and the address, all of them already stored. The window shows the name that this phone keeps for the robot. When the
  code is right the robot is read again: `unknown_unit` if it was forgotten, `not_paired` if its name or device id is another. A
  new address or key is the same robot. Before the window: `invalid`, `unknown_unit`, `not_known`, `not_paired` (a part of what
  is sealed is not stored) and `hidden`.

| Method | What it does |
|---|---|
| `info` | `version`, `families` and `needsPermission` |
| `list` | The connected `units`: `id`, `family`, `name` |
| `discover` | Searches: `units` with the same fields, `version` (of the protocol) and `known`. It asks for the local network permission, which the page explains first |
| `connect` | Connects a robot of the search by its `id` and its `key`, and answers the `unit` |
| `connectByProject` | As `connect`, with `accessId`, `accessSecret` and `region` in the place of the `key`: `us` (Western America), `us-e` (Eastern America), `eu` (Central Europe), `eu-w` (Western Europe), `in`, `sg`, `cn`. Since `version` 2 |
| `state` | Reads a robot: `controls` |
| `command` | Sends one `control` with its `value`; answers as `state`, with what the robot says after it |
| `giveKey` | Seals the key of the robot `id` to one PC, by `robotId`, `agentId`, `transferId` and `publicKey`: `sealed`. Since `version` 3 |
| `accountHash` | The `hash` of a robot in an `account`, as for a TV |
| `forget` | Removes the robot and its key from this phone |

`controls` is the list that the API gives for an air conditioner: `id`, `kind`, `place`, `label`, `value`, and `options` or `unit`
when there are any. A `null` value is what the robot does not tell. The kind `action` is new: it has no value, and `command` takes
none for it. An `info` whose value is a word has `options` too, with the label of each word.

| Control | Kind | Values |
|---|---|---|
| `cleaning` | `switch` | `true` starts, `false` pauses |
| `dock`, `locate` | `action` | |
| `state` | `info` | `standby`, `cleaning`, `rooms`, `edges`, `paused`, `returning`, `charging`, `charged`, `sleeping`, `going`, `arrived`, `lost`, `manual` |
| `battery` | `info` | % |
| `suction`, `water` | `choice` | `off`, `low`, `medium`, `high` |
| `error` | `info` | `none`, or the first one that the robot tells; `other` when the profile has no word for it |
| `minutes`, `area` | `info` | min and m² |

The codes are the ones of the air conditioner, except the ones of its Wi-Fi and `cloud_only`, with these differences:

| Code | When |
|---|---|
| `not_known` | The version or the product is not one that the app controls. Nothing was sent |
| `not_paired` | The key is not the one of the robot: it was mistyped, or the robot was paired again, which changes it |
| `unreachable` | No answer that can be read, and no command was sent |
| `project_refused` | The maker does not take the access id or the access secret |
| `wrong_region` | The project is of another data center, or did not turn this one on |
| `not_linked` | The project does not see this robot: the account of the app is not linked to it |
| `project_ended` | The trial of the project ended, or the project may not make this call |
| `offline` | The cloud of the maker did not answer in time, or the answer was cut |
| `failed` | Also an answer of the maker that the app does not know, or without a key |

Still to see with a real robot: everything above was tested with a fake one, made from public descriptions of the protocol. How a
robot answers a wrong key matters most: one that closes the connection without a word is `unreachable`, not `not_paired`. The
cloud of the maker was a fake one too, and the meaning of its numbers comes from public reports: some say that 28841107, here
`wrong_region`, also comes when the trial ended.

## Turning the TV off at a time

`UniOverSchedule` (package `schedule`) turns off a TV this phone paired, at the time chosen in the power sheet of the site,
with the app closed and no PC (ADR 0048). One side keeps the timer: the server and the agent while the agent is online,
otherwise the phone, if it reaches the TV. The sheet says which. The phone has to be on and in the network of the TV at that
time and, after a restart, unlocked once.

- **The alarm.** `setAlarmClock`, with `USE_EXACT_ALARM` (`SCHEDULE_EXACT_ALARM` on Android 12). Android leaves deep sleep for
  it, and shows it as the next alarm of the phone. Alarms are set again after a restart, an update and at each opening.
- **When it rings.** `TimerReceiver` starts `TimerService`, a foreground service of the type `connectedDevice`, without the
  page. It uses the families of the remote, reads the power and presses the button once at most. A Roku has no turning off.
- **Never repeated.** What is about to be sent is written down first. A TV out of reach is tried again only while nothing
  was sent; a send without a certain end stays `uncertain`.
- **Never late.** Past the limit, or with the phone off at the time, it ends as `missed`.
- **The result.** The sheet shows it, and a notification does when the app is not on the screen. The permission for
  notifications is asked once, after a timer is set; a refusal changes nothing else.

| Method | What it does |
|---|---|
| `get` | `active` (`pending` or `sending`) and `last` (`off`, `already_off`, `uncertain`, `missed`, `failed`) of the TV `id`, each with `dueAt` in ms |
| `set` | Sets the timer of the TV `id` to `dueAt`, in place of the one it had |
| `cancel` | Removes it; `busy` when it is already being sent |

Refusals are the codes of `TvError`, or `no_alarm` when Android does not let the app set one. Limits, in `ScheduleLimits`:

| Limit | Default | Field |
|---|---|---|
| Farthest time | 24 h | `maxAheadMs` |
| Latest turning off after the time | 10 min | `maxLateMs` |
| Alarm accepted before its time | 5 s | `earlyMs` |
| TV out of reach: whole time, between tries | 2 min, 10 s | `tryForMs`, `tryEveryMs` |
| Phone kept awake: by one alarm, until the service starts | 4 min, 10 s | `awakeMs`, `handoverMs` |

Not verified on a device: hours of deep sleep, the battery savers of each maker and the local network permission of
Android 17 with the app closed. A Samsung TV in standby may not accept the session, and then ends as `failed`.

## The end of a rest

In a workout the page vibrates when the rest between two sets ends. With the screen locked, or another app in front,
`UniOverRest` (package `schedule`) tells it: a notification that vibrates with the pattern of the page, makes no sound and
opens the workout when touched. With the app on the screen only the page tells it.

- **One at a time.** `set` takes `at` (ms since 1970) in place of the one before; `cancel` also takes the notification away.
  The site calls them when a rest starts, gets more time, is skipped or ends, and when the workout ends.
- **The alarm.** `setExactAndAllowWhileIdle`: it also rings while the phone saves battery, and Android does not show it as the
  next alarm. In deep sleep Android gives an app one of these every nine minutes at most; the screen used between two sets
  keeps the phone out of it.
- **Nothing is kept.** After a restart of the phone nothing is set again.
- **The permission.** The one for notifications is asked once in all, at the first rest or timer. A refusal changes nothing
  in the page.

Refusals are `origin`, `invalid` and `no_alarm`. Limits, in `RestLimits`:

| Limit | Default | Field |
|---|---|---|
| Farthest end of a rest | 30 min | `maxAheadMs` |
| Latest notification after the end | 60 s | `maxLateMs` |

Not verified on a device: the notification after minutes with the screen off.

## Sharing into the app

The app is in the Android share sheet for plain text. `MainActivity` opens the site's own share page, the one the web
manifest declares as `share_target`, with the shared title and text; a text that is only a link goes as `url`.
`ShareRules` treats the share as untrusted: other types, files and extras are ignored, each field is cut at the web
limit and encoded, and the address is always on the site origin. The JVM tests compare the path, the parameter names
and the limit with the web sources.

## Phone functions

The screens use the standard functions of a browser. `UniOverPhone` (package `phone`) gives the app the ones a WebView does
not do, and the site's `core/native/phone-functions.ts` completes `navigator` with them at start-up. What the WebView does by
itself stays its own: the app answers only for a function that does not exist there, or that the WebView refuses with
`NotAllowedError`. A browser, and an app version without the plugin, stay as they are.

| Function | In the app |
|---|---|
| `navigator.share`, `canShare` | The share sheet of Android, with title, text, link and files. Closing it rejects with `AbortError` |
| `navigator.wakeLock` | The screen stays on until the page releases it or is hidden, another page loads or the app leaves the screen |
| `navigator.clipboard.readText` | The text of the clipboard, once per tap and up to 5 s after it |
| `navigator.vibrate` | The WebView does it; the manifest has `VIBRATE`, which asks nothing at run time |
| `<input type="file">` | Capacitor opens the camera app for `capture` with `image/*`, otherwise the file picker |

- **Same guards.** `MainActivity` hands the plugin the checks of `FilesPlugin` and `FileRules`. Refusals are the codes of
  `PhoneError`, and nothing is logged.
- **Files.** JPEG, PNG, WebP, JSON, CSV and plain text. The copies are in the cache of the app, and only the chosen app can read
  them. A cancelled share removes them at once; the others go after an hour, at the next share or opening.
- **Tap.** The app sees the touch itself, so the page cannot claim one. A click made by an accessibility service is not a
  touch: the page then asks the person to paste by hand.
- **Camera.** The camera app takes the photo, so the app does not declare `CAMERA`: once declared, Android would ask for it even
  to open that app. The `<queries>` entry of the manifest lets Capacitor find the camera app.

## Test and build

```sh
npm ci
npm test
```

The APK is built in CI, not on developer machines: `npm ci`, `npm run sync` (copies `www/` and the resolved
config into the Android project) and then Gradle in `android/`. `versionName` comes from the repository `VERSION`
file. `versionCode` is that version times 2,000 plus the `appBuildNumber` Gradle property (the workflow run number),
so a later build never has a lower code. `./gradlew testReleaseUnitTest` runs the JVM tests. CI runs them
before the build and fails when none ran.

### On an emulator

`android/app/src/androidTest` has the tests that need a real Android system: the keys and the encrypted files of the Android
Keystore, the TLS handshake with those keys, one pairing and one key press per TV family, the first opening without
network, the back button, a 30 MB file saved in pieces, and an update: the app installed over itself with the remote open. The
TVs are the fake ones of `src/test`, compiled from the same files, on loopback
inside the app. The workflow `app-device.yml` runs them on the oldest supported API level and on a recent one; it is a check
of its own.

- **The build.** The tests run on the release build, signed with the debug key. The shrinker does not see the tests, so
  `-PdeviceTests` adds `src/androidTest/keep.pro`, which keeps only the classes they name; one that is missing there fails as
  a class or method not found. The run ends by opening the APK that ships, built without that file.
- **The update.** Android ends the process, so `run.sh` drives it from outside: `remote-page.mjs` asks the page by DevTools, which
  only the images of the emulator open, and `AppUpdateDeviceTest` has one test for each side. Without network, the page is the
  packaged one, which tells the address that did not open.
- **By hand**, with an emulator running and Node 22 or newer. Put the APKs in one folder and call the script, which refuses a
  real phone because it removes the installed app:

```sh
cd android
./gradlew assembleRelease                                           # app/build/outputs/apk/release -> app-release.apk
./gradlew assembleRelease assembleReleaseAndroidTest -PdeviceTests  # the same folder -> app-device.apk
                                                                    # apk/androidTest/release -> app-tests.apk
bash app/src/androidTest/run.sh <folder of the APKs> <folder of the report>
```

### Opening times

`tools/app-speed.mjs` opens the app again and again and prints the median, the lowest and the highest time of each step: the
process, the first frame, the page asked, its first byte, its first paint, its content and the first tap it answers. It
measures the first opening after the installation, the cold start, the warm start and the return from the background, on the
start page without an account. It needs Node 22 and `adb`. The workflow `app-speed.yml` runs it on an emulator; it starts by
hand only, and `compare` measures another branch or commit on the same emulator.

```sh
node tools/app-speed.mjs --apk app.apk                              # an emulator
node tools/app-speed.mjs --apk before=old.apk --apk after=new.apk   # two builds, taking turns
node tools/app-speed.mjs --only cold,warm,return                    # a phone on a cable, with the installed app
```

- **On a phone** it refuses to remove the installed app, with its account and paired TVs, unless `--wipe` is given.
- **What the app has to allow.** The times of the page come from its DevTools, which the images of the emulator always open
  and a phone does not. For a phone, build an APK for this only: after `npm run sync`, add `"webContentsDebuggingEnabled": true`
  to `android` in `android/app/src/main/assets/capacitor.config.json`, which is not in the repository. Never publish that APK.
- **The emulator is not a phone.** It has no graphics card, so the script makes its WebView draw without one. Compare two builds
  of the same run, not the times of two runs.

Release signing uses `UNIOVER_APP_STORE_FILE`, `UNIOVER_APP_STORE_PASSWORD`, `UNIOVER_APP_KEY_ALIAS` and
`UNIOVER_APP_KEY_PASSWORD` (Gradle properties or environment variables). Without them the APK is signed with the
debug key.

### A new app on the site

The site serves one fixed build at `/instalar/uniover.apk`, not the rolling `app-android-preview`. To publish a new one:

1. Run the workflow "Android app" (`app-android.yml`) on the commit to publish, with
   `channel_tag=app-android-<first 9 digits of the commit>`. It creates the pre-release with `uniover-app.apk` and
   `uniover-app.apk.sha256`.
2. In `apps/web/public/instalar/app.json`, change `source` to the address of that `uniover-app.apk` and `sha256` to the hash in
   `uniover-app.apk.sha256`. The image build downloads the file and stops when the hash differs.
3. In the same file, change `build` to the `versionCode` of that APK, which `aapt2 dump badging uniover-app.apk` shows. It is the
   version times 2,000 plus the run number of the workflow. The installed apps with a lower one are offered the new app, so a
   number higher than the real one would offer it for ever. The first one above
   17806144 has to be built from a commit with the name `UniOver`: it is what turns on the screen of the old installations.

Never run the workflow again with a tag that `app.json` already names: it replaces the file, and the next image build stops.

## Parameters

| Parameter | Default | Where |
|---|---|---|
| Color before the first paint of the site | `#F2F5F1`, dark `#101512` | `page_background` in `android/app/src/main/res/values/page.xml` and `values-night/page.xml` |
| Site origin | `https://uniover.onrender.com` | `app.config.json` (`siteOrigin`) |
| App id | `br.uniover.app` | `capacitor.config.js`, `android/app/build.gradle` |
| User agent token | ` UniOverApp/<VERSION>` | `capacitor.config.js` (`android.appendUserAgent`) |
| Passkeys in the WebView | `true` | `android/app/src/main/res/values/bools.xml` (`passkeys_in_webview`) |
| Largest file saved at once from the site | 20 MB | `NATIVE_SAVE_MAX_BYTES` (web) |
| Largest file saved in pieces (the site brings up to 200 MB from the PC, `receiveBytes`) | 1 GB | `PieceSaves.MAX_FILE_BYTES`, same as `NATIVE_SAVE_PIECES_MAX_BYTES` (web) |
| Largest piece | 1 MB | `PieceSaves.MAX_PIECE_BYTES`, same as `NATIVE_SAVE_PIECE_BYTES` (web) |
| Time without a piece that ends a save | 2 min | `PieceSaves.IDLE_MS` |
| Saves in pieces at the same time | 1 | `PieceSaves` |
| Share page | `/videos/compartilhar` | `ShareRules.SHARE_PATH`, same as `share_target` in the web manifest |
| Longest shared field | 4096 characters | `ShareRules.MAX_FIELD_LENGTH`, same as `MAX_SHARE_PARAM_LENGTH` (web) |
| Shortest time between two events of a held volume button | 250 ms (100 to 2,000) | `VolumeKeys.DEFAULT_REPEAT_MS`; the page may send `repeatMs`, and the TV remote sends its `repeatIntervalMs` |
| Largest share: files together, number of files | 20 MB, 10 | `MAX_BYTES`, `MAX_FILES` in `ShareRequest` and in `phone-functions.ts` (web) |
| Longest shared text, longest clipboard text read | 100,000 characters | `ShareRequest.MAX_TEXT`, same as `MAX_TEXT` (web); `UniOverPhone.MAX_CLIPBOARD` |
| Time a tap allows reading the clipboard | 5 s | `TapWindow.TAP_MS` |
| Time a shared copy stays in the cache | 1 h | `SharedFiles.KEEP_MS` |
| Volume buttons control the TV | on | switch in the TV page's menu (`HARDWARE_VOLUME_KEY` on the device) |
| Where the key TVs know the phone by is kept | `keystore` (or `wrapped`, a software key encrypted on disk) | `tv_key_mode` in `android/app/src/main/res/values/strings.xml`; changing it needs a new pairing |
| Time the page has to answer the back gesture | 300 ms | `BACK_ANSWER_MS` in `MainActivity` |
| Time between two automatic tries of the offline page | 5 s | `RETRY_MS` in `www/offline.js` |
| Permission of a TV for a PC of the account without the code of the PC | `false` | `TV_PERMISSION_WITHOUT_CODE` in `android/app/build.gradle`, a fixed value that no property changes; on, a taken API can read the token of the TV |
| Build number | `0` | `-PappBuildNumber=<n>` (Gradle property) |

Limits of the TV remote, in `TvLimits`. The page cannot change them:

| Limit | Default | Field |
|---|---|---|
| Search, and rest before the next one | 8 s, 10 s | `searchMs`, `searchGapMs` |
| Life of the id of a found TV | 5 min | `foundTtlMs` |
| Search by port: connections at once in each family, wait for each | 32, 500 ms | `sweepThreads`, `sweepTimeoutMs` |
| Search by port: times an address that stays silent is asked, within the search | 2 | `sweepPasses` |
| Pairing starts | 5 in 10 min | `pairStarts`, `pairWindowMs` |
| Wait for the code or for "Allow" | 2 min | `pairWaitMs` |
| Codes in one pairing, while the phone notices the mistake before sending | 3 | `pairTries` |
| Giving the permission of a TV to a PC, from the call to the right code | 5 min | `permissionMs` |
| Wrong codes of one delivery; deliveries remembered, time since the last wrong code | 5; 64, 1 h | `TRIES`, `DELIVERIES`, `KEEP_MS` in `WrongCodes` |
| TLS handshake, or pairing messages on each side of the code | 15 s | `exchangeMs` |
| Keys per second, commands waiting per TV | 12, 6 | `keysPerSecond`, `queue` |
| Oldest key still sent | 1.5 s | `keyMaxAgeMs` |
| Connection to a TV | 5 s | `connectMs` |
| Silence that ends an Android TV session; a Samsung TV is checked after half of it | 16 s | `silenceMs` |
| Wait to confirm that the TV turned off | 4 s | `powerOffConfirmMs` |
| Session closes after hiding the app, after no use | 30 s, 5 min | `hiddenCloseMs`, `idleCloseMs` |
| The TV opens again when the app comes back, if it was used in the last | 150 s | `frontUsedMs` |
| Longest text, longest app name | 200, 255 characters | `textMax`, `appMax` |
| State changes sent to the page | 20 per second | `statesPerSecond` |
| Pause after which an unrelated text starts a new field | 20 s | `textIdleMs` |
| ADB: connection, one command | 3 s, 5 s | `adbConnectMs`, `adbCommandMs` |
| ADB: longest output of a command | 512 KB | `adbOutputMax` |
| ADB: wait for the notice of the TV | 90 s | `adbAllowMs` |
| ADB: tries on a TV that does not keep the permission for good, then one per interval | 3, 24 h | `LASTING_TRIES`, `LASTING_RETRY_MS` in `AdbTvs` |
| Start of the remote service: whole wait, time between tries | 20 s, 1 s | `restartMs`, `restartProbeMs` |
| Rest after each start that did not help; the last one repeats | 1, 2, 5, 10 min | `restartRestMs` |
| Wait for the TV to tell its volume before ADB asks | 2 s | `volumeWaitMs` |
| UDP ports of the wake packet | 9, 7 | `wakePorts` |
| Turning a TV on: whole wait, rest between tries and least time between two wake packets | 50 s, 1 s | `wakeWaitMs`, `wakeRetryMs` |
| Turning a Samsung on: whole wait, time for the packet to work before the button, least time between two presses | 65 s, 4 s, 60 s | `wakeWaitMs`, `wakeSettleMs`, `powerOnRepeatMs` in `SamsungOptions` |
| Wait for the TV to say that it is on after the button, rest between two questions | 10 s, 500 ms | `powerOnConfirmMs`, `powerOnPollMs` |

The ports, times and sizes of one family are in `Ports` (Android TV), `SamsungOptions` and `RokuOptions`.

Changing the origin also means updating the three addresses in `android/app/src/main/res/xml/shortcuts.xml`
(Android accepts only literals there; the tests point out the mismatch). Changing the app id also means updating
`shortcuts.xml` and the Java package.

## Not covered yet

- **No family was tried with a real TV.** Android TV, ADB, Samsung and Roku were tested only with simulated TVs
  (`FakeAndroidTv`, `FakeAdbd`, `FakeSamsungTv`, `FakeRoku`), in the JVM and, for one pairing and one key press of each
  family but ADB, on an emulator. The page the site saved for an opening without network was seen only in a browser with a
  simulated plugin. Still to see on a phone:
  - Android TV: the answer of a real TV to the handshake and to the ADB signature, which the emulator checks against the
    protocol, and the PC and the phone paired at the same time, and the ADB permission that
    stays after 7 days without use;
  - Samsung and Roku: how each model answers the pairing, the text, the apps and the volume;
  - all: that the identity of `accountHash` is the same on two phones and after the TV restarts;
  - all: the Android 17 permission, the search on real Wi-Fi, the key delay and, where there is `wake`, waking from standby;
  - Samsung: that 4 s are enough for the packet to turn it on before the button, and that 65 s cover a TV that was just
    turned off.
- Turning on a TV connected by cable: only its Wi-Fi address is kept, and the packet goes to that one. Turning a TV on through
  a device connected to it by HDMI does not exist either.
- The phone functions were tested in the JVM and with a simulated WebView. Still to see on a phone: the vibration, the share
  sheet with a photo in other apps, the screen staying on, the notice Android shows when the clipboard is read, and the photo
  of the camera app reaching the page.
- Saving in pieces was tested in the JVM, on emulators and in a browser with a simulated plugin. Still to see on a phone: a
  large file of the PC, a full disk and the app killed in the middle of a save.
- App Links are verified only in an APK signed with the certificate listed in
  [`assetlinks.json`](../web/public/.well-known/assetlinks.json). One signed with another key, such as the debug key, is not.
- Passkeys inside the app need that same certificate, plus a WebView version with web authentication support.
  Android identifies an app to the server by its signing certificate (`android:apk-key-hash:<hash>`), not by the site
  address. The API accepts that origin for the certificates in `Modules:Identity:Passkeys:AndroidCertSha256`, written as
  in `assetlinks.json`; the default is the certificate of the official app, and a test keeps both equal. An app signed
  with another key needs its fingerprint in both places. Setting `Modules__Identity__Passkeys__AndroidCertSha256__0` to
  an empty value turns the app's origin off.
