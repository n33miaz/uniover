# Data kept about users

What UniOver keeps about the people who use it, why, for how long and who sees it. It is the technical source for a
consent term, not the term itself. It describes the code of the production branch and no real account.

## How to read it

- Each row points to the code that proves it, as a path and, in parentheses, a name inside that file.
- **Unknown** means that this repository cannot prove the answer. It is not an estimate.
- **No limit** means that no cleanup job and no route deletes the row. It stays until somebody removes it by hand.
- "Daily job" is the retention service (`blocks/UniOver.BuildingBlocks.Persistence/Audit/AuditPurge.cs`,
  `AuditPurgeOptions`): it runs 10 minutes after the API starts and then every 24 hours. A period below is the minimum;
  the row leaves in the next run, later when the service sleeps.
- Periods are the defaults. The installation can change the ones that are settings.

Paths are shortened:

| Prefix | Folder |
| --- | --- |
| `identity/`, `devices/`, `tv/`, `training/`, `climate/`, `vacuum/`, `shopping/` | `apps/api/src/Modules/<Module>/UniOver.Modules.<Module>/` |
| `blocks/` | `apps/api/src/` |
| `web/` | `apps/web/src/app/` |
| `android/` | `apps/mobile/android/app/src/main/java/br/uniover/app/` |
| `agent/` | `apps/agent/src/uniover_agent/` |

Who is who in the "Who sees it" column:

- **Person**: the account that the data is about.
- **Administrator**: the account that owns the installation (`UniOverAuth.OwnerPolicy`).
- **People manager**: an account that the administrator put in charge of other accounts
  (`IdentityAuth.PeopleManagerPolicy`). It never reaches the administrator or another manager.
- **Head of the family**: the account that holds a family and shares its TVs and PCs with the members.
- **Operators**: whoever holds the accounts of the hosting and of the database can technically read everything the server
  keeps. This applies to every row of sections 1 and 2 and is not repeated there.

## 1. Kept on the server

### Accounts and sign-in (schema `identity`)

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Account: e-mail, display name, password hash, role, time zone, dates of creation, pause and revocation, failed sign-in count | `users`; `identity/Domain/User.cs` (`User`) | Identify the person and let them in | No limit. Revoking the access keeps the row | Person; administrator; people manager, for the accounts they manage (`identity/Features/ListGuests/ListGuests.cs`, `GuestSummary`). Never the hash | No route deletes an account |
| Permissions of the account and who gave them | `user_grants`; `identity/Domain/UserGrant.cs` (`UserGrant`) | Decide what the account can open | While the permission is given | Person; administrator; people manager | Taking the permission away (`identity/Features/SetGuestPermissions/SetGuestPermissions.cs`, `RemoveRange`) |
| Session: token hash, full IP, browser user agent, kind of device (`iphone`, `ipad`, `android`, `pc`), installed app or not, dates, reason of the end | `refresh_tokens`; `identity/Domain/RefreshToken.cs` (`RefreshToken`), `identity/Security/ClientEnv.cs` (`ClientEnv`) | Keep the person signed in, list the sessions, detect a reused token | Ends after 60 days without use and 365 days at most; the rows leave 7 days after the session ended or expired | Person, and the administrator for a guest: user agent, kind of device, dates and the IP with its last part hidden (`identity/Features/Sessions/Sessions.cs`, `MaskIp`) | Daily job (`identity/Features/Refresh/RefreshFamilyCleanup.cs`, `DeadFamilyRetention`) |
| Public key of the browser or app, to prove it is the same device | `refresh_device_keys`; `identity/Domain/RefreshRecovery.cs` (`RefreshDeviceKey`) | Recover a session without asking for the password | No limit: the session cleanup does not include it | Nobody through the app | With the account row only (database cascade) |
| Short challenges: session recovery, passkey, step-up confirmation | `refresh_recovery_challenges`, `device_refresh_challenges`, `webauthn_challenges`, `step_up_confirmations`; `identity/Security/ChallengeStore.cs` (`PurgeExpiredAsync`) | Prove an action once | Minutes of validity; an expired row stays until the next request of the same kind | Nobody through the app | On use, or when a new one is created (`identity/Features/Refresh/RefreshRecoveryService.cs`, `ExecuteDeleteAsync`; `identity/Features/Refresh/DeviceRefresh.cs`, `ExecuteDeleteAsync`) |
| Passkey: public key, credential id, name, authenticator model id (AAGUID), last use | `passkeys`; `identity/Domain/Passkey.cs` (`Passkey`) | Sign in and confirm actions without a password | Until it is removed | Person | Person removes it (`identity/Features/RemovePasskey/RemovePasskeyHandler.cs`, `Remove`) |
| Authenticator app: encrypted secret; hashes of the recovery codes | `totp_factors`, `account_recovery_codes`; `identity/Domain/AccountRecovery.cs` (`TotpFactor`) | Second factor and recovery | While it is on; a setup that was never finished leaves 1 day after it expires | Person sees only whether it is on | Turning it off (`identity/Features/Totp/TotpManagement.cs`, `TotpFactors`); daily job for the unfinished ones |
| Password reset link, as a hash | `password_reset_tokens`; `identity/Features/PasswordRecovery/RecoveryRecordCleanup.cs` (`RecoveryRecordCleanup`) | Reset the password by e-mail | Valid for 20 minutes; leaves 1 day after that | Nobody through the app | Daily job (`ExpiredRetention`, same file) |
| Sign-in by QR code: IP and user agent of the computer and of the phone, who approved | `qr_login_requests`; `identity/Domain/QrLoginRequest.cs` (`QrLoginRequest`) | Sign in on a computer with the phone | Valid for 2 minutes; an expired row stays until the next request | The phone that approves sees the browser of the computer and whether both are on the same network, not the IP (`identity/Features/QrLogin/QrLoginModels.cs`, `QrLoginInfoResponse`) | When another request starts (`identity/Features/QrLogin/StartQrLogin.cs`, `ExecuteDeleteAsync`) |
| Security trail: account, event, time, full IP, user agent, short code. No password, no typed e-mail | `login_audit`; `identity/Domain/LoginAuditEntry.cs` (`LoginAuditEntry`), events in `identity/Domain/AuditEvents.cs` (`AuditEvents`) | Investigate access and changes of permission | 180 days; the function in the database refuses a shorter period | Administrator, with IP and browser, also as a CSV export; people manager, one person at a time, without them (`identity/Features/ListAudit/ListAudit.cs`, `hideOrigin`). No route shows it to the person | Daily job (`identity/IdentityModule.cs`, `purge_audit`; period in `blocks/UniOver.BuildingBlocks.Persistence/Audit/AppendOnlyTables.cs`, `SecurityDays`) |
| Invite to create an account: name given to the guest, permissions, who created and used it, hash of the link | `guest_invites`; `identity/Domain/GuestInvite.cs` (`GuestInvite`) | Let a person create the account | Valid for 7 days; the row has no limit | Administrator and people manager | Nothing deletes it |
| Family: name, members, kind and end of the access, who invited, what is shared with whom, invites | `households`, `household_members`, `household_shares`, `household_invites`; `identity/Domain/Household.cs` (`Household`) | Share TVs, PCs and other things with the family | Family and invites: no limit, a deleted family is only marked. A membership that ended by its date leaves 30 days later; one that was removed is only marked. Shares of a person leave with the membership | Head of the family: everything. Members: names and entry dates of the others. A guest, and who is paused or ended, sees only the head and themselves (`identity/Features/Households/HouseholdContracts.cs`, `HouseholdResponse`) | Daily job for the ended ones (`identity/Features/Households/HouseholdService.cs`, `RemoveEndedAsync`; period in `identity/Features/Households/HouseholdOptions.cs`, `ReturnDays`) |
| Limits of use and extra minutes, with who set them | `usage_limits`, `usage_extras`; `identity/Domain/UsageRules.cs`, `identity/Features/UsageTime/UsageLimits.cs` (`UsageLimits`) | Limit the time of use of a person | Limits: until they are changed or removed. Extra minutes: no limit | Person (`identity/Features/UsageTime/MyUsage.cs`, `me/usage`); administrator; people manager | Limits: removing them. Extra minutes: nothing deletes them |
| Order of the home screen and answers to "add to the home screen" | `account_preferences`, `install_hint_answers`; `identity/Domain/AccountPreferences.cs` (`AccountPreferences`), `identity/Domain/InstallHintAnswers.cs` (`InstallHintAnswers`) | Same home on every device | No limit, one row per account | Person; administrator and people manager see the home layout (`identity/Features/PeopleUsage/PeopleUsage.cs`, `PersonHome`) | Replaced by the next choice; not deleted |
| Settings of the installation, with who changed them | `system_settings`; `identity/Domain/SystemSetting.cs` (`SystemSetting`) | Configure the installation | Until reset | Administrator | Resetting the setting (`identity/Features/SystemSettings/SystemSettingsEndpoint.cs`, `Remove`) |

