# Changelog

## [0.94.0](https://github.com/n33miaz/uniover/compare/v0.93.1...v0.94.0) (2027-01-02)

### Bug Fixes

* **app:** keep secrets out of the bridge log


### Devices 0.84.0

#### Bug Fixes

* **devices:** keep the sign-in credential in use
* **api:** keep replies of a replaced link
* **api:** stop waiting for an ended link
* **api:** keep a clipboard read on a swap


### TV 0.69.1

#### Bug Fixes

* **tv:** discard a pairing accepted too late
* **tv:** switch to another connected pc
* **tv:** switch only to an allowed pc
* **api:** keep a delivery that a mute pc missed


### Training 0.49.3

#### Maintenance

* no user-facing changes


### Web 0.91.0

#### Bug Fixes

* **devices:** keep the sign-in credential in use
* **web:** retry only for the same account
* **web:** send only for the same account


### Agent 0.78.0

#### Features

* **agent:** keep the key of a robot vacuum and read and command it

#### Bug Fixes

* **devices:** keep the sign-in credential in use
* **agent:** ask features with only net wake

## [0.93.1](https://github.com/n33miaz/uniover/compare/v0.93.0...v0.93.1) (2027-01-02)


### Devices 0.83.0

#### Features

* **tv:** announce the phone permission to pcs
* **pc:** drop delivered copies after a delay
* **devices:** mark pc input from its owner

#### Bug Fixes

* **tv:** drop only the named phone permission
* **pc:** give ice servers to files and sign-in
* **web:** keep focus and block closed file send
* **devices:** bound the handover and the shutdown


### TV 0.69.0

#### Features

* **tv:** announce the phone permission to pcs

#### Bug Fixes

* **tv:** drop only the named phone permission
* **tv:** look on other networks and name the cause
* **tv:** bound stored apps and guard json numbers
* **tv:** ask before replacing a saved phone tv


### Training 0.49.2

#### Bug Fixes

* **tv:** bound stored apps and guard json numbers


### Shopping 0.5.2

#### Maintenance

* no user-facing changes


### Web 0.90.0

#### Features

* **devices:** mark pc input from its owner

#### Bug Fixes

* **tv:** drop only the named phone permission
* **web:** keep focus and block closed file send
* **web:** renew again when the network returns


### Agent 0.77.0

#### Features

* **tv:** announce the phone permission to pcs
* **pc:** drop delivered copies after a delay
* **agent:** size what a pc cleanup could free
* **devices:** mark pc input from its owner

#### Bug Fixes

* **tv:** drop only the named phone permission
* **tv:** look on other networks and name the cause
* **pc:** give ice servers to files and sign-in
* **pc:** keep file refusals and lock icon cache
* **agent:** release keys held by an ended program
* **pc:** bind file notices to the pairing

#### Performance Improvements

* **agent:** connect before the windows setup

## [0.93.0](https://github.com/n33miaz/uniover/compare/v0.92.0...v0.93.0) (2027-01-02)


### Features

* **climate:** send the public api key by default
* **climate:** turn the home modules on


### Bug Fixes

* **ci:** hold an old push of unknown order
* **app:** keep a silent samsung tv paired
* **app:** pair again only the tv of the record
* **climate:** erase the token with the module
* **contracts:** compare with the newest release
* **tests:** create vacuum tables in people kit


### Identity 0.53.0

#### Features

* **identity:** preview account invites
* **people:** turn Ar and Aspirador on per person
* **settings:** put the name first in profile
* **settings:** start security by the sessions
* **usage:** filter the use by thing
* **family:** show a member's use to the head
* **identity:** count and rank session ends
* **identity:** prove the recovery e-mail works
* **identity:** always confirm a qr sign-in

#### Bug Fixes

* **identity:** let family accounts use own pc
* **identity:** first home save and gmail tokens


### Devices 0.82.0

#### Features

* **web:** keep the step across an account change
* **web:** word the windows help for before
* **web:** show who will own the computer
* **contracts:** add the pc files access messages
* **api:** read and turn off the pc files
* **web:** show if the pc files are on
* **theme:** fade the colors of a theme choice
* **settings:** open folds softly in one style
* **devices:** keep versions inside more actions
* **contracts:** carry one id for each touch
* **usage:** filter the use by thing

#### Bug Fixes

* **web:** say accept on the pc while it waits
* **pc:** drop the windows mouse label
* **pc:** paste with shift and insert
* **pc:** keep one paste button in the clipboard
* **pc:** type a pasted line instead of pasting it
* **web:** read again if the pc files are on
* **web:** keep the turn off to the pc it asked
* **api:** pass the id of a touch to the agent
* **web:** send one id for each touch of the tv
* **devices:** always end sign-in screen access
* **pc:** cancel only the sign-in confirmation
* **web:** say the real reason of a refusal
* **api:** move the pc before the server leaves
* **web:** use one name across install pages
* **api:** keep replies when the server is replaced
* **pc:** end the files bar with the screen
* **pc:** paste only on the pc chosen at the tap


### TV 0.68.0

#### Features

* **tv:** keep the app icons of an account
* **tv:** expect the power state at the tap
* **tv:** gray the remote of a tv that is off
* **tv:** say that the pc is on another tv
* **tv:** show one entry for the same tv
* **tv:** open a tv through its pc by itself
* **contracts:** carry one id for each touch
* **usage:** filter the use by thing

#### Bug Fixes

* **tv:** end the permission need with its pc
* **tv:** park a tv before its pc switches
* **tv:** fit the menu entry on narrow screens
* **tv:** look for the apps again by themselves
* **tv:** draw the tile of an app without an icon
* **tv:** take the missing icons when joining
* **tv:** never pair another tv by itself
* **tv:** know the tizen ids that have a dot
* **tv:** keep the apps when the tv turns off
* **api:** pass the id of a touch to the agent
* **web:** send one id for each touch of the tv
* **tv:** hold the update under the finger
* **tv:** close the notice when the pc is back
* **tv:** tell a returning server from no network
* **tv:** keep phone data safe on a join
* **tv:** show a delivery only to its account
* **tv:** keep siri app keys after a join
* **tv:** park a tv when its pc picks another
* **tv:** do not show an unconfirmed tv as on
* **web:** say the real reason of a refusal
* **tv:** replace a tv only when it is named
* **tv:** limit the app icons kept per account
* **tv:** confirm a tv with a new certificate
* **tv:** keep permission buttons in one line

#### Performance Improvements

* **tv:** list the apps in one command


### Web 0.89.0

#### Features

* **web:** ask before leaving the open account
* **web:** say who sees the account of an invite
* **web:** link the last step to the own use
* **contracts:** add the pc files access messages
* **api:** read and turn off the pc files
* **identity:** preview account invites
* **climate:** make the token key on the server
* **people:** turn Ar and Aspirador on per person
* **theme:** fade the colors of a theme choice
* **settings:** one theme card with the pc frame
* **settings:** draw the new order while loading
* **settings:** simple list with theme on top
* **settings:** lap the theme light once a visit
* **settings:** open folds softly in one style
* **settings:** put the name first in profile
* **settings:** start security by the sessions
* **settings:** order the folds of the system
* **home:** one large card and a bar with names
* **pwa:** draw the new home while it loads
* **home:** lift the icon that is dragged
* **climate:** give daily functions a quick key
* **climate:** match the header of the tv remote
* **climate:** soften the remote and its motion
* **contracts:** carry one id for each touch
* **family:** show a member's use to the head
* **family:** add icons, shapes and focus helpers
* **family:** simpler screens with soft motion
* **family:** draw the pc as a notebook
* **usage:** add the shared week and paged list
* **family:** show the time and acts of a person
* **settings:** show what each family sees
* **home:** use the settings icon of the remote
* **family:** list the other accounts
* **web:** add air and vacuum tours
* **web:** refuse a dead invite before the form
* **identity:** count and rank session ends
* **identity:** prove the recovery e-mail works
* **identity:** always confirm a qr sign-in

#### Bug Fixes

* **tv:** fit the menu entry on narrow screens
* **web:** say accept on the pc while it waits
* **tv:** never pair another tv by itself
* **web:** ask again about an air found off
* **home:** keep the room of the state line
* **home:** align the cards and the drawing
* **climate:** finish the soft look of the remote
* **web:** send one id for each touch of the tv
* **tv:** hold the update under the finger
* **tv:** close the notice when the pc is back
* **tv:** tell a returning server from no network
* **pc:** cancel only the sign-in confirmation
* **web:** name the member routes in telemetry
* **web:** open a late bar without a flash
* **family:** draw the wait as tall as the page
* **usage:** make the whole day a target
* **home:** keep the place of the pc in the bar
* **web:** try the pc again as soon as it returns
* **web:** use one name across install pages
* **family:** keep the sign-in button in one line
* **family:** keep the room of the last words
* **web:** say the inviter sees member activity
* **pc:** end the files bar with the screen
* **web:** unblock owner sheet tests and shadow
* **web:** expect the real reason of a refusal


### Agent 0.76.0

#### Features

* **agent:** tell the app the pc waits
* **contracts:** add the pc files access messages
* **agent:** grant the pc files to the account
* **agent:** switch the pc files in the tray
* **agent:** list pc files in the install consent
* **contracts:** carry one id for each touch

#### Bug Fixes

* **agent:** send the tv power signal sooner
* **agent:** notice a tv turned on or off sooner
* **agent:** split samsung icons by message size
* **agent:** match each samsung icon to its app
* **agent:** keep samsung icons and log them
* **agent:** refuse with accept on pc code
* **agent:** refuse an impossible grant date
* **agent:** reload the files lists at takeover
* **agent:** do a repeated touch only once
* **agent:** keep sign-in access off when off
* **agent:** say that giving up changed nothing
* **agent:** keep logs when a copy fails
* **agent:** drop a removed tv permission
* **agent:** refuse unread tv app protection
* **agent:** stop a timing failure in phone tests
* **api:** move the pc before the server leaves
* **agent:** bound samsung icon replies
* **agent:** keep refusals of pc files in force
* **agent:** use explicit test import

## [0.92.0](https://github.com/n33miaz/uniover/compare/v0.91.0...v0.92.0) (2027-01-01)


### Features

* **contracts:** tighten the tv permission rules
* **app:** seal the tv permission for a pc


### Bug Fixes

* **app:** wait for network before going offline
* **mobile:** bind tv wakes to their request
* **mobile:** enforce tv wake deadlines
* **mobile:** end tv lock waits on cancellation
* **android:** delay the Samsung accept notice
* **tv:** stop power-on wait when request ends
* **app:** say when a tv request was ended
* **deploy:** bound publication staleness
* **devices:** list the sign-in agent route
* **app:** look at the bridge that is in use
* **app:** keep a tv permission out of the log
* **app:** show the tv when giving permission


### Identity 0.52.0

#### Features

* **tv:** follow a joined tv record in the app
* **api:** add access before the first sign-in

#### Bug Fixes

* **web:** follow joined tvs on every list read
* **devices:** tie the approval to one connection


### Devices 0.81.0

#### Features

* **pc:** bring the arrow keys to the bottom bar
* **web:** unlock a pc before the first sign-in
* **api:** add access before the first sign-in
* **contracts:** carry the phone tv permission
* **contracts:** describe the sign-in access

#### Bug Fixes

* **api:** log why a relay key request fails
* **api:** cancel relay keys no offer claimed
* **web:** draw five keys in the pc skeleton
* **web:** follow joined tvs on every list read
* **web:** take the pad lines from a token
* **devices:** tie the approval to one connection
* **agent:** say why a tv permission fails
* **web:** smooth the pc switch motion
* **devices:** check the credential on admission
* **devices:** promote a credential on opening
* **devices:** prove only a live connection
* **devices:** keep the place of a live setup
* **devices:** limit messages per channel
* **devices:** audit an unknown PC the same way
* **devices:** answer 404 to anyone while off
* **tv:** name the tv of a permission request
* **devices:** end sign-in access with its session
* **devices:** end access with the lock or account
* **devices:** open each sign-in channel on its own
* **web:** match the sign-in channels of the pc
* **devices:** end sign-in screen link on revoke


### TV 0.67.0

#### Features

* **api:** tell where a joined tv record went
* **tv:** follow a joined tv record in the app
* **contracts:** carry the phone tv permission
* **contracts:** settle the tv access rules
* **web:** draw the pairing on the big tv
* **web:** redraw the tv pairing sheet
* **tv:** let the owner join two tv records
* **tv:** keep joined keys and usage in sight
* **tv:** store the deliveries to a pc
* **tv:** carry the phone permission to the pc
* **tv:** take the phone permission back
* **tv:** keep the drop when a tv or a pc goes
* **web:** call the phone access routes
* **web:** give the phone permission once to a pc
* **web:** offer the phone permission on the tv
* **tv:** remember the tv that a pc left
* **tv:** note who touched the page of a tv
* **tv:** open a tv through its pc

#### Bug Fixes

* **web:** do not call a silent phone tv off
* **web:** offer a pc for a tv paired by phone
* **web:** offer to turn on a silent tv
* **web:** turn the power key green when tv is off
* **web:** align the tv control edges
* **web:** close the tv keyboard on a second tap
* **web:** follow joined tvs on every list read
* **agent:** say why a tv permission fails
* **web:** look for a tv through online pcs
* **web:** keep the tv page still during pc search
* **tv:** name the tv of a permission request
* **web:** keep the same tv answers on one line
* **web:** keep the code boxes clear of the text
* **contracts:** refuse a tv id with a line break
* **web:** keep the tv shortcut row height
* **web:** say when the pc is on another tv
* **web:** keep the same tv answers on one line
* **tv:** keep the siri keys of a joined tv
* **tv:** let the database sleep with permissions
* **tv:** look at the pc behind a request
* **tv:** stop two timing failures in the tests


### Training 0.49.1

#### Maintenance

* no user-facing changes


### Shopping 0.5.1

#### Maintenance

* no user-facing changes


### Web 0.88.0

#### Features

* **api:** tell where a joined tv record went
* **pc:** bring the arrow keys to the bottom bar
* **tv:** follow a joined tv record in the app
* **web:** unlock a pc before the first sign-in
* **web:** redraw the tv permission sheet
* **contracts:** carry the phone tv permission
* **contracts:** settle the tv access rules
* **web:** draw the pairing on the big tv
* **web:** redraw the tv pairing sheet
* **tv:** let the owner join two tv records
* **tv:** keep joined keys and usage in sight
* **contracts:** describe the sign-in access
* **web:** label the phone access in the trail
* **web:** call the phone access routes
* **tv:** open a tv through its pc

#### Bug Fixes

* **web:** correct PC channel security text
* **web:** keep the tv channel on a short hide
* **web:** turn the power key green when tv is off
* **web:** draw five keys in the pc skeleton
* **web:** align the tv control edges
* **web:** close the tv keyboard on a second tap
* **web:** follow joined tvs on every list read
* **web:** take the pad lines from a token
* **devices:** tie the approval to one connection
* **web:** pass the target only when there is one
* **web:** align the climate pill with the tv
* **agent:** say why a tv permission fails
* **web:** smooth the pc switch motion
* **web:** match tv skeleton to the control edges
* **web:** keep the tv page still during pc search
* **web:** fit the invite end date at 360 px
* **web:** keep the same tv answers on one line
* **web:** keep the code boxes clear of the text
* **web:** keep the tv shortcut row height
* **web:** wait for update search before reload
* **web:** match the sign-in channels of the pc
* **web:** list the sign-in routes in telemetry
* **web:** say when the pc is on another tv
* **web:** align the kept name label


### Agent 0.75.0

#### Features

* **agent:** allow hybrid DTLS on direct channel
* **agent:** prepare post-quantum signature
* **agent:** log each samsung tv open step
* **agent:** serve the sign-in screen before logon
* **agent:** open the startup task as uniover
* **agent:** add the sign-in access installer
* **contracts:** carry the phone tv permission
* **contracts:** settle the tv access rules
* **agent:** use the tv permission of the phone
* **agent:** prove the phone permission on the tv
* **agent:** carry the sign-in access in setup
* **agent:** ask for the sign-in credential
* **agent:** offer the sign-in access in setup
* **agent:** turn the sign-in access on and off

#### Bug Fixes

* **agent:** end start deadlines without a launch
* **agent:** follow redirects on manifest fetch
* **agent:** refuse ice servers at start
* **agent:** log why a new version is waiting
* **agent:** start faster after the sign-in
* **agent:** release unused tray window class
* **agent:** recheck sign-in access before output
* **agent:** verify the sign-in service identity
* **agent:** reuse a kept tv permission
* **agent:** type only under a live approval
* **agent:** stop an image when approval ends
* **agent:** bound the screen output in flight
* **agent:** count each message in the screen queue
* **agent:** cancel sign-in work that timed out
* **agent:** free the place of a revoked approval
* **agent:** release keys of a partial batch
* **agent:** give confirmations their own limit
* **agent:** tell a sign-in from a revocation
* **agent:** keep logging when rotation fails
* **agent:** keep files enable did not create
* **agent:** restore each sign-in resource
* **agent:** keep the program on a failed query
* **agent:** use the validated firewall ranges
* **agent:** check loaded files before setup
* **agent:** close sign-in access before reinstall
* **agent:** retry and verify turning access off
* **agent:** report what the removal leaves
* **agent:** hide sign-in details before the proof
* **agent:** bound sign-in traffic both ways
* **agent:** announce sign-in monitors once heard
* **agent:** report sign-in input not taken
* **agent:** read the sign-in lock only once
* **agent:** close a sign-in pipe opened late
* **agent:** keep close reasons out of the log
* **agent:** wait out a malformed api address
* **agent:** compare the sign-in code safely
* **agent:** forget typed text after its use
* **agent:** say why a tv permission fails
* **agent:** read the update log in the drill
* **agent:** keep sign-in access setup consistent
* **contracts:** refuse a tv id with a line break
* **agent:** end helper loops started by tests
* **agent:** wait for the stopped search to end
* **agent:** repair lint and types of split tests
* **agent:** report the missing lock at sign-in
* **agent:** keep the setup going without access
* **agent:** restore sign-in state on rollback
* **agent:** count both sign-in firewall rules
* **agent:** redact the pre-logon credential

## [0.91.0](https://github.com/n33miaz/uniover/compare/v0.90.0...v0.91.0) (2026-12-31)


### Features

* **app:** tell when the tv is off
* **app:** turn a roku tv on from the phone
* **app:** reopen where the person was
* **app:** control gree units on the network
* **mobile:** control a tuya robot vacuum
* **mobile:** fetch the key of a tuya robot


### Bug Fixes

* **app:** read the tv keys where they are now
* **app:** let the app join the unit network
* **mobile:** add the robot vacuum to app parity
* **mobile:** try a samsung token again later
* **mobile:** keep a refused samsung tv refused
* **app:** keep samsung pairing rest reliable
* **app:** turn tvs on from the phone
* **mobile:** keep wake packets on private networks
* **mobile:** end a tv turn-on within 90 seconds
* **mobile:** wait for files the other side loads
* **mobile:** avoid calls missing on old androids
* **mobile:** keep broadcasts on approved network


### Performance Improvements

* **api:** publish with ready to run


### Identity 0.51.0

#### Features

* **climate:** add the air conditioner api
* **api:** give a family an end date
* **api:** share with a family by route
* **web:** add the family row to settings
* **api:** keep the robots of an account

#### Bug Fixes

* **api:** refuse share links of paused accounts
* **api:** count new accounts with a real clock
* **api:** check invite expiry under the lock
* **api:** check guest invite expiry under lock
* **api:** reject invites whose access has ended
* **api:** tighten household invite checks


### Devices 0.80.0

#### Features

* **pc:** ask for images faster after a touch
* **pc:** check the link on a network change
* **tv:** turn a tv on through the computer
* **pc:** send only the blocks that changed
* **api:** give a family an end date
* **pc:** give pcs to the family
* **web:** add the family row to settings
* **web:** share pcs through the family screens
* **contracts:** add the robot vacuum messages
* **api:** issue short-lived remote ice keys
* **agent:** report the bitlocker startup method
* **api:** keep the bitlocker startup method
* **web:** warn about the bitlocker pin

#### Bug Fixes

* **web:** forget the screen when its viewer closes
* **pc:** keep the picture whole after a loss
* **web:** restore controls for old shares
* **api:** keep accepted devices at capacity
* **api:** bind remote ice keys to one offer
* **api:** keep a bad relay token out of the logs
* **web:** drop bitlocker wait if pc stayed up
* **web:** tie bitlocker wait to its account
* **web:** track restart wait of unselected pc
* **api:** refuse relay token of blanks and padding


### TV 0.66.0

#### Features

* **app:** keep the pairing after a typo
* **tv:** turn a tv on through the computer
* **app:** show each tv as soon as it is found
* **tv:** turn the tv on from the site
* **tv:** give tvs to the family
* **web:** add the family row to settings
* **web:** share tvs through the family screens
* **web:** make the tv typing bar clearer
* **web:** simplify the tv picker
* **web:** refine the power schedule icon

#### Bug Fixes

* **tv:** show the tv as off, not the pc
* **tv:** open known apps by their own link
* **web:** add space above the tv notice
* **mobile:** show when a tv asks to accept
* **web:** tell how turning a tv on ended
* **app:** keep tv typing reason on one line
* **app:** do not call a silent phone tv off
* **web:** keep the pc out while a phone wakes a tv
* **web:** keep tv wake ownership until answered
* **web:** word hidden tv reasons accurately


### Training 0.49.0

#### Features

* **training:** use the shared header
* **training:** use the shared cards and sheets
* **training:** clear the live workout
* **training:** use shared cards on the body page
* **training:** use shared rows on assessments
* **training:** clear the food diary
* **training:** use shared rows on the catalog
* **training:** clear the routine editor
* **training:** use shared cards on progress

#### Bug Fixes

* **web:** keep a record that failed to load
* **web:** show failed reads in training editors
* **training:** keep the week on top of today
* **training:** keep both fields in view on rest
* **web:** release the slide switch outside


### Shopping 0.5.0

#### Features

