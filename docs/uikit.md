# Social Recovery UI kit

The app uses the FigCraft board measurements for the components. Container widths flex with the viewport and labels reflect the account’s current network and policy. The app uses the real browser window, so the presentation slides’ mock window chrome and component annotations stay in the kit.

## Component map

| Board | Component | React and CSS |
| --- | --- | --- |
| 00 | Master library | Component index for this table |
| 01 | Foundations | [Tokens](../app/src/theme/tokens.css), [font imports](../app/src/main.tsx), [line icons](../app/src/ui/Icon.tsx) |
| 02 | Brand | `Pages`, `Icon name="brand"`, `.brand`, `.brand-mark` |
| 03 | Layout shell | `Pages`, `.site-header`, `.workspace`, `.page-back`, `.card`, `.site-footer`, `.skip-link` |
| 04 | Buttons | Native buttons, `.button-link`, `.secondary`, `.text-button`, `.danger`, `.danger-outline`, `.icon-button`, `.compact`, `[aria-busy]`, `CopyButton` |
| 05 | Large choice cards | `Choice` in `Landing` and `OwnerHome`, `.choice-grid`, `.choice-card` |
| 06 | Hero | `Landing`, `.landing-hero`, `.hero-copy`, bundled [illustration](../app/src/assets/hero-illustration.jpg) |
| 07 | Stepper | `Stepper` in setup, recovery and guardian flows, `.stepper`, `.step-number`, `.step-rail` |
| 08 | Form inputs | `AccountPassword`, `FriendsEditor`, `UnlockForm`, `SuccessorForm`, `PasteRequest` and status forms. Native input, select, textarea and checkbox styles with `.strength-track` for password strength |
| 09 | Guardian list editor | `FriendsEditor`, `.friend-table`, `.friend-fields`, `.threshold-status`. ENS confirmation retains the resolved address |
| 10 | Address chip | `AddressChip`, `.address-chip`, `.address-details`, compact `CopyButton` |
| 11 | Wallet and network | `ConnectPanel`, `.wallet-picker`, `.wallet-options`, `.wallet-networks`, `.wallet-notice`, [connect styles](../app/src/session/connect.css) |
| 12 | Alerts and banners | `.notice`, `[role="alert"]`, `.requester-note`, `.request-footer`, semantic badge tones |
| 13 | Status cards | `ProtectionPanel`, status `QueuedRecovery`, `.status-grid`, `.status-card`, `UninstallProtection` |
| 14 | Countdown and demo controls | `Countdown`, `DemoDelay`, both queued recovery views, pending policy card, [duration formatter](../app/src/ui/time.ts) |
| 15 | Progress and long-running tasks | `ProofPanel`, determinate and indeterminate `progress`, `.spinner`, `.proof-panel` |
| 16 | Friend approval tracker | `CollectApprovals`, `.approval-tracker`, `.approval-progress`, `.friend-row`, `Badge` |
| 17 | Shareable link block | `ShareLink` for a signed guardian reply or public finish link, `CopyButton` and the copyable invitation list in `CollectApprovals` |
| 18 | File backup block | `BackupFiles` for initial and successor kits, `.backup-row`, `.backup-text`, download badges and save confirmation |
| 19 | Upload and drop zone | `FileDrop` in `UnlockForm`, `.file-grid`, `.file-drop`, `data-state` for default, drag, loaded and error |
| 20 | Guardian summary | `RequestSummary` and `ReviewRequest`, `.request-card`, `.request-facts`, `.request-footer` |
| 21 | Disclosure, badges, empty, success and 404 | Native `details`, `Badge`, `.friends-empty`, `.state-card` in setup, recovery and fallback route |
| 22 | Mobile | Shared 640px layout breakpoint, 16px gutters, stacked controls, condensed stepper and wallet trigger. Capture targets use 375×812 |

Most shared React components are in [shared.tsx](../app/src/ui/shared.tsx). Layout and component rules are in [style.css](../app/src/style.css). Form boundaries use a higher-contrast mix of the kit’s strong border and muted text tokens. Disabled control colours use the supplied kit values.

## Kit details without an app counterpart

- The shell slides show sample navigation, support links and browser chrome. The app shows its existing role routes, account back links and prototype footer.
- The brand slide’s multi-size favicon, app icon tile and alternate lockups are brand specimens. The live header uses the compact inline mark.
- The wallet menu shows the configured deployment and the development wallet selector. Other chain and wallet brand entries require configured deployments or providers.
- Setup retains weighted enrollment, separate ENS confirmation and the deployment’s fixed delay. The kit’s inline row editing, recovery-method menu and hours/days picker are design examples. Weights are entered with the friend and appear in the enrolled list.
- The approval tracker distinguishes verified signatures from replies still awaited. Clipboard success says “Copied” because the app cannot observe delivery. Invalid replies stay in the response form with their error. Guardian approval is signed and shared by the friend, so there is no persisted decline or resend action.
- The backup block uses the app’s SMR1 binary and independent JSON receipt, with an optional encrypted JSON export. File limits remain 2 MB for the kit and 4 KB for the receipt. Shared links show the origin and path, with their complete value available through copy or disclosure.
- Proof generation exposes stages and an indeterminate bar. An elapsed percentage would imply an estimate the prover does not supply. The proof can be stopped before a wallet transaction starts.
- Downloading a recovery kit requires access to the enrollment or successor flow that created it. The status view shows public policy data, so it cannot regenerate a private kit.