Four tables have no data about a person: `capacity_samples` and `capacity_alerts` (size of the database and memory),
`tv_implicit_access_end` (one mark of an old conversion) and `catalog_meta` (version of the exercise catalog). `token_key`
keeps, encrypted, the key that protects the tokens of the air conditioner.

The summary of use per person (last access, active sessions, number of TV commands and of finished workouts in 7 and 30
days) is calculated from other rows and not stored. The administrator sees it for everyone and a people manager for the
accounts they manage (`identity/Features/PeopleUsage/PeopleUsage.cs`, `PersonUsage`). The head of a family sees the time of
use and the activity of a member on the TVs and PCs that the head shares, since the person joined, without IP or browser
(`identity/Features/Households/MemberUsage.cs`, `MemberUsageReader`); the member can see the same time of use.

### PCs (schema `devices`)

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Paired PC: name, platform, who paired it, hash that recognizes the same machine, network card address, token hashes, revocation | `agents`; `devices/Domain/Agent.cs` (`Agent`) | Recognize, reach and wake the PC | No limit. Revoking erases the network card address and keeps the rest | Who paired it; administrator; who received it sees what is needed to use it. The network card address is never returned (`devices/Domain/Agent.cs`, `WakeMac`) | No route deletes the row |
| Last state of the PC: agent version, Windows version, kind and network address of its TV, last signal, update result | `agent_presence_snapshots`; `devices/Domain/AgentPresenceSnapshot.cs` (`AgentPresenceSnapshot`) | Show the PC as on or off and care for updates | One row per PC, rewritten; no limit | Administrator; who paired it sees less, without the address of the TV (`devices/Features/ListAgents/ListAgents.cs`, `OwnAgentSummary`) | With the PC row only |
| Failed connections of the PC: stage, code, count, versions | `agent_beacons`; `devices/Domain/AgentBeacon.cs` (`AgentBeacon`) | Explain why a PC does not connect | One row per PC, rewritten; no limit | Administrator | With the PC row only |
| Periods with the PC offline | `agent_outages`; `devices/Domain/AgentOutage.cs` (`AgentOutage`) | Warn that the PC is offline | No limit | Administrator (`devices/Features/Outages/AgentOutages.cs`, `MapAgentAlerts`) | Nothing deletes it |
| Problems told by the PC: code, component, short text with names, paths, e-mails and addresses masked by the agent | `agent_diagnostic_events`; `devices/Features/Diagnostics/AgentDiagnostics.cs` (`DiagnosticsLimits`), mask in `agent/core/redaction.py` (`scrub_personal`) | Fix failures | 7 days, at most 300 per PC | Administrator | On each new record and daily job (`PurgeExpiredAsync`, same file) |
| Problems told by the app: account, screen, error code, HTTP status, route of the API, app version, connection used. No message, typed text, IP or user agent | `client_events`; `devices/Domain/ClientEvent.cs` (`ClientEvent`) | Fix failures | 7 days, at most 2,000 rows in all | Administrator | On each new record and daily job (`devices/Features/ClientEvents/ClientEvents.cs`, `RetentionDays`) |
| Pairing in progress: name of the PC, machine hash, code, who approved | `pairings`; `devices/Domain/PairingRequest.cs` (`PairingRequest`) | Connect a PC to the account | Valid for 10 minutes; leaves 1 hour after it ends, when another pairing starts | Who approves it | When another pairing starts (`devices/Features/StartPairing/StartPairingHandler.cs`, `Retention`) |
| Installation started on the site: account, IP, resulting PC | `connect_sessions`; `devices/Domain/ConnectSession.cs` (`ConnectSession`) | Link the page to the PC being installed | Leaves 1 day after it expires, when another one starts | Person, without the IP | When another one starts (`devices/Features/ConnectSessions/ConnectSessionStore.cs`, `Retention`) |
| PC trail: account, PC, event (power, clipboard, files, screen, sharing, approvals), time, full IP, user agent. No clipboard text and no content | `pairing_audit`; `devices/Domain/PairingAuditEntry.cs` (`PairingAuditEntry`), list in `devices/Audit/DevicesAuditSource.cs` (`DevicesAuditNormalizer`) | Know who did what on a PC | 180 days | Administrator, with IP and browser; people manager and head of the family without them; owner of the PC sees the actions of others on it (`devices/Features/PcSharing/PcSharing.cs`, `HistoryAsync`) | Daily job (`devices/DevicesModule.cs`, `purge_audit`) |
| Sharing of a PC: who has it, what they can do, last use; links as hashes | `pc_members`, `pc_share_links`; `devices/Domain/PcMember.cs` (`PcMember`), `devices/Domain/PcShareLink.cs` (`PcShareLink`) | Give the PC to another person | While shared; 30 days after the end of a membership or link, or the removal of the PC | Owner of the PC; the member sees their own access | Daily job (`devices/Features/PcSharing/PcSharing.cs`, `PcSharingCleanup`) |
| Shutdown scheduled by a member: account, id and name of the phone | `pc_member_shutdowns`; `devices/Domain/PcMemberShutdown.cs` (`PcMemberShutdown`) | Cancel it if the access ends | Until it is done or cancelled, or 15 minutes after its hour | Unknown | On completion and daily job (`PcSharingCleanup`, see above) |
| Outcome of a power countdown, without the account | `pc_power_outcome_receipts`; `devices/Domain/PcPowerOutcomeReceipt.cs` (`PcPowerOutcomeReceipt`) | Do not repeat the notice | 25 hours | Nobody through the app | Daily job (`devices/Features/PcControl/PcPowerOutcomes.cs`, `PcPowerOutcomeRetention`) |
| Time of use of a PC: account, PC, start, end, number of actions | `pc_usage`; `devices/Domain/PcUsage.cs` (`PcUsage`) | Time and limits of use | 35 days | Person; administrator; people manager; head of the family for what they share | Daily job (`devices/Features/PcUsageTime/PcUsageWriter.cs`, `PcUsageRetention`; period in `devices/Features/PcUsageTime/PcUsageTimeOptions.cs`, `RetentionDays`) |

