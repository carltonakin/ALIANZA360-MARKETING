# Next2TheTop CRM · Lead workflow

## Requested change

Make **Leads** the single directory for everyone who enters the CRM through a landing page, Instagram, AI Acquisition, email, an Excel or CSV import, or manual entry. Keep one record per person through the entire journey from **Lead** to **Prospect** to **Customer**. Show a prospect on the editable **Sales Pipeline** as soon as they reach **Warm**. Update the same record automatically when an email or Instagram reply clearly confirms an interview or an agreement to download the app.

**Email actions also count.** Tag the person as a **Customer** when they click the designated Calendly appointment, Android or Apple app link in an original email or its follow-up. Record which link they chose. On the first eligible open of the original email, automatically send one helpful follow-up with all three links.

## Screen previews

These proposed screens use fictional records.

1. [All leads in one searchable directory](01-all-leads.jpg)
2. [Qualified prospects on the editable sales board](02-qualified-pipeline.jpg)
3. [Maya accepts an interview on Instagram](03-interview-accepted.jpg)
4. [Sofia agrees by email to download the app](04-app-agreement.jpg)

## Qualification rules

Keep two separate fields. **Stage** describes the relationship. **Interest** describes how close a person is to committing. A qualified prospect has reached Warm, Hot or Very Hot and is still open.

| Example of new evidence | Stage | Interest or reason | Board |
| --- | --- | --- | --- |
| Maya submits her contact details or a new person is discovered | Lead | Cold | Hidden |
| “Can you tell me more about the interview?” | Prospect | Warm | Warm |
| “What times are available on Friday?” | Prospect | Hot | Hot |
| “Please send the booking link so I can choose a time.” | Prospect | Very Hot | Very Hot |
| “Yes, I’ll attend the interview on Friday at 2 PM.” | Customer | Interview accepted | Removed |
| “Yes, I’ll download the app today.” | Customer | App download agreed | Removed |
| Clicks the Calendly appointment link | Customer | Calendly link clicked | Removed |
| Clicks the Android app link | Customer | Google Play link clicked | Removed |
| Clicks the Apple app link | Customer | Apple App Store link clicked | Removed |

Any one of the five Customer actions is sufficient, even from Cold. Store the first qualifying action as the **conversion reason**, add the **Customer** tag, retire the active interest rating and keep the previous rating in history. Record later actions on the same timeline. Count the person once in conversion reports.

## Email tracking and customer tags

In **Email Marketing → Campaigns → Design**, add a reusable block with three editable HTTPS destinations. Use the same destinations in the original message and its follow-up. Preview and validate all three before enabling the automation. Save the link choices with each send so a later template edit cannot change how an earlier click is classified.

| Email button | Additional tag on click | What the CRM records |
| --- | --- | --- |
| Choose an interview time | Calendly clicked | Appointment link, click time and any proposed time shown in the invitation |
| Get the Android app | Android clicked | Google Play link and click time |
| Get the iPhone app | Apple clicked | Apple App Store link and click time |

**Appointment details.** A Calendly click immediately earns Customer status. Show **Booking pending** until Calendly confirms a scheduled event. Then save the appointment date, time, time zone and booking ID. Update the same appointment after a reschedule or cancellation and notify the owner. Keep interview attendance separate.

**App details.** A store click immediately earns Customer status. Show **Installation unconfirmed** until the app supplies independent evidence. Report store link clicks and confirmed installations separately.

**Activity and reporting.** In each lead’s timeline, show delivery, first and most recent open, open count, each clicked destination and time, replies, the follow-up status and the conversion reason. Identify the campaign and distinguish the original email from the follow-up. In campaign reports, show unique recipients delivered, opened, clicked and converted, broken down by destination. Show total clicks separately so repeat visits do not inflate the customer count.