* **shopping:** show the last price offline
* **shopping:** put a past purchase on the list
* **web:** show where the last price was paid
* **shopping:** give the list to the family
* **web:** share lists and units with the family

#### Bug Fixes

* **shopping:** keep queued writes for own list
* **shopping:** keep the own list reachable
* **shopping:** take no space with one list
* **web:** restore controls for old shares


### Web 0.87.0

#### Features

* **app:** go back inside the android app
* **shopping:** put a past purchase on the list
* **pc:** check the link on a network change
* **tv:** turn a tv on through the computer
* **tv:** turn the tv on from the site
* **climate:** add the air conditioner screen
* **climate:** add the air conditioner api
* **climate:** describe a unit by its controls
* **climate:** match the look of the remotes
* **climate:** keep the energy of each unit
* **training:** use the shared header
* **training:** use the shared cards and sheets
* **training:** clear the live workout
* **climate:** draw every control and turn all off
* **training:** use shared cards on the body page
* **training:** use shared rows on assessments
* **training:** clear the food diary
* **training:** use shared rows on the catalog
* **training:** clear the routine editor
* **training:** use shared cards on progress
* **web:** control a robot vacuum by the phone
* **api:** share with a family by route
* **web:** draw the robot vacuum on its card
* **web:** add the family screens
* **climate:** give units to the family
* **web:** show who came before the family
* **shopping:** give the list to the family
* **web:** accept a family invite
* **pc:** give pcs to the family
* **tv:** give tvs to the family
* **web:** add the family row to settings
* **web:** share lists and units with the family
* **web:** share pcs through the family screens
* **web:** leave an old shopping list in family
* **web:** share tvs through the family screens
* **api:** keep the robots of an account
* **contracts:** add the robot vacuum messages
* **web:** make the tv typing bar clearer
* **web:** simplify the tv picker
* **pc:** configure ice servers for direct channel
* **web:** refine the power schedule icon
* **api:** issue short-lived remote ice keys
* **web:** warn about the bitlocker pin
* **contracts:** generate the startup protector
* **web:** show measured post-quantum position

#### Bug Fixes

* **web:** share the app address rule
* **web:** forget the screen when its viewer closes
* **web:** update the old install in place
* **web:** list the tv power on route
* **web:** apply a published update sooner
* **climate:** follow the limits of each mode
* **pc:** keep the picture whole after a loss
* **training:** keep the week on top of today
* **training:** keep both fields in view on rest
* **web:** release the slide switch outside
* **web:** review the family length fields
* **web:** keep test helpers out of the build
* **web:** import test globals in the pwa kit
* **web:** keep split specs in their test pool
* **web:** keep the vacuum card still on notices
* **shopping:** keep the own list reachable
* **family:** warn that a pc added tv stays
* **web:** restore controls for old shares
* **web:** cancel old tv share links
* **web:** remove explicit any in tour spec
* **web:** add space above the tv notice
* **mobile:** show when a tv asks to accept
* **web:** tell how turning a tv on ended
* **app:** keep tv typing reason on one line
* **api:** bind remote ice keys to one offer
* **web:** wait for full ice gathering with stun
* **web:** show any reachable pc or tv on home
* **web:** keep unseen devices unknown at home
* **web:** word hidden tv reasons accurately
* **web:** expire shared phone tv while home open

#### Performance Improvements

* **web:** update only the files that changed


### Agent 0.74.0

#### Features

* **agent:** say why an update failed
* **agent:** give the tray the update reason
* **agent:** install presence in one consent
* **agent:** limit automatic updates to one a day
* **tv:** turn a tv on through the computer
* **climate:** add an lg setup probe
* **tv:** repeat the wake packet while waiting
* **pc:** send only the blocks that changed
* **agent:** name tuya devices on the network
* **agent:** name ewelink relays in the probe
* **contracts:** add the robot vacuum messages
* **agent:** speak to the robot vacuum
* **pc:** configure ice servers for direct channel
* **agent:** report the bitlocker startup method
* **contracts:** generate the startup protector
* **web:** show measured post-quantum position

#### Bug Fixes

* **agent:** keep tv calls and matching strict
* **agent:** enforce direct session deadlines
* **agent:** restore power settings on uninstall
* **agent:** check links above install folder
* **agent:** check the folder before the start
* **agent:** accept cloud folders in link check
* **agent:** drop list values from power record
* **agent:** keep tv relocation on local networks
* **agent:** tie kept pc screen to its signed key
* **agent:** hold folders open while removing them
* **agent:** retry the update status file swap
* **agent:** hand presence token over by pipe
* **climate:** count only completed probe visits
* **agent:** restore lid action on uninstall
* **agent:** refuse to run from synced folders
* **agent:** always close the presence pipe
* **agent:** steady screen renewal stop tests
* **agent:** bound presence pipe discard
* **agent:** open presence pipe on PowerShell 7.2
* **agent:** wake tvs when the app asks
* **agent:** show one uniover startup entry
* **agent:** sync zoom drop test on command ack
* **agent:** keep shortcuts of other installs
* **agent:** restore pc input after drill tests
* **agent:** leave no orphan of the supervisor
* **agent:** keep start deadlines across retries

#### Performance Improvements

* **agent:** shrink the update download
* **agent:** connect sooner after sign-in

## [0.90.0](https://github.com/n33miaz/uniover/compare/v0.89.3...v0.90.0) (2026-12-27)


### Features

* **mobile:** add android shell for the live site
* **mobile:** enable passkeys in the app webview
* **mobile:** receive shares in the android app
* **app:** control roku natively
* **app:** control samsung tv natively
* **mobile:** list samsung inputs
* **tv:** tell paired tvs in the phone search


### Bug Fixes

* **api:** stop host config cutting sessions
* **api:** answer 503 with retry-after when db is down
* **api:** keep nearby input validation
* **scripts:** keep existing git hooks path
* **ci:** run all tests of shared api helpers
* **ci:** report the newest green commit
* **ci:** stop deploys on failed push runs
* **release:** escape backslash in table cells
* **api:** make the unlock audit order stable
* **identity:** list the household tables
* **app:** wait for the tv to keep the adb key
* **app:** match the samsung and roku remotes
* **app:** match the android tv remote
* **app:** wait for the fake roku to close
* **app:** set aside a sealed file cut short
* **app:** wait for the fake tvs to close
* **app:** cover the new plugins in the parity
* **api:** keep unlock audit tests in order
* **app:** replace an existing sealed file
* **app:** pass phone share tests on windows
* **mobile:** use the home network for tvs
* **mobile:** keep a slow samsung tv paired
* **mobile:** turn on a tv in standby
* **mobile:** find a tv that changed address
* **mobile:** keep the tv permission for good
* **mobile:** end the inputs reading once
* **mobile:** keep commands after a network change
* **mobile:** keep the sign-in when the app closes
* **mobile:** ask silent tv addresses twice
* **ci:** keep the image set in the host panel
* **mobile:** report a build in parity stand-in
* **mobile:** compare pages of one version
* **mobile:** wait for late chunks in parity
* **mobile:** stop waiting at each samsung text
* **mobile:** skip tv apps without a name
* **mobile:** await saved video notice in parity
* improve security and reliability


### Performance Improvements

* **mobile:** show the site color as it opens


### Identity 0.50.0

#### Features

* **web:** explain the module in invite links
* **api:** sign unlock proofs after passkey
* **api:** let guests use their own passkeys
* **web:** let guests use their own passkeys
* **videos:** open videos to every account
* **tv:** make implicit tv access explicit
* **tv:** share tvs through an invite
* **web:** share a tv when inviting someone
* **identity:** add households with invites
* **web:** erase device data on sign-out
* **identity:** manage the authenticator app
* **web:** ask before erasing device data
* **identity:** accept passkeys from the app
* **api:** add the pc file routes
* **web:** improve the settings screens
* let every account use its pc files
* let guests confirm their pc files
* **web:** make settings easier to use
* **identity:** delegate people management
* **web:** administer people and time of use
* **web:** polish settings screens
* **web:** keep the video inbox to the owner
* **web:** give a tv to people in a few taps
* **web:** drop the notice of a normal session
* **web:** fold the groups of system and security
* improve security and reliability

#### Bug Fixes

* **api:** keep new session after a late 401
* **identity:** ask to confirm only when it helps
* **tv:** keep invited tv access through rollout
* **settings:** drop stale answers in forms
* **identity:** tell a paused guest on challenge
* **auth:** keep people signed in on ios
* **api:** remove expired recovery records
* **api:** log recovery e-mail failures
* **tv:** count each direct channel on its own
* **identity:** record one closing for each day
* **tv:** tell a shortcut that the time is over
* **identity:** grant the new tables at runtime
* **api:** keep silent channels out of the usage
* **web:** offer phone tvs in the invitation
* **identity:** show failed recovery in history
* **identity:** compose accents without icu
* improve security and reliability

#### Performance Improvements

* **api:** send fewer database commands


### Devices 0.79.0

#### Features

* **web:** fit pc screen view and add reconnect
* **api:** connect a pc from one qr reading
* **web:** connect a pc by reading its qr once
* **web:** follow the pc of one installation
* **web:** connect the pc from the signed-in page
* **api:** pick the pc on the phone network
* **contracts:** add tv.select.v1 command
* **api:** sign unlock proofs after passkey
* **api:** add unlock trust code routes
* **api:** let guests approve their own pc unlock
* **web:** show the pc unlock trust code
* **api:** let accounts manage their own pcs
* **web:** add the lock screen approval button
* **web:** let accounts manage their own pcs
* **api:** say which own pcs can be unlocked
* **web:** offer unlock on every own pc
* **pc:** let the caller name one of its own pcs
* **pc:** control the pc picked in the list
* **devices:** let an account rename its pcs
* **tv:** count ownership in tv visibility
* **web:** refresh the devices page by itself
* **pc:** keep the phone awake on live screen
* **tv:** show only own and shared tvs
* **contracts:** add the server swap notice
* **pc:** control the screen by gestures only
* **pc:** open the bottom keys over the page
* **pc:** show a short tour
* **pc:** paste from the phone in one tap
* **pc:** save a picture of the pc screen
* **contracts:** add pc file messages
* **pc:** send shared text to the pc
* **pc:** group shortcuts and media controls
* **pc:** open the keys from the corner arrow
* **contracts:** add pre-logon messages
* **web:** report early errors with their place
* **agent:** report the wake address in hello
* **devices:** store the pc wake address
* **devices:** wake a pc through another one
* **pc:** wake a pc through a connected one
* **app:** turn on the pc from the phone
* **web:** use one name and our own pages
* **pc:** share one frame and show typing
* **tv:** choose the input of the tv
* **web:** improve the home screens
* **web:** use the whole frame as touchpad
* **web:** hide the tabs while the mouse moves
* **api:** add the pc file routes
* **web:** give typing the room of the tabs
* **api:** prefer the pc on the same network
* choose what the closed pc lid does
* let guests confirm their pc files
* **web:** send files to the pc and back
* **api:** turn the pc files on
* **mobile:** save any file from the pc
* **web:** improve the pc screens
* **web:** manage the files of the pc
* **devices:** schedule the pc to turn off
* **web:** make settings easier to use
* **web:** align the pc control icons
* **devices:** share a computer by link
* **web:** show the pc screen as unavailable
* **web:** use one power window for tv and pc
* **pc:** let the typing bring the keys back
* **pc:** show the keys arrow while typing
* **web:** share a computer with someone
* **devices:** count the time of use of the pc
* **web:** give the pc tabs more room
* **web:** group and animate the pc shortcuts
* **tv:** offer shared pcs to connect a tv
* **web:** polish settings screens
* **web:** one player card for the pc media
* **web:** polish pc control screens
* **web:** polish the pc live screen
* **web:** polish pc files and power screens
* **web:** tune the pc screen tab and pad taps
* **web:** finish the polish of the pc screens
* **web:** finish the polish of shared parts
* **web:** match the opening pictures to the pages

#### Bug Fixes

* **api:** name the pc on the same network
* **web:** keep pc screen live across drops
* **web:** show initial pc screen failures
* **tv:** add endpoint to switch a pc's tv
* **devices:** let any active account pair its own
* **web:** show pc pairing to every account
* **api:** normalize tv close reasons
* **pc:** preserve queued device approvals
* **web:** clarify pc clipboard labels
* **web:** keep the installer file between steps
* **web:** keep pc countdown and scroll intact
* **web:** follow the pc in use on direct channel
* **web:** correct connect page promises
* **web:** resume locked screen on return
* **web:** keep seen tips mark in memory
* **web:** hide idle open button on slow screen
* **web:** hide pc clipboard when unsupported
* **devices:** allow own pc management without pc
* **devices:** ask for a tv only when it applies
* **devices:** name pc renames in the activity log
* **web:** restore focus after installer help
* **web:** restore focus after guest pairing
* **devices:** start new installations afresh
* **pc:** show the current state of the pc
* **pc:** keep the screen link through renewals
* **pc:** end reconnecting in one clear state
* **devices:** audit power after a disconnect
* **devices:** retry when the same qr is read
* **pc:** end touchpad drags and keep typed text
* **api:** keep agents online across a swap
* **web:** resume after a server restart
* **pc:** renew the screen without a gap
* **web:** give both PC tabs the same boxes
* **web:** keep the screen on return
* **web:** open the pc frame in its place
* **web:** keep the row of pc keys at its height
* **web:** match the pc loading to the page
* **devices:** keep every shutdown not confirmed
* **web:** keep pc channel while the image flows
* **web:** resume the screen pace at 250 ms
* **pc:** move paste to the end of the typed line
* **pc:** keep the image when the channel drops
* **pc:** keep the image only for the same pc
* **pc:** keep the name selected on rename
* **web:** cancel pending share action on back
* **web:** keep every line of a long suggestion
* **web:** keep the lid options in their card
* **devices:** refresh pc list after pairing
* **api:** keep pc member removal history
* **api:** persist pc shutdown cancellation
* **web:** hide power before the pc list loads
* **pc:** keep owner channel and held releases
* **web:** remeasure typing line on area resize
* **web:** use singular for one hidden failure
* **web:** select whole folder name on rename
* **web:** keep modified arrows in pc options
* **web:** restore extension-aware rename selection
* **tv:** cut reads of the pc list for a tv
* **shopping:** fold accents without icu
* **web:** keep the iphone suite green
* improve security and reliability

#### Performance Improvements

* **pc:** deliver commands sooner


### TV 0.65.0

#### Features

* **api:** pick the pc on the phone network
* **contracts:** add tv.select.v1 command
* **tv:** let accounts pair a tv on their own pc
* **tv:** make implicit tv access explicit
* **web:** let accounts choose their own tv
* **tv:** share tvs through an invite
* **tv:** count ownership in tv visibility
* **tv:** show only own and shared tvs
* **tv:** decide tv routes by ownership
* **tv:** share a tv by single-use link
* **tv:** show a short tour of the control
* **tv:** keep the phone awake on the remote
* **tv:** record who gave access to a tv
* **mobile:** volume buttons control the tv
* **tv:** keep a default tv per account
* **tv:** share a tv from the phone
* **tv:** keep one short notice line
* **web:** continue in the installed app
* **app:** control android tv natively
* **app:** reach android tv apps over adb
* **app:** open the remote offline
* **tv:** register a tv without a pc
* **app:** run tv tools from the phone
* **app:** keep phone tvs in the account
* **app:** turn the tv off on time by phone
* **app:** clean the tv memory by phone
* **app:** start the light tv cleaning
* **tv:** show the volume of every tv
* **tv:** choose the input of the tv
* **web:** improve the tv screens
* **devices:** schedule the pc to turn off
* **web:** make settings easier to use
* **identity:** delegate people management
* **web:** add a tv from any device
* **web:** hide connected tvs when adding one
* **web:** keep who you are on the home
* **web:** use one power window for tv and pc
* **web:** simplify the connect tv flow
* **tv:** offer shared pcs to connect a tv
* **web:** polish tv setup and frame screens
* **web:** polish tv control screens
* **web:** give a tv to people in a few taps
* **web:** make typing on the tv simple and fast
* **web:** list the tvs found when many
* **web:** finish the polish of shared parts

#### Bug Fixes

* **web:** remove tv setup pc badges
* **web:** keep tv app names readable
* **web:** end dead ends in the new tv flow
* **web:** time out stalled steps in the tv flow
* **tv:** add endpoint to switch a pc's tv
* **web:** let any found tv be connected
* **tv:** align audit, route map and agent tests
* **tv:** stop stalling the tv switch confirmation
* **tv:** retry a held tv switch confirmation
* **web:** keep tv app icons when a list omits them
* **web:** keep long tv app names whole on phones
* **web:** end tv key highlight at the right time
* **web:** stop painting behind tv app icons
* **web:** keep focus rings for keyboard focus
* **web:** show tv key focus ring in dark theme
* **web:** guard hover timing on tv round keys
* **tv:** keep add flow state across retries
* **tv:** check pc and pairing when connecting
* **tv:** remember a late pc refusal
* **web:** keep tv channel tap targets apart
* **web:** require a known tv reconnect status
* **web:** light tv keyboard key like a touch
* **web:** keep dimmed tv channel caption legible
* **tv:** keep invited tv access through rollout
* **tv:** use pointer clientY on app drag drop
* **tv:** skip slow-command watch on quiet refresh
* **tv:** preserve nicknames on layout reset
* **tv:** drop stale notices and actions
* **tv:** send clear and ignore a second finger
* **tv:** name the tv in every command
* **tv:** end permission wait on tv change
* **tv:** cancel a power-off after a retry
* **tv:** finish connecting with a slow pc
* **tv:** show one notice at a time
* **tv:** drop a refresh left by another tv
* **tv:** keep a layout saved elsewhere
* **tv:** refuse a computer already in use
* **web:** confirm blank icons, await catalog
* **android:** update dependency hashes
* **tv:** fit two notice buttons at 320 px
* **tv-launcher:** normalize gradlew line endings
* **mobile:** keep tv pairing on keystore failure
* **tv:** add missing dependency hashes
* **tv:** add robolectric dependency hashes
* **tv:** restore kotlin 2.2.21 for codeql
* **tv:** always end a permission request
* **web:** resume after a server restart
* **api:** keep removals when merging tvs
* **web:** fit tv icons and raise their strip
* **web:** settle tv notices, icons and guides
* **web:** end tv pairing and drop old state
* **tv:** count each direct channel on its own
* **tv:** count only what reached the tv as use
* **tv:** tell a shortcut that the time is over
* **api:** keep silent channels out of the usage
* **tv:** join a short channel with its own opening
* **web:** end every wait of the tv flow
* **api:** pair short replaced channel correctly
* **devices:** keep every shutdown not confirmed
* **tv:** share tvs that only a phone reaches
* **web:** keep screens usable with wide fonts
* **tv:** preview network, inputs and name
* **tv:** cut reads of the pc list for a tv
* **web:** keep the browser suite green
* **web:** keep the end of a pasted tv code
* **identity:** compose accents without icu
* **tv:** keep app names on one line
* **tv:** keep the first key on a control
* improve security and reliability

#### Performance Improvements

* **api:** send fewer database commands


### Training 0.48.0

#### Features

* **ui:** add the guided tour engine
* **training:** show a short tour
* **app:** announce the end of a rest
* **web:** improve the body and food screens
* **web:** improve the training screens
* **web:** polish workout screens
* **web:** polish body and progress screens
* **web:** finish the polish of shared parts
* **training:** ask the time after the food

#### Bug Fixes

* **web:** keep focus rings for keyboard focus
* **web:** reject nonexistent absence dates
* **training:** tell when a file was not saved
* **training:** retry interrupted image download
* **training:** keep plan of a deleted routine
* **training:** resend writes cut by a close
* **training:** compare records with the past
* **training:** keep measures on weight edit
* **training:** merge duplicate program routines
* **training:** import back large assessments
* **training:** resend body and food writes
* **web:** retry refused writes with a new key
* **training:** save every activity level
* **training:** move diary to the new day
* **training:** keep foods with long decimals
* **training:** export all measures and week days
* **training:** keep a workout in one week
* **web:** end a drag released off the handle
* **training:** keep meal and step numbers
* **training:** start rest before clock in test
* **training:** settle simultaneous goal writes
* **training:** queue writes of the same row
* **web:** restart the queue after an error
* **web:** send again without a tap
* **web:** report assessment load failures
* **web:** keep screens usable with wide fonts
* **shopping:** fold accents without icu
* **training:** fit the workout in webkit
* **web:** pair active duplicate program days
* **web:** stop the progress reload loop
* improve security and reliability


### Shopping 0.4.0

#### Features

* **web:** show shopping and video tours
* **web:** improve the shopping screens
* **web:** make settings easier to use
* **web:** polish shopping screens
* **web:** finish the polish of shared parts
* **web:** match the opening pictures to the pages

#### Bug Fixes

* **shopping:** keep typed values in item sheet
* **shopping:** keep quantity and removed items
* **shopping:** send only the changed quantity
* **shopping:** refuse a quantity that is zero
* **shopping:** round amounts the same way
* **shopping:** let an emptied list join a group
* **shopping:** keep the invite for sign in
* **shopping:** keep sending past a refused change
* **api:** skip deleted products on open
* **web:** send again without a tap
* **web:** keep screens usable with wide fonts
* **web:** keep the chosen category in view
* **shopping:** fold accents without icu
* improve security and reliability

#### Performance Improvements

* **api:** send fewer database commands


### Web 0.86.0

#### Features