The end of the log of a PC can be read by the administrator on demand. It passes through the API and is not stored
(`devices/Features/RemoteCare/AgentLogReports.cs`, `InMemoryAgentLogReports`); the trail keeps only that it was read.

### TVs (schema `tv`)

"Owner of the TV" is who paired the PC that controls it or, without a PC, who added it.

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| TV: name, brand, model, nickname, owner, hash that suggests it is the same TV, cleanup settings, apps chosen for focus | `tvs`, `tv_joins`; `tv/Domain/ConfiguredTv.cs` (`ConfiguredTv`) | Show and control the TV | Until it is removed. The copy kept for old apps after two records were joined: 14 days without an old app, after the TV answered | Owner of the TV and who received it, with the name of who shared it (`tv/Features/Tvs/ManageTvsContracts.cs`, `TvSummary`) | Removing the TV (`tv/Features/Tvs/ManageTvs.cs`, `DeleteDataAsync`); daily job for the copy (`tv/Features/Tvs/JoinedTvs.cs`, `EraseAsync`) |
| Apps on the TV: names, order, icons; layout; maintenance reports with the apps that were closed | `shortcuts`, `tv_layouts`, `cleanup_reports`; `tv/Domain/Shortcut.cs` (`Shortcut`), `tv/Domain/CleanupReportEntry.cs` (`CleanupReportEntry`) | Open apps and show the result of a cleanup | Until the TV is removed | Who uses the TV; reports: owner of the TV, and the latest one who can control it | Removing the TV (`DeleteDataAsync`, see above) |
| App icons of the account | `app_icons`; `tv/Domain/TvAppIcon.cs` (`TvAppIcon`) | Show icons after a TV is added again | No limit; outlives the TV | Who uses the TV | When the access of the account is revoked (`tv/Features/Tvs/TvAppIcons.cs`, `ChangedAsync`) |
| Last state of the TV: on or off, app in the foreground | `tv_state`; `tv/Domain/TvStateRecord.cs` (`TvStateRecord`) | Show the state when the PC is away | One row per PC, rewritten; no limit | Who uses the TV | Nothing deletes it |
| Own home screen of the TV ("TV Livre"): configuration and background photo | `tv_livre`; `tv/Domain/TvLivreEntry.cs` (`TvLivreEntry`) | Apply it to the TV | Until the TV or the photo is removed | Owner of the TV | Removing the photo (`tv/Features/TvLivre/TvLivreEndpoint.cs`, `RemovePhotoAsync`) or the TV |
| Who uses each TV, who gave it, default TV, links as hashes | `tv_members`, `tv_account_defaults`, `tv_share_links`; `tv/Domain/TvMember.cs` (`TvMember`), `tv/Domain/TvShareLink.cs` (`TvShareLink`) | Share the TV | While shared; ended links: 30 days | Owner of the TV; administrator sees the TVs of each person (`tv/Features/Access/TvAccess.cs`, `TvAccessHandler`) | Removing the person or the TV; daily job for links (`tv/Features/Sharing/TvShareLinks.cs`, `TvShareLinkCleanup`) |
| Marks that an account left a TV or came from an older rule | `tv_member_removals`, `tv_member_optouts`, `tv_member_conversions`; `tv/Domain/TvMemberRemoval.cs` (`TvMemberRemoval`), `tv/Domain/TvMemberOptOut.cs` (`TvMemberOptOut`) | Do not give the TV back by mistake | Until the person returns or the TV is removed; the mark of the account alone stays while the person does not return | Nobody through the app | `tv/Features/Tvs/TvMembershipLedger.cs` (`ExecuteDeleteAsync`) or removing the TV |
| Delivery of the TV permission from a phone to a PC: who gave it, state. Never the permission itself | `tv_phone_access`; `tv/Domain/TvPhoneAccess.cs` (`TvPhoneAccess`) | Know which PC must drop it | Until the PC confirms that it dropped the permission; outlives the TV | Unknown | On confirmation (`tv/Features/PhoneAccess/PhoneAccessDrops.cs`, `ExecuteDeleteAsync`) |
| Scheduled power off: account, hour, time zone, result | `power_schedules`; `tv/Domain/PowerSchedule.cs` (`PowerSchedule`) | Turn the TV off at the chosen hour | Until the TV is removed | Who can turn the TV off | Removing the TV |
| Keys for iPhone Shortcuts: name, allowed actions, last use, hash | `siri_tokens`; `tv/Domain/SiriToken.cs` (`SiriToken`) | Control the TV by a shortcut | Until the TV is removed; a revoked key is only marked | Administrator | Removing the TV |
| TV command trail: account, TV, PC, command, detail (key, app, or only the length of a typed text), result, response time, full IP, user agent | `command_audit`; `tv/Domain/CommandAuditEntry.cs` (`CommandAuditEntry`) | Know who did what, fix failures, count time of use | 30 days | Administrator, with IP and browser; people manager and head of the family without them | Daily job (`tv/TvModule.cs`, `purge_audit`; period in `blocks/UniOver.BuildingBlocks.Persistence/Audit/AppendOnlyTables.cs`, `CommandDays`) |
| Removal of a TV: account, TV, PC, time, IP, user agent | `tv_removal_audit`; `tv/Domain/TvRemovalAuditEntry.cs` (`TvRemovalAuditEntry`) | Permanent proof of who removed it | Row: no limit. IP and user agent: 180 days | Administrator | The daily job erases only IP and user agent (`tv/TvModule.cs`, `scrub_removal_audit`) |
| Repairs of the TV link, without the account | `watchdog_events`; `tv/Domain/WatchdogEvent.cs` (`WatchdogEvent`) | Fix failures | The latest 500 | Who has the TV open receives them live; reading the older ones: unknown | On each new record (`tv/Features/Agents/TvAgentMessageHandler.cs`, `WatchdogMaxRows`) |