## Screenshot inventory and reference comparison

The [Playwright scenario](../app/e2e/recover.spec.ts) defines the captures below. Run with `SMR_UPDATE_SCREENSHOTS=1` to write them to `app/e2e/screenshots/uikit/` and refresh the eight original PNGs. Desktop captures use a 1280×900 viewport. The mobile entries use a 375×812 viewport, including a second guardian capture scrolled to confirmation.

I reviewed all 41 Chromium captures against the matching reference JPGs and checked the relevant dimensions and spacing in the FigCraft board dumps. The capture test checks for horizontal overflow and visible hexadecimal values on every screen. The demo shows named address chips with exact values available under Technical details.

| Capture | Matches the board | Differences in the app |
| --- | --- | --- |
| [01-landing.png](../app/e2e/screenshots/uikit/01-landing.png) | 05/06, white hero, supplied illustration, two CTAs and choice cards | Real header, app-specific privacy copy |
| [02-owner-actions.png](../app/e2e/screenshots/uikit/02-owner-actions.png) | 03/05, serif title, back link and illustrated choice cards | Three account actions |
| [03-wallet-connected-menu.png](../app/e2e/screenshots/uikit/03-wallet-connected-menu.png) | 10/11, connected pill, address chip and elevated menu | The menu shows one configured network and a native demo-wallet selector. |
| [04-setup-password.png](../app/e2e/screenshots/uikit/04-setup-password.png) | 07/08, four-step rail, grouped password fields and strength meter | Separate confirmation and privacy copy. The strength rail is empty before a password is entered. |
| [05-setup-empty-friends.png](../app/e2e/screenshots/uikit/05-setup-empty-friends.png) | 09/21, inline empty illustration and add-friend section | Add form remains available below the empty state |
| [06-setup-friends.png](../app/e2e/screenshots/uikit/06-setup-friends.png) | 08/09, list header, row dividers, delete buttons and threshold summary | Weighted points, ENS confirmation and a focused threshold field. The capture scrolls to the threshold summary. |
| [07-setup-review.png](../app/e2e/screenshots/uikit/07-setup-review.png) | 03/07/09, review step, friend rows and action group | Shows the proposal’s actual delay and weight requirements |
| [08-setup-backup-locked.png](../app/e2e/screenshots/uikit/08-setup-backup-locked.png) | 18, two outlined downloads and gated primary action | SMR1 kit and JSON receipt |
| [09-setup-backup-verified.png](../app/e2e/screenshots/uikit/09-setup-backup-verified.png) | 18/21, download badges, expanded copy panel, checked confirmation | Encrypted JSON copy and download |
| [10-setup-pending-activation.png](../app/e2e/screenshots/uikit/10-setup-pending-activation.png) | 13/21, centered completion card with semantic icon and next action | Pending activation with its network date |
| [11-status-pending.png](../app/e2e/screenshots/uikit/11-status-pending.png) | 13/14, pending cards, countdown, cancel and demo band | The first policy is pending, so both cards show bootstrap state. The local demo countdown starts at one day. |
| [12-status-active.png](../app/e2e/screenshots/uikit/12-status-active.png) | 13, shield, active badge and protection facts | Public owner, epoch and delay |
| [13-recovery-unlock.png](../app/e2e/screenshots/uikit/13-recovery-unlock.png) | 07/08/19, five-step rail and dashed upload area | Two independent inputs and paste mode |
| [14-recovery-file-error.png](../app/e2e/screenshots/uikit/14-recovery-file-error.png) | 19, crimson upload error | Existing kit size limit |
| [15-recovery-file-drag.png](../app/e2e/screenshots/uikit/15-recovery-file-drag.png) | 19, sage highlight and release prompt | Two drop targets |
| [16-recovery-files-loaded.png](../app/e2e/screenshots/uikit/16-recovery-files-loaded.png) | 19, success border and ready indicator | Two green file cards show separate filenames and Ready badges. Replace-file controls sit below the filename rows. |
| [17-recovery-successor-wallet.png](../app/e2e/screenshots/uikit/17-recovery-successor-wallet.png) | 07/08/10, current step, wallet chips and labeled fields | The password and confirmation sit side by side on desktop. The form retains the new-wallet ownership check and optional requester message. |
| [18-recovery-successor-backup.png](../app/e2e/screenshots/uikit/18-recovery-successor-backup.png) | 18, two downloads and confirmation | Continues into invitation creation |
| [19-recovery-approvals-waiting.png](../app/e2e/screenshots/uikit/19-recovery-approvals-waiting.png) | 16/17, tracker, status badges and copy buttons | The progress bar starts at zero points. The response importer follows the tracker. |
| [20-recovery-approvals-partial.png](../app/e2e/screenshots/uikit/20-recovery-approvals-partial.png) | 16, mixed waiting and approved rows with a partly filled bar | One of two required signatures is present. Its row has a selection checkbox and a Copied badge. |
| [21-recovery-approvals-complete.png](../app/e2e/screenshots/uikit/21-recovery-approvals-complete.png) | 16, full green quorum bar and enabled next action | Two replies meet the 100-point threshold. The proof action is enabled while the third friend is still waiting. |
| [22-guardian-open-request.png](../app/e2e/screenshots/uikit/22-guardian-open-request.png) | 08/20, labeled link input and primary action | Paste accepts the link or payload |
| [23-guardian-request-review.png](../app/e2e/screenshots/uikit/23-guardian-request-review.png) | 12/20, identity banner, request facts and unverified message | The 640px card includes the module, deadline and enrolled wallet. The footer follows below the first viewport. |
| [24-guardian-ready-to-sign.png](../app/e2e/screenshots/uikit/24-guardian-ready-to-sign.png) | 12/20, confirmation checkbox and action footer | The capture scrolls to show the whole confirmation footer and enabled signing action. Signing creates a reply for private delivery. |
| [25-guardian-signed-reply.png](../app/e2e/screenshots/uikit/25-guardian-signed-reply.png) | 17/21, copied status, readonly link preview and disclosure | Reply link is shared back to the requester |
| [26-recovery-proving.png](../app/e2e/screenshots/uikit/26-recovery-proving.png) | 15, centered panel, large spinner, bar and cancel button | The bar is indeterminate and the stage text reports real proof work. Cancel stops the worker before submission. |
| [27-recovery-scheduled.png](../app/e2e/screenshots/uikit/27-recovery-scheduled.png) | 13/14, active timer, red cancellation and demo band | The red cancel action appears for the connected owner. The link preview and local time controls follow the actions. |
| [28-recovery-cancelled.png](../app/e2e/screenshots/uikit/28-recovery-cancelled.png) | 21, centered closed-state panel | Preserves active protection and explains how to resume |
| [29-recovery-ready-to-finalize.png](../app/e2e/screenshots/uikit/29-recovery-ready-to-finalize.png) | 14, completed timer and enabled finalize button | Continues through the wallet and verified onchain readback |
| [30-recovery-success.png](../app/e2e/screenshots/uikit/30-recovery-success.png) | 21, success mark, new owner and next action | Links directly to active protection |
| [31-mobile-landing.png](../app/e2e/screenshots/uikit/31-mobile-landing.png) | 06/22, same art, type hierarchy and 16px gutters | The hero art is centered below the copy. Role cards stack and continue below the viewport. |
| [32-mobile-setup.png](../app/e2e/screenshots/uikit/32-mobile-setup.png) | 09/22, compact step rail and stacked friend controls | The empty guardian state and stacked add-friend fields are visible. The threshold follows the longer enrollment form. |
| [33-mobile-status.png](../app/e2e/screenshots/uikit/33-mobile-status.png) | 13/22, compact header and one-column protection card | Compact label/value rows leave room for the protection actions. The activation confirmation appears above the card. |
| [34-mobile-recovery-scheduled.png](../app/e2e/screenshots/uikit/34-mobile-recovery-scheduled.png) | 14/22, vertically stacked timer and actions | Finalize and Cancel stack above the public link. Local demo controls continue below the viewport. |
| [35-mobile-guardian.png](../app/e2e/screenshots/uikit/35-mobile-guardian.png) | 20/22, condensed stepper, warning banner and separated fact rows | The fact labels and values remain paired at 375px. Verification and signing follow the request details. |
| [36-mobile-guardian-sign.png](../app/e2e/screenshots/uikit/36-mobile-guardian-sign.png) | 12/20/22, confirmation area and stacked sign action | The capture scrolls to the approval footer and its full-width Sign action. |
| [37-status-uninstall-confirmation.png](../app/e2e/screenshots/uikit/37-status-uninstall-confirmation.png) | 04/12/21, danger action, warning and disclosure | Removal uses the host’s uninstall action |
| [38-status-uninstalled.png](../app/e2e/screenshots/uikit/38-status-uninstalled.png) | 13/21, inactive status and setup action | The tile shows the retained owner and epoch alongside the inactive badge and setup action. |
| [39-wallet-disconnected-menu.png](../app/e2e/screenshots/uikit/39-wallet-disconnected-menu.png) | 11, rounded disconnected trigger and popover | Offers browser wallet and local test wallet |
| [40-guardian-invalid-request.png](../app/e2e/screenshots/uikit/40-guardian-invalid-request.png) | 08/12/21, error banner, paste form and technical disclosure | The wallet trigger retains its keyboard focus ring from Escape. The error offers a fresh-link retry. |
| [41-page-unavailable.png](../app/e2e/screenshots/uikit/41-page-unavailable.png) | 21, centered key mark, serif heading and return action | Existing app shell around the fallback card |