* **web:** animate security on the landing page
* **web:** fit pc screen view and add reconnect
* **api:** connect a pc from one qr reading
* **web:** connect a pc by reading its qr once
* **web:** connect the pc from the signed-in page
* **contracts:** add tv.select.v1 command
* **web:** play local videos with time control
* **web:** show infrastructure and crypto honestly
* **web:** explain the module in invite links
* **api:** sign unlock proofs after passkey
* **api:** let guests approve their own pc unlock
* **web:** let guests use their own passkeys
* **api:** let accounts manage their own pcs
* **web:** let accounts manage their own pcs
* **api:** say which own pcs can be unlocked
* **web:** offer unlock on every own pc
* **tv:** let accounts pair a tv on their own pc
* **videos:** open videos to every account
* **pc:** keep the chosen pc per account
* **pc:** control the pc picked in the list
* **devices:** let an account rename its pcs
* **web:** let accounts choose their own tv
* **tv:** share tvs through an invite
* **web:** share a tv when inviting someone
* **web:** treat the android app as installed
* **web:** notify about a newer android app
* **web:** serve android asset links
* **pc:** keep the phone awake on live screen
* **mobile:** save downloaded files in the app
* **contracts:** add the server swap notice
* **pc:** control the screen by gestures only
* **ui:** slide the theme switch
* **pc:** open the bottom keys over the page
* **tv:** share a tv by single-use link
* **tv:** name the share link audit entries
* **ui:** add the guided tour engine
* **web:** add the install page
* **ui:** add the guided tour card
* **pwa:** install under one short name
* **tv:** show a short tour of the control
* **training:** show a short tour
* **identity:** add households with invites
* **web:** label tv membership audit entries
* **pc:** show a short tour
* **contracts:** add pc file messages
* **pc:** send shared text to the pc
* **settings:** list the guided tours
* **mobile:** volume buttons control the tv
* **tv:** keep a default tv per account
* **web:** show shopping and video tours
* **tv:** share a tv from the phone
* **pc:** open the keys from the corner arrow
* **contracts:** add pre-logon messages
* **tv:** keep one short notice line
* **web:** report early errors with their place
* **agent:** report the wake address in hello
* **devices:** wake a pc through another one
* **web:** continue in the installed app
* **app:** control android tv natively
* **web:** erase device data on sign-out
* **identity:** manage the authenticator app
* **app:** reach android tv apps over adb
* **web:** ask before erasing device data
* **app:** open the remote offline
* **app:** turn on the pc from the phone
* **tv:** register a tv without a pc
* **app:** run tv tools from the phone
* **app:** keep phone tvs in the account
* **app:** bring phone functions to the app
* **app:** turn the tv off on time by phone
* **app:** announce the end of a rest
* **web:** offer the android app on install
* **web:** use one name and our own pages
* **app:** start the light tv cleaning
* **pc:** share one frame and show typing
* **web:** explain how the app is updated
* **tv:** choose the input of the tv
* **web:** link the install page in settings
* **web:** improve the shopping screens
* **web:** improve the home screens
* **web:** use the whole frame as touchpad
* **web:** improve the tv screens
* **web:** hide the tabs while the mouse moves
* **web:** draw a clear videos icon
* **web:** improve the body and food screens
* **api:** add the pc file routes
* **web:** give typing the room of the tabs
* **web:** improve the training screens
* **web:** improve the settings screens
* let every account use its pc files
* choose what the closed pc lid does
* let guests confirm their pc files
* **web:** send files to the pc and back
* **mobile:** save any file from the pc
* **web:** improve the pc screens
* **web:** manage the files of the pc
* **devices:** schedule the pc to turn off
* **web:** lead an invite to the app
* **web:** make settings easier to use
* **web:** align the pc control icons
* **identity:** delegate people management
* **web:** name the routes of people and usage
* **devices:** share a computer by link
* **web:** administer people and time of use
* **web:** add a tv from any device
* **web:** simplify the install page
* **api:** show a preview for every link
* **web:** hide connected tvs when adding one
* **web:** show the pc screen as unavailable
* **web:** keep who you are on the home
* **web:** use one power window for tv and pc
* **web:** share a computer with someone
* **web:** replace an outdated installation
* **web:** give the pc tabs more room
* **web:** group and animate the pc shortcuts
* **web:** polish home and videos screens
* **web:** polish workout screens
* **web:** polish shopping screens
* **web:** simplify the connect tv flow
* **tv:** offer shared pcs to connect a tv
* **web:** polish body and progress screens
* **web:** polish settings screens
* **web:** one player card for the pc media
* **web:** polish tv setup and frame screens
* **web:** polish tv control screens
* **web:** polish pc control screens
* **web:** polish the pc live screen
* **web:** polish pc files and power screens
* **web:** keep the video inbox to the owner
* **web:** give a tv to people in a few taps
* **web:** tune the pc screen tab and pad taps
* **web:** make typing on the tv simple and fast
* **web:** finish the polish of the pc screens
* **web:** list the tvs found when many
* rename the iphone app without signing in
* **web:** finish the polish of shared parts
* **training:** ask the time after the food
* **web:** drop the notice of a normal session
* **web:** fold the groups of system and security
* **web:** match the opening pictures to the pages
* improve security and reliability

#### Bug Fixes

* **web:** remove tv setup pc badges
* **web:** keep tv app names readable
* **web:** sync tabs with the shared session cookie
* **web:** sync system bars with the chosen theme
* **web:** end dead ends in the new tv flow
* **api:** name the pc on the same network
* **web:** expect versioned icon in training e2e
* **web:** keep pc screen live across drops
* **web:** keep install hint off the tv menu
* **web:** precache the shell six files at a time
* **tv:** add endpoint to switch a pc's tv
* **web:** let any found tv be connected
* **tv:** align audit, route map and agent tests
* **web:** list tv select route; wait for hello caps
* **web:** enlarge landing link touch targets
* **web:** align landing trust claims
* **web:** remove unused instagram embed
* **web:** show the update notice while held by use
* **web:** keep hero links clickable
* **web:** skip invalid instagram timestamps
* **web:** bring back the qr after a 409
* **web:** keep long tv app names whole on phones
* **web:** move security wire dashes by transform
* **web:** end tv key highlight at the right time
* **web:** keep the installer file between steps
* **web:** hold updates in use and open new links
* **web:** keep focus rings for keyboard focus
* **web:** follow the pc in use on direct channel
* **web:** correct connect page promises
* **web:** fit landing proofs and move packet
* **web:** keep late update from reloading in use
* **web:** show tv key focus ring in dark theme
* **ci:** unblock nightly rerun and update test
* **web:** size import focus fallback to the button
* **web:** say qr sign-in needs computer confirm
* **web:** guard hover timing on tv round keys
* **web:** hide pc clipboard when unsupported
* **web:** name screen unlock events in audit log
* **web:** name every step-up action
* **web:** keep the wait notice on a new invite
* **devices:** allow own pc management without pc
* **devices:** ask for a tv only when it applies
* **home:** fit the videos icon in its box
* **devices:** name pc renames in the activity log
* **web:** keep tv channel tap targets apart
* **web:** stop the pwa update after teardown
* **web:** light tv keyboard key like a touch
* **devices:** start new installations afresh
* **settings:** describe who sees each tv
* **videos:** keep whole characters at the limit
* **home:** keep choices of hidden modules
* **pwa:** reload an address with a fragment
* **pc:** show the current state of the pc
* **tv:** name the tv in every command
* **settings:** show a shared tv as shared
* **web:** retry refused writes with a new key
* **shopping:** send only the changed quantity
* **home:** keep a choice made while saving
* **pwa:** update without any notice
* **pc:** keep the screen link through renewals
* **pwa:** declare the orientation in manifests
* **tv:** stop the permission wait on leaving
* **settings:** drop stale answers in forms
* **web:** end a drag released off the handle
* **ui:** use the shadow token in the slide switch
* **videos:** say when a share has no link
* **auth:** follow a second qr code
* **tv:** refuse a computer already in use
* **web:** reload once per opening
* **web:** confirm blank icons, await catalog
* **web:** name the household actions
* **offline:** let the queue move past a failure
* **auth:** keep people signed in on ios
* **e2e:** accept the webkit policy notice
* **e2e:** draw the tv skeleton in a new tab
* **tv:** fit two notice buttons at 320 px
* **shopping:** keep sending past a refused change
* **web:** reword comment flagged by scan
* **tv:** always end a permission request
* **web:** resume after a server restart
* **pc:** renew the screen without a gap
* **web:** give both PC tabs the same boxes
* **web:** fit tv icons and raise their strip
* **web:** survive a short network failure
* **web:** keep a page opening quiet
* **web:** restart the queue after an error
* **web:** limit the wait for a renewal
* **web:** open the pc frame in its place
* **web:** settle tv notices, icons and guides
* **web:** send again without a tap
* **web:** keep the row of pc keys at its height
* **web:** match the pc loading to the page
* **web:** read audit counts as decimal digits
* **web:** name the people manager confirmation
* **web:** detect wrapped quota error in outbox
* **web:** name the sharing of a pc in the trail
* **tv:** share tvs that only a phone reaches
* **web:** keep pc channel while the image flows
* **web:** resume the screen pace at 250 ms
* **web:** keep the session after an abrupt close
* **pc:** move paste to the end of the typed line
* **pc:** keep the image when the channel drops
* **pc:** keep the image only for the same pc
* **web:** keep screens usable with wide fonts
* **web:** name every account event in history
* **web:** end shared links at quote brackets
* **web:** keep module names on one line
* **pc:** keep the name selected on rename
* **web:** make room for the admin mark
* **web:** keep every line of a long suggestion
* **web:** end imported links at quote marks
* **web:** keep the lid options in their card
* **web:** keep the chosen category in view
* **web:** hide power before the pc list loads
* **web:** remeasure typing line on area resize
* **web:** reinstall the web app when outdated
* **web:** keep the installed app on an iphone
* **web:** keep the browser suite green
* **web:** capitalize the install labels
* **web:** name the tv keys in the history
* **training:** fit the workout in webkit
* **web:** keep the iphone suite green
* **tv:** keep the first key on a control
* improve security and reliability

#### Performance Improvements

* **pc:** deliver commands sooner
* **web:** open the modules at the first tap


### Agent 0.73.0

#### Features

* **agent:** log tv search net and pair reason
* **contracts:** add tv.select.v1 command
* **agent:** queue media download on the pc
* **agent:** show uptime and wake target
* **agent:** add pc hotspot status command
* **agent:** add gate for secure desktop input
* **agent:** watch the session for the unlock gate
* **agent:** unlock each connection by its proof
* **api:** sign unlock proofs after passkey
* **agent:** add unlock key file installer step
* **agent:** ask helper codes and deliver proofs
* **agent:** route and announce lock approvals
* **agent:** add unlock trust window
* **agent:** install protected unlock scripts
* **agent:** turn the lock screen gate on or off
* **agent:** allow direct channel in firewall
* **agent:** warn when the unlock lock is stale
* **agent:** add the lock item to the tray menu
* **agent:** list windows grants in a manifest
* **agent:** ask for administrator rights once
* **contracts:** add the server swap notice
* **agent:** hold two links during a swap
* **agent:** add the pc file path rules
* **agent:** read pc files inside one root
* **agent:** receive pc files inside one root
* **agent:** use one name on windows
* **contracts:** add pc file messages
* **agent:** recognize the pre-logon state
* **agent:** follow the signed release manifest
* **contracts:** add pre-logon messages
* **agent:** report the wake address in hello
* **tv:** show the volume of every tv
* **tv:** choose the input of the tv
* **agent:** list samsung inputs
* **agent:** serve pc files to the phone
* **agent:** offer pc files to the api
* choose what the closed pc lid does
* **agent:** change files in allowed folders
* **devices:** schedule the pc to turn off
* **agent:** offer the file manager

#### Bug Fixes

* **agent:** separate uninstall item lists
* **agent:** restore startup task on failed install
* **agent:** import tests from checkout src
* **tv:** stop losing tv grants in three cases
* **agent:** stabilize supervisor deadline test
* **agent:** fall back to in-place tray state write
* **agent:** restore windows agent suite
* **agent:** switch to a tv chosen from the app
* **tv:** align audit, route map and agent tests
* **pc:** preserve queued device approvals
* **tv:** stop stalling the tv switch confirmation
* **agent:** drop old startup label after updates
* **agent:** keep lock screen stream alive
* **windows:** keep pairing code and fix hints
* **agent:** fit tray menu and skip idle redraw
* **agent:** stop only own processes on uninstall
* **agent:** bound append cost of a blocked queue
* **agent:** validate tray badge cutout bounds
* **agent:** stop only own processes on update
* **agent:** end every process of a stuck update
* **test:** turn red develop checks green
* **agent:** keep tv session closed on shutdown
* **agent:** drop queued frames on tray stop
* **agent:** leave hot state before tv close
* **agent:** stop only venv users before sync
* **agent:** stop only own agent run processes
* **agent:** create pulse file before supervisor
* **agent:** select only the running supervisor
* **agent:** read unlock request sent with offer
* **agent:** keep helper stopped on failed undo
* **agent:** follow the running unlock helper state
* **agent:** keep the screen loop free on unlock
* **agent:** wait for events in flaky tests
* **agent:** wait for the start line in its test
* **agent:** keep samsung pairing state per tv
* **agent:** preserve tv ids on partial refresh
* **agent:** validate the chosen tv before saving
* **agent:** keep the channel on a repeated offer
* **agent:** refuse an ambiguous tv choice
* **agent:** recognize a repeated direct offer
* **agent:** keep the lock screen link on renewal
* **agent:** report lock screen helper when ready
* **agent:** log the lock screen key by session
* **agent:** keep saved tv state per tv
* **agent:** keep monitor ids when one leaves
* **agent:** uninstall from another disk
* **agent:** restart only for its own changes
* **agent:** keep the link through a server swap
* **agent:** keep a failed version out
* **agent:** follow a moved tv set by variable
* **agent:** survive a lock during a capture
* **tv:** keep the connection the tv accepted
* **agent:** install the base of the update drill
* **agent:** let the update drill reach its end
* **agent:** restart after a crash rollback
* **agent:** keep autostart task on case rename
* **agent:** skip adapters with unusable mac
* **agent:** load crypto only for signed offers
* **tv:** always end a permission request
* **pc:** renew the screen without a gap
* **agent:** handle three pinned edge defects
* **agent:** restore the tv livre logger name
* **agent:** keep absence diary gaps accurate
* **agent:** fix power countdown file edge cases
* **agent:** harden current pointer edge cases
* **agent:** honor zero dump quota and close
* **agent:** tolerate a corrupted run owner file
* **agent:** report tv result only once
* **agent:** fix crash and startup trace edges
* **agent:** ignore unknown adb permission state
* **agent:** catch recursion in livre config json
* **agent:** guard cleanup schedule edge cases
* **agent:** write valid toml for non-finite floats
* **agent:** detect same-stat adb auth updates
* **agent:** wait longer for the screen page
* **agent:** cache tray menu shadow bitmap
* **pc:** keep the image when the channel drops
* **pc:** keep the image only for the same pc
* **agent:** end update wait on a non-finite start
* **agent:** handle malformed device store
* **agent:** keep replaced files recoverable
* **pc:** keep owner channel and held releases
* **agent:** keep tv keys in arrival order
* **agent:** open tv commands before their hello
* **agent:** count utf-16 units before recycling
* **agent:** keep tasks it does not own
* **agent:** stop waiting at each samsung text
* **agent:** search tvs before one is set
* **agent:** list the search commands by name
* **agent:** end a process call in its time
* **agent:** choose a tv only when one matches
* improve security and reliability

#### Performance Improvements

* **agent:** load less at startup
* **tv:** deliver keys sooner
* **pc:** deliver commands sooner

## [0.89.3](https://github.com/n33miaz/uniover/compare/v0.89.2...v0.89.3) (2026-12-16)


### Features

* **installer:** use the app icon in uniover.exe


### Devices 0.78.0

#### Features

* **web:** move the pc image over a black frame
* **api:** link the signed-in page to its pc
* **contracts:** add the samsung text capability
* **contracts:** add tv permission screen lease
* **api:** pass the tv waiting screen to the pc


### TV 0.64.0

#### Features

* **tv:** open help sheet on failed actions
* **web:** show samsung keyboard and app icons
* **contracts:** add tv permission screen lease
* **api:** pass the tv waiting screen to the pc
* **web:** hold the tv waiting screen while asking

#### Bug Fixes

* **tv:** ask for the missing tv permission
* **tv:** offer the tv of another pc when one is off
* **web:** let the tv be asked again after a no


### Web 0.85.0

#### Features

* **web:** add depth and real logos to landing
* **web:** add failure help sheet
* **tv:** open help sheet on failed actions
* **web:** move the pc image over a black frame
* **api:** link the signed-in page to its pc
* **contracts:** add the samsung text capability
* **web:** show samsung keyboard and app icons
* **contracts:** add tv permission screen lease
* **web:** hold the tv waiting screen while asking

#### Bug Fixes

* **tv:** ask for the missing tv permission


### Agent 0.72.0

#### Features

* **agent:** join the signed-in page on install
* **contracts:** add the samsung text capability
* **agent:** start faster after windows sign-in
* **contracts:** add tv permission screen lease

#### Bug Fixes

* **agent:** pair a new android tv from the app
* **agent:** name the missing tv permission
* **agent:** reuse local ports after a close
* **agent:** keep the samsung remote connected
* **agent:** open no pc balloon on its own
* **agent:** bring back samsung volume and typing
* **agent:** ask on the tv only with a phone there

## [0.89.2](https://github.com/n33miaz/uniover/compare/v0.89.1...v0.89.2) (2026-12-16)


### TV 0.63.1

#### Bug Fixes

* **tv:** keep app names whole on phones


### Web 0.84.1

#### Bug Fixes

* **tv:** keep app names whole on phones


### Agent 0.71.2

#### Bug Fixes

* **agent:** keep a late samsung tv permission

## [0.89.1](https://github.com/n33miaz/uniover/compare/v0.89.0...v0.89.1) (2026-12-16)


### Identity 0.49.0

#### Features

* **identity:** send recovery mail via gmail api

#### Bug Fixes

* **identity:** retry gmail send once after 401


### Devices 0.77.0

#### Features

* **web:** return the approved computer
* **web:** confirm a new computer by name
* **web:** serve the installer from the site
* **web:** keep the connect step per tab
* **web:** fade the connect page notices
* **web:** fold the download warnings
* **web:** draw the connect steps
* **web:** tell who may approve a computer
* **web:** show the connect page step by step
* **web:** offer the windows installer

#### Bug Fixes

* **web:** remove the info button from pc loading
* **web:** smooth the pc screen when keys move
* **web:** offer guests the published installer
* **web:** hold updates while the pc screen is live
* **web:** offer the repaired installer


### TV 0.63.0

#### Features

* **web:** even tv pill icons and labels
* **web:** stack order arrows in tv apps window
* **web:** add tv app names and whole logos
* **web:** retry from any tv key while the pc is off

#### Bug Fixes

* **web:** keep the grey tv remote readable
* **web:** show remote state as one plain dot


### Training 0.47.0

#### Features

* **web:** layered surface and depth tokens


### Web 0.84.0

#### Features

* **web:** confirm a new computer by name
* **web:** serve the installer from the site
* **web:** show visitors the landing page at root
* **web:** layered surface and depth tokens
* **web:** even tv pill icons and labels
* **web:** stack order arrows in tv apps window
* **web:** add tv app names and whole logos
* **web:** turn the status badge at a steady pace
* **web:** turn the gear on keys with a soft glow
* **web:** retry from any tv key while the pc is off
* **web:** fold the download warnings
* **web:** show the connect page step by step
* **web:** offer the windows installer
* **web:** show the running version on home

#### Bug Fixes

* **web:** remove the info button from pc loading
* **web:** keep the landing scenes moving
* **web:** smooth the pc screen when keys move
* **web:** centre the home header icons
* **web:** keep the grey tv remote readable
* **web:** open the new build on return to the app
* **web:** offer the repaired installer
* **web:** show remote state as one plain dot


### Agent 0.71.1

#### Bug Fixes

* **installer:** survive tool output on stderr

## [0.89.0](https://github.com/n33miaz/uniover/compare/v0.88.0...v0.89.0) (2026-12-15)


### Features

* **installer:** add the guided windows installer


### Bug Fixes

* **installer:** draw the logo and pairing code
* **installer:** decode the logo from the icon


### Devices 0.76.0

#### Features

* **web:** guide the install on the connect page
* **web:** show the real Edge download screens

#### Bug Fixes

* **web:** stop treating TV browsers as phones
* **web:** correct the removal note in the sheet
* **api:** send the pc name in its status
* **web:** open the pc remote in its final place
* **web:** correct connect page details
* **installer:** name the download uniover.exe
* **web:** reach the pc key row by keyboard


### Web 0.83.0

#### Features

* **web:** guide the install on the connect page
* **web:** show the real Edge download screens
* **web:** add the public presentation page

#### Bug Fixes

* **web:** correct the removal note in the sheet
* **web:** enlarge sign-in qr and even divider gap
* **api:** send the pc name in its status
* **web:** open the pc remote in its final place
* **web:** correct connect page details
* **installer:** name the download uniover.exe
* **web:** let the drawn phones take touches
* **web:** reach the pc key row by keyboard
* **web:** draw pc sub-pages with the app header


### Agent 0.71.0

#### Features

* **agent:** support installs by uniover.exe

#### Bug Fixes

* **agent:** use uniover.exe only when it runs
* **installer:** name the download uniover.exe

## [0.88.0](https://github.com/n33miaz/uniover/compare/v0.87.0...v0.88.0) (2026-12-15)


### Features

* **api:** serve versioned apple-touch-icon


### Identity 0.48.1

#### Bug Fixes

* **web:** hold app updates during live screen work


### Devices 0.75.1

#### Bug Fixes

* **web:** exclude filter controls from live work
* **web:** hold updates during pc screen probe
* **web:** keep sent keyboard text out of live work
* **web:** hold updates while pc text is queued


### TV 0.62.0

#### Features

* **web:** centre the ring light at the top

#### Bug Fixes

* **web:** hold app updates during live screen work
* **web:** free tv keyboard hold once text is sent
* **web:** narrow live work to unsaved fields
* **web:** light tv pill half on keyboard focus
* **web:** quicken tv volume and channel lights
* **ci:** pin patched base image, track icon source


### Training 0.46.7

#### Bug Fixes

* **web:** exclude filter controls from live work


### Web 0.82.0

#### Features

* **web:** open the newest page on entry
* **web:** version icon urls by content hash
* **web:** fetch manifests network first in sw
* **web:** show one-time app identity update card
* **web:** centre the ring light at the top