Keys, texts and apps sent from the phone straight to a TV, without the server, leave no row in this table: the phone keeps
only the count of the day (`android/tv/core/CommandCounter.java`, `CommandCounter`).

### Training (schema `training`)

This group has health data: weight, body fat, measurements, birth date and sex.

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Body profile: birth date, sex, height, activity factor | `body_profile`; `training/Domain/Body/Body.cs` (`BodyProfile`) | Calculate energy needs | No limit | Person | Replaced by the next value; not deleted |
| Body records: weight, body fat, skinfolds, measurements, note | `body_entries`; `training/Domain/Body/Body.cs` (`BodyEntry`) | Follow the evolution | No limit | Person | Deleting marks the row and keeps it (`training/Features/Body/UpsertBodyEntry/UpsertBodyEntryHandler.cs`, `DeletedAt`) |
| Workouts: sessions, sets, load, effort, feeling, notes, id of the device | `sessions`, `session_sets`; `training/Domain/Sessions/Session.cs` (`Session`) | Record workouts | No limit | Person; administrator and people manager see only how many were finished (`training/Features/Sessions/TrainingUsageSource.cs`, `TrainingUsageSource`) | Marked, not erased (`training/Features/Sessions/UpsertSession/UpsertSessionHandler.cs`, `DeletedAt`) |
| Routines, chosen program, goals, own exercises, load steps | `routines`, `routine_items`, `programs`, `goals`, `exercises`, `exercise_overrides`; `training/Persistence/TrainingDbContext.cs` (`TrainingDbContext`) | Plan workouts | No limit | Person | Marked, not erased; an item taken out of a routine is erased (`training/Features/Routines/UpsertRoutine/UpsertRoutineHandler.cs`, `Remove`) |
| Meals and own foods, with time and note | `meal_entries`, `foods`; `training/Features/Meals/UpsertMeal/UpsertMealEndpoint.cs` (`DeletedAt`) | Food diary | No limit | Person | Marked, not erased |
| Calendar: absences and note of the day | `calendar_entries`; `training/Domain/CalendarEntry.cs` (`CalendarEntry`) | Explain a day without a workout | No limit | Person | Marked, not erased |
| Progress photos | `progress_photos`; `training/Domain/ProgressPhoto.cs` (`ProgressPhoto`) | Older cloud copy of photos | The table exists and no route reads or writes it. Rows left from before: unknown | Nobody through the app | Nothing deletes it |

