<!--
  Bản dịch tiếng Anh của terms.md (bản gốc tiếng Việt, xem ghi chú ở đó). Giữ mỗi dòng ứng với đúng một dòng
  của bản gốc: test/terms.test.ts so từng dòng (con số, thời hạn, số tiền). Phiên bản hoặc ngày áp dụng khác
  bản gốc thì server bỏ bản dịch này và phát bản tiếng Việt.
-->

# PC Cloud Terms of Use

_This is a translation for your convenience. If it differs from the Vietnamese version, the Vietnamese version applies._

**Version:** 1.2 · **Effective from:** 2027-01-03 · **Stage:** trial (pilot)

PC Cloud is a platform for renting gaming PCs remotely: a **renter** controls a Windows PC with an NVIDIA GPU that belongs to a **PC owner** over the Internet, and the picture is streamed straight from that PC to the renter's device. PC Cloud only stands in the middle to connect the two sides, reserve PCs, keep time and collect payments on behalf of owners; it does not own the PCs for rent and is not on the path of the video stream.

You accept these Terms in full when you sign in to or continue to use the website `pc-gaming.cloud`, the PC Cloud app, or the PC Cloud agent and system tray icon on a PC for rent (together, the **Service**). If you do not agree, please do not use the Service.

In this document, **PC Cloud** and **we** (or us) refer to the operator of the Service.

---

## 1. Who can use the Service

1. You must be **at least 18 years old**, or at least 13 years old with the consent of a parent or guardian who takes responsibility for your use of the Service, including the money in the wallet.
2. Your PC Cloud account is tied to your **Discord account**. You are responsible for keeping that Discord account secure and for everything done from your PC Cloud account. If you lose control of your Discord account, tell us immediately.
3. During the trial stage, some features are only open to people invited by an admin. We may refuse, limit or withdraw access without giving a reason, with refunds as described in section 5.
4. Each person may use only one account. PC owners may not rent their own PCs.

## 2. The three roles

| Role | Who they are | What they do |
|---|---|---|
| **Renter** | Signs in with Discord in the PC Cloud app or on the website | Tops up the wallet, picks a PC, rents it for a set time, plays through the app |
| **PC owner** | Signs in with Discord from the PC Cloud icon in the system tray of the PC | Rents out their PC, sets the price, receives earnings |
| **Admin** | The people who run PC Cloud | Invites people and withdraws roles, handles complaints, gives refunds, pays PC owners |

One account can be both a renter and a PC owner, but it cannot rent its own PC.

## 3. For renters

### 3.1 Free trial
- When the free trial is open, each Discord account gets **one** free trial, usable on any one PC, for a length set by the owner of that PC (10 minutes by default).
- The trial is only used up **when the app receives the first picture**. If you reserve a PC and the picture never appears, you still have your trial.