#### Bug Fixes

* **web:** apply app updates silently
* **web:** widen module app scope to the origin
* **web:** open module start on app icon return
* **web:** hold app updates during live screen work
* **web:** keep screen on short module app switch
* **web:** retry reload held by the deploy guard
* **web:** wait for idle screen before auto update
* **web:** hold updates over editors and dropdowns
* **web:** count erased fields and files as in use
* **web:** free invite secret once form is gone
* **web:** check module launch path and bfcache
* **web:** recheck idle, retry held shell reloads
* **web:** narrow live work to unsaved fields
* **web:** retry held navigation, quiet swap
* **web:** recheck unsaved work before auto reload
* **web:** exclude filter controls from live work
* **web:** keep old worker while typing during swap
* **web:** answer busy while visible window in use
* **web:** keep sent keyboard text out of live work
* **web:** open links captured by module apps
* **web:** re-register worker when swap is held
* **web:** expire held navigation target
* **web:** never drop links captured by modules
* **web:** light tv pill half on keyboard focus
* **web:** quicken tv volume and channel lights
* **web:** stack qr approval facts on narrow cards
* **web:** keep the theme button off the card
* **web:** keep focus in the qr panel after decline

## [0.87.0](https://github.com/n33miaz/uniover/compare/v0.86.0...v0.87.0) (2026-12-15)


### Bug Fixes

* **tv:** ignore outbox stamps in test fingerprint
* **api:** advance retention test by armed waits
* **ci:** run openapi contract on api changes
* **ci:** give route guards their own api part
* **ci:** run all parts for shared guard helpers


### Identity 0.48.0

#### Features

* **web:** rename the pc module to pc

#### Bug Fixes

* **identity:** keep sessions signed in for months
* **api:** chain refresh recovery after lost reply
* **api:** open qr sessions only on pc confirmation


### Devices 0.75.0

#### Features

* **web:** add gestures sheet to pc screen
* **web:** pc remote with mouse-first switch
* **web:** scroll the pc screen with two fingers
* **web:** share the tv header with the pc remote
* **web:** pc screen grows, sweeps and shows zoom
* **web:** rewrite the connector download page

#### Bug Fixes

* **api:** check pc:screen in combined scopes
* **api:** keep screen scope with tv in validation
* **api:** isolate agent token check rate limit
* harden presence revoke close and backup
* keep revoke close and reinstall recovery safe
* skip old service start after failed restore
* **web:** align pc header and hide keys on typing
* **web:** harden pc screen and remote edge cases
* **web:** scope power countdown removal
* **web:** harden pc screen reopen and layout
* **web:** address pc screen review points
* **web:** reset pc screen layer when hidden
* **web:** drop the windows lead on other devices
* **web:** correct the connector page wording
* **web:** align permission and removal wording
* **web:** update connector removal text and test


### TV 0.61.0

#### Features

* **web:** add solid tv status dot behind a flag
* **tv:** add the connect new tv screen
* **tv:** open the add flow from the tv switcher
* **tv:** add the how it works step
* **tv:** rename a tv from the picker
* **tv:** add connect entry to the remote menu
* **web:** refine tv remote key presses
* **web:** even tv pill gaps and filled mute
* **web:** share the tv header with the pc remote
* **web:** add tv apps modal and visual sheet
* **web:** reorder apps by handle and drop borders

#### Bug Fixes

* **web:** center tv ring and soften its light
* **web:** keep tv ring size when centering it
* **tv:** restore default keys for guests
* **tv:** ignore stale layout reads
* **web:** restore tv ring size on short phones
* **web:** keep tv ring light tail soft
* **web:** clamp ring tail and drop unused nudge
* **tv:** list tvs the pc reached as available
* **tv:** keep the picker nickname as typed
* **tv:** keep focus when the pc list reloads
* **tv:** keep focus when confirm button goes away
* **tv:** address picker review points
* **tv:** keep shared layout when renaming early
* **tv:** handle roku and taken pcs in add flow
* **tv:** always send pending layout changes
* **tv:** fit the owner menu with the add row
* **tv:** address review notes on add flow
* **tv:** share unconfigured rule in the menu
* **web:** drive tv keyboard key from panel state
* **web:** clear tv keyboard key light on close
* **web:** explain tv keys the device lacks
* **web:** explain unsupported tv commands
* **web:** plain text for unsupported tv keys
* **agent:** keep key retry default for other tvs
* **web:** keep apk signing errors off the tv text
* **web:** reconnect the tv of a pc that has one
* **web:** fail a tv reconnect the api cannot read
* **web:** speed up tv arrow press highlight
* **web:** address pc screen review points
* **web:** prefer tv nickname over old sheet name
* **web:** let tv switcher rename change the header
* **web:** keep apps modal app list read quiet
* **web:** unblock app drag after a lost release
* **web:** import the tv icon from shared ui


### Training 0.46.6

#### Bug Fixes

* **web:** training focus ring on keyboard only
* **web:** add-photo focus ring without :has()
* **web:** keep add-photo input transparent
* **web:** add has() fallback to choice focus ring
* **web:** cancel pending library url write


### Web 0.81.0

#### Features

* **tv:** open the add flow from the tv switcher
* **tv:** add the how it works step
* **tv:** rename a tv from the picker
* **web:** refine tv remote key presses
* **web:** even tv pill gaps and filled mute
* **web:** add triage to video inbox items
* **web:** triage items in the video inbox
* **web:** add brand state mark and gear turn
* **web:** wire brand gear and state mark on home
* **web:** add gestures sheet to pc screen
* **web:** pc remote with mouse-first switch
* **web:** scroll the pc screen with two fingers
* **web:** share the tv header with the pc remote
* **web:** rename the pc module to pc
* **web:** pc screen grows, sweeps and shows zoom
* **web:** show the sign-in qr without a tap
* **web:** make forgot-password button full-width
* **web:** add tv apps modal and visual sheet
* **web:** reorder apps by handle and drop borders
* **web:** reshape the sign-in page and qr labels

#### Bug Fixes

* **web:** center tv ring and soften its light
* **web:** keep tv ring size when centering it
* **tv:** restore default keys for guests
* **web:** stabilize nightly tv e2e checks
* **web:** keep tv grid e2e within its timeout
* **web:** restore tv ring size on short phones
* **web:** clamp ring tail and drop unused nudge
* **tv:** address picker review points
* **web:** clear tv keyboard key light on close
* remove the browser default blue accent
* keep autofill cover on focused inputs
* **web:** guard video triage restore and clips
* **web:** scope video triage restore per section
* **web:** harden video triage restore and inputs
* **web:** cover shared link and clip input races
* **web:** ignore shifted video triage shortcuts
* **web:** add-photo focus ring without :has()
* **web:** keep add-photo input transparent
* **web:** add has() fallback to choice focus ring
* **web:** check the state mark size in home e2e
* **web:** make the state mark a live status
* **web:** size the home gear like the state mark
* **web:** turn the gear with the rotate property
* **web:** keep import focus ring without has
* **web:** paint the home settings gear
* **web:** speed up tv arrow press highlight
* **agent:** reject an invalid tray badge radius
* **web:** align pc header and hide keys on typing
* **web:** address pc screen review points
* **web:** drop the sign-in qr once a session opens
* **web:** confirm the qr account on the computer
* **web:** follow a session opened in another tab
* **web:** add the qr confirm route to telemetry
* **web:** restart qr panel and flag failed confirm
* **web:** keep sign-in notices during a refresh
* **agent:** keep tray arrows inside the icon edge
* **web:** align permission and removal wording
* **web:** update connector removal text and test
* **web:** rename the auth field icon class
* **web:** keep a focus outline on auth fields


### Agent 0.70.0

#### Features

* **contracts:** add secure desktop broker schema
* **agent:** add secure desktop helper io
* **agent:** bridge input to the secure desktop
* **agent:** install the secure desktop service
* **agent:** approve pc devices without a prompt
* **agent:** add lid action choices for the pc
* **agent:** add the pc_device_prompt setting
* **agent:** two tray colors, spin on update
* **agent:** smooth tray spin, lower-right cutout
* **agent:** draw the tray menu as the new panel

#### Bug Fixes

* **tv:** keep livre update off the factory check
* **agent:** reject version strings with fullmatch
* **agent:** guard uv folder against file creation
* **agent:** keep tray running on a bad vpn range
* **agent:** log tray fallback and bad agent.toml
* **agent:** keep tray icon on bad agent.toml
* **agent:** bound publisher test send-start waits
* **agent:** keep tray stop across brief api drop
* **agent:** accept bridge args in drill pc input
* **agent:** make the lid handler async
* harden presence revoke close and backup
* keep revoke close and reinstall recovery safe
* skip old service start after failed restore
* **agent:** drop non-finite power id stamps
* **agent:** roku channel keys and cec volume
* **agent:** one roku key per tap, honour no volume
* **agent:** keep key retry default for other tvs
* **agent:** one roku power tap, document switch
* **agent:** enforce op allowlist before dispatch
* **agent:** keep each tv record and samsung token
* **agent:** keep samsung tokens with their own tv
* **agent:** one mac form, no stray tvs temp file
* **agent:** truncate tray label at graphemes
* **agent:** hide zwj-only tray labels
* **agent:** hide spaced zwj-only device names
* **agent:** bound power notice close wait
* **agent:** bound approval close wait in real time
* **agent:** bound a blocking window closer
* **agent:** share one bounded dialog closer
* **agent:** log approval close failures at debug
* **agent:** close pc screen presence gaps
* **agent:** fail closed on unreadable screen stop
* **web:** check the state mark size in home e2e
* **agent:** end the tray fade on the state icon
* **agent:** cut every tray tooltip at 63 units
* **agent:** keep failure marker in tray tooltip
* **agent:** limit dtls groups for cryptography 51
* **agent:** apply dtls group patch only once
* **agent:** wait on late pc composition replies
* **agent:** center tray menu item text
* **agent:** center tray text in high contrast
* **agent:** enlarge the tray updating cutout
* **agent:** reject an invalid tray badge radius
* **agent:** keep lock screen input off the capture
* **agent:** time-based desktop switch tolerance
* **agent:** recheck desktop against allow list
* **agent:** copy lock screen without the gil
* **agent:** clip capture, share one allow list
* **agent:** make powercfg retry test deterministic
* **agent:** ignore clicks in clear panel corners
* **agent:** let clicks through the panel shadow
* **agent:** keep tray arrows inside the icon edge
* **agent:** reject tray radii that cut the arrows
* **agent:** centre the installer progress page
* **agent:** fit the qr page in short windows
* **web:** align permission and removal wording

## [0.86.0](https://github.com/n33miaz/uniover/compare/v0.85.0...v0.86.0) (2026-12-13)


### TV 0.60.0

#### Features

* **tv:** add the connect new tv flow state
* **web:** soften tv remote key presses

#### Bug Fixes

* **tv:** harden the connect new tv flow
* **tv:** let the person confirm samsung allow
* **tv:** send one add-tv request at a time
* **web:** dim tv key when press ends without click


### Web 0.80.0

#### Features

* **web:** soften tv remote key presses

#### Bug Fixes

* **web:** keep installed app in standalone scope
* **web:** keep reload inside installed app scope

## [0.85.0](https://github.com/n33miaz/uniover/compare/v0.84.0...v0.85.0) (2026-12-13)


### TV 0.59.1

#### Bug Fixes

* **agent:** harden roku ecp calls and identity


### Agent 0.69.0

#### Features

* **agent:** launch secure desktop helper process
* **agent:** wire roku into the tv session
* **agent:** find and relocate roku by serial

#### Bug Fixes

* **agent:** close helper handles once, fail closed
* **agent:** harden roku ecp calls and identity
* **agent:** bound roku connect and xml encodings
* **agent:** keep roku text and app launch working
* **agent:** follow roku network mac and power key

## [0.84.0](https://github.com/n33miaz/uniover/compare/v0.83.0...v0.84.0) (2026-12-13)


### Bug Fixes

* **devices:** stabilize restart notice test
* **api:** warm up health live startup test


### Devices 0.74.0

#### Features

* **contracts:** add roku tv kind
* **api:** accept roku tv kind
* **web:** show roku tvs and hide unsupported

#### Bug Fixes

* **agent:** tighten pc approval session checks
* **web:** reset pc approval scope on success


### TV 0.59.0

#### Features

* **web:** animate schedule arrow and clock hands
* **web:** keep tv remote still while loading
* **contracts:** add roku tv kind
* **api:** accept roku tv kind
* **web:** show roku tvs and hide unsupported

#### Bug Fixes

* **web:** clarify tv switcher status and actions


### Web 0.79.0

#### Features

* **web:** animate schedule arrow and clock hands
* **web:** keep tv remote still while loading
* **web:** make the simplified mark official
* **contracts:** add roku tv kind
* **web:** show roku tvs and hide unsupported

#### Bug Fixes

* **web:** clarify tv switcher status and actions
* **pwa:** apply app updates while visible


### Agent 0.68.0

#### Features

* **agent:** add secure desktop pipe security
* **agent:** make the tray badge the login mark
* **contracts:** add roku tv kind
* **agent:** add roku ecp adapter

#### Bug Fixes

* **agent:** dedupe and remember PC approvals
* **agent:** export power notice dialog
* **agent:** guard windll lookup on linux
* **agent:** tighten pc approval session checks
* **agent:** block remote input in control prompt
* **agent:** release approval box after crash
* **agent:** fall back to shutdown in power dialog

## [0.83.0](https://github.com/n33miaz/uniover/compare/v0.82.0...v0.83.0) (2026-12-13)


### Bug Fixes

* **deps:** bump system.formats.cbor


### Devices 0.73.0

#### Features

* **web:** rework connect page copy and layout
* **devices:** add agent token check endpoint
* **api:** store tv standard name and nickname

#### Bug Fixes

* **devices:** truncate tv direct client fields
* **devices:** sum retention deletes as long
* **web:** reopen pc screen after secure desktop
* **devices:** declare agent id in token route


### TV 0.58.0

#### Features

* **web:** show tv brand and details in switcher
* **agent:** report tv brand and model
* **api:** store tv standard name and nickname
* **tv:** drop the link line under the header
* **tv:** shorten the tv unreachable reason
* **tv:** make number pad and touchpad opt-in
* **tv:** move mute and keyboard above the rockers
* **tv:** fill the volume pill and align rockers
* **tv:** show a rounded gear key on every tv
* **tv:** even header gaps and press animations
* **tv:** center power modal with three options
* **tv:** nudge header dots toward the title
* **tv:** animate key icons and rocker hover
* **tv:** sweep a highlight around the d-pad ring
* **tv:** list hidden tvs in the switcher

#### Bug Fixes

* **tv:** anchor direct used reason pattern
* **tv:** handle null reason in tv direct handler
* **web:** release skeleton on tv subpages
* **agent:** update tv livre while it is home
* **tv:** correct nickname and switcher behavior
* **tv:** tell apart tvs that share a name
* **tv:** keep tv hardware and names consistent
* **tv:** keep power modal chips at 44 px
* **tv:** fit the row layout in short landscape
* **tv:** restore link label for the tv switcher
* **tv:** disable gear and reset keys per tv
* **tv:** keep focus and names in hidden tv list
* **tv:** reuse link label for silent pc
* **tv:** keep focus on close and leaving rows
* **tv:** keep focus when last hidden tv leaves


### Web 0.78.0

#### Features

* **web:** rework connect page copy and layout
* **web:** import instagram export links
* **web:** show tv brand and details in switcher
* **agent:** report tv brand and model
* **api:** store tv standard name and nickname
* **web:** import the instagram export zip
* **tv:** drop the link line under the header
* **tv:** move mute and keyboard above the rockers
* **tv:** animate key icons and rocker hover

#### Bug Fixes

* **web:** release skeleton on tv subpages
* **web:** open tv channel when pc screen closes
* **agent:** update tv livre while it is home
* **web:** align connect e2e with current page
* **tv:** correct nickname and switcher behavior
* **tv:** keep e2e in sync with optional nickname
* **devices:** declare agent id in token route
* **web:** harden instagram zip import limits
* **web:** correct instagram zip import
* **web:** skip media-only zip parts on import
* **web:** keep corrupt zip errors on import
* **api:** hide spa fallback from openapi
* **tv:** keep focus and names in hidden tv list
* **tv:** keep focus on close and leaving rows
* **tv:** keep focus when last hidden tv leaves


### Agent 0.67.0

#### Features

* **agent:** add windows uninstall entry
* **agent:** confirm and report on uninstall
* **agent:** name the viewing device in the tray
* **agent:** refuse invalid vpn range on start
* **agent:** report tv brand and model
* **agent:** add secure desktop protocol
* **agent:** accept capability sids on install
* **agent:** add secure desktop broker

#### Bug Fixes

* **agent:** anchor presence file patterns
* **agent:** keep watch loop after callback error
* **agent:** refuse null dacl and drop handoff
* **agent:** use powershell dir when elevating
* **agent:** ignore held failure counter unlink
* **agent:** redact tokens glued to text
* **agent:** mask secret glued to a word
* **agent:** refuse non-finite volume
* **agent:** keep update state on read lock
* **agent:** keep ok result past deadline
* **agent:** keep save error past cleanup failure
* **agent:** close log offload handler once
* **agent:** reject token with trailing char
* **agent:** isolate migration env in update tests
* **agent:** drop stale xfail on token newline test
* **agent:** harden screen monitors and lan helpers
* **agent:** update tv livre while it is home
* **agent:** log unexpected tv state errors
* **agent:** show the approved device name in tray
* **agent:** never raise on odd power id files
* **agent:** handle bad vpn ranges in diagnostics
* **agent:** harden secure desktop frame parsing
* **agent:** count every audit field in busy check
* **agent:** sanitize desktop names in audit log
* **agent:** make keepalive waits injectable
* **agent:** fail closed in secure desktop broker
* **agent:** refuse user desktop before allowlist

## [0.82.0](https://github.com/n33miaz/uniover/compare/v0.81.2...v0.82.0) (2026-12-06)


### Bug Fixes

* **api:** stabilize diagnostics retention test


### Identity 0.47.0

#### Features

* allow guests to view the pc screen
* **web:** add home onboarding shortcuts

#### Bug Fixes

* **api:** keep pc screen revocation working


### Devices 0.72.0

#### Features

* **agent:** add optional presence service
* allow guests to view the pc screen
* **devices:** take over agent on same pc
* **agent:** wake a neighbor pc on the lan
* **devices:** approve a pc without creating a tv

#### Bug Fixes

* **api:** persist tv direct usage via outbox
* **agent:** show tray stop as its own notice
* **api:** drop pending trail on cancelled offer
* **api:** keep closing trail on cancelled offer
* **web:** validate screen monitor left and top
* **agent:** harden presence service reinstall
* **api:** refuse presence session after revoke
* **web:** keep pc and device states current
* **web:** offer approval retry when stopped
* **api:** drop settled revocation marks
* **api:** keep rtc session until audit saves
* **api:** keep tv total consumed on retry
* **api:** close replaced presence connection
* **web:** reject unknown screen message keys
* **web:** adapt pc screen tour to connection state
* **web:** keep quick tour open when copy updates


### TV 0.57.0

#### Features

* **tv:** drop app icon backgrounds
* **devices:** take over agent on same pc
* **tv:** purge old inbox messages

#### Bug Fixes

* **api:** persist tv direct usage via outbox
* **api:** log redelivery under its own session
* **web:** guide tv setup without a paired pc


### Web 0.77.0

#### Features

* **agent:** add optional presence service
* allow guests to view the pc screen
* **tv:** drop app icon backgrounds
* **devices:** take over agent on same pc
* **web:** show pending reload notice at the top
* **agent:** wake a neighbor pc on the lan
* **web:** add home onboarding shortcuts
* **web:** add passkey signup to step-up dialog
* **devices:** approve a pc without creating a tv

#### Bug Fixes

* **agent:** show tray stop as its own notice
* **web:** keep pc and device states current
* **web:** keep approval retry on dropped offer
* **web:** keep quick tour open when copy updates


### Agent 0.66.0

#### Features

* **agent:** add optional presence service
* **agent:** publish non-square tv app icons
* **agent:** accept a repeated screen viewing
* **agent:** add pc hotspot adapter
* **agent:** wake a neighbor pc on the lan

#### Bug Fixes

* **agent:** deduplicate direct host addresses
* **agent:** show tray stop as its own notice
* **agent:** clean scheduler tasks left by tests
* **agent:** harden test task cleanup
* **agent:** retry refused tray state swap
* **agent:** retry refused run-state swap
* **agent:** own run-state writes per run
* **agent:** drop stale uptime on reconnect
* **agent:** harden presence service reinstall
* **agent:** address presence review threads
* **agent:** run power retry if launcher swap fails
* **agent:** guard tv probes and stale replies
* **agent:** pass test task names as data
* **agent:** stabilize two timing tests
* **agent:** resend uptime on feature change
* **agent:** cover removed feature in resend
* **agent:** serialize run state writes
* **agent:** clear viewing id when it ends
* **agent:** remove old startup shortcuts
* **agent:** check shortcut target before removal
* **agent:** keep newer run state owner
* **agent:** keep standby on late off reading
* **agent:** unescape paths in scheduler fake
* **agent:** keep retrying locked run-state writes
* **agent:** keep tray stop across renewals
* **agent:** mask presence tokens in redaction
* **agent:** keep tv standby while closing
* **agent:** lock down elevated install script
* **agent:** allow owner rights for trusted owner
* **agent:** report all scheduler query errors
* **agent:** tighten presence handoff acl
* **agent:** split envelope build and send errors
* **agent:** uninstall only owned tray shortcuts
* **agent:** run elevated uv from admin-only folder

## [0.81.2](https://github.com/n33miaz/uniover/compare/v0.81.1...v0.81.2) (2026-12-05)


### Devices 0.71.1

#### Bug Fixes

* **web:** show why direct channel failed
* **web:** report channel drop while opening


### TV 0.56.1

#### Maintenance

* no user-facing changes


### Web 0.76.2