### Air conditioner, vacuum and shopping (schemas `climate`, `vacuum`, `shopping`)

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Connection to the maker of the air conditioner: encrypted personal token, country, client id, price of energy | `climate.connections`; `climate/Domain/ClimateEntities.cs` (`ClimateConnection`) | Control the units through the maker | While connected | Person. The token is never shown | Disconnecting, or when the account is removed or loses the module (`climate/Features/ClimateService.cs`, `DisconnectAsync`; `climate/Features/ClimateEnergy.cs`, `ClimateAccountListener`) |
| Units: id at the maker, name; energy per day | `climate.units`, `climate.energy_days`; `climate/Domain/ClimateEnergyDay.cs` (`ClimateEnergyDay`) | Show the units and their consumption | While connected; energy for 13 months, cleaned when it is read again | Person; who receives a unit from the family, with its consumption (`climate/Features/ClimateEnergy.cs`, `OfAsync`) | With the connection (database cascade); `climate/Features/ClimateEnergy.cs` (`MonthsKept`) |
| Robot vacuum: name and hash that identifies it. Not its key or its address | `vacuum.robots`; `vacuum/Domain/VacuumRobot.cs` (`VacuumRobot`) | List the robots of the account | Until it is removed | Person | Removing it, or when the account is removed (`vacuum/Features/VacuumRobots.cs`, `ForgetAccountAsync`) |
| Trail of robots: account, robot, event, time | `vacuum.robot_audit`; `vacuum/Domain/VacuumRobot.cs` (`VacuumRobotAuditEntry`) | Know who changed the list | 180 days | Administrator; people manager for the accounts they manage | Daily job (`vacuum/VacuumModule.cs`, `purge_audit`) |
| Shopping group, members, open list | `shopping.groups`, `shopping.members`, `shopping.open_lists`; `shopping/Domain/ShoppingEntities.cs` (`ShoppingGroup`) | Share a list | No limit; a member who left is only marked | Members of the group | Marked, not erased (`shopping/Features/ShoppingWrites.Members.cs`, `DeletedAt`) |
| Products, list items, purchases: store, prices, budget, total, notes | `shopping.products`, `shopping.list_items`, `shopping.purchases`, `shopping.purchase_items`, `shopping.merged_ids`; same file (`ShoppingPurchase`) | The list and the price history | No limit | Members of the group | Marked, not erased |
| Changes and operations of the list, with who made each operation | `shopping.changes`, `shopping.operations`; same file (`ShoppingOperation`) | Synchronize devices without repeating | No limit | Members receive the changes; who made each operation is not in the answer: unknown | Nothing deletes it |
| Trail of members; invites as hashes | `shopping.member_audit`, `shopping.group_invites`; `shopping/Features/ShoppingInvites.cs` (`ShoppingInviteCleanup`) | Know who entered and left | Trail: 180 days. Ended invites: 30 days | Administrator (trail); who created the invite | Daily job (`shopping/ShoppingModule.cs`, `purge_audit`, `AddShoppingInviteCleanup`) |

### Internal copies and logs

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Repeated-request record: account, route, hash of the request, answer up to 32 KB (it may repeat data of the rows above) | `idempotency_keys` in `identity`, `devices`, `training`, `shopping`; `blocks/UniOver.BuildingBlocks.Persistence/Idempotency/IdempotencyModelBuilderExtensions.cs` (`IdempotencyLimits`) | Not to do the same action twice | 7 days; an expired row stays until the next write in the same module | Only who sent the request receives the answer again | `blocks/UniOver.BuildingBlocks.Persistence/Idempotency/IdempotencyStore.cs` (`TryBeginAsync`) |
| Internal events between modules: ids of accounts, PCs and TVs, and each change of the TV state with the app in the foreground | `outbox_messages`, `dead_letters` in `identity`, `devices`, `tv`; `blocks/UniOver.BuildingBlocks.Messaging/OutboxEntities.cs` (`OutboxMessage`), `tv/Adapters/TvStatePersister.cs` (`TvStateChanged`) | Deliver each event once | No limit after delivery, except the next row | Administrator sees the failed ones, without the content (`blocks/UniOver.BuildingBlocks.Messaging/DeadLetterEndpoints.cs`, `DeadLetterItem`) | Nothing deletes them |
| Use of the direct channel to the TV: account, IP, user agent, counts | Event in `devices` `outbox_messages`; `devices/Features/PcControl/TvDirectUsedRetention.cs` (`TvDirectUsedRetention`) | Fill the TV command trail | 30 days | As above | Daily job (same file) |
| Events already handled: only ids | `tv.inbox_messages`; `tv/Features/Retention/TvInboxRetention.cs` (`TvInboxRetention`) | Not to handle twice | 37 days | Nobody through the app | Daily job (same file) |
| API log, one line per request: method, route pattern, status, duration. No IP, account, address or body | Output of the API process; `blocks/UniOver.BuildingBlocks.Web/Logging/RequestLoggingExtensions.cs` (`RequestLoggingMiddleware`) | Operate the service | Unknown: decided by the hosting provider | Operators | Unknown |
| Other API lines: id of the PC or TV, name of the TV when it is identified, id of the account in a TV search | `tv/Features/Agents/TvAgentMessageHandler.cs` (`StandardName`), `tv/Features/Nearby/NearbyPcResolver.cs` (`UserId`) | Operate the service | Unknown, as above | Operators | Unknown |
| End of a session, in the log: reason, browser family, kind of device, installed or not. No account or IP | `identity/Security/SessionEndLog.cs` (`SessionEndLog`) | Find why people are signed out | Unknown, as above | Operators | Unknown |
| Access log of the hosting provider and of the network in front of it | Outside the repository | Unknown | Unknown | Unknown | Unknown |
| Database backups and history | Outside the repository | Recover from a loss | Unknown | Operators | Unknown. A row deleted above may still be in one |

## 2. What happens when a person leaves

- **Revoke** ends the sessions and the family memberships and blocks the account
  (`identity/Features/RevokeGuest/RevokeGuest.cs`, `RevokeGuestHandler`). It erases the app icons of the account, the
  connection to the air conditioner and the robots.
- Everything else of section 1 stays for the period in its row: the account with the e-mail and the name, training, body,
  meals, shopping and family rows have no limit.
- **Pause** erases nothing (`identity/Features/PauseGuest/PauseGuest.cs`, `PauseGuestHandler`).
- There is no route to delete an account and no single export of everything about a person. Training has an export made on
  the device (`web/modules/training/data/export/export-sections.ts`).

## 3. Kept on the person's device

Only who uses that browser, phone or PC sees these files, unless the row says otherwise. Uninstalling the app or clearing
the site data in the browser removes what is in the browser.

### Browser and installed app

