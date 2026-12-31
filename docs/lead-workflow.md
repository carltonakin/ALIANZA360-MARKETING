# Lead workflow and email setup

## Tags, scoring and audiences

- **Leads → Import Excel / CSV** accepts up to 1,000 rows. Select existing tags, enter new tags separated by commas and optionally map a Tags column for individual assignments. Check the review screen for conflicts before confirming. New leads start at 0 points and Cold. Existing contacts keep their interest, original source and manual settings. The separate prospect import supports both Groups and Tags.
- **Leads → Manage tags** creates shared tags. Open a lead to add or remove individual custom tags. Every lead also has an automatic source tag. Customer and destination tags reflect recorded activity.
- **Leads** and **Email Marketing → Audience** combine stage, source and tag filters. The email list displays every lead with an address, including people without consent, and shows delivery permission. Campaign preview separates matching contacts from eligible, deduplicated addresses. Imported data never grants marketing consent.
- The configured scoring thresholds determine stage and board position. With the current settings, 0–19 is Cold, 20–49 is Warm, 50–79 is Hot and 80 or more is Very Hot. Genuine interest raises the score to at least Warm. Questions about availability or requirements indicate Hot. A request for the interview or app link indicates Very Hot. Qualified active prospects enter Sales Pipeline. Confirmed customer actions bypass the board. Use **Automatic scoring** to release a manual interest selection.

## Record opt-ins in bulk

1. Open **Email Marketing → Audience**. To target part of the list, choose a source, a tag or both. Lead stage and search can narrow the list further.
2. Click **Record opt-in in bulk**. Choose **Filtered leads** to use every matching page or **All leads** to ignore all filters and search terms.
3. Check the count and sample addresses. Only valid, matched addresses without consent on file are eligible. The CRM counts shared addresses once. Existing subscriptions, unsubscribes, opt-outs, suppressions and invalid addresses stay unchanged.
4. Enter when and how the contacts gave permission. Confirm that the same evidence applies to everyone in the selection, then click **Record … opt-ins**. Use separate batches if the evidence differs.
5. The CRM records permission for each email and adds the evidence, user and time to the matching lead timelines. This action sends no campaign. If the eligible list changes, refresh the preview and confirm it again.

## AI Email Assistant