#### Bug Fixes

* **web:** gate real screen e2e behind opt-in
* **web:** reset stale direct channel state
* **web:** close direct channel on destroy
* **web:** report channel drop while opening


### Agent 0.65.2

#### Bug Fixes

* **agent:** retry locked launcher replacement

## [0.81.1](https://github.com/n33miaz/uniover/compare/v0.81.0...v0.81.1) (2026-12-05)


### Web 0.76.1

#### Bug Fixes

* **web:** persist theme bar color for pwa manifest
* **web:** keep pending direct channel retry


### Agent 0.65.1

#### Bug Fixes

* **agent:** offer lan and vpn candidates

## [0.81.0](https://github.com/n33miaz/uniover/compare/v0.80.0...v0.81.0) (2026-12-05)


### Bug Fixes

* **ci:** select api parts for fixtures and renames


### Devices 0.71.0

#### Features

* **agent:** recover after power outage

#### Bug Fixes

* **agent:** align screen channel with schemas
* **web:** report pc screen failure codes
* **web:** report direct channel open failures
* **api:** record close on cancelled rtc offer


### Web 0.76.0

#### Features

* **agent:** recover after power outage

#### Bug Fixes

* **web:** cancel stale direct retry on close
* **web:** allow retry after pc forbidden offer
* **web:** report direct channel open failures


### Agent 0.65.0

#### Features

* **agent:** offer vpn range to direct peers
* **agent:** recover after power outage

#### Bug Fixes

* **agent:** align screen channel with schemas
* **agent:** offer vpn only in extra ranges
* **agent:** wait for tray confirmation in slices
* **agent:** finish tray wait before closing handle

## [0.80.0](https://github.com/n33miaz/uniover/compare/v0.79.1...v0.80.0) (2026-12-04)


### Bug Fixes

* **deploy:** validate published releases
* **api:** log route templates


### Identity 0.46.8

#### Bug Fixes

* **tv:** serialize cleanup config per agent


### Devices 0.70.0

#### Features

* **tv:** show tv livre notice in contract
* **pc:** add click-through to screen viewing
* **tv:** prompt launcher update on new publish
* **contracts:** move pc screen data protocol
* **api:** register pc screen message directions
* **web:** make pc screen the default tab
* **web:** guide users through the pc screen
* **tv:** report tv mode and presence
* **web:** type and go fullscreen on pc screen
* **web:** guide pc screen setup

#### Bug Fixes

* **pc:** bind screen touch to monitor layout
* **pc:** show cursor on secondary monitors
* **contracts:** send screen objects bare
* **web:** validate pc screen frames
* **web:** read legacy screen probe frames
* **web:** bound initial pc status wait
* **web:** keep monitor and bound screen frames
* **pc:** log why a screen offer is refused
* **web:** exit fullscreen overlay and late grant
* **web:** keep page height a finite number
* **api:** close rtc session on cancelled offer
* **web:** explain why screen view is refused
* **tv:** serialize cleanup publishing per session


### TV 0.56.0

#### Features

* **tv:** show tv livre notice in contract
* **web:** show tv link state on tv page
* **tv:** prompt launcher update on new publish
* **tv:** report tv mode and presence

#### Bug Fixes

* **tv:** keep notice when agent drops mid-wait
* **web:** drop stale tv link after a drop
* **web:** number tv command after presence
* **tv:** log unexpected errors in link watcher
* **tv:** keep ring size below link status
* **tv:** keep presence on the current agent
* **tv:** apply link updates in commit order
* **tv:** resync binding after failed read
* **tv:** serialize cleanup config per agent
* **tv:** return 400 when siri token is missing
* **tv:** serialize cleanup publishing per session
* **tv:** index watched entries by tv id
* **tv:** log cleanup config delivery failures

#### Performance Improvements

* **tv:** index watched agents by tv


### Web 0.75.0

#### Features

* **tv:** show tv livre notice in contract
* **web:** show tv link state on tv page
* **pc:** add click-through to screen viewing
* **tv:** prompt launcher update on new publish
* **contracts:** move pc screen data protocol
* **web:** make pc screen the default tab
* **tv:** report tv mode and presence
* **web:** type and go fullscreen on pc screen
* **web:** guide pc screen setup

#### Bug Fixes

* **pc:** bind screen touch to monitor layout
* **contracts:** send screen objects bare
* **videos:** scope pending shares to intent
* **videos:** prioritize incoming shares
* **web:** expire stale pending video shares
* **web:** exit fullscreen overlay and late grant
* **web:** explain why screen view is refused
* **web:** retry pc after negotiation


### Agent 0.64.0

#### Features

* **tv:** show tv livre notice in contract
* **agent:** show screen viewing in tray
* **pc:** add click-through to screen viewing
* **tv:** prompt launcher update on new publish
* **contracts:** move pc screen data protocol
* **tv:** report tv mode and presence
* **agent:** accept configured vpn ranges

#### Bug Fixes

* **agent:** revalidate tv edits before send
* **agent:** dedupe viewing notice by session
* **agent:** reset tv field sequence on end
* **agent:** bind tv ime sequence to its link
* **agent:** advance tv erase threshold
* **pc:** bind screen touch to monitor layout
* **pc:** release drag button on screen stop
* **pc:** show cursor on secondary monitors
* **agent:** report pc screen worker failures
* **agent:** record pc screen open failures
* **agent:** report screen startup failures
* **contracts:** send screen objects bare
* **contracts:** require strict screen integers
* **contracts:** accept integral screen floats
* **agent:** preserve child process output
* **agent:** show pc screen indicator in tray
* **agent:** scope tray names per install
* **agent:** summarize reconnect failures
* **pc:** log why a screen offer is refused
* **pc:** log offer cancelled while answering
* **agent:** keep tv sleep and presence true
* **tv:** bound sleep and gate presence
* **deploy:** publish release after sign manifest
* **agent:** report long loop stalls
* **agent:** mask personal data in remote log
* **agent:** refine log redaction
* **agent:** retry locked config writes
* **agent:** space out monitor reread retries
* **agent:** close screen on cancelled answer
* **agent:** record screen worker failures
* **agent:** stop capture when tray monitor fails
* **agent:** keep tv standby mode on hibernate
* **agent:** log tv mode observation sources
* **agent:** report init_timeout on sdp timeout

## [0.79.1](https://github.com/n33miaz/uniover/compare/v0.79.0...v0.79.1) (2026-11-25)


### Devices 0.69.3

#### Bug Fixes

* **pc:** keep typed text line in keyboard mode
* **web:** keep reset after keyboard blur


### TV 0.55.0

#### Features

* **tv:** report tv link state from api

#### Bug Fixes

* **tv:** release power keys and fix app icons
* **tv:** handle blank adaptive icons
* **web:** bound combined icon crop
* **tv:** publish link state on expiry
* **tv:** release link watch on rebind
* **tv:** keep link baseline on tracked agent
* **tv:** publish link read under watcher lock
* **agent:** check tcl tv package before install


### Web 0.74.1

#### Bug Fixes

* **pc:** keep typed text line in keyboard mode
* **web:** keep reset after keyboard blur
* **contracts:** regenerate openapi for tv link


### Agent 0.63.8

#### Bug Fixes

* **agent:** check tcl tv package before install
* **agent:** check tv package before disable

## [0.79.0](https://github.com/n33miaz/uniover/compare/v0.78.4...v0.79.0) (2026-11-24)


### Bug Fixes

* **deploy:** classify releases by subject


### Identity 0.46.7

#### Bug Fixes

* **web:** dismiss only displayed capacity alerts
* **identity:** limit capacity alert ids to 50


### Devices 0.69.2

#### Bug Fixes

* **web:** trim mouse page css


### TV 0.54.5

#### Bug Fixes

* **web:** trim tv page css
* **web:** trim tv bottom keys css


### Training 0.46.5

#### Bug Fixes

* **web:** trim food diary css


### Web 0.74.0

#### Features

* **web:** add video share target inbox

#### Bug Fixes

* **web:** dismiss only displayed capacity alerts
* **web:** type capacity alert dismissal
* **web:** clamp share target input parameters
* **web:** guard videos module and harden share
* **identity:** limit capacity alert ids to 50


### Agent 0.63.7

#### Maintenance

* no user-facing changes

## [0.78.4](https://github.com/n33miaz/uniover/compare/v0.78.3...v0.78.4) (2026-11-22)


### Bug Fixes

* **ci:** clarify repository path guidance


### TV 0.54.4

#### Bug Fixes

* **tv:** clarify guest sleep availability


### Web 0.73.5

#### Bug Fixes

* **tv:** clarify guest sleep availability
* **e2e:** stabilize nightly first visit specs


### Agent 0.63.6

#### Maintenance

* no user-facing changes

## [0.78.3](https://github.com/n33miaz/uniover/compare/v0.78.2...v0.78.3) (2026-11-22)


### Agent 0.63.5

#### Bug Fixes

* **agent:** detect lost remote text

## [0.78.2](https://github.com/n33miaz/uniover/compare/v0.78.1...v0.78.2) (2026-11-21)


### Identity 0.46.6

#### Bug Fixes

* **identity:** bound capacity seen lock wait


### TV 0.54.3

#### Bug Fixes

* **tv:** guard guest sleep on older agents


### Training 0.46.4

#### Bug Fixes

* **training:** rearm hidden day timer


### Web 0.73.4

#### Bug Fixes

* **contracts:** declare capacity timeout


### Agent 0.63.4

#### Bug Fixes

* **agent:** bound resumed tv text erase

## [0.78.1](https://github.com/n33miaz/uniover/compare/v0.78.0...v0.78.1) (2026-11-21)


### Devices 0.69.1

#### Bug Fixes

* **web:** send pc text during composition


### Web 0.73.3

#### Bug Fixes

* **web:** send pc text during composition
* **web:** drop manifest theme color

## [0.78.0](https://github.com/n33miaz/uniover/compare/v0.77.1...v0.78.0) (2026-11-21)


### Devices 0.69.0

#### Features

* **devices:** persist power outcome dedupe

#### Bug Fixes

* **web:** warn when old agent may force close


### Agent 0.63.3

#### Bug Fixes

* **agent:** count failed tv text in erase bound

## [0.77.1](https://github.com/n33miaz/uniover/compare/v0.77.0...v0.77.1) (2026-11-21)


### Devices 0.68.2

#### Bug Fixes

* **tv:** never install tv livre for a guest


### TV 0.54.2

#### Bug Fixes

* **tv:** never install tv livre for a guest


### Web 0.73.2

#### Bug Fixes

* **tv:** never install tv livre for a guest


### Agent 0.63.2

#### Bug Fixes

* **tv:** never install tv livre for a guest
* **agent:** keep unconfirmed tv deletes in doubt
* **agent:** tie tv text doubt to its field
* **agent:** replace supervisor files atomically
* **agent:** fall back without atomic replace

## [0.77.0](https://github.com/n33miaz/uniover/compare/v0.76.0...v0.77.0) (2026-11-21)


### Devices 0.68.1

#### Bug Fixes

* **pc:** cancel only the countdown on screen
* **agent:** keep power outcomes until acked
* **pc:** refuse blind cancels and dedupe audit


### Training 0.46.3

#### Bug Fixes

* **training:** rearm midnight in the current zone


### Web 0.73.1

#### Bug Fixes

* **pc:** cancel only the countdown on screen
* **agent:** keep power outcomes until acked
* **pc:** refuse blind cancels and dedupe audit


### Agent 0.63.1

#### Bug Fixes

* **pc:** cancel only the countdown on screen
* **agent:** keep power outcomes until acked
* **pc:** refuse blind cancels and dedupe audit
* **agent:** serialize agent.toml writes
* **agent:** stop the tv lane if startup fails
* **agent:** tv replies and close keep key order

#### Performance Improvements

* **agent:** run tv keys on their own lane
* **agent:** direct tv keys age by the tv lane

## [0.76.0](https://github.com/n33miaz/uniover/compare/v0.75.1...v0.76.0) (2026-11-21)


### Identity 0.46.5

#### Bug Fixes

* **identity:** prove and extend capacity lock


### Devices 0.68.0

#### Features

* **pc:** audit when windows refuses power

#### Bug Fixes

* **agent:** report a countdown lost on restart
* **pc:** one power countdown per agent process


### Web 0.73.0

#### Features

* **pc:** audit when windows refuses power

#### Bug Fixes

* **agent:** report a countdown lost on restart
* **pc:** one power countdown per agent process


### Agent 0.63.0

#### Features

* **agent:** show the power countdown on the pc
* **pc:** audit when windows refuses power

#### Bug Fixes

* **agent:** report a countdown lost on restart
* **pc:** one power countdown per agent process

## [0.75.1](https://github.com/n33miaz/uniover/compare/v0.75.0...v0.75.1) (2026-11-21)


### Identity 0.46.4

#### Bug Fixes

* **identity:** serialize capacity alert writes


### TV 0.54.1

#### Maintenance

* no user-facing changes

## [0.75.0](https://github.com/n33miaz/uniover/compare/v0.74.2...v0.75.0) (2026-11-21)


### TV 0.54.0

#### Features

* **web:** show direct link on the tv remote

#### Bug Fixes

* **agent:** safe tv text fallback and key merge


### Web 0.72.0

#### Features

* **web:** show direct link on the tv remote


### Agent 0.62.3

#### Bug Fixes

* **agent:** never drop tv keys on a busy loop
* **agent:** safe tv text fallback and key merge

#### Performance Improvements

* **agent:** type tv text by remote keys
* **agent:** warm up webrtc at startup

## [0.74.2](https://github.com/n33miaz/uniover/compare/v0.74.1...v0.74.2) (2026-11-21)


### Devices 0.67.1

#### Bug Fixes

* **pc:** ask windows to restart without force
* **pc:** name the screen probe metric precisely
* **pc:** settle power cancel and tests


### TV 0.53.4

#### Bug Fixes

* **tv:** only the owner installs tv livre


### Training 0.46.2

#### Bug Fixes

* **training:** refresh today at local midnight


### Web 0.71.1

#### Bug Fixes

* **pc:** ask windows to restart without force


### Agent 0.62.2

#### Bug Fixes

* **pc:** ask windows to restart without force
* **pc:** settle power cancel and tests

## [0.74.1](https://github.com/n33miaz/uniover/compare/v0.74.0...v0.74.1) (2026-11-20)


### Identity 0.46.3

#### Bug Fixes

* **tv:** no default tv for new accounts
* **tv:** honor current tv grant before event


### TV 0.53.3

#### Bug Fixes

* **tv:** no default tv for new accounts
* **tv:** honor current tv grant before event


### Agent 0.62.1

#### Bug Fixes

* **agent:** skip dev deps on installed pcs

## [0.74.0](https://github.com/n33miaz/uniover/compare/v0.73.1...v0.74.0) (2026-11-20)


### Devices 0.67.0

#### Features

* **pc:** measure live screen latency


### Web 0.71.0

#### Features

* **pc:** measure live screen latency


### Agent 0.62.0

#### Features

* **pc:** measure live screen latency

#### Bug Fixes

* **pc:** replace screen session cleanly

## [0.73.1](https://github.com/n33miaz/uniover/compare/v0.73.0...v0.73.1) (2026-11-20)


### Identity 0.46.2

#### Bug Fixes

* **web:** apply global ui rules


### Devices 0.66.1

#### Bug Fixes

* **web:** apply global ui rules


### TV 0.53.2

#### Bug Fixes

* **web:** apply global ui rules


### Training 0.46.1

#### Bug Fixes

* **web:** apply global ui rules


### Web 0.70.1

#### Bug Fixes

* **web:** apply global ui rules

## [0.73.0](https://github.com/n33miaz/uniover/compare/v0.72.0...v0.73.0) (2026-11-20)


### Training 0.46.0

#### Features

* **training:** extra sets, swaps and time limit

#### Bug Fixes

* **training:** fix the day and move the calendar


### Web 0.70.0

#### Features

* **training:** extra sets, swaps and time limit

#### Bug Fixes

* **training:** fix the day and move the calendar

## [0.72.0](https://github.com/n33miaz/uniover/compare/v0.71.1...v0.72.0) (2026-11-20)


### Devices 0.66.0

#### Features

* **pc:** restart, logoff, hibernate, monitor off
* **web:** optional three-finger gestures
* **pc:** label keys by host system
* **pc:** paste as text and follow windows mouse
* **pc:** paste long text in one go

#### Bug Fixes

* **pc:** label accepted power requests
* **web:** steady pc typing field
* **web:** keep pc typing echo in view


### Web 0.69.0

#### Features

* **pc:** restart, logoff, hibernate, monitor off
* **web:** optional three-finger gestures
* **pc:** paste as text and follow windows mouse
* **pc:** paste long text in one go

#### Bug Fixes

* **pc:** label accepted power requests
* **web:** steady pc typing field
* **web:** keep pc typing echo in view


### Agent 0.61.0

#### Features

* **pc:** restart, logoff, hibernate, monitor off
* **pc:** paste as text and follow windows mouse

#### Bug Fixes

* **pc:** clipboard owner and media off input lane
* **pc:** refuse power actions off windows

## [0.71.1](https://github.com/n33miaz/uniover/compare/v0.71.0...v0.71.1) (2026-11-20)


### TV 0.53.1

#### Bug Fixes

* **tv:** sleep no longer waits for the launcher
* **web:** always show sleep in the power sheet
* **web:** name the sleep button by its text


### Web 0.68.1

#### Bug Fixes

* **web:** always show sleep in the power sheet


### Agent 0.60.1

#### Bug Fixes

* **agent:** sleep installs the launcher if missing
* **agent:** standby key when power is ignored

## [0.71.0](https://github.com/n33miaz/uniover/compare/v0.70.0...v0.71.0) (2026-11-20)


### Devices 0.65.0

#### Features

* **devices:** connect the pc from one link
* **pc:** offer the connect link when empty


### TV 0.53.0

#### Features

* **tv:** pick apps, flag an unreachable tv


### Training 0.45.1

#### Bug Fixes

* **training:** guard the scroll to a new exercise


### Web 0.68.0

#### Features

* **agent:** run the installer hidden
* **devices:** connect the pc from one link
* **auth:** renew the login qr with a time bar
* **pc:** offer the connect link when empty


### Agent 0.60.0

#### Features

* **agent:** find the tv on every network
* **agent:** use the adaptive icon front layer
* **agent:** download the android tools alone
* **agent:** run the installer hidden
* **agent:** show install steps with the app logo
* **devices:** connect the pc from one link

#### Bug Fixes

* **agent:** bring the tray back in seconds

## [0.70.0](https://github.com/n33miaz/uniover/compare/v0.69.0...v0.70.0) (2026-11-20)


### Devices 0.64.0

#### Features

* **agent:** launcher level and quiet apply
* **tv:** sleep for controllers, minutes, 7 speeds

#### Bug Fixes

* **web:** keep switcher release button on screen


### TV 0.52.0

#### Features

* **tv-launcher:** fit icons, add tiles and name
* **web:** sleep time chips and screen options
* **web:** black out from power, 7 pad speeds
* **agent:** launcher level and quiet apply
* **tv:** sleep for controllers, minutes, 7 speeds
* **tv:** two state play pause

#### Bug Fixes

* **tv:** sleep entry for controllers, guard
* **web:** repair livre store after rebase
* **tv-launcher:** fill app icons edge to edge
* **tv:** turn the sleep tile on by default
* **tv:** match header gaps on both sides


### Web 0.67.0

#### Features

* **web:** sleep time chips and screen options
* **agent:** launcher level and quiet apply
* **tv:** sleep for controllers, minutes, 7 speeds
* **tv:** two state play pause

#### Bug Fixes

* **tv:** sleep entry for controllers, guard
* **tv:** turn the sleep tile on by default
* **tv:** match header gaps on both sides
* **web:** keep switcher release button on screen


### Agent 0.59.0

#### Features

* **agent:** launcher level and quiet apply

#### Bug Fixes

* **tv:** sleep entry for controllers, guard

## [0.69.0](https://github.com/n33miaz/uniover/compare/v0.68.0...v0.69.0) (2026-11-14)


### Identity 0.46.1

#### Maintenance

* no user-facing changes


### Devices 0.63.0

#### Features

* **pc:** icon tab bar and calmer empty state

#### Bug Fixes

* **tv:** align bottom keys, cap wide layouts


### TV 0.51.0

#### Features

* **tv:** show apply bar only with changes
* **tv:** regroup the controller menu
* **web:** unify top bar, tab bar and states

#### Bug Fixes

* **tv:** align bottom keys, cap wide layouts
* **tv:** reword wake hint, drop store step


### Training 0.45.0

#### Features

* **training:** lighter today card, tab Treino


### Shopping 0.3.3

#### Maintenance

* no user-facing changes


### Web 0.66.0

#### Features

* **tv:** show apply bar only with changes
* **tv:** regroup the controller menu
* **web:** unify top bar, tab bar and states
* **pc:** icon tab bar and calmer empty state
* **training:** lighter today card, tab Treino
* **web:** drop home clock and theme row

#### Bug Fixes

* **tv:** align bottom keys, cap wide layouts
* **tv:** reword wake hint, drop store step

## [0.68.0](https://github.com/n33miaz/uniover/compare/v0.67.0...v0.68.0) (2026-11-14)


### Identity 0.46.0

#### Features

* **identity:** release soon modules for home

#### Bug Fixes

* **web:** order home and stop PC card flash


### Devices 0.62.0

#### Features

* **web:** say why the direct channel closes


### Training 0.44.3

#### Bug Fixes

* **web:** respect safe areas in sheet and preview


### Shopping 0.3.2

#### Bug Fixes

* **shopping:** group locks and invite clock
* **web:** one store per account in Compras
* **web:** shopping opening failure and changes


### Web 0.65.0

#### Features

* **web:** let the admin release soon modules
* **identity:** release soon modules for home
* **web:** say why the direct channel closes

#### Bug Fixes

* **web:** keep module versions on one line
* **web:** translate the shopping module name
* **web:** zero safe inset under open keyboard
* **web:** paint manifest bar like the background
* **web:** order home and stop PC card flash