"Sign out and erase" is the choice, when signing out, to erase the data of the device. It removes the databases of the
account and the `localStorage` keys that carry its id (`web/core/session/device-data.ts`, `DeviceData`). Without that
choice they stay, to be there when the person signs in again.

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Session cookies, not readable by the page | `uo_rt` and the stream cookie; `identity/Security/AuthCookieWriter.cs` (`AuthCookieWriter`) | Keep the person signed in | The session: 60 days without use, 365 at most. Stream: 2 minutes | Nobody through the app | Signing out |
| Key pair of the device; the private key cannot be exported | IndexedDB `uniover-device`, mark `uniover.device-key`; `web/core/auth/device-keys.ts` (`DB_NAME`) | Recover the session | Until replaced | Nobody through the app | Clearing the site data |
| Hints of the last account: id, role, permissions, display name | `uniover.account-*`; `web/core/session/session-state.ts` (`writeNameHint`) | Draw the right home before the server answers | While signed in | Whoever opens the browser | Signing out (`clear`, same file) |
| Writes waiting for the server | IndexedDB `uniover-offline-<account>`; `web/core/offline-queue/offline-db.ts` (`OfflineDb`) | Work without a connection | Until sent | Person | After sending; sign out and erase |
| Training, body, meals: copy of the server rows | IndexedDB `uniover-training-<account>`; `web/modules/training/data/training-db.ts` (`TrainingDb`) | Use without a connection | No limit | Person | Sign out and erase |
| **Only on the device:** progress photos, physical assessments and their document images | Same database, `photos`, `physicalAssessments`, `assessmentDocuments` (`TRAINING_SCHEMA_V6`) | Follow the evolution. They are never sent to the server | No limit | Person | Deleting each one; sign out and erase |
| Shopping lists and waiting operations | IndexedDB `uniover-shopping-<account>`; `web/modules/shopping/shopping-db.ts` (`ShoppingDb`) | Use without a connection | No limit | Person | Sign out and erase |
| **Only on the device:** saved video links | IndexedDB `uniover-videos-<account>`; `web/modules/videos/video-inbox-db.ts` (`VideoInboxDb`) | Inbox of videos | No limit | Person | Deleting each one; sign out and erase |
| Shared link or text on its way to the inbox or the PC | `uniover.videos.pending_share`, `uniover.pc.pending_text`; `web/modules/videos/pending-share-storage.ts` (`PENDING_SHARE_MAX_AGE_MS`) | Survive a reload or a sign-in | A share is valid for 1 hour; the text for the PC goes with the tab | Person | On use |
| Last state and app icons of the TV, chosen TV and PC, names of the PCs, controls and preferences, closed notices | `localStorage` keys with the account id, such as `uniover.tv.last-state`, `uniover.pc.choice.v1`; `web/modules/tv/data/tv-state-cache.ts` (`CACHE_KEY`), `web/core/direct/pc-choice.ts` (`PC_CHOICE_KEY`) | Open fast and as the person left it | No limit | Person | Sign out and erase |
| Error reports waiting to be sent, at most 20 | `uniover.telemetry.queue.<account>`; `web/core/telemetry/client-telemetry-storage.ts` (`ClientTelemetryStorage`) | Send after a failure | Until sent | Person | After sending, or when another account signs in |
| Installation of a PC in progress | `uniover.connect-session`; `web/modules/devices/connect-link.ts` (`SESSION_KEY`) | Continue after a reload | Used only until the date that the server gave; an older one may stay in the browser | Person | At the end of the installation |
| Theme, app version seen, installation and update marks, id of the last account in the error queue | `localStorage`, `sessionStorage` and IndexedDB `uniover-theme`; `web/core/pwa/theme-db.ts` (`DB_NAME`), `web/core/pwa/app-revision.ts` (`CURRENT_PREFIX`) | Look and updates | No limit; the ones in `sessionStorage` go with the window | Person | Clearing the site data |
| App files and exercise drawings | Cache storage; `apps/web/src/sw.ts` (`ExpirationPlugin`) | Open without a connection | Drawings: 90 days, at most 400. App files: until the next version | No personal data | By the browser |

### Android app

These files are in the private folder of the app that Android leaves out of backups, encrypted with a key of the Android
Keystore (`android/tv/core/KeystoreVault.java`, `KeystoreVault`), and the app does not allow backup
(`apps/mobile/android/app/src/main/AndroidManifest.xml`, `allowBackup`). They belong to the phone, not to an account.
Whether "sign out and erase" reaches them: unknown.

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Paired TVs: name, home network address, network card address, permission or certificate given by the TV | `tvs`; `android/tv/core/PairedTvs.java` (`PairedTvs`) | Control the TV without the server | Until it is removed | Who holds the phone, through the app | Removing the TV (`remove`, same file) or uninstalling |
| Air conditioners and robots on the home network, with their keys | `climate`, `vacuum`; `android/climate/UniOverClimate.java` (`PairedTvs`), `android/vacuum/UniOverVacuum.java` (`PairedTvs`) | Control them without the server | Until removed | As above | Removing it or uninstalling |
| Network card address of known PCs | `pcs`; `android/wake/KnownPcs.java` (`KnownPcs`) | Wake a PC | The latest 32 | Nobody through the app | Uninstalling |
| Timers of the TV; original settings of a TV with "TV Livre" | `tv-timers`, `tv-livre`; `android/schedule/TimerFile.java` (`TimerFile`), `android/tv/adb/LivreRecords.java` (`LivreRecords`) | Turn off on time; return the TV to what it was | One waiting and one ended per TV; TV Livre: unknown | Person | Uninstalling |
| Count of TV commands of the day | `android/tv/core/CommandCounter.java` (`CommandCounter`) | Count, without what was sent | The current day | Unknown | Replaced on the next day |
| Copy of a shared file | Cache of the app; `android/phone/SharedFiles.java` (`KEEP_MS`) | Let another app read it | 1 hour, removed later by the app | The app that the person chose | By the app |
| Files saved from the PC or exported | Downloads of the phone; `android/files/DownloadsStorage.java` (`DownloadsStorage`) | The person asked for the file | No limit | Apps with access to Downloads | By the person |

On the TV, the "TV Livre" app keeps the configuration and the photo that the owner sent
(`apps/tv-launcher/app/src/main/kotlin/br/uniover/launcher/config/ConfigStore.kt`, `ConfigStore`) until it is replaced or
the app is removed.

### PC with the agent