1. Select the enabled default provider in **AI Settings** and complete the **Company Profile**. The assistant uses the saved model and credentials. A missing provider, error or unsupported request is held for staff attention.
2. In **Email Marketing → Campaigns → Setup**, select automatic answers, staff-reviewed drafts or **Manual replies in Activity History**. New campaigns default to automatic answers. Enter reply guidelines for this campaign. Previously launched messages without an assistant setting stay in tracking mode.
3. Configure the receiving address and signed webhook below. The assistant uses the [sent message ID](https://resend.com/docs/webhooks/emails/sent) to connect an incoming reply to the campaign and [thread the response](https://resend.com/docs/dashboard/receiving/reply-to-emails). Automatic answers require matching sender and thread evidence, a passing DMARC result and an eligible address. Uncertain matches and sensitive requests require review. The worker checks opt-outs and newer messages immediately before delivery and limits responses to five per address per day.
4. **Email Marketing → AI Assistant** displays recent incoming messages, assistant responses, model, status and review reasons. Edit and approve or dismiss a held reply. Check delivery status before retrying a failed message. Open its lead number for the full timeline. Assistant responses include the enabled campaign action buttons, use the campaign reply address and cannot trigger the first-open follow-up again.
5. In **Design**, import a landing page with an enabled video. The email links its image and **Watch video** button to the video and also contains a plain-text link. Use **Preview video** to check the destination. Expand **Social media buttons** to add HTTPS profile links for Instagram, Facebook, YouTube, LinkedIn, TikTok or X. Saved templates retain these settings.

## Check receiving and reply manually

1. Set `RESEND_REPLY_TO` to the monitored mailbox and recycle the hosted app. The setting supplies the default for new campaigns. Check the Reply-to email in existing drafts. Previously sent email keeps its original address.
2. In Resend, enable receiving for that mailbox’s domain or dedicated subdomain. Confirm the MX record in the same Resend account. Preserve any existing inbox routing. Verify the CRM’s public webhook has `email.received` enabled and the API key can retrieve received email content. Enable open and click tracking on the sending domain and subscribe the endpoint to `email.opened` and `email.clicked`. Receiving and engagement tracking operate independently.
3. In **Email Marketing → AI Assistant → Incoming email**, an administrator can choose **Check receiving & tracking**. It checks the newest 100 received messages, the configured endpoint and domain settings visible to the key. The address comparison covers the server default. The CRM-wide incoming total includes all monitored addresses. An unknown setting can mean the key cannot list account settings. A successful configuration check alone does not verify an actual delivery.
4. To test, use **Campaigns → Preview & test** and send one test to a separate inbox you control. Open the HTML email with remote images enabled, click a link and reply in the same thread. Keep the preview open to see delivery, open, click and reply timestamps. Refresh manually after ten minutes. Sending a preview does not launch a campaign. Its opens and clicks are separate from campaign reporting, scoring and follow-ups. An incoming reply can create a lead and appear in activity history. A missing threading header can prevent a match in the preview.
5. Choose **Incoming email → Recent messages** or open **Leads → select the lead → Activity history**. Use **Reply manually** on the incoming message. If automation is waiting, **Pause AI & reply manually** holds that response for staff review, even if you cancel composing. A message already processing or sent cannot be taken over. Use **Manual replies in Activity History** at campaign setup for guaranteed staff handling.
6. Check the primary recipient. Enter the complete response, including any signature and links, then select **Send reply**. Manual replies use the original thread when a valid message ID exists. They do not append campaign promotions or grant marketing consent. A personal response to a direct inquiry is allowed without a marketing opt-in. Opt-outs, bounces, suppressions, inactive leads, mismatched primary email addresses and failed sender checks awaiting review block sending. Each inbound message has one reply slot. The timeline shows the queue status, staff sender and later delivery events.
7. If a message appears in Resend but is missing from the CRM, check the endpoint’s delivery log and replay the failed event after fixing its cause. Use the endpoint’s signing secret. Blank messages and automatic replies are ignored. Resolve any sender or identity checks in **Leads → Review**.

## How to use the CRM

| Module | What to do |
| --- | --- |
| Leads | Search the directory by name, lead number, email, phone, Instagram account, owner or source. Select **Import** to upload Excel or CSV contacts and choose groups. A new person starts as a Cold lead. |
| Leads → Review | Check conflicting matches, uncertain replies and possible automated clicks. Verify the contact details against the lead number before linking. Choose **Keep stage** to link without qualifying or converting. Dismiss items that should stay unlinked. |
| Sales Pipeline | Work with active Warm, Hot and Very Hot prospects. Drag a card or choose **Edit**. Set the owner, next action, due date and notes. Cold removes a card. **Automatic scoring** releases a manual selection. |
| Customers | Review the conversion reason, time, link tags, appointment and activity. Owners get an in-app update. An administrator can undo a workflow conversion. Check outreach manually before restarting it after an undo. |
| Email Marketing | Use **Campaigns → Design → Appointment & app links** to add all three URLs and edit the help email. Preview both messages. Check the recipients, reply address and unsubscribe details before launch. |

A clear interview acceptance or agreement to download the app by email or Instagram qualifies as a conversion. A click on an enabled Calendly, Google Play or Apple App Store destination also converts immediately, including from Cold. The first reason stays on the record. Later clicks add activity and tags. Booking and installation are separate outcomes. A store click leaves installation unconfirmed. This release has no app installation data feed.

An original message can queue one help email when the first eligible open is detected. The queue checks subscription and suppression again before sending. Repeat opens, test messages, suspected scanners and opens of the follow-up cannot trigger another send. A click can arrive before an open. An open alone never confirms that a person read the email. A direct acknowledgment is required for **Read confirmed**.

## Configure a server

For a local installation, edit the private `.env` beside `server.js`. For hosted installations, use the environment settings on the server running the Social Listener. Restart the application after changing settings. Keep credentials out of source control and browser code.

| Setting | Value to supply |
| --- | --- |
| `RESEND_API_KEY` | Server-side Resend key with permission to send and retrieve received messages |
| `RESEND_FROM_EMAIL` | Sender on a verified domain |
| `RESEND_REPLY_TO` | Monitored reply address routed to Resend receiving. Check the reply address in each campaign. |
| `MARKETING_PUBLIC_URL` | Public HTTPS origin of the CRM, without a dashboard path |
| `RESEND_WEBHOOK_SECRET` | Signing secret for this CRM’s Resend webhook |
| `CALENDLY_WEBHOOK_SIGNING_KEY` | Signing key for the Calendly webhook subscription |

1. Enable open and click tracking for the sending domain. Register the public CRM origin plus `/api/acquisition/webhooks/resend`. Subscribe to `email.sent`, `email.delivered`, `email.delivery_delayed`, `email.opened`, `email.clicked`, `email.bounced`, `email.complained`, `email.failed`, `email.suppressed` and `email.received`. Set up [Resend receiving](https://resend.com/docs/dashboard/receiving/introduction) for the reply address. The CRM uses the [received email ID](https://resend.com/docs/webhooks/emails/received) to retrieve the new message.
2. Register [Calendly webhooks](https://developer.calendly.com/docs/webhooks/overview) for `invitee.created` and `invitee.canceled` at the public origin plus `/api/webhooks/calendly`. Check the booking time and time zone on the lead. A Calendly click alone shows **Booking pending**.
3. Enter the real HTTPS destinations in each campaign or save them in a reusable template. Use calendly.com, play.google.com and apps.apple.com. The campaign must have a sender, reply address and mailing address. Existing emails do not acquire the new automation retroactively.
4. For new app-managed AI acquisition emails, set `CRM_CALENDLY_URL`, `CRM_ANDROID_URL`, `CRM_APPLE_URL`, `CRM_MAILING_ADDRESS` and `RESEND_REPLY_TO` before enabling `ACQUISITION_HELP_LINKS_ENABLED=true`. This option defaults to off. Keep one worker in charge of the acquisition queue. Separate email marketing permission is still required for the help email.
5. Keep the existing Instagram integration connected for incoming replies. The listener checks for new interactions and unlinked contacts every 30 seconds. Ambiguous responses go to Review. Verify the original question before accepting a short answer.

## Installation on another database

Back up the target database and apply all migrations through 033 first. Before starting the updated application, apply `sql/034_lead_workflow.sql` then `sql/035_workflow_scoring.sql`, `sql/036_lead_marketing.sql`, `sql/037_lead_profiles.sql`, `sql/038_duplicate_protection.sql` and `sql/039_manual_email_replies.sql` in order. The first script creates the workflow tables and the event watermark. The second updates scoring, reporting and intake procedures. The third adds tags, lead import, shared scoring views, audience filters and the assistant queue. The fourth adds lead profiles, separate contacts and primary address checks for queued campaigns. The fifth indexes existing identities and enforces duplicate checks for new writes. The sixth allows replies to direct inquiries without a campaign and preserves the campaign foreign key.

Run `EXEC dbo.CrmLinkProspects @apply=0` for an estimated match count. To see exactly how incoming rows match one another, run `EXEC dbo.CrmLinkProspects @apply=1` inside a transaction and roll it back. When ready, run the latter command in a committed transaction. Starting the updated listener also links outstanding prospects automatically. Check **Leads → Review** for conflicts. The link preserves existing group memberships and is separate from the acquisition handoff.

Run `npm run test:unit`, `npm run lint`, `npm run build` and `node scripts/validate-smarterasp.mjs` before release. Build in a directory separate from the running copy. Setting `CRM_LOCAL_RELEASE=1` for both the build and its launcher uses `.next-local` for a local release. The standard directory is `.next`.

## Verify before enabling outreach

Use an internal, subscribed test address and a dedicated test campaign to verify provider delivery. The wizard’s test message is excluded from automatic follow-ups. Check a first open and a repeat open, a click in each message, an opt-out, a booking and a cancellation. Confirm that one person has one conversion, any later destination tags, and no more than one help email per original message. A restricted test campaign still sends real email, so check its audience before launch.

## Lead profiles and contacts

Under **Leads**, open a row and choose **Edit primary lead** to change the first name, last name, company, email, phone or social profiles. If Company is empty, the CRM suggests the Instagram username first and otherwise uses the best available name or identifier. The suggestion is for display only. Older full names appear split at the first space. Check the split when editing multipart names.

Choose **Add contact** under **Additional contacts** to record another person's name, position, phone, mobile or alternate number, address and email. Each saved contact can be edited or archived. Changes appear in the lead's history.

Additional contacts are for reference only. A lead with no primary address cannot receive a campaign through a contact. Queued messages for an outdated address are skipped or blocked. Check the current address and its recorded permission before scheduling new outreach.

For direct lead imports, map First name, Last name and Company separately, or map an existing full name to Contact name. Include an email address, phone number or social handle for matching. Review rejected rows before confirming the import.

## Duplicate protection

Lead and contact forms check email addresses against all primary leads and active additional contacts. Instagram, Facebook and X handles are checked within each platform, including linked social accounts. Uppercase letters, a leading @ and common profile URL formats match the same account.

If a warning appears, open the linked record and check its details. Correct the conflicting field before saving. Existing duplicates are flagged on the Leads screen. The update does not merge or delete any existing records.

Excel and CSV imports reject duplicate rows and do not add their groups or tags. A repeated email opt-out in the same file still takes precedence. New public registration submissions using an existing email or handle are rejected. A retry with the original event ID remains safe to replay. A social message matching a single existing lead stays on that lead. Conflicting matches cannot create a second lead.