#### Performance Improvements

* **web:** defer install hint service
* **web:** load step-up dialog on demand
* **web:** load update banner after paint


### Agent 0.58.0

#### Features

* **agent:** log why the direct channel closes
* **agent:** log tv key timings per minute

#### Bug Fixes

* **agent:** persist POWER ids on wall clock
* **agent:** tray shortcut finds staged install

## [0.67.0](https://github.com/n33miaz/uniover/compare/v0.66.0...v0.67.0) (2026-11-13)


### Devices 0.61.0

#### Features

* **api:** parity numbers kept in memory
* **web:** parity numbers in system health
* **web:** phone sign-in beside form on desktop
* **pc:** add per-app remotes

#### Bug Fixes

* **web:** PC and Treino refresh on iPhone return
* **web:** one-line entry titles sized by card


### TV 0.50.1

#### Bug Fixes

* **web:** one TV refresh per return


### Training 0.44.2

#### Bug Fixes

* **web:** PC and Treino refresh on iPhone return


### Shopping 0.3.1

#### Bug Fixes

* **web:** quiet return to the app in Compras
* **web:** one-line entry titles sized by card


### Web 0.64.0

#### Features

* **api:** parity numbers kept in memory
* **web:** parity numbers in system health
* **web:** phone sign-in beside form on desktop
* **pc:** add per-app remotes

#### Bug Fixes

* **web:** quiet return to the app in Compras
* **web:** keep submit above the keyboard
* **web:** one-line entry titles sized by card


### Agent 0.57.0

#### Features

* **agent:** explain lost internet in the tray
* **tv:** find the TV fast after a power loss
* **pc:** add per-app remotes

#### Bug Fixes

* **agent:** drop net reason when agent is silent
* **agent:** never replay a repeated POWER id
* **agent:** automatic ADB reads never reconnect
* **agent:** answer repeated commands off the reader

#### Performance Improvements

* **agent:** keep the tray process light
* **agent:** compile bytecode when preparing

## [0.66.0](https://github.com/n33miaz/uniover/compare/v0.65.0...v0.66.0) (2026-11-13)


### Devices 0.60.0

#### Features

* **agent:** drop stale commands and repeats
* **pc:** sensitivity as a slider
* **pc:** echo the typed text
* **api:** accept tv wake hints in state

#### Bug Fixes

* **api:** derive agent health from its own beat
* **pc:** keep the quick keys at 44 px on 360


### TV 0.50.0

#### Features

* **agent:** drop stale commands and repeats
* **contracts:** add wake hints to tv state
* **api:** accept tv wake hints in state
* **web:** show tv wake notice and setup step

#### Bug Fixes

* **tv:** drop the background of the menu dots


### Training 0.44.1

#### Bug Fixes

* **training:** one back arrow and long names
* **training:** take the danger red from the theme


### Web 0.63.0

#### Features

* **agent:** drop stale commands and repeats
* **pc:** sensitivity as a slider
* **contracts:** add wake hints to tv state
* **api:** accept tv wake hints in state

#### Bug Fixes

* **training:** one back arrow and long names
* **tv:** drop the background of the menu dots
* **training:** take the danger red from the theme
* **web:** color the system bar by theme
* **home:** theme the module icon colors
* **pc:** keep the quick keys at 44 px on 360
* **web:** keep module roots inside the app scope


### Agent 0.56.0

#### Features

* **agent:** drop stale commands and repeats
* **contracts:** add wake hints to tv state
* **agent:** check tcl wake settings daily

## [0.65.0](https://github.com/n33miaz/uniover/compare/v0.64.0...v0.65.0) (2026-11-13)


### Devices 0.59.0

#### Features

* **api:** measure agent health in memory


### TV 0.49.0

#### Features

* **api:** measure agent health in memory


### Shopping 0.3.0

#### Features

* **shopping:** merge offline duplicates
* **shopping:** bring economize advice and trips
* **shopping:** group invites, categories, promos
* **shopping:** list, market now, history, details

#### Bug Fixes

* **shopping:** one marker, quick entry, layout


### Web 0.62.0

#### Features

* **shopping:** merge offline duplicates
* **shopping:** bring economize advice and trips
* **shopping:** group invites, categories, promos
* **shopping:** shopping bag icon
* **shopping:** list, market now, history, details

#### Bug Fixes

* **shopping:** one marker, quick entry, layout


### Agent 0.55.1

#### Bug Fixes

* **agent:** keep closing after a step is cancelled
* **agent:** keep the agent in memory under load
* **agent:** keep reading while a slow command runs

## [0.64.0](https://github.com/n33miaz/uniover/compare/v0.63.0...v0.64.0) (2026-11-12)


### Identity 0.45.1

#### Bug Fixes

* **web:** plain words on the admin screens


### Devices 0.58.1

#### Bug Fixes

* **web:** plain words on the admin screens
* **web:** unify tv and pc touch feedback


### TV 0.48.1

#### Bug Fixes

* **web:** unify tv and pc touch feedback
* **web:** arm the adb proof at the tap


### Web 0.61.0

#### Features

* **web:** PC module icon and install scope

#### Bug Fixes

* **web:** plain words on the admin screens
* **web:** unify tv and pc touch feedback
* **web:** stop the update notice from looping

## [0.63.0](https://github.com/n33miaz/uniover/compare/v0.62.1...v0.63.0) (2026-11-12)


### Identity 0.45.0

#### Features

* **shopping:** add the shopping module API
* **shopping:** add the shopping screens
* **shopping:** add people and offline trips


### Shopping 0.2.0

#### Features

* **shopping:** add the shopping module API
* **shopping:** add the shopping screens
* **shopping:** add people and offline trips


### Web 0.60.0

#### Features

* **shopping:** add the shopping module API
* **shopping:** add the shopping screens
* **shopping:** add people and offline trips

## [0.62.1](https://github.com/n33miaz/uniover/compare/v0.62.0...v0.62.1) (2026-11-12)


### Bug Fixes

* **deps:** move the .NET images to 10.0.15

## [0.62.0](https://github.com/n33miaz/uniover/compare/v0.61.0...v0.62.0) (2026-11-12)


### Bug Fixes

* **api:** resolve client IP behind Cloudflare


### Identity 0.44.0

#### Features

* **tv:** keys over the direct channel

#### Bug Fixes

* **direct:** reconcile channel after API restart


### Devices 0.58.0

#### Features

* **tv:** keys over the direct channel

#### Bug Fixes

* **direct:** reconcile channel after API restart
* **api:** let the database sleep when idle
* **agent:** finish the no-downtime handover gaps
* **web:** plain error texts and module tab icons


### TV 0.48.0

#### Features

* **tv:** keys over the direct channel

#### Bug Fixes

* **direct:** reconcile channel after API restart
* **api:** let the database sleep when idle
* **web:** plain error texts and module tab icons


### Web 0.59.0

#### Features

* **tv:** keys over the direct channel

#### Bug Fixes

* **direct:** reconcile channel after API restart
* **web:** plain error texts and module tab icons


### Agent 0.55.0

#### Features

* **tv:** keys over the direct channel
* **agent:** record stack on short loop stalls

#### Bug Fixes

* **direct:** reconcile channel after API restart
* **agent:** finish the no-downtime handover gaps
* **agent:** retry the update tree check

## [0.61.0](https://github.com/n33miaz/uniover/compare/v0.60.0...v0.61.0) (2026-11-11)


### Web 0.58.1

#### Bug Fixes

* **web:** drop other accounts' telemetry queue


### Agent 0.54.0

#### Features

* **agent:** install only signed updates

#### Bug Fixes

* **agent:** reconnect as soon as the network is back

## [0.60.0](https://github.com/n33miaz/uniover/compare/v0.59.0...v0.60.0) (2026-11-11)


### Devices 0.57.0

#### Features

* **agent:** update without downtime


### Web 0.58.0

#### Features

* **agent:** update without downtime


### Agent 0.53.0

#### Features

* **agent:** update without downtime

## [0.59.0](https://github.com/n33miaz/uniover/compare/v0.58.0...v0.59.0) (2026-11-11)


### Devices 0.56.0

#### Features

* **pc:** steady input, safer direct link and device approval


### Web 0.57.0

#### Features

* **pc:** steady input, safer direct link and device approval


### Agent 0.52.0

#### Features

* **pc:** steady input, safer direct link and device approval

## [0.58.0](https://github.com/n33miaz/uniover/compare/v0.57.0...v0.58.0) (2026-11-11)


### Devices 0.55.0

#### Features

* **pc:** pinch zoom and absolute volume


### Web 0.56.0

#### Features

* **pc:** pinch zoom and absolute volume


### Agent 0.51.0

#### Features

* **pc:** pinch zoom and absolute volume

## [0.57.0](https://github.com/n33miaz/uniover/compare/v0.56.0...v0.57.0) (2026-11-11)


### Training 0.44.0

#### Features

* **web:** apply updates without breaking work


### Web 0.55.0

#### Features

* **web:** apply updates without breaking work

## [0.56.0](https://github.com/n33miaz/uniover/compare/v0.55.0...v0.56.0) (2026-11-11)


### Devices 0.54.0

#### Features

* **web:** quiet resume and honest no-reply notices


### TV 0.47.0

#### Features

* **web:** quiet resume and honest no-reply notices


### Training 0.43.0

#### Features

* **web:** quiet resume and honest no-reply notices


### Web 0.54.0

#### Features

* **web:** quiet resume and honest no-reply notices

## [0.55.0](https://github.com/n33miaz/uniover/compare/v0.54.0...v0.55.0) (2026-11-11)


### Devices 0.53.0

#### Features

* keep agents and commands up during deploys


### Web 0.53.0

#### Features

* keep agents and commands up during deploys


### Agent 0.50.0

#### Features

* keep agents and commands up during deploys

## [0.54.0](https://github.com/n33miaz/uniover/compare/v0.53.0...v0.54.0) (2026-11-10)


### Agent 0.49.0

#### Features

* **agent:** wake android tvs over the network

#### Bug Fixes

* **agent:** keep blocking work off the event loop
* **agent:** reconnect faster after a short drop

## [0.53.0](https://github.com/n33miaz/uniover/compare/v0.52.0...v0.53.0) (2026-11-09)


### Devices 0.52.0

#### Features

* **web:** shared slide jump and plain key send
* **web:** relative volume drag strip
* **web:** music, video and slides media tabs

#### Bug Fixes

* **web:** switcher bar above the tab bar
* **web:** no media keys with the Alt held
* **web:** volume repeat and drag stop safely
* **web:** do not swallow keyboard slide taps
* **web:** keep the slide timer across modes
* **web:** measure the tab bar for the switcher


### Web 0.52.1

#### Maintenance

* no user-facing changes

## [0.52.0](https://github.com/n33miaz/uniover/compare/v0.51.0...v0.52.0) (2026-11-09)


### Devices 0.51.0

#### Features

* **contracts:** pc text v2 and click v2
* **api:** send pc text v2 and click v2
* **web:** pc text and click v2 data layer
* **web:** one pc request per typing burst
* **web:** ctrl click and a reliable double tap

#### Bug Fixes

* **api:** cap click modifiers at three
* **web:** resend an edit refused for its pace
* **web:** v2 over the channel only if listed
* **web:** a double tap keeps the armed modifier
* **web:** retry waits cover an empty bucket
* **web:** keep the modifier through a triple tap


### Web 0.52.0

#### Features

* **web:** pc text and click v2 data layer

#### Bug Fixes

* **contracts:** no any-of in generated models


### Agent 0.48.0

#### Features

* **agent:** pc text edit and click modifiers

#### Bug Fixes

* **contracts:** no any-of in generated models
* **agent:** bound click wait, check text edits
* **agent:** channel never refuses a valid edit
* **agent:** charge the rate after the checks
* **agent:** late expiry feeds the clock warning

## [0.51.0](https://github.com/n33miaz/uniover/compare/v0.50.0...v0.51.0) (2026-11-09)


### Identity 0.43.1

#### Bug Fixes

* **api:** close direct channels on revoked access
* **api:** harden direct channel revocation


### Devices 0.50.0

#### Features

* **contracts:** direct pc channel signaling
* **api:** relay direct pc channel signaling
* **web:** use the direct pc channel
* **contracts:** direct channel lifetime and close
* **contracts:** seq on cloud pc inputs
* **api:** forward cloud seq to direct agents
* **contracts:** page epoch on cloud pc inputs
* **api:** forward page epoch to direct agents

#### Bug Fixes

* **api:** close direct channels on revoked access
* **web:** direct channel renewal and handover
* **api:** harden direct channel revocation
* **web:** number cloud inputs, adopt when idle
* **api:** map rtc_closed refusal to 409
* **web:** page epoch, send fallback, revoked stop
* **web:** no readopt before the cloud fallback


### Web 0.51.0

#### Features

* **web:** use the direct pc channel
* **contracts:** seq on cloud pc inputs
* **api:** forward cloud seq to direct agents
* **contracts:** page epoch on cloud pc inputs
* **api:** forward page epoch to direct agents

#### Bug Fixes

* **web:** direct channel renewal and handover
* **web:** number cloud inputs, adopt when idle
* **web:** page epoch, send fallback, revoked stop


### Agent 0.47.0

#### Features

* **agent:** direct pc channel over webrtc
* **contracts:** seq on cloud pc inputs
* **contracts:** page epoch on cloud pc inputs

#### Bug Fixes

* **agent:** bounded, private direct pc channel
* **agent:** keep channel on late cloud input
* **agent:** close on cloud input from another page

## [0.50.0](https://github.com/n33miaz/uniover/compare/v0.49.0...v0.50.0) (2026-11-09)


### Identity 0.43.0

#### Features

* **identity:** remember the install hint answer

#### Bug Fixes

* **web:** install answer per device, safer sync
* **tv:** real permission requests and a way out


### Devices 0.49.0

#### Features

* **tv:** report the adb permission state

#### Bug Fixes

* **tv:** real permission requests and a way out


### TV 0.46.0

#### Features

* **tv:** report the adb permission state
* **web:** ask for tv permission from the phone

#### Bug Fixes

* **tv:** real permission requests and a way out
* **tv:** safer rebind and clearer permission text


### Web 0.50.0

#### Features

* **web:** ask for tv permission from the phone

#### Bug Fixes

* **web:** no install hint inside the installed app
* **web:** install answer per device, safer sync
* **tv:** real permission requests and a way out
* **tv:** safer rebind and clearer permission text


### Agent 0.46.0

#### Features

* **tv:** report the adb permission state

#### Bug Fixes

* **agent:** keep adb permission when the tv ip changes
* **tv:** real permission requests and a way out
* **tv:** safer rebind and clearer permission text

## [0.49.0](https://github.com/n33miaz/uniover/compare/v0.48.0...v0.49.0) (2026-11-08)


### Devices 0.48.0

#### Features

* **contracts:** pc key v2 with repeat and hold
* **api:** send pc key v2 to capable agents
* **web:** pc key v2 in the data layer
* **web:** key repeat, window switcher, more keys

#### Bug Fixes

* **pc:** held keys always released
* **pc:** release after a late key down
* **web:** bounded repeat, safe window switcher


### Web 0.49.0

#### Features

* **web:** pc key v2 in the data layer
* **web:** key repeat, window switcher, more keys

#### Bug Fixes

* **pc:** held keys always released
* **web:** bounded repeat, safe window switcher


### Agent 0.45.0

#### Features

* **agent:** more pc keys, repeat, held keys

#### Bug Fixes

* **pc:** held keys always released
* **pc:** release after a late key down

## [0.48.0](https://github.com/n33miaz/uniover/compare/v0.47.0...v0.48.0) (2026-11-08)


### Devices 0.47.0

#### Features

* **web:** new pc mouse screen and action bar
* **web:** live typing on the pc keyboard
* **web:** smarter pc touchpad gestures
* **web:** pc shortcut catalog and sheet

#### Bug Fixes

* **web:** pc keyboard, modifiers and taps polish
* **web:** pc taps, click timeout, keyboard focus


### TV 0.45.0

#### Features

* **web:** new pc mouse screen and action bar


### Web 0.48.0

#### Features

* **web:** new pc mouse screen and action bar
* **web:** live typing on the pc keyboard
* **web:** smarter pc touchpad gestures
* **web:** pc shortcut catalog and sheet

#### Bug Fixes

* **web:** pc keyboard, modifiers and taps polish
* **web:** pc taps, click timeout, keyboard focus

## [0.47.0](https://github.com/n33miaz/uniover/compare/v0.46.0...v0.47.0) (2026-11-08)


### TV 0.44.1

#### Bug Fixes

* **web:** own icon for the offline guide


### Web 0.47.1

#### Bug Fixes

* **web:** first install is not a new version


### Agent 0.44.2

#### Bug Fixes

* **agent:** find the tv on a new network
* **agent:** calm network watch, real searches only
* **agent:** cap sweeps on a network without tv

## [0.46.0](https://github.com/n33miaz/uniover/compare/v0.45.0...v0.46.0) (2026-11-08)


### Identity 0.42.16

#### Performance Improvements

* **api:** cache hashed web assets


### Devices 0.46.0

#### Features

* **contracts:** optional seq on pc pointer
* **devices:** pair your own pc with pc access

#### Bug Fixes

* **pc:** keep input order and old agents working
* **web:** click waits only for moves before it
* **web:** hold moves while a click goes out

#### Performance Improvements

* **api:** cache the pc target briefly
* **web:** pipeline pc pointer and input


### TV 0.44.0

#### Features

* **devices:** pair your own pc with pc access

#### Bug Fixes

* **tv:** never send a blind power when unsure
* **tv:** wait while reconnecting, retry schedules


### Training 0.42.18

#### Bug Fixes

* **training:** keep unsaved input on app update
* **web:** honest dirty state, strict asset cache


### Web 0.47.0

#### Features

* **devices:** pair your own pc with pc access

#### Bug Fixes

* **training:** keep unsaved input on app update
* **web:** fluid one-line page titles
* **web:** honest dirty state, strict asset cache

#### Performance Improvements

* **web:** pipeline pc pointer and input


### Agent 0.44.1

#### Bug Fixes

* **pc:** keep input order and old agents working
* **agent:** safer cleanup, pc use defers update
* **tv:** wait while reconnecting, retry schedules

#### Performance Improvements

* **agent:** pc results off the input lane

## [0.45.0](https://github.com/n33miaz/uniover/compare/v0.44.0...v0.45.0) (2026-11-08)


### Devices 0.45.0

#### Features

* **tv:** open tv network and settings screens


### TV 0.43.0

#### Features

* **web:** guide for when the internet drops
* **tv:** open tv network and settings screens
* **web:** tv status dot near power, blinks

#### Bug Fixes

* **tv:** settings shortcuts follow the tv keys


### Web 0.46.0

#### Features

* **tv:** open tv network and settings screens
* **web:** tv status dot near power, blinks

#### Bug Fixes

* **tv:** settings shortcuts follow the tv keys


### Agent 0.44.0

#### Features

* **tv:** open tv network and settings screens

## [0.44.0](https://github.com/n33miaz/uniover/compare/v0.43.0...v0.44.0) (2026-11-08)


### Devices 0.44.0

#### Features

* **web:** name beacon and disk clues


### TV 0.42.16

#### Maintenance

* no user-facing changes


### Training 0.42.17

#### Maintenance

* no user-facing changes


### Web 0.45.0

#### Features

* **web:** name beacon and disk clues

#### Bug Fixes

* **web:** no stale-shell reload while leaving
* **web:** confirm a stale shell before reload
* **web:** stale check only on boot scripts


### Agent 0.43.0

#### Features

* **agent:** warn when the disk runs low
* **agent:** startup beacon from the launcher
* **agent:** update only when the tv is idle
* **agent:** pc control on by default

#### Bug Fixes

* **agent:** bounded disk exemption, safer beacon
* **agent:** keep the tv wait clock on failures
* **agent:** clear beacon failures after recovery

## [0.43.0](https://github.com/n33miaz/uniover/compare/v0.42.18...v0.43.0) (2026-11-07)


### Bug Fixes

* **api:** own rate limit for pc input


### Devices 0.43.0

#### Features

* **api:** audit failed pc power and launches
* **api:** send the first keepalive at once
* **web:** pc touchpad sensitivity and drag
* **web:** armed modifier keys on the pc
* **web:** label failed pc actions, reconnecting

#### Bug Fixes

* **api:** fail pc commands fast when offline
* **api:** tell a reconnecting pc from offline
* **web:** always release a held pc button
* **web:** serialize pc button commands
* **web:** pc release without touching the session
* **web:** lift releases a failed pc press
* **web:** pc press owns its release


### Training 0.42.16

#### Maintenance

* no user-facing changes


### Web 0.44.0

#### Features

* **web:** label failed pc actions, reconnecting

#### Bug Fixes

* **web:** serialize pc button commands
* **web:** pc release without touching the session


### Agent 0.42.17

#### Bug Fixes

* **agent:** drop stale pc commands
* **agent:** release held pc input, own lane
* **agent:** measure pc command age by offset
* **agent:** release stuck keys, keep newest move
* **agent:** serial pc lane, safer age estimate
* **agent:** accept pc commands until clock known
* **agent:** bounded pc move merge, clock notes

## [0.42.18](https://github.com/n33miaz/uniover/compare/v0.42.17...v0.42.18) (2026-11-07)


### Agent 0.42.16

#### Bug Fixes