The folder is `%LOCALAPPDATA%\UniOver` or the one chosen at installation. Who uses that Windows account and the
administrators of the PC can open it. Uninstalling removes the program and the credentials in the vault and **keeps the
folder**. Only the complete removal (`-ForceRemoveFolder`) erases the listed items, among them `config`, `runtime`, `logs`
and `web`; the other folders are removed by hand (`apps/agent/tools/uninstall-windows.ps1`, `Invoke-Uninstall`,
`DataItems`).

| Data | Where | Purpose | Retention | Who sees it | How it is deleted |
| --- | --- | --- | --- | --- | --- |
| Token of the PC; permissions that the TVs gave | Windows Credential Manager; `agent/adapters/secret_store_keyring.py` (`KeyringSecretStore`) | Connect to the API and to the TV | While paired | The Windows account | Uninstalling (`apps/agent/tools/uninstall-windows.ps1`, `Remove-AgentCredentials`) |
| Configuration: address of the API, id of the PC, TV address; known TVs with address, network card address and name | `config\agent.toml`, `config\tvs.json`; `agent/adapters/local_config.py`, `agent/adapters/known_tvs.py` (`TV_FIELDS`) | Find the API and the TVs | No limit | As above | Complete removal |
| Devices that asked to use the PC: short hash, name, decision, date | `runtime\pc-devices.json`; `agent/ports/pc_devices.py` (`DeviceRecord`), `agent/adapters/pc_device_store.py` | Not to ask again | No limit | As above | Deleting the file; complete removal |
| Permission for files by the phone and the devices that have it | `runtime\pc-files-grant.json` and others; `agent/adapters/pc_files_grant.py` (`GRANT_FILE`) | Remember the choice of the owner | No limit | As above | Complete removal |
| Problems waiting to be sent, already masked | `runtime\diagnostics.jsonl`; `agent/adapters/diagnostics_file.py` (`MAX_EVENTS`) | Send after a failure | Until sent, at most 200 | As above; then the administrator | After sending |
| State of the agent: last signal, versions, countdowns, updates | `runtime`; `agent/adapters/run_state.py` (`STATE_FILE`), `agent/adapters/absence_diary.py` | Explain stops and recover | Rewritten | As above | Complete removal |
| Agent log: actions, errors, addresses on the home network. Of a typed text, only the sizes | `logs\agent.log` and others; `agent/composition/system.py` (`ResilientRotatingFileHandler`) | Fix failures | By size: 1 MB and 2 copies for each of these files. Crash, stall and installation logs follow other limits | As above; the administrator can ask for the end of it, without tokens, e-mails, IP addresses and paths of the profile (`agent/core/redaction.py`, `redact_excerpt`) | Rotation; complete removal |
| Certificate for the TV, state and original settings of each TV | `tv\<name>`; `agent/adapters/tv_state_files.py` (`LIVRE_FILE`), `agent/adapters/tv_remote_v2.py` (`CERT_FILE`) | Control the TV and return it to what it was | No limit | As above | By hand |
| Icons of the apps of the TV | `icons`; `agent/adapters/tv_icon_files.py` (`MAX_ICON_FILES`) | Show the apps | At most 300 for each brand, for the ones a TV sent | As above | By hand |
| Connection page with the pairing code | `web`; `agent/adapters/pairing_page.py` | Show the QR code | Rewritten; the code is valid for 10 minutes | As above | Complete removal |
| Files sent from the phone | The folder that the person chose; `agent/config.py` (`pc_files_part_hours`) | The person sent them | No limit; the part of an interrupted transfer, 24 hours | As above | By the person |
| Services before sign-in and for the lock screen: ids, encrypted credential, logs | `%ProgramData%\UniOver`; `agent/adapters/presence_files.py` (`CONFIG_FILE`), `agent/adapters/prelogon_channel.py` (`SETTINGS_FILE`), `agent/adapters/secure_desktop_windows.py` (`SERVICE_LOG`) | Tell that the PC is on; optional access to the sign-in and lock screens | No limit | Administrators of the PC; installation logs, every account of the PC | Removing the services; what stays afterwards: unknown |

Screen, sound, clipboard and file contents pass between the phone and the PC and are not stored by the server. A folder for
downloaded videos exists in the code and nothing uses it yet (`agent/adapters/media_store.py`, `MEDIA_FOLDER`).

## 4. Wanted data and what is missing

"Not collected" means that collecting it needs new code **and** the consent term first. The purpose, period and audience of
those rows are proposals, aligned with what already exists for the same kind of data.