### 3.2 Paid rental
- You choose a length **from 30 to 480 minutes, in multiples of 30**. The app puts an amount equal to `price per hour × length` on hold in your wallet, rounded up to a whole dong.
- **The clock only starts when the first picture appears.** From that moment the end time is fixed: leaving and coming back does not add time. When time runs out, the PC disconnects by itself even if you are still playing, so save your game first.
- If you end early, you are only charged for the **minutes you used, rounded up to a whole minute, with a minimum of 1 minute**; the rest goes back to your wallet as soon as the session is settled.
- The price and the fee rate are **fixed at the moment you reserve the PC**; if the owner changes the price later, a running session is not affected.
- If the picture cannot appear (a fault with the PC or the owner's network), **you lose no money**: the full amount on hold goes back to your wallet when the owner reports the PC cleaned up, or at the latest 10 minutes after the session stops.

### 3.3 When the connection drops
- If the app closes, your computer crashes or your network drops and you **did not press End**, the session is kept for you for **10 minutes** so you can come back. Open the app again within that time and you can carry on playing. If there is no sign of you using the PC for more than 10 minutes, the session ends by itself and **the 10-minute wait is not charged**.
- If you choose **Keep the PC** when you leave, the session does not end by itself and **you are still charged** until you press End or time runs out.
- The time you are charged for is one continuous stretch, from the moment the picture appears to the last time the system sees you using the PC: if your network drops for 5 minutes and you then carry on playing, those 5 minutes are still charged.
- If the owner's PC loses its network or breaks down during the session, you are only charged up to the last time the system saw you using the PC; the rest **goes back to your wallet automatically** when you press End or when the rental time runs out, with no need to complain. The session is flagged for an admin to review.

### 3.4 Rules for using the PC
During a session you control **the real Windows desktop** of another person. You must not:
- Access, copy, delete or change the owner's data, accounts or system settings beyond what normal gaming requires.
- Install malware, mine cryptocurrency, use the PC for network attacks, distribute content that breaks Vietnamese law, or infringe copyright or a game publisher's terms.
- Interfere with the agent, Sunshine, Tailscale, the PC Cloud app or the app's heartbeat signal to extend a session or avoid being charged. The system detects this and flags the session; repeat offenders lose the right to rent and are not refunded for that session.
- Share the session so that someone else can control it.

You are responsible for the game accounts, data and transactions you use or make on a rented PC. **Sign out of every account and leave no personal data behind before you end the session**: the owner and later renters may be able to see what you leave. When the session ends, the PC may close apps, delete new files in common folders and erase launcher and browser data automatically; anything deleted cannot be recovered. This cleanup is not guaranteed to remove everything you leave behind, and the next renter may see what is left; sign out of your accounts before you finish.

## 4. For PC owners

### 4.1 Eligible PCs
- A Windows 10/11 x64 PC with an NVIDIA GPU and a stable network, **set aside for renting** while renting is turned on. You allow the agent to install and configure Sunshine (the PC Cloud version), Tailscale and the Windows Firewall rules it needs, to run in the background with elevated privileges, and to update itself with digitally signed versions released by PC Cloud.
- Use a **separate Windows account** with no files, saved passwords, e-wallets or personal accounts on it. The renter controls the whole Windows desktop that is open and can see everything that account can open.
- After each session, the PC **cleans itself and is rented out again**; this is on by default and you can turn it off for each PC on the website. During cleanup the agent closes open apps; deletes files that appeared during the session in Desktop, Downloads, Documents, Pictures, Videos, Music and the Recycle Bin; removes new startup entries; and **erases all data of launchers and browsers that changed during the session, including your own accounts, bookmarks and saved passwords**. Files your own apps download during the session are deleted too. Deleted data cannot be recovered. Cleanup cannot remove malware, files in other folders or drives, or accounts added to Windows. **The PC opens again even if cleanup was incomplete**; the website shows you what is left. If you turned this off, you must **confirm that you have cleaned up the desktop** before the PC is rented out again.

### 4.2 Renting out, prices and turning renting off
- You set the hourly price (a whole number of dong) and the free trial length for each of your PCs. Renting is **off** by default on a new PC until you turn it on.
- When you turn renting off, the PC stops taking new sessions immediately; anyone already playing can use all the time that was agreed. You **must not** cut the power, cut the network or shut down the PC during a session; if you do, the session is flagged, the remaining money goes back to the renter and you earn nothing for that part.
- You must not interfere with a renter's session (watch it, control it or record the screen) beyond checking that the PC works normally. Recording the screen while a renter is connected makes the system unable to tell whether the renter is still playing; the session is flagged and an admin may refund the renter.
- You are responsible for the licenses of the software and games installed on the PC, for electricity and network bills, and for your PC being misused by a renter after you have reported it to PC Cloud.

### 4.3 Earnings
- Each paid session credits you with `amount charged to the renter − platform fee`. The **platform fee** is the percentage shown on the Earnings page at the moment the renter reserves the PC (currently 1% by default); a new fee only applies to sessions reserved after the change.
- PC Cloud **pays you by manual bank transfer** in batches to the bank account you provide, then records it on the Earnings page. The system does not transfer money by itself.
- If a renter is refunded for a session (PC fault, fraud, an accepted complaint), your share is reduced in the same proportion; if it has already been paid to you, it is deducted from later sessions.
- You are responsible for declaring and paying any income tax due under Vietnamese law on the money you receive. We may ask for identity details and a tax code before paying you where the law requires it.

## 5. Wallet and payments

1. **The wallet is prepaid, in VND, in whole numbers.** You top up by bank transfer to PC Cloud's account, with your **permanent top-up code** (`PCC` + 8 characters) in the transfer note. The money usually reaches your wallet in about 1 minute, or in about 10 minutes at the latest when the system reconciles again.
2. Each QR code is for **10,000 VND to 20,000,000 VND**. If you transfer a different amount or change the amount, the wallet is credited with **exactly the amount received**. If the top-up code is missing or wrong, send the transfer receipt to an admin to have it assigned by hand; we only assign it when the amount, the transfer time and the receiving account all match.
3. **Money in the wallet can only be used to rent PCs on PC Cloud**: it cannot be withdrawn, moved to another account or exchanged for cash, except as described in points 5 and 6. The wallet earns no interest.
4. Every entry (top-up, charge, refund, adjustment) and every rental has a history you can see on the website (`/app/me`); the app shows your balance and a receipt for each session. The ledger is append-only, and mistakes are corrected with a reversing entry that states the reason.
5. **Session refunds**: automatic as described in sections 3.2–3.3; in addition, an admin refunds by hand when a PC fails partway through or when a reasonable complaint is sent within **7 days** of the session. The total refund never exceeds what was charged for that session.
6. **Wallet balance refunds**: when PC Cloud ends the Service, withdraws your account without any breach on your part, or you ask to close your account, we refund the available balance by transfer to a bank account **in your name** within **30 days** of a valid request, and may deduct the actual transfer fee. If an account is blocked for breaching section 3.4 or for payment fraud, the balance is kept to compensate the PC owner and PC Cloud for their losses.
7. We are not a bank or a payment intermediary; the money you top up is **a prepayment for PC rental services**. When legal rules on prepaid wallets require it, we may change how top-ups and refunds work and will give notice as described in section 10.

## 6. Data we process

We only collect the data needed to run the Service and to handle incidents. This is all of it:

| Data | Whose | Used for | Kept for |
|---|---|---|---|
| Discord ID | All users | Identifying accounts, permissions | Until the account is deleted |
| Hardware configuration, CPU/RAM/GPU metrics, idle time, network test results (NAT type, speed, public IP, network provider), Sunshine/Tailscale status | PC owners' PCs | Showing PC status, choosing a connection path, checking whether the renter is still using the PC | Periodic CPU/RAM/GPU metrics **30 days**; configuration and network test results until the PC is removed |
| Technical logs of the PC Cloud agent and app | PC owners and renters | Diagnosing faults during the trial stage | At most the latest 5,000 lines per device |
| Error reports when the app or agent stops unexpectedly: version, where in the program it failed and, for the app, the last log lines. The renter's app **only sends one when you press Send report**; the agent on an owner's PC sends them by itself | Renters and PC owners | Fixing faults | **90 days** |
| Rental sessions: PC, time, minutes, money, reason for ending, connection ID | Renters and PC owners | Billing, reconciliation, complaints | Permanently (ledger) |
| Bank transactions received: amount, time, reference number, transfer note, sender name provided by the bank | Renters | Crediting the wallet, reconciliation | Permanently (ledger) |
| Address in the Tailscale network, device key | Both sides | Connecting the stream when a direct route is not possible | Until the device is removed |

What we do **not** do:
- We do not watch or record the picture, sound or input of a session: the stream goes straight between the app and the PC, not through PC Cloud's servers. When the two sides cannot connect directly, packets go through our relay already encrypted by the private network (WireGuard), and we cannot decrypt them.
- We do not collect Windows passwords, Sunshine passwords (generated and stored encrypted on the PC itself) or the contents of files on the PC.
- We do not sell or share data with third parties. Data passes through: Discord (sign-in), the provider that notifies us of bank transactions (SePay), AWS (servers located in Singapore), and the place where backups are stored (private, accessible only to admins).
- PC owners do not see who the renter is; renters do not see who the PC owner is. Admins see both in order to handle complaints.

You have the right to see your personal data and to ask for it to be corrected or deleted by contacting a PC Cloud admin. Ledger and transaction data is kept to meet accounting obligations even if you delete your account.

## 7. Software

- The PC Cloud app (client) is developed from **Moonlight** (moonlight-qt, GPL-3.0 license). The source code, including our changes, is at [github.com/Khanhphv/PC-cloud](https://github.com/Khanhphv/PC-cloud). The agent, tray and server are PC Cloud software; the Sunshine on the PC is a version patched by PC Cloud.
- The agent on a PC for rent **updates itself** with versions digitally signed by PC Cloud; the PC Cloud app checks for and downloads new versions by itself and installs them when you confirm. You can uninstall at any time; uninstalling the agent during a rental session counts as shutting down the PC during a session (section 4.2).
- You must not modify or reverse engineer the server software, impersonate the agent or app, or use the Service's API beyond what the official app does, except for the open source parts as allowed by their license.

## 8. Limits of liability

1. The Service is in a **trial** stage and is provided **"as is"**. We do not promise that the Service will be uninterrupted or free of errors, that it will have a certain latency, or that any particular PC will always be available.
2. We are not responsible for: data, game accounts or game progress lost on a rented PC; game accounts banned because the publisher does not allow playing over a stream or because of what you did; damage to an owner's PC caused by a renter (we will help by providing session information so that the owner can act under the law); content that users put on a PC.
3. PC Cloud's maximum liability to a renter is limited to **the amount charged for the session concerned**, and to a PC owner to **their unpaid earnings**.
4. PC owners and renters deal with each other through the platform; PC Cloud is an intermediary that connects them and collects and pays out money on their behalf.

## 9. Blocking accounts and ending use

- We may warn you, suspend you or withdraw your role if you breach these Terms or commit payment fraud, or when a competent authority requires it. Any running session is disconnected; money is handled as described in section 5.
- You can stop using the Service at any time: uninstall the app or agent, and ask to close your account and have your balance refunded under section 5.6.
- A PC owner can remove a PC from their account when it has no rental session; that PC's token is revoked immediately.

## 10. Changes to these Terms

We may change these Terms. The new version is shown on the website and in the app with its version number and effective date; changes that put you at a significant disadvantage (prices, fees, refunds, data) are announced **at least 7 days** in advance on the website, in the app or on Discord. If you keep using the Service after the effective date, you accept the new version; if you do not agree, stop using it and ask for your balance to be refunded under section 5.6.

## 11. Governing law and disputes

These Terms are governed by **the laws of Vietnam**. If you have a problem, contact a PC Cloud admin first; we reply within 7 working days. If we cannot reach an agreement, the matter goes to a competent court in Vietnam.

---

## Change history

| Version | Date | What changed |
|---|---|---|
| 1.2 | 2027-01-03 | Sections 3.4 and 4.1: PCs clean themselves after a session, on by default, owners can turn it off |
| 1.1 | 2026-12-31 | Section 6: added error reports when the app or agent stops unexpectedly |
| 1.0 | 2026-12-23 | First version, for the pilot with payments |