* **agent:** keep the event loop unblocked
* **agent:** deadlines and full-disk guards
* **agent:** a wedged channel can't look alive
* **agent:** watchdogs survive a pc suspend
* **agent:** derive the update ceiling from limits
* **agent:** retry a crash dump that failed
* **agent:** bound channel open, drop stale tasks
* **agent:** one supervisor and a safe pulse
* **agent:** write the trial before the swap
* **agent:** drain the log queue at shutdown
* **agent:** keep the exception in the log queue
* **agent:** safer supervisor kill, suspend grace
* **agent:** enforce the update time budget
* **agent:** launcher backoff, old-supervisor limit
* **agent:** supervisor exit 43, exit 42, trial
* **agent:** bound the startup failure hook
* **agent:** read the newest pulse mark at start
* **agent:** ask for the launcher before the kill
* **agent:** launcher sweep, watched fallback, utc
* **agent:** suspend-safe deadline, keep the venv
* **agent:** keep Stop-VenvUsers first in sync
* **agent:** defer a version the PC returned
* **agent:** sync first, keep the agent up
* **agent:** kill only the supervisor seen silent
* **agent:** launcher skips pulse-less scripts
* **agent:** growing, neutral version deferral
* **agent:** safer ancestor kill filters
* **agent:** no implicit uv sync at launch
* **agent:** future-proof deferral, show its reason
* **agent:** date-filter the whole supervisor kill
* **agent:** no update on a kept environment
* **agent:** drop only bogus future deferral stamps
* **agent:** kill the supervisor before its tree

## [0.42.17](https://github.com/n33miaz/uniover/compare/v0.42.16...v0.42.17) (2026-11-07)


### Web 0.43.1

#### Bug Fixes

* **web:** show page skeleton under boot cover

## [0.42.16](https://github.com/n33miaz/uniover/compare/v0.42.15...v0.42.16) (2026-11-07)


### Features

* **release:** version modules by changed paths


### Bug Fixes

* **release:** refine module ownership and git log
* **api:** tolerate an invalid modules file


### Web 0.43.0

#### Features

* **api:** expose module versions on health
* **web:** list module versions on the system page

## [0.42.15](https://github.com/n33miaz/uniover/compare/v0.42.14...v0.42.15) (2026-11-07)


### Features

* **contracts:** add the waking TV connection
* **api:** accept the TV waking state
* **agent:** report the TV waking state
* **web:** show the TV waking state
* **agent:** send adb text in confirmed groups
* **web:** track unsaved work before reloads


### Bug Fixes

* **api:** wait longer while the session is closed
* **agent:** gate the TV cleanup by memory and day
* **agent:** mark waking for keys awaiting an open
* **agent:** refine the light cleanup gate
* **api:** keep power off wait above reopening
* **web:** read unknown connections as reconnecting
* **agent:** skip the settle wait after DEL keys
* **agent:** resync after an ambiguous adb failure
* **agent:** trust only a full-group echo
* **web:** defer auto reload over unsaved work
* **web:** stop holding stale fields as unsaved
* **web:** swap workers only when all tabs are idle
* **web:** count only in-flight outbox items
* **web:** log swallowed chunk errors
* **web:** never swap workers on its own
* **web:** refine what counts as unsaved work
* **web:** ask other tabs before a tap updates
* **web:** reset stuck sending rows on each lock
* **web:** mark filter and keyboard fields ignored
* **web:** count only this tab's unsaved work
* **web:** scope unsaved tracking to the editor
* **web:** recheck unsaved text before the swap
* **web:** clear editor dirty state on save
* **web:** track settings forms as unsaved work
* **web:** drop the page-wide unsaved watcher
* **web:** tighten update last resort and notice

## [0.42.14](https://github.com/n33miaz/uniover/compare/v0.42.13...v0.42.14) (2026-11-06)


### Features

* **agent:** record startup failures
* **contracts:** add tv.presence.v1
* **contracts:** declare tv.presence.v1 in hello
* **api:** relay tv presence to the agent
* **agent:** count only tv.presence as use
* **web:** send tv presence while visible
* **web:** explain adb_idle without blaming the TV
* **api:** list tv.presence.v1 in agent features
* **agent:** resend hello when features change


### Bug Fixes

* **agent:** make startup trace durable
* **agent:** harden startup failure reporting
* **agent:** single instance and connection trace
* **agent:** treat exit 5 as not a crash
* **agent:** close review gaps in startup report
* **agent:** stop a stalled install owner
* **agent:** tame startup trace noise
* **agent:** report a stuck install owner once
* **agent:** lock after takeover, keep field names
* **agent:** ask ADB permission once, never alone
* **web:** ask to always allow ADB on the TV
* **agent:** prove the ADB grant is saved first
* **agent:** bind ADB grant to TV, never re-prompt
* **agent:** declare tv.adb so the owner can tap
* **web:** tell to tap Atualizar lista again
* **agent:** open ADB only while the app is in use
* **agent:** prove the ADB grant inside one tap
* **agent:** close the remaining ADB reprompt gaps
* **web:** signal presence on touch, never by time
* **agent:** prove with one new connection
* **web:** await presence and signal from TV Livre
* **api:** count only delivered presence signals
* **web:** satisfy lint in the presence specs
* **agent:** undo unproven ADB links, keep proven
* **agent:** ignore stale presence signals
* **agent:** accept a little PC clock skew
* **agent:** undo unproven ADB transports
* **web:** cap the wait for the presence signal
* **agent:** report refused presence to diagnostics
* **agent:** rest the watchdog while ADB is idle
* **agent:** tighten ADB proof and channel rules
* **agent:** alert on clock skew only past 120 s
* **agent:** give a missing ARP MAC its own code
* **agent:** stop rereading unauthorized in proofs
* **agent:** reread authorizing like offline
* **agent:** harden the ADB record save and reload

## [0.42.13](https://github.com/n33miaz/uniover/compare/v0.42.12...v0.42.13) (2026-11-06)


### Features

* **api:** record agent startup beacons
* **web:** show why a PC did not start
* **web:** label beacon clues as unverified
* **contracts:** add not_paired TV connection
* **agent:** report not_paired after refusals
* **web:** show unpaired TV and re-pair action
* **api:** relay not_paired TV connection
* **contracts:** add tv.pair.v1 message
* **agent:** pair the Android TV from the app
* **api:** add the TV pairing endpoint
* **web:** pair the TV from not_paired
* **contracts:** add cancel to tv.pair.v1
* **api:** throttle and cancel TV pairing
* **web:** cancel pairing and confirm by state


### Bug Fixes

* **agent:** retry tray host state write
* **agent:** heal stale tray status file
* **agent:** record tray host write failures
* **agent:** harden tray status write locking
* **api:** bound anonymous beacon DB queries
* **api:** surface protocol refusals, split buckets
* **web:** show refused hello, soften contact text
* **api:** per-reason refusal window, document 413
* **web:** trust only server-side refusals
* **web:** neutral not_paired wording
* **agent:** keep not_paired until proven paired
* **agent:** gate pairing on API features
* **agent:** keep not_paired when TV still refuses
* **agent:** answer pairing before the reopen
* **agent:** republish state when features arrive

## [0.42.12](https://github.com/n33miaz/uniover/compare/v0.42.11...v0.42.12) (2026-11-06)


### Bug Fixes

* **tv:** lock TV row when storing agent data
* **tv:** lock TV row in API writes of TV data
* **tv:** delete rows orphaned by TV removal

## [0.42.11](https://github.com/n33miaz/uniover/compare/v0.42.10...v0.42.11) (2026-11-05)


### Bug Fixes

* **web:** first pull cap counts silence, not time
* **web:** today waits for what it reads
* **web:** hide the count until the catalog comes
* **web:** routine editor waits for its routine
* **web:** hide the count before the first read
* **web:** abandon hung pulls, no total cap
* **web:** skip a pull the deadline already ended


### Performance Improvements

* **web:** read merge rows without a get per id

## [0.42.10](https://github.com/n33miaz/uniover/compare/v0.42.9...v0.42.10) (2026-11-05)


### Bug Fixes

* **web:** guard the catalog output folder

## [0.42.9](https://github.com/n33miaz/uniover/compare/v0.42.8...v0.42.9) (2026-11-05)


### Maintenance

* no user-facing changes

## [0.42.8](https://github.com/n33miaz/uniover/compare/v0.42.7...v0.42.8) (2026-11-05)


### Performance Improvements

* **training:** run one query for catalog pages
* **web:** pull the catalog in a single page
* **web:** wait per resource in the first pull

## [0.42.7](https://github.com/n33miaz/uniover/compare/v0.42.6...v0.42.7) (2026-11-05)


### Performance Improvements

* **web:** scope home status to home route
* **web:** lazy-load shell and settings routes

## [0.42.6](https://github.com/n33miaz/uniover/compare/v0.42.5...v0.42.6) (2026-11-05)


### Bug Fixes

* **tv:** lock the TV row on update and removal
* **audit:** say TV removals are kept without limit


### Performance Improvements

* **tv:** index removal audit by user and date

## [0.42.5](https://github.com/n33miaz/uniover/compare/v0.42.4...v0.42.5) (2026-11-05)


### Bug Fixes

* **agent:** no adb connect while unauthorized

## [0.42.4](https://github.com/n33miaz/uniover/compare/v0.42.3...v0.42.4) (2026-11-05)


### Maintenance

* no user-facing changes

## [0.42.3](https://github.com/n33miaz/uniover/compare/v0.42.2...v0.42.3) (2026-11-05)


### Bug Fixes

* **web:** cap first pull wait in shared signal

## [0.42.2](https://github.com/n33miaz/uniover/compare/v0.42.1...v0.42.2) (2026-11-05)


### Bug Fixes

* **api:** serve index.html with its boot variant
* **web:** mirror server boot variant in e2e
* **web:** match Rotinas skeleton to real page

## [0.42.1](https://github.com/n33miaz/uniover/compare/v0.42.0...v0.42.1) (2026-11-05)


### Maintenance

* no user-facing changes

## [0.42.0](https://github.com/n33miaz/uniover/compare/v0.41.0...v0.42.0) (2026-11-05)


### Bug Fixes

* **web:** hold today wait until first pull is read
* **web:** match skeletons of four screens to real
* **web:** draw bones inside skeleton list cards
* **web:** shimmer bones inside list skeleton cards
* **web:** keep skeleton when stylesheet fails
* **web:** cap the first pull wait on today
* **web:** app owns stylesheet if boot script fails
* **web:** inline shimmer and notice styles
* **web:** detect failed stylesheet, no retry loop


### Performance Improvements

* **web:** paint boot skeleton before stylesheet

## [0.41.0](https://github.com/n33miaz/uniover/compare/v0.40.0...v0.41.0) (2026-11-05)


### Features

* **tv:** audit TV create and remove
* **web:** label TV create and remove in audit

## [0.40.0](https://github.com/n33miaz/uniover/compare/v0.39.0...v0.40.0) (2026-11-05)


### Features

* **agent:** send TV text with echo counters
* **agent:** gate TV text trace logs
* **agent:** add TV text counters switch


### Bug Fixes

* **agent:** report a closed TV text channel
* **agent:** bind TV echo to its own connection
* **tv:** repair the remote service and reopen
* **tv:** add time limits to session and commands
* **tv:** make the adb channel self-heal
* **tv:** confirm refused certificates first
* **tv:** arm the watchdog around TV Livre
* **tv:** reopen and find the TV when it returns
* **tv:** make adb kill-server opt-in
* **tv:** never reconnect an unauthorized adb
* **tv:** keep deferred adb disconnect safe
* **tv:** only commands may cut the repair rest
* **tv:** reopen the session quietly after repair
* **tv:** count overlapping TV Livre operations
* **tv:** align warm and command time limits
* **tv:** treat a refusing usual IP as the TV
* **web:** keep the repair note for the full budget

## [0.39.0](https://github.com/n33miaz/uniover/compare/v0.38.0...v0.39.0) (2026-11-05)


### Features

* **agent:** send TV text with echo counters
* **agent:** gate TV text trace logs
* **agent:** add TV text counters switch


### Bug Fixes

* **agent:** report a closed TV text channel
* **agent:** bind TV echo to its own connection

## [0.38.0](https://github.com/n33miaz/uniover/compare/v0.37.1...v0.38.0) (2026-11-05)


### Bug Fixes

* **web:** paint first-paint skeleton
* **web:** skeleton on in-module navigation
* **web:** no false empty state in Treino
* **web:** reshape page skeletons

## [0.37.1](https://github.com/n33miaz/uniover/compare/v0.37.0...v0.37.1) (2026-11-05)


### Bug Fixes

* **agent:** correct update drill phases


### Performance Improvements

* **web:** trim corpo css under budget

## [0.37.0](https://github.com/n33miaz/uniover/compare/v0.36.34...v0.37.0) (2026-11-05)


### Features

* **training:** add four exercise figures

## [0.36.34](https://github.com/n33miaz/uniover/compare/v0.36.33...v0.36.34) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.33](https://github.com/n33miaz/uniover/compare/v0.36.32...v0.36.33) (2026-11-04)


### Bug Fixes

* **agent:** allow tray state replacement

## [0.36.32](https://github.com/n33miaz/uniover/compare/v0.36.31...v0.36.32) (2026-11-04)


### Features

* **tv:** guide initial tv setup

## [0.36.31](https://github.com/n33miaz/uniover/compare/v0.36.30...v0.36.31) (2026-11-04)


### Bug Fixes

* **tv:** keep safe power requests safe

## [0.36.30](https://github.com/n33miaz/uniover/compare/v0.36.29...v0.36.30) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.29](https://github.com/n33miaz/uniover/compare/v0.36.28...v0.36.29) (2026-11-04)


### Bug Fixes

* **tv:** defer optional adb connection

## [0.36.28](https://github.com/n33miaz/uniover/compare/v0.36.27...v0.36.28) (2026-11-04)


### Bug Fixes

* **tv:** show factory launcher state

## [0.36.27](https://github.com/n33miaz/uniover/compare/v0.36.26...v0.36.27) (2026-11-04)


### Bug Fixes

* **training:** count catalog via indexes

## [0.36.26](https://github.com/n33miaz/uniover/compare/v0.36.25...v0.36.26) (2026-11-04)


### Bug Fixes

* **tv:** recover launcher switch after timeout

## [0.36.25](https://github.com/n33miaz/uniover/compare/v0.36.24...v0.36.25) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.24](https://github.com/n33miaz/uniover/compare/v0.36.23...v0.36.24) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.23](https://github.com/n33miaz/uniover/compare/v0.36.22...v0.36.23) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.22](https://github.com/n33miaz/uniover/compare/v0.36.21...v0.36.22) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.21](https://github.com/n33miaz/uniover/compare/v0.36.20...v0.36.21) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.20](https://github.com/n33miaz/uniover/compare/v0.36.19...v0.36.20) (2026-11-04)


### Maintenance

* no user-facing changes

## [0.36.19](https://github.com/n33miaz/uniover/compare/v0.36.18...v0.36.19) (2026-11-04)


### Features

* **agent:** polish tray menu visuals

## [0.36.18](https://github.com/n33miaz/uniover/compare/v0.36.17...v0.36.18) (2026-11-04)


### Bug Fixes

* **agent:** check updates more often

## [0.36.17](https://github.com/n33miaz/uniover/compare/v0.36.16...v0.36.17) (2026-11-04)


### Bug Fixes

* **tv:** guide launcher setup and home switch

## [0.36.16](https://github.com/n33miaz/uniover/compare/v0.36.15...v0.36.16) (2026-11-04)


### Bug Fixes

* **tv:** guard launcher install and recovery

## [0.36.15](https://github.com/n33miaz/uniover/compare/v0.36.14...v0.36.15) (2026-11-04)


### Features

* **tv:** add tv livre controls


### Bug Fixes

* **agent:** restore static checks

## [0.36.14](https://github.com/n33miaz/uniover/compare/v0.36.13...v0.36.14) (2026-11-04)


### Bug Fixes

* **tv:** block touches behind keyboard

## [0.36.13](https://github.com/n33miaz/uniover/compare/v0.36.12...v0.36.13) (2026-11-03)


### Bug Fixes

* **agent:** clear stale update alert

## [0.36.12](https://github.com/n33miaz/uniover/compare/v0.36.11...v0.36.12) (2026-11-03)


### Features

* **pc:** add remote computer control

## [0.36.11](https://github.com/n33miaz/uniover/compare/v0.36.10...v0.36.11) (2026-11-03)


### Features

* **tv:** add Siri shortcut keys

## [0.36.10](https://github.com/n33miaz/uniover/compare/v0.36.9...v0.36.10) (2026-11-03)


### Features

* **tv:** add automatic Samsung maintenance

## [0.36.9](https://github.com/n33miaz/uniover/compare/v0.36.8...v0.36.9) (2026-11-03)


### Features

* **identity:** show system capacity

## [0.36.8](https://github.com/n33miaz/uniover/compare/v0.36.7...v0.36.8) (2026-11-03)


### Bug Fixes

* **training:** stabilize loading transition

## [0.36.7](https://github.com/n33miaz/uniover/compare/v0.36.6...v0.36.7) (2026-11-03)


### Features

* **identity:** add recovery and totp
* **identity:** complete recovery flows

## [0.36.6](https://github.com/n33miaz/uniover/compare/v0.36.5...v0.36.6) (2026-11-03)


### Bug Fixes

* **agent:** isolate supervisor test records

## [0.36.5](https://github.com/n33miaz/uniover/compare/v0.36.4...v0.36.5) (2026-11-03)


### Bug Fixes

* **web:** fit qr approval on small screens

## [0.36.4](https://github.com/n33miaz/uniover/compare/v0.36.3...v0.36.4) (2026-11-03)


### Features

* **agent:** add branded windows tray menu


## [0.36.3](https://github.com/n33miaz/uniover/compare/v0.36.2...v0.36.3) (2026-11-03)


### Bug Fixes

* **web:** distinguish installed module apps

## [0.36.2](https://github.com/n33miaz/uniover/compare/v0.36.1...v0.36.2) (2026-11-03)


### Features

* **identity:** allow password changes
* **web:** add password change form

## [0.36.1](https://github.com/n33miaz/uniover/compare/v0.36.0...v0.36.1) (2026-11-02)


### Bug Fixes

* **agent:** unify Windows startup names and clean legacy shortcuts

## [0.36.0](https://github.com/n33miaz/uniover/compare/v0.35.0...v0.36.0) (2026-11-02)


### Features

* **web:** add page-specific loading states

## [0.35.0](https://github.com/n33miaz/uniover/compare/v0.34.0...v0.35.0) (2026-11-02)


### Features

* **web:** standardize exercise art as webp
* **web:** add incline curl and row drawings
* **api:** add own catalog source and new gear
* **api:** add 37 exercises to the catalog
* **api:** fill glute and back gaps in templates
* **web:** add kettlebell, band and cardio gear
* **web:** add nine more everkinetic pairs
* **web:** add open exercise art figures
* **agent:** add tray startup and release channel


### Bug Fixes

* **api:** stop auditing the tv prewarm
* **web:** name the prewarm entry correctly
* **api:** refuse rolling back the catalog source

## [0.34.0](https://github.com/n33miaz/uniover/compare/v0.33.0...v0.34.0) (2026-11-01)


### Features

* **agent:** draw the tray icons as vector assets
* **agent:** promote the tray icon once
* **agent:** new tray icon, status and menu
* **agent:** keep the tray closed after Sair
* **api:** alert the owner on update failures
* **web:** show update failure alerts


### Bug Fixes

* **agent:** rehearse the candidate before swap
* **agent:** hide whole paths with spaces
* **agent:** send diagnostics only when api asks
* **api:** purge diagnostics and list features
* **agent:** hide paths that end in a space
* **agent:** ask the api features in the background
* **agent:** restore the python environment too
* **agent:** drop the venv backup last
* **agent:** report every update failure as error
* **agent:** redraw the tray seal as a cutout
* **agent:** hold the balloon until the icon shows
* **agent:** promote only our own tray entry
* **agent:** remove the tray shortcut on uninstall
* **agent:** keep diagnostics until confirmed
* **agent:** write the tray marker atomically

## [0.33.0](https://github.com/n33miaz/uniover/compare/v0.32.0...v0.33.0) (2026-11-01)


### Features

* **contracts:** add agent diagnostics message
* **agent:** queue diagnostics safely
* **agent:** record why the agent stopped
* **agent:** verify updates before swapping
* **agent:** guard the supervisor
* **agent:** check and repair itself
* **agent:** simple installer, pick the folder
* **api:** keep agent diagnostics for 7 days
* **web:** show agent errors in system
* **api:** name a new tv TV by default
* **api:** keep the tv history for the admin only
* **api:** list the tvs each person sees
* **contracts:** add the focus catalog field
* **api:** edit the focus catalog per tv
* **agent:** use the focus catalog from the api
* **web:** ask a short nickname when pairing a tv
* **web:** show the tvs each person sees
* **web:** show the tv history to the admin
* **web:** edit the focus catalog per tv
* **identity:** record device and installed app
* **identity:** sync home preferences per account
* **web:** sync the home with the account
* **web:** report device and installed app
* **web:** show each person's home to the owner


### Bug Fixes

* **agent:** install the crash hooks once
* **agent:** sync with the frozen lock on the pc
* **agent:** keep background tasks alive
* **web:** hide the legacy history permission
* **api:** tolerate a racing legacy tv import
* **web:** remove settings button from modules
* **training:** back and full shapes while loading
* **training:** free workout button over the dock
* **training:** shorter suggestion and skip hints
* **training:** title case on assessments text
* **training:** shorter body and summary labels
* **training:** shorter routine and goal hints
* **web:** read the version from the health route

## [0.32.0](https://github.com/n33miaz/uniover/compare/v0.31.0...v0.32.0) (2026-10-31)


### Features

* **api:** pause and resume guest accounts
* **contracts:** guest pause field and routes
* **web:** pause and resume people
* **web:** show paused access on sign in
* **web:** open credits as a collapsible sheet
* **api:** add readiness health endpoint
* **api:** structured logs with a request trace
* **api:** list dead letters for the owner
* **web:** show failed events in system health
* **contracts:** permission and discovery messages
* **agent:** ask the TV for permission once
* **api:** permission state per Samsung TV
* **web:** tv permission sheet on entry
* **web:** nearby tvs and permission in settings
* **identity:** recover a lost refresh with proof
* **web:** recover a lost refresh with a key


### Bug Fixes

* **api:** throttle invalid agent tokens
* **api:** cap request body size
* **api:** purge dead refresh families
* **api:** count login failures atomically
* **identity:** lock the family on every revocation


### Performance Improvements

* **tv:** audit commands off the request path

## [0.31.0](https://github.com/n33miaz/uniover/compare/v0.30.0...v0.31.0) (2026-10-31)