| Data | Status | What exists today | Purpose | Retention | Who sees it |
| --- | --- | --- | --- | --- | --- |
| Model of the phone or tablet | **Not collected** as a field | Only the kind (`iphone`, `ipad`, `android`, `pc`) in `identity/Security/ClientEnv.cs` (`Platforms`). The user agent of the session is stored whole; whether it names the model depends on the browser: unknown | Reproduce a failure of one model | Proposed: that of the session (7 days after it ends) | Proposed: person and administrator |
| Model of the TV | **Collected** | `tvs`, brand and model (`tv/Domain/ConfiguredTv.cs`, `ConfiguredTv`) | Show the name, know what the TV supports | Until the TV is removed | Owner of the TV and who received it |
| Model of the PC | **Not collected** | Only the name and the platform (`devices/Domain/Agent.cs`, `Platform`) | Reproduce a failure | Proposed: until the PC is removed | Proposed: who paired the PC and administrator |
| Version of the site | **Collected in part** | Only with an error (`devices/Domain/ClientEvent.cs`, `Version`) | Know whether a failure is already fixed | 7 days | Administrator |
| Version of the Android app | **Not collected** | The page reads it on the phone (`web/core/native/native-shell.ts`, `shellVersion`) and the error report has no field for it (`web/core/telemetry/client-telemetry.ts`, `TelemetryEvent`) | Know which phones need an update | Proposed: that of the session, and 7 days with an error | Proposed: person and administrator |
| Version of the agent and of Windows | **Collected** | `agent_presence_snapshots` (`devices/Domain/AgentPresenceSnapshot.cs`, `AgentPresenceSnapshot`) | Update and care for the PC | No limit, latest value only | Administrator; who paired it sees the version of the agent |
| Version of the system of the phone | **Not collected** as a field | Same as the model: it may be in the user agent | Reproduce a failure of one version | Proposed: that of the session | Proposed: person and administrator |
| TV route and result: server | **Collected** | `command_audit`, with result, error and response time (`tv/Domain/CommandAuditEntry.cs`, `LatencyMs`) | Know whether the command arrived and how fast | 30 days | Administrator; others as in section 1 |
| TV route and result: direct channel to the PC | **Collected in part** | Opening, counts and reason of the end, not each result (`tv/Adapters/TvDirectUsedHandler.cs`, `via=direct`) | Same | 30 days | As above |
| TV route and result: phone straight to the TV | **Not collected** | Only the count of the day, on the phone (`android/tv/core/CommandCounter.java`, `CommandCounter`) | Same, and compare the routes | Proposed: 30 days, as counts and codes, never the text | Proposed: owner of the TV and administrator |
| Why a session ended | **Collected in part** | Log line without the account (`identity/Security/SessionEndLog.cs`, `SessionEndLog`); reason in the session row (`identity/Domain/RefreshToken.cs`, `RevokedReason`). No screen shows either | Find why people are signed out | Log: unknown. Session row: 7 days after the end | Today: operators. Proposed: also the administrator |
| Errors of the app | **Collected in part** | `client_events`; failed requests are sampled at half and each opening of the app sends at most 100 (`web/core/telemetry/client-telemetry.ts`, `TELEMETRY_CONFIG`) | Fix failures | 7 days, at most 2,000 rows | Administrator |
| Errors of the agent | **Collected** | `agent_diagnostic_events` (`devices/Features/Diagnostics/AgentDiagnostics.cs`, `DiagnosticsLimits`) | Fix failures | 7 days, at most 300 per PC | Administrator |
| Errors of the Android app outside the page | **Not collected** | No sender was found in `android/` | Fix failures of the app itself | Proposed: 7 days, codes only | Proposed: administrator |

## 5. Third parties that receive data

The page itself talks only to the API: the content policy allows no other address
(`apps/api/src/UniOver.BuildingBlocks.Web/Security/SecurityHeaders.cs`, `connect-src 'self'`). What is below is called by
the API, by the Android app or by the PC.

| Who | Role | What it receives | When | Evidence |
| --- | --- | --- | --- | --- |
| Render | Hosting of the API and the site | All traffic with the server, IP addresses, the log of the API | Always | `render.yaml` (`healthCheckPath`), `SECURITY.md` (`Render`) |
| Cloudflare, in front of the hosting | Network edge | Traffic and IP addresses | Always | `adr/0023-faixa-vpn-no-canal-direto-do-pc.md` (`Cloudflare`); contract and period: unknown |
| Neon | Managed database | Everything in section 1 except the logs | Always | `adr/0009-postgres-schema-por-modulo.md` (`Neon`) |
| Google (Gmail API) or Resend | E-mail provider, one of them | E-mail address and the message with the reset link | When the person asks to reset the password, if the installation turned it on. Which one is in use: unknown | `identity/Security/RecoveryEmailSender.cs` (`GmailRecoveryEmailSender`, `ResendRecoveryEmailSender`) |
| Push provider | **None** | Nothing. The site has no push subscription; the notices of the Android app are made on the phone | Never | `android/schedule/Notices.java` (`Notices`); no use of `PushManager` in `apps/web/src` |
| LG (ThinQ) | Maker of the air conditioner | Token of the person, country, client id, commands | When the person connects the account | `climate/Infrastructure/ThinqClimateProvider.cs` (`x-client-id`) |
| Tuya | Maker platform of robots | Device id and the access keys typed by the person; IP address of the phone | Once, when the person asks for the key of the robot on the Android app | `android/vacuum/tuya/TuyaCloud.java` (`TuyaCloud`) |
| Open Food Facts | Food database | Search text or barcode, and the contact of the installation; the request leaves from the server, without the account | When searching for a food | `training/Adapters/Foods/HttpOffClient.cs` (`HttpOffClient`) |
| Cloudflare Realtime | Relay for the PC outside home | Temporary credential request; during use, the encrypted traffic and the IP addresses | Only if turned on; off by default | `devices/Features/RemoteIce/RemoteIceProvider.cs` (`CloudflareIceProvider`) |
| wger | Exercise catalog | Nothing about people | When the administrator imports it | `training/Adapters/HttpWgerClient.cs` (`HttpWgerClient`) |
| Spending service of the administrator | Source of purchases | The key of the installation; no data of the members was found in the request | Only if configured | `shopping/Infrastructure/EconomizeClient.cs` (`CreateRequest`) |
| GitHub | Download of the agent and of "TV Livre" | IP address of the PC or of the phone | Installation and updates | `agent/adapters/self_update.py` (`api.github.com`), `android/tv/adb/ReleaseApk.java` (`github.com`) |
| Google and the Python package services | Download of tools for the PC | IP address of the PC | Installation and updates | `agent/adapters/android_tools.py` (`dl.google.com`), `apps/agent/uv.lock` (`pypi.org`), `apps/agent/tools/install-windows.ps1` (`astral.sh`) |

The makers of the TVs, of Windows, of the browsers and of iPhone Shortcuts handle data under their own terms. What they
receive because of the use of UniOver: unknown.

## 6. To settle before the consent term

1. Period of the logs at the hosting and of the database history: read them in the panels of the providers.
2. Which e-mail provider the installation uses.
3. A period for the rows marked "no limit", or a statement that they stay while the account exists.
4. How a person asks for a copy or for the deletion of the account, since the app has no route for either.
5. A legal basis and an explicit choice for the health data of the training module.
6. The rows marked "not collected": none may start before the term covers it.

## How this page was verified

- Tables and columns: every `ToTable` of the model snapshots of the seven modules was compared with this page.
- Periods: each cleanup job, each `ExecuteDeleteAsync` and each database function of retention was read.
- Each path, and each name in parentheses after it, was checked to exist in the tree.
- Not verified: the running installation, the panels of the providers and the content of any real database.

When a change adds a table, a stored key, a log line with data of a person or a new service, update this page in the same
pull request.