**Read status.** Display **Open detected** when an open event arrives. Display **Read confirmed** only when the recipient explicitly acknowledges reading the email. Save the acknowledgment and its time. Otherwise, show **Read unknown**. Email software can load or block tracking images, so an open alone cannot establish that someone read the message. See [Resend’s open event guidance](https://resend.com/docs/webhooks/emails/opened).

## Automatic follow-up after the first open

1. When the first eligible open arrives for a live original email, immediately queue **one** follow-up for that recipient and original message. Show **Queued**, **Sent**, **Skipped** or **Failed** and the reason on the timeline.
2. Recheck email permission immediately before sending. Skip recipients without permission, including those who unsubscribed, reported spam or requested no contact. Exclude bounced or suppressed addresses, test messages and suspected automated opens. Log the reason for each skipped send.
3. Reopening the original, retrying a webhook or opening the follow-up cannot send another follow-up. Track clicks in both emails using the same Customer rules. A click can convert even if an open was never detected.
4. This requested help email is separate from routine prospecting reminders. A qualifying click before the open event still permits the one help email if the recipient remains eligible.

### Editable follow-up email

**Subject** · Can I help you book an interview or get the app?

> Hi {{firstName}},
>
> Is there anything I can help you with? If you’re ready to talk, choose an interview time that works for you. You can also get the app directly on your phone.
>
> **Choose an interview time** · `{{calendlyUrl}}`
>
> **Get the Android app on Google Play** · `{{androidUrl}}`
>
> **Get the iPhone app on the App Store** · `{{appleUrl}}`
>
> If you need help picking a time or installing the app, reply to this email and let me know where you got stuck.
>
> Best,
>
> {{senderName}}

Render these as three mobile-friendly buttons with plain-text link alternatives. Use “Hi there” if the first name is missing. Include the configured sender, monitored reply address, mailing address and unsubscribe link. Block activation if a destination is missing or a placeholder remains unresolved.

## Everyday use

- **Leads** shows first source, latest interaction, owner, groups, stage and interest. Search the full directory, including customers. Open a person to see every conversation and update on one timeline.
- **Sales Pipeline** shows three columns, Warm, Hot and Very Hot. Drag a card or use Edit. Save the owner, next action, due date, notes and interest. Returning someone to Cold removes the card while preserving the record. Manual changes survive refresh and routine rescoring. Provide a visible way to resume automatic scoring.
- **Customers** is a filtered view of the same people. Show the qualifying reply or link click, tags, channel, date, owner and next step. Close pending acquisition reminders, notify the owner once and allow an authorized user to undo a mistaken change.
- **Review** holds uncertain replies such as “maybe,” “yes” without context, a cancellation or an identity conflict. Show the original question beside the reply. A reviewer can confirm, correct or dismiss the suggestion. Honor opt-outs immediately and keep marketing consent separate from qualification.

## Implementation in this CRM

1. **Unify intake.** Reuse the existing lead creation and matching logic. Link AI discoveries and file imports when accepted, retaining their original source, groups and history. Give acquisition records a lead link independent of the existing conversion flag so initial capture does not stop existing workflows. Match by reliable email, phone or linked Instagram account ID. Review ambiguous matches and never merge on a name alone.
2. **Unify scoring.** Use a single definition of Cold, Warm, Hot and Very Hot in settings, SQL, the directory, pipeline and reports. Treat qualification as a result of reaching Warm. Keep AI fit separate from demonstrated interest. An open, an unrelated click, a high fit score or an automated reply alone cannot qualify or convert someone. The three designated links trigger Customer status directly.
3. **Connect replies.** Reuse the Instagram interaction history. For email, route replies to a receiving address, verify the [Resend inbound event](https://resend.com/docs/webhooks/emails/received), and [retrieve the email body](https://resend.com/docs/api-reference/emails/retrieve-received-email). Match the sender and conversation. Interpret only the new reply with the original question for context. Exclude signatures, quoted replies, bounces and automatic responses.
4. **Capture email events.** Enable open and click tracking on the Resend sending domain. Extend the verified webhook at `/api/acquisition/webhooks/resend` for acquisition and marketing messages. Match the provider email ID to the recipient and original send. Save each distinct event with its timestamp. Compare [the clicked link](https://resend.com/docs/webhooks/emails/clicked) with the exact three destinations saved at send time. Ignore unrelated and unsubscribe links for conversion. Flag suspected security scans and uncertain matches for review before changing status.
5. **Apply changes once.** Deduplicate webhook retries by provider event ID, preserving distinct opens and clicks on the same message. Use a unique queue key per recipient, original message and follow-up type. Mark follow-ups with their parent message ID to prevent loops. Save old and new values, source message, reason, timestamp and actor together. Repeated or delayed messages must never duplicate a conversion or silently reverse a correction. Load the board from all eligible records in the database, beyond the current 500-lead page.
6. **Sync bookings.** Connect [Calendly webhooks](https://developer.calendly.com/docs/webhooks/overview) for `invitee.created` and `invitee.canceled`. Match the booking to the correct person, retrieve the scheduled time and keep the booking history. Route conflicting matches to Review.
7. **Roll out safely.** Preview the existing data match and flag duplicates before linking records. Preserve current customers, opt-outs and groups. Compare suggested changes with staff decisions before enabling automatic conversions. Do not send messages during migration or when replaying historical opens.

## Acceptance checks

- A landing page submission followed by a verified Instagram interaction appears once, keeps the original source and shows both events.
- The first meaningful expression of interest creates one Warm card. A manual move to Hot remains after refresh. Moving back to Cold hides the card.
- Either explicit agreement creates one Customer with the original reply attached. Replaying that message changes nothing.
- The first eligible open queues one help email containing the three correct links. Repeated opens, webhook retries and opening the help email produce no additional sends. An open alone leaves the stage unchanged and the read status unknown.
- A recipient who replies “I read your email” gets a confirmed read with a timestamp. That acknowledgment alone does not convert the person or trigger a second follow-up.
- Test all three links in both messages. Each qualifying click creates or updates one Customer, records the correct destination tag and removes any active pipeline card. Clicking another destination adds its tag without duplicating the customer or notification.
- A Calendly click leaves the booking pending. A subsequent booking supplies the date, time and time zone. A store click leaves installation unconfirmed.
- Clicks on a logo, privacy policy or unsubscribe link never trigger conversion. A suspected automated scan goes to review. An opt-out before dispatch cancels the queued email.
- “I can’t attend,” “How large is the app?” and “Maybe next week” never create a Customer. An opt-out stops outreach.
- Undo restores the prior stage and records the correction. The same lead appears consistently in the directory, board and reports.