### Features

* **web:** keep the tv green until it is sure
* **web:** redo the tv top bar and pc off seal
* **web:** add quick chips to the power sheet
* **web:** add tv shaped skeletons
* **web:** show a sleeping remote as green


### Bug Fixes

* **web:** show the initial on blank app icons

## [0.30.0](https://github.com/n33miaz/uniover/compare/v0.29.0...v0.30.0) (2026-10-31)


### Features

* **agent:** log why it was away
* **web:** show since when the pc is off


### Bug Fixes

* **agent:** reconnect fast, never die on errors
* **agent:** task repeats and restarts
* **api:** keep agent green while reconnecting

## [0.29.0](https://github.com/n33miaz/uniover/compare/v0.28.0...v0.29.0) (2026-10-31)


### Features

* **contracts:** add tv launcher config schema
* **tv-launcher:** add home, sleep mode and config

## [0.28.0](https://github.com/n33miaz/uniover/compare/v0.27.0...v0.28.0) (2026-10-31)


### Features

* **training:** catalog read timeout and retry


### Bug Fixes

* **training:** read catalog in batches, no cursor

## [0.27.0](https://github.com/n33miaz/uniover/compare/v0.26.0...v0.27.0) (2026-10-31)


### Features

* **training:** fixed save bar on the editors


### Bug Fixes

* **training:** keep illustrations for offline use


### Performance Improvements

* **training:** lighter catalog search and rows

## [0.26.0](https://github.com/n33miaz/uniover/compare/v0.25.0...v0.26.0) (2026-10-31)


### Features

* **web:** complete exercise illustrations
* **api:** publish photo routes only when enabled
* **web:** retire cloud photos, add previews
* **web:** block selection and tap highlight


### Performance Improvements

* **web:** lazy exercise thumbnails

## [0.25.0](https://github.com/n33miaz/uniover/compare/v0.24.0...v0.25.0) (2026-10-31)


### Features

* **web:** shared loading frame and skeletons
* **web:** skeletons in settings and devices
* **training:** shaped skeletons on every screen


### Bug Fixes

* **training:** skeleton classes and shapes

## [0.24.0](https://github.com/n33miaz/uniover/compare/v0.23.0...v0.24.0) (2026-10-31)


### Bug Fixes

* **web:** add room under the page top bar
* **home:** center the brand text on the screen
* **training:** title case chips and routine name

## [0.23.0](https://github.com/n33miaz/uniover/compare/v0.22.0...v0.23.0) (2026-10-31)


### Features

* **tv:** say if the TV has an agent linked
* **home:** centered brand and discreet agent dot
* **home:** clearer customize sheet
* **contracts:** focus closes background field
* **api:** focus closes background per TV
* **agent:** close background apps in focus mode
* **web:** close other apps in focus switch


### Bug Fixes

* **home:** scale sheet glyphs, hide arrows
* **agent:** focus needs the media owner in front
* **agent:** protect Google TV, log sweep cap
* **api:** refuse focus closing without capability
* **api:** latest cleanup skips focus reports

## [0.22.0](https://github.com/n33miaz/uniover/compare/v0.21.0...v0.22.0) (2026-10-30)


### Features

* **tv:** say if the TV has an agent linked
* **home:** centered brand and discreet agent dot
* **home:** clearer customize sheet

## [0.21.0](https://github.com/n33miaz/uniover/compare/v0.20.0...v0.21.0) (2026-10-30)


### Features

* **web:** add the shared page top bar
* **training:** sync ring and state sheet
* **training:** thumbnails in the open routine
* **training:** body map values per region
* **training:** one top bar and a single back

## [0.20.0](https://github.com/n33miaz/uniover/compare/v0.19.0...v0.20.0) (2026-10-30)


### Features

* **web:** standard top bar for module screens
* **web:** title-only settings with theme selector
* **web:** shorter settings copy and wide action


### Bug Fixes

* **web:** drop agent state when TV is hidden
* **web:** no focus ring on top bar title
* **web:** devices dead code and owner hint

## [0.19.0](https://github.com/n33miaz/uniover/compare/v0.18.4...v0.19.0) (2026-10-30)


### Features

* **api:** mark one agent alert as seen
* **api:** guest invites last 7 days
* **web:** refresh devices screen
* **web:** collapse the qr login panel
* **web:** skeletons in settings screens
* **web:** guest sees own agent state
* **web:** guest security shows own sessions
* **web:** drop usage counters from people


### Bug Fixes

* **web:** keep power button in view

## [0.18.4](https://github.com/n33miaz/uniover/compare/v0.18.3...v0.18.4) (2026-10-30)


### Bug Fixes

* **ci:** trust roots for audit cleanup

## [0.18.3](https://github.com/n33miaz/uniover/compare/v0.18.2...v0.18.3) (2026-10-30)


### Features

* **training:** refresh today and week

## [0.18.2](https://github.com/n33miaz/uniover/compare/v0.18.1...v0.18.2) (2026-10-29)


### Bug Fixes

* **tv:** read volume across devices

## [0.18.1](https://github.com/n33miaz/uniover/compare/v0.18.0...v0.18.1) (2026-10-29)


### Features

* **web:** add safe-area and keyboard tokens


### Bug Fixes

* **web:** use safe-bottom token on footers
* **web:** lift sheets and tabs above keyboard
* **web:** stop keyboard watcher on destroy
* **web:** drop doubled safe inset in training

## [0.18.0](https://github.com/n33miaz/uniover/compare/v0.17.0...v0.18.0) (2026-10-28)


### Features

* **web:** home top, cards and customize
* **web:** guest home and one back


### Bug Fixes

* **web:** animated skeleton on slow open

## [0.17.0](https://github.com/n33miaz/uniover/compare/v0.16.0...v0.17.0) (2026-10-28)


### Features

* **training:** live set as option C
* **training:** record on rest, hints folded
* **training:** start from the next routine
* **training:** six more exercise drawings


### Bug Fixes

* **training:** same size for art and muscles
* **training:** glossary terms and title case
* **training:** keep 56px steppers on press

## [0.16.0](https://github.com/n33miaz/uniover/compare/v0.15.0...v0.16.0) (2026-10-28)


### Features

* **agent:** type with the real field state
* **agent:** find the tv by mdns
* **web:** tips when tv services stop

## [0.15.0](https://github.com/n33miaz/uniover/compare/v0.14.0...v0.15.0) (2026-10-28)


### Features

* **contracts:** tv light settings capability
* **agent:** reversible tv light settings
* **tv:** store and publish light settings
* **web:** light settings on the tv sheet

## [0.14.0](https://github.com/n33miaz/uniover/compare/v0.13.1...v0.14.0) (2026-10-28)


### Features

* **training:** body signals and map polish
* **training:** mark cloud photos apart
* **tv:** app skeleton and compact schedule


### Bug Fixes

* **training:** one back on body assessments
* **tv:** cleanup text follows the per-tv switch

## [0.13.1](https://github.com/n33miaz/uniover/compare/v0.13.0...v0.13.1) (2026-10-28)


### Bug Fixes

* **devices:** allow cleanup config to the agent

## [0.13.0](https://github.com/n33miaz/uniover/compare/v0.12.0...v0.13.0) (2026-10-28)


### Features

* **api:** report photo bucket readiness
* **web:** devices readable at a glance
* **web:** health in four cards and bucket state
* **web:** tidy profile, security and appearance

## [0.12.0](https://github.com/n33miaz/uniover/compare/v0.11.1...v0.12.0) (2026-10-28)


### Features

* **training:** glossary of plan words
* **training:** bigger exercise media and map name


### Bug Fixes

* **training:** title case and unified names

## [0.11.1](https://github.com/n33miaz/uniover/compare/v0.11.0...v0.11.1) (2026-10-28)


### Bug Fixes

* **web:** never reload into the old shell

## [0.11.0](https://github.com/n33miaz/uniover/compare/v0.10.0...v0.11.0) (2026-10-28)


### Features

* **training:** sync progress photos to the cloud

## [0.10.0](https://github.com/n33miaz/uniover/compare/v0.9.0...v0.10.0) (2026-10-28)


### Features

* **contracts:** tv cleanup config message
* **agent:** schedule light and deep tv cleanup
* **tv:** per-tv app closing and cleanup reports
* **web:** cleanup reports and app closing switch

## [0.9.0](https://github.com/n33miaz/uniover/compare/v0.8.1...v0.9.0) (2026-10-28)


### Features

* **training:** sync calendar notes and absences
* **training:** store calendar entries locally
* **training:** today with week goal and month

## [0.8.1](https://github.com/n33miaz/uniover/compare/v0.8.0...v0.8.1) (2026-10-28)


### Features

* **web:** update skeleton mirrors the home


### Bug Fixes

* **web:** never hold the first screen on /me

## [0.8.0](https://github.com/n33miaz/uniover/compare/v0.7.0...v0.8.0) (2026-10-28)


### Features

* **training:** store full body measurements
* **training:** measure both sides of the body
* **training:** body map inside the body tab

## [0.7.0](https://github.com/n33miaz/uniover/compare/v0.6.0...v0.7.0) (2026-10-28)


### Features

* **training:** auto-alternate exercise poses
* **training:** clearer sync status button
* **training:** rework the live session screens


### Bug Fixes

* **training:** back returns to the right screen
* **training:** restore back on exercise detail
* **training:** only flag a real next routine

## [0.6.0](https://github.com/n33miaz/uniover/compare/v0.5.2...v0.6.0) (2026-10-27)


### Features

* **api:** count usage per person
* **api:** alert when an agent goes offline
* **web:** show usage per person
* **web:** show agent offline alerts

## [0.5.2](https://github.com/n33miaz/uniover/compare/v0.5.1...v0.5.2) (2026-10-27)


### Bug Fixes

* **web:** make update replace the shell

## [0.5.1](https://github.com/n33miaz/uniover/compare/v0.5.0...v0.5.1) (2026-10-27)


### Bug Fixes

* **training:** fit weight chart to data

## [0.5.0](https://github.com/n33miaz/uniover/compare/v0.4.3...v0.5.0) (2026-10-27)


### Features

* **release:** version every publication from one VERSION file, with a tag and a GitHub Release
* **api:** report the product version in the deployment check
* **web:** show the published version on the about screen
* **agent:** report the product version


## [0.4.3](https://github.com/n33miaz/uniover/compare/v0.4.2...v0.4.3) (2026-10-27)


### Features

* **training:** body signals panel
* **training:** title case body labels


## [0.4.2](https://github.com/n33miaz/uniover/compare/v0.4.1...v0.4.2) (2026-10-27)


### Features

* **web:** show modules as app icons
* **web:** open home for guests
* **web:** rename devices and settings


## [0.4.1](https://github.com/n33miaz/uniover/compare/v0.4.0...v0.4.1) (2026-10-27)


### Features

* **training:** show exercise images first
* **training:** highlight next routine
* **training:** keep progress evolution first
* **settings:** edit system settings


### Build

* bump angular, dotnet 10.0.14 and agent dev tools


## [0.4.0](https://github.com/n33miaz/uniover/compare/v0.3.0...v0.4.0) (2026-10-21)


### Features

* **tv:** show only what permissions allow ([3dbed6f](https://github.com/n33miaz/uniover/commit/3dbed6fb69b66d137952a2149d8235d60126342e))


### Bug Fixes

* **training:** require v7 ids for new exercises ([9a5a310](https://github.com/n33miaz/uniover/commit/9a5a3108d1edb4ee8b32c3141445fa4d9b03dbde))
* **tv:** rate limit the shortcut update ([98eca6f](https://github.com/n33miaz/uniover/commit/98eca6fd90ba62d1a2e5f22e6a833bd0bbbb3ace))
* **web:** refresh session permissions in place ([2301257](https://github.com/n33miaz/uniover/commit/2301257296bb1114ecd4c9f8dfa030148a0be489))
* **web:** tell a missing permission list from none ([d02a602](https://github.com/n33miaz/uniover/commit/d02a602d68c0d810637fd5ab079f4dc09ddb8c47))

## [0.3.0](https://github.com/n33miaz/uniover/compare/v0.2.0...v0.3.0) (2026-10-21)


### Features

* **identity:** add grants and display name ([475b128](https://github.com/n33miaz/uniover/commit/475b12858d8f03401341d4d959baeb887a3f8ad8))
* **tv:** add a clean-up action for the tv ([4f2ff0e](https://github.com/n33miaz/uniover/commit/4f2ff0e12792581e493c095c845039a8de918dec))
* **tv:** fit app icons to the tile ([89aef8d](https://github.com/n33miaz/uniover/commit/89aef8d29e9e3c3372a0e207c2b411b0fcd387d1))
* **tv:** reorder shortcuts ([fd780a8](https://github.com/n33miaz/uniover/commit/fd780a81ff6496bc8e9b2f5790ead9c4197e7f17))
* **tv:** send empty text and type faster ([8d10673](https://github.com/n33miaz/uniover/commit/8d10673046685ccc0bf2c1ade4f110da0dcd4371))
* **tv:** use the remote as the app icon ([80fc1c6](https://github.com/n33miaz/uniover/commit/80fc1c62c1093d26d3f31343be78f09bfdf67017))
* **web:** keep icon and title per module ([adae822](https://github.com/n33miaz/uniover/commit/adae82240d1e151b24475b17c085431d213dc3c7))
* **web:** redesign login and invite pages ([67f264c](https://github.com/n33miaz/uniover/commit/67f264cff5608a0e560a5295fa15886208ded17d))

## [0.2.0](https://github.com/n33miaz/uniover/compare/v0.1.0...v0.2.0) (2026-10-21)


### Features

* **agent:** add adb apps and typing ([71f6580](https://github.com/n33miaz/uniover/commit/71f6580caada54cae57907f4117ccce90cb83efa))
* **agent:** add websocket link and pairing ([ac58f49](https://github.com/n33miaz/uniover/commit/ac58f490728ea6cab89bc72d84123f314e3475a8))
* **agent:** keep tv remote session warm ([8fdcf82](https://github.com/n33miaz/uniover/commit/8fdcf8202682a9d3c6ce200f10ebd4c744bcf81e))
* **agent:** publish only square app icons ([534d1b0](https://github.com/n33miaz/uniover/commit/534d1b0f6fb43b62fb2cdf43db83e1ee9ab5dddd))
* **api:** add module persistence and web edge ([09ea6cf](https://github.com/n33miaz/uniover/commit/09ea6cfb9c97e992d680bb33fdc76c2aace35180))
* **api:** add outbox event bus and dispatcher ([cf7b118](https://github.com/n33miaz/uniover/commit/cf7b11807f72c048f0b4aaf12cd977a96c1f2205))
* **contracts:** add tv messages ([215e468](https://github.com/n33miaz/uniover/commit/215e4682532b5972485ffdba794a69bb47b58907))
* **contracts:** allow empty tv text to clear ([a6c4372](https://github.com/n33miaz/uniover/commit/a6c43721e5a798d11fd313116da6a5ebc69a036c))
* **contracts:** generate typed contracts ([f3775b0](https://github.com/n33miaz/uniover/commit/f3775b09b2585867ccd3ce02815793f2b2de6c5c))
* **devices:** add agent websocket transport ([40726c1](https://github.com/n33miaz/uniover/commit/40726c10330e7364646ae1f1307d2440d19c10df))
* **devices:** add pairing and device tokens ([23f5048](https://github.com/n33miaz/uniover/commit/23f5048d08127e3a68e312309c3090707346fdc4))
* **identity:** add login and rotating sessions ([546ef2a](https://github.com/n33miaz/uniover/commit/546ef2ae894c043db3e9404bd262e7e2f497181c))
* **identity:** add passkey step-up confirmation ([e8eb8c3](https://github.com/n33miaz/uniover/commit/e8eb8c3a4c5c01a9fd2d098dc0d954a08cad2235))
* **identity:** add tv guest role and invites ([7a9ab00](https://github.com/n33miaz/uniover/commit/7a9ab00dee85201bb06c8e128adab41b6f21d556))
* **training:** add exercise art and credits ([c1b46c3](https://github.com/n33miaz/uniover/commit/c1b46c30e9e6a6cb9f7a7ebe1f5a56e8a8506e56))
* **training:** add exercise catalog ([f7d3f75](https://github.com/n33miaz/uniover/commit/f7d3f75091a59427a6ef9d90693deaa1a16131e4))
* **training:** add offline workout sessions ([d2bf32c](https://github.com/n33miaz/uniover/commit/d2bf32cba6a96d47301e3bb96e6e3414bc7f0219))
* **training:** add progress goals and export ([ac1386a](https://github.com/n33miaz/uniover/commit/ac1386a729b232a5327647d3eb50e53977e9ffb8))
* **training:** add routines and templates ([aa17871](https://github.com/n33miaz/uniover/commit/aa17871ed2f734b60b9583451e97d7e0b889eb77))
* **tv:** add real app icons ([7ff0c29](https://github.com/n33miaz/uniover/commit/7ff0c29cfab29015d87355c192baa28bdddfb766))
* **tv:** add tv module api ([368c6c1](https://github.com/n33miaz/uniover/commit/368c6c10c302363c75576f08c2ec8de534eb79f4))
* **tv:** open any installed app from the panel ([d626b50](https://github.com/n33miaz/uniover/commit/d626b503a3a84a094831de0780fa5bdfac222362))
* **tv:** rework header and personalization ([5bcc56d](https://github.com/n33miaz/uniover/commit/5bcc56d87a7cbb5ce69f5a34499ecf4c45f31997))
* **tv:** square shortcuts and app grid ([04c373b](https://github.com/n33miaz/uniover/commit/04c373b3725b8b817fff2d229febf3085371c7fc))
* **web:** add devices screen ([605c300](https://github.com/n33miaz/uniover/commit/605c3002942f8a7b21a96035ab58b43fed218f16))
* **web:** add login session and settings ([d3a8ee0](https://github.com/n33miaz/uniover/commit/d3a8ee043ab22d676cbb2d903be07bf0a138cc61))
* **web:** add module manifests and icons ([0ec30fd](https://github.com/n33miaz/uniover/commit/0ec30fd16437e00cd493875dd682b69441725fa8))
* **web:** add offline queue with idempotency ([3a1b965](https://github.com/n33miaz/uniover/commit/3a1b965d9c823753d5125f9113b1dc62301009b5))
* **web:** add planned modules and motion ([32c1807](https://github.com/n33miaz/uniover/commit/32c18075b7a155c9794ba5d2e1b228f857523129))
* **web:** add pwa shell with workbox ([c7f7a54](https://github.com/n33miaz/uniover/commit/c7f7a540e1feeaf0abce1f50120c2c7f4a9318ca))
* **web:** add tv remote screen ([4672d65](https://github.com/n33miaz/uniover/commit/4672d65a362b7dd8c4f3b596414ac9804b9c270a))
* **web:** fill tv remote and live typing ([724be5f](https://github.com/n33miaz/uniover/commit/724be5fd473629f314b3345d6f11b4368a6743fa))
* **web:** polish tv control and carousel ([b2e9250](https://github.com/n33miaz/uniover/commit/b2e9250f74e12de54207880f6bc6a1a1e47ceabf))
* **web:** redesign home and settings ([512377c](https://github.com/n33miaz/uniover/commit/512377c651be9a83854995ccf7767fe25735af30))
* **web:** show app icons in tv control ([33a07dd](https://github.com/n33miaz/uniover/commit/33a07ddaf7978e2d58e8f15b647b0088d02691cb))
* **web:** show live agent state on home ([e896c34](https://github.com/n33miaz/uniover/commit/e896c3493e5cdde05ae5ecd256f9ce1297beaa6a))
* **web:** tv modals and clickable state ([4186c21](https://github.com/n33miaz/uniover/commit/4186c21334980db4e6e2b5bb782f25766be9a713))


### Bug Fixes

* **agent:** handle tv text messages ([008df80](https://github.com/n33miaz/uniover/commit/008df806796f5cd42838665ac2bea5d69687882e))
* **api:** declare responses and empty bodies ([8c35168](https://github.com/n33miaz/uniover/commit/8c351683a104aacfd159eae0f011b2b39eacef4f))
* **identity:** tolerate early host shutdown ([80fce3d](https://github.com/n33miaz/uniover/commit/80fce3d15947379b2e1debc9f75cea28672a114f))
* **tv:** fit long names and app labels ([9ff7de2](https://github.com/n33miaz/uniover/commit/9ff7de224042f40573ae5a503e109386a04a22ea))
* **web:** avoid shared max key in outbox query ([efbc148](https://github.com/n33miaz/uniover/commit/efbc148348230a9f72c67462e31ef8b6befc8915))
* **web:** ignore late screenshot style report ([78d105f](https://github.com/n33miaz/uniover/commit/78d105f7c8cc55f194e735b10786cebdeb8f339a))

## 0.1.0 (2026-10-18)


### Features

* **agent:** scaffold python agent ([1659988](https://github.com/n33miaz/uniover/commit/1659988e79594eac3bdc39185511e8da521dcd15))
* **api:** scaffold modular api host ([f324952](https://github.com/n33miaz/uniover/commit/f3249529e9214b864cdcf71195463faeef20a02b))
* **contracts:** add agent message envelope ([c8430a7](https://github.com/n33miaz/uniover/commit/c8430a73e441c2781a0a7d3e8220fbe7118c5df0))
* **web:** scaffold angular pwa shell ([1d36d13](https://github.com/n33miaz/uniover/commit/1d36d13307f76b71d98ae5b278f8b618c0085b7e))


### Bug Fixes

* **api:** ignore tool types in host rule ([f21cf40](https://github.com/n33miaz/uniover/commit/f21cf40bf5014416e25b1b4926abaeaeeee99d7a))
* **ci:** run api tests from its folder ([cc0cb41](https://github.com/n33miaz/uniover/commit/cc0cb41200ff5d7e6774cb9c8f67c517596aab9d))
* **deps:** clear dev tooling security alerts ([752a17d](https://github.com/n33miaz/uniover/commit/752a17d3a6875acc261b28d477328ed7a9794f65))
